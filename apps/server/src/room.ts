/**
 * Phase 4: one room = one lobby, then play. Everything that touches the room goes
 * through `enqueue`, a promise chain: messages, timer expiries and bot moves run one at
 * a time, in order, even once handlers start to `await` (Phase 6 storage).
 * Phase 10: the room plays a match (hand after hand, with a ready-up between), then offers a rematch.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  SEED_PREFIX, chooseAction, dealHand, finishHand, legalActions, startMatch, viewFor,
  type Action, type GameState, type HandOutcome, type Match, type Seat,
} from '@mahjong/engine';
import type { Logger } from './log.js';
import type { ClientAction, GameEvent, LobbySeat, MatchView, ServerMsg } from './protocol.js';
import { matchView, replayMatch, step } from './replay.js';
import type { LiveGame, Store } from './store.js';

/** One open socket, as the room sees it. */
export interface Conn {
  send(m: ServerMsg): void;
  close(): void;
}

export interface Timings {
  /** A human's own turn. */
  turnMs: number;
  /** A human's answer in a claim or opening window. */
  windowMs: number;
  /** Every bot decision, passes included, so the pause never tells anyone the bot had a choice. */
  botMs: number;
  /** A lobby seat whose player dropped stays theirs this long. */
  lobbyHoldMs: number;
  /**
   * After the match, the room closes this long after the end unless everyone connected wants a rematch.
   * Mid-match with nobody connected, the table waits this long for someone to come back.
   */
  overGraceMs: number;
  /** Phase 10: between hands, the next hand deals after this even if not everyone pressed ready. */
  nextHandMs: number;
}
export const DEFAULT_TIMINGS: Timings = {
  turnMs: 20_000, windowMs: 8_000, botMs: 700, lobbyHoldMs: 30_000, overGraceMs: 60_000, nextHandMs: 20_000,
};

interface SeatInfo {
  name: string;
  /** null = a bot from `fillBots`. */
  token: string | null;
  /** null = a bot, or a human who is disconnected (the bot plays for them). */
  conn: Conn | null;
}

export interface RoomHooks {
  onJoin(token: string, room: Room): void;
  onClose(room: Room): void;
  /** Phase 7: a player's move went from queued to all 4 views sent, in this many ms. */
  onMove(ms: number): void;
  /** Phase 11. */
  log: Logger;
}

type Timer = ReturnType<typeof setTimeout>;
/** A move the bot will make. An object, so a queued one can tell it was replaced meanwhile. */
interface Due { timer?: Timer }

const SEATS: Seat[] = [0, 1, 2, 3];
/** How long after a failed save it's tried again. */
const SAVE_RETRY_MS = 3000;
const CLOSED: ServerMsg = { type: 'error', reason: 'this room has closed' };
const NOT_STARTED = "couldn't start the match, try again";
const newSeed = (): string => SEED_PREFIX + randomBytes(16).toString('hex');

/** Another seat's 暗杠 hides its tile. Everything else in an event is public. */
const eventFor = (ev: GameEvent | null, seat: Seat): GameEvent | null =>
  ev && ev.type === 'anGang' && ev.seat !== seat ? { seat: ev.seat, type: 'anGang', tile: null } : ev;

export class Room {
  readonly tokens = new Set<string>();
  /** Join order. Index = seat number once play starts. */
  private seats: SeatInfo[] = [];
  /** The current hand (or the last one, once it's over). */
  private state: GameState | null = null;
  /** The match, as of the last finished hand. */
  private match: Match | null = null;
  /** Every finished hand of this match. */
  private outcomes: HandOutcome[] = [];
  /** Each hand's actions, for Postgres. */
  private hands: Action[][] = [];
  /** Matches started in this room. */
  private matchNo = 0;
  /** Goes up at every new decision point; a client must echo the one it acted on. Counts from 1 in each match. */
  private seq = 0;
  private tail: Promise<void> = Promise.resolve();
  private decisionTimers = new Map<Seat, Due>();
  /** When each deciding seat's time as a human runs out (`performance.now`, so setting the server's date can't move it). Set once per decision: dropping and coming back never moves it. */
  private deadlines = new Map<Seat, number>();
  private leaveTimers = new Map<SeatInfo, Timer>();
  /** Between hands and after the match: who pressed ready. Null while a hand is being played. */
  private ready: Set<Seat> | null = null;
  /** Between hands: when the next hand deals anyway. */
  private readyAt: number | null = null;
  private readyTimer: Timer | null = null;
  private overTimer: Timer | null = null;
  /** The match is over but not in Postgres yet. A rematch waits for it: starting one overwrites the only copy, in Redis. */
  private unsaved = false;
  private saveTimer: Timer | null = null;
  private closed = false;
  /** Closed by a server shutdown: the game is still in Redis, so nobody is told the room is gone. */
  private stopping = false;
  /** A stored match (seeded, with a store): its id and every action so far, all hands in one list. */
  private log: { id: string; seed: string; actions: Action[] } | null = null;
  /** Nobody is connected mid-match (all dropped, or a restart): nothing moves until a player is back, or `pauseTimer` runs out. */
  private paused = false;
  private pauseTimer: Timer | null = null;
  /** After a restart: players not back yet. They keep a human's clock until they return or it runs out once. */
  private awaited = new Set<Seat>();

  constructor(
    readonly code: string,
    private readonly timings: Timings,
    private readonly hooks: RoomHooks,
    /** A seed, or (tests only) a hand-built first hand for deals seeded play never reaches; those aren't stored. */
    private readonly game: string | GameState = newSeed(),
    private readonly store: Store | null = null,
  ) {}

  // ---- Public: each call is queued ----------------------------------------------

  join(name: string, conn: Conn): void {
    this.enqueue(() => {
      if (this.state) return conn.send({ type: 'error', reason: 'the match has already started' });
      // A full room with a seat on hold (its player dropped): the newcomer takes that seat, and its old token stops working.
      // Usually it's the same friend back from a new tab, which has no token.
      const away = this.seats.length === 4 ? this.seats.findIndex((x) => !x.conn) : -1;
      if (this.seats.length === 4 && away < 0) return conn.send({ type: 'error', reason: 'room is full' });
      const token = randomBytes(24).toString('base64url');
      if (away >= 0) {
        this.clearLeave(this.seats[away]!);
        this.seats[away] = { name, token, conn };
      } else this.seats.push({ name, token, conn });
      this.tokens.add(token);
      this.hooks.onJoin(token, this);
      conn.send({ type: 'joined', code: this.code, token });
      return this.startIfFull();
    }, () => conn.send({ type: 'error', reason: 'no room with that code' }));
  }

  resume(token: string, conn: Conn): void {
    this.enqueue(() => {
      const info = this.seats.find((s) => s.token === token);
      if (!info) return conn.send({ type: 'error', reason: 'unknown token' });
      const old = info.conn;
      info.conn = conn; // newest connection wins
      if (old && old !== conn) {
        old.send({ type: 'replaced' }); // so that tab stops instead of reconnecting and taking the seat back
        old.close();
      }
      this.clearLeave(info);
      this.awaited.delete(this.seats.indexOf(info) as Seat);
      conn.send({ type: 'joined', code: this.code, token });
      if (!this.state) return this.startIfFull();
      if (this.paused) this.unpause(); // clocks first, so the state below carries the time left
      if (this.ready) return this.broadcast(null); // everyone's "n / m ready" counts one more human
      const seat = this.seats.indexOf(info) as Seat;
      this.schedule(seat); // back before the bot moved: the time left is theirs again
      this.sendState(seat, null);
    }, () => conn.send({ type: 'error', reason: 'unknown token' }));
  }

  fillBots(conn: Conn): void {
    this.enqueue(() => {
      if (!this.seatOf(conn)) return conn.send({ type: 'error', reason: 'not in this room' });
      if (this.state) return conn.send({ type: 'error', reason: 'the match has already started' });
      while (this.seats.length < 4) this.seats.push({ name: 'bot', token: null, conn: null });
      return this.start();
    }, () => conn.send(CLOSED));
  }

  act(conn: Conn, seq: number, action: ClientAction): void {
    const queuedAt = performance.now(); // "move latency" starts here, so time spent waiting in the queue counts
    this.enqueue(async () => {
      const info = this.seatOf(conn);
      if (!info) return conn.send({ type: 'error', reason: 'not in this room' });
      if (!this.state) return conn.send({ type: 'error', reason: 'the hand has not started' });
      if (seq !== this.seq) return conn.send({ type: 'error', reason: `stale: you acted on ${seq}, the game is at ${this.seq}` });
      const seat = this.seats.indexOf(info) as Seat;
      const reason = await this.commit({ ...action, seat } as Action, queuedAt);
      if (reason) conn.send({ type: 'error', reason });
    }, () => conn.send(CLOSED));
  }

  /** Phase 10: between hands, ready for the next one; after the match, ready for a rematch. */
  readyUp(conn: Conn): void {
    this.enqueue(async () => {
      const info = this.seatOf(conn);
      if (!info) return conn.send({ type: 'error', reason: 'not in this room' });
      if (!this.ready || this.paused) return conn.send({ type: 'error', reason: 'nothing to be ready for' });
      this.ready.add(this.seats.indexOf(info) as Seat);
      if (!(await this.checkReady())) this.broadcast(null);
    }, () => conn.send(CLOSED));
  }

  /**
   * After a restart: the match a stored room was playing, rebuilt from its action log, with its
   * seats' tokens. Called before the server listens, so no player can be in the way.
   */
  restore(saved: LiveGame): void {
    const r = replayMatch(saved.seed, saved.actions); // first: it throws on a log that doesn't replay, and nothing is registered yet
    this.seats = saved.seats.map((s) => ({ ...s, conn: null }));
    for (const [i, s] of this.seats.entries()) {
      if (!s.token) continue;
      this.awaited.add(i as Seat);
      this.tokens.add(s.token);
      this.hooks.onJoin(s.token, this);
    }
    this.match = r.match;
    this.outcomes = r.hands.flatMap((h) => (h.outcome ? [h.outcome] : []));
    this.hands = r.hands.map((h) => h.actions);
    this.state = r.hands.at(-1)!.state;
    this.seq = r.seq;
    this.matchNo = 1;
    this.log = { id: saved.id, seed: saved.seed, actions: saved.actions.slice() };
    // Over already: the server died before the match reached Postgres.
    if (this.match.over) {
      this.openReady();
      return this.enqueue(() => this.afterHand());
    }
    this.pause();
  }

  /** Server shutdown: stop every timer and take no more jobs. A stored match stays in Redis for the next start. */
  stop(): Promise<void> {
    this.closed = this.stopping = true;
    this.clearTimers();
    return this.tail;
  }

  disconnect(conn: Conn): void {
    this.enqueue(async () => {
      const info = this.seatOf(conn);
      if (!info) return; // already replaced by a newer connection
      info.conn = null;
      if (!this.state) {
        this.leaveTimers.set(info, setTimeout(() => this.enqueue(() => this.leave(info)), this.timings.lobbyHoldMs));
        this.sendLobby();
      } else if (!this.humans().length && !this.match!.over) this.pause();
      else if (this.ready) {
        // One fewer human to wait for: the others may all be ready now.
        if (!(await this.checkReady())) this.broadcast(null);
      } else this.schedule(this.seats.indexOf(info) as Seat); // the bot takes over
    });
  }

  /** Resolves when the queue is empty, counting jobs queued while it drains, like a bot's 0 ms move (for tests). */
  async idle(): Promise<void> {
    let t: Promise<void>;
    do await (t = this.tail);
    while (t !== this.tail);
  }

  // ---- Inside the queue -----------------------------------------------------------

  /** Returning fn's promise is what makes the next job wait for an async one (Phase 6 storage). `ifClosed`: the answer to a player whose message found the room closed. */
  private enqueue(fn: () => void | Promise<void>, ifClosed?: () => void): void {
    this.tail = this.tail
      .then(() => (!this.closed ? fn() : this.stopping ? undefined : ifClosed?.()))
      .catch((err: unknown) => this.hooks.log.error({ err, room: this.code }, 'room job failed'));
  }

  private seatOf(conn: Conn): SeatInfo | undefined {
    return this.seats.find((s) => s.conn === conn);
  }

  private humans(): Seat[] {
    return SEATS.filter((s) => this.seats[s]?.conn);
  }

  /** Play starts by itself only with 4 seats and all 4 players connected; a seat on hold waits for its player or a newcomer. */
  private startIfFull(): Promise<void> | void {
    if (this.seats.length === 4 && this.seats.every((x) => x.conn)) return this.start();
    this.sendLobby();
  }

  private async start(): Promise<void> {
    if (await this.startMatch()) {
      for (const info of this.seats) this.clearLeave(info);
      return;
    }
    this.seats = this.seats.filter((s) => s.token); // the bots `fillBots` just added: still a lobby
    this.sendLobby();
    this.tellAll(NOT_STARTED);
  }

  private tellAll(reason: string): void {
    for (const s of this.seats) s.conn?.send({ type: 'error', reason });
  }

  /** A new match: the room's seed for the first, a fresh random one for a rematch. The first is public once it's over (GET /games/:id), so nothing may follow from it. False (and nothing changed) if it couldn't be saved. */
  private async startMatch(): Promise<boolean> {
    const g = this.game;
    const rigged = typeof g === 'string' || this.matchNo > 0 ? null : g;
    const seed = this.matchNo ? newSeed() : typeof g === 'string' ? g : 'rigged';
    if (this.store && typeof g === 'string') {
      const id = randomUUID();
      try {
        await this.store.start({ code: this.code, id, seed, seats: this.seats.map(({ name, token }) => ({ name, token })) });
      } catch (err) {
        this.hooks.log.error({ err, room: this.code }, 'room job failed');
        return false;
      }
      this.log = { id, seed, actions: [] };
    }
    this.matchNo++;
    if (this.overTimer) clearTimeout(this.overTimer);
    this.overTimer = null;
    this.match = rigged ? { ...startMatch(seed), banker: rigged.banker } : startMatch(seed);
    this.outcomes = [];
    this.hands = [];
    this.seq = 0;
    this.deal(rigged);
    return true;
  }

  private deal(rigged: GameState | null = null): void {
    this.clearReady();
    this.state = rigged ?? dealHand(this.match!);
    this.hands.push([]);
    this.seq++;
    this.newDecisionPoint(); // clocks first, so the states below carry the time left
    this.broadcast(null);
  }

  /** Applies one action. Returns the engine's reason if it's illegal. */
  /** `queuedAt`: set for a player's move (not a bot's), which is timed up to its broadcast. */
  private async commit(action: Action, queuedAt?: number): Promise<string | null> {
    const s = step(this.state!, action);
    if (!s.ok) return s.reason;
    if (this.log) {
      await this.store!.append(this.code, action, this.log.actions.length); // saved before anyone sees it: a restart never forgets a move a player saw
      this.log.actions.push(action);
    }
    this.hands.at(-1)!.push(action);
    this.state = s.state;
    this.clearDecision(action.seat);
    if (!s.event) {
      this.sendState(action.seat, null); // same window: only the one who answered sees a change
      return null;
    }
    this.seq++;
    const over = s.state.phase.kind === 'over';
    // Clocks first, so the states below carry the time left (and the score, at the end of the hand).
    if (over) {
      const out = finishHand(this.match!, s.state);
      this.outcomes.push(out);
      this.match = out.match;
      this.openReady();
    } else this.newDecisionPoint();
    this.broadcast(s.event);
    // Only moves that reach all 4 seats count: an answer inside a still-open window sends one view, and counting it would flatter the numbers.
    if (queuedAt !== undefined) this.hooks.onMove(performance.now() - queuedAt);
    if (over) await this.afterHand();
    return null;
  }

  private newDecisionPoint(): void {
    this.clearDecisions();
    const deciding = new Set(legalActions(this.state!).map((a) => a.seat));
    const end = performance.now() + (this.state!.phase.kind === 'turn' ? this.timings.turnMs : this.timings.windowMs);
    for (const s of deciding) {
      this.deadlines.set(s, end);
      this.schedule(s);
    }
  }

  /** (Re)starts the wait for seat `s`'s decision, if it has one: a human (or one awaited after a restart) has until the deadline, a bot (or a dropped human) the bot delay, but never past it. */
  private schedule(s: Seat): void {
    const end = this.deadlines.get(s);
    if (end === undefined) return;
    const left = Math.max(0, end - performance.now());
    const human = this.seats[s]!.conn !== null || this.awaited.has(s);
    this.moveIn(s, human ? left : this.humans().length ? Math.min(left, this.timings.botMs) : 0); // nobody watching: finish at once
  }

  private moveIn(s: Seat, ms: number): void {
    clearTimeout(this.decisionTimers.get(s)?.timer);
    const due: Due = {};
    this.decisionTimers.set(s, due);
    const seq = this.seq;
    // Replaced while it waited in the queue (its player came back first): not the bot's move any more.
    const move = () => this.enqueue(() => (this.decisionTimers.get(s) === due ? this.botMove(s, seq) : undefined));
    if (ms === 0) move();
    else due.timer = setTimeout(move, ms);
  }

  /** On a bot's turn or a human's timeout, the bot picks from that seat's own view. */
  private async botMove(s: Seat, seq: number): Promise<void> {
    if (seq !== this.seq || !this.state || this.paused) return; // paused: this move was queued just behind the last player's drop
    const v = viewFor(this.state, s);
    if (v.legal.length === 0) return;
    this.awaited.delete(s); // their clock ran out: from now on an ordinary dropped seat
    let reason: string | null;
    try {
      reason = await this.commit(chooseAction(v));
    } catch (err) {
      // Not saved, so not played, and this seat's timer is spent: without a new one the table would stand still for good.
      if (seq === this.seq && !this.closed) this.moveIn(s, SAVE_RETRY_MS);
      throw err;
    }
    if (reason) throw new Error(`bot made an illegal move: ${reason}`); // can't happen: it picks from v.legal
  }

  /** Without this, the bots would finish the match before anyone is back: they don't wait when nobody is watching. */
  private pause(): void {
    this.clearTimers();
    this.paused = true;
    this.pauseTimer = setTimeout(() => this.enqueue(() => this.unpause()), this.timings.overGraceMs);
  }

  private unpause(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
    if (!this.humans().length) this.awaited.clear(); // nobody came back at all: the bots finish it at once
    if (this.state!.phase.kind !== 'over') return this.newDecisionPoint(); // fresh clocks: time spent down isn't anyone's
    // Between hands: the ready-up starts now. Nobody back after the pause: the bots go on.
    this.openReady();
    if (!this.humans().length) this.deal();
  }

  /** The hand just ended: a ready-up for the next hand, or (match over) for a rematch, which has no clock. */
  private openReady(): void {
    this.clearDecisions();
    this.ready = new Set();
    if (this.match!.over) {
      this.unsaved = this.log !== null;
      this.overTimer = setTimeout(() => this.enqueue(() => {
        if (this.overTimer) this.close(); // null: a rematch started while this was waiting in the queue
      }), this.timings.overGraceMs);
      return;
    }
    this.readyAt = performance.now() + this.timings.nextHandMs;
    this.readyTimer = setTimeout(() => this.enqueue(() => {
      if (this.ready && !this.match!.over) this.deal(); // a pause clears `ready`
    }), this.timings.nextHandMs);
  }

  /** After the broadcast of a hand's end: the match goes to Postgres if it's over, then the ready-up may already be complete. */
  private async afterHand(): Promise<void> {
    if (this.unsaved) {
      const { id, seed } = this.log!;
      const players = this.publicSeats().map(({ name, bot }) => ({ name, bot }));
      try {
        await this.store!.finish({ id, code: this.code, seed, players, hands: this.hands, stacks: this.match!.stacks });
      } catch (err) {
        // Tried again until the room closes; after that the next server start saves it from Redis.
        if (!this.closed) this.saveTimer = setTimeout(() => this.enqueue(() => this.afterHand()), SAVE_RETRY_MS);
        throw err;
      }
      this.unsaved = false;
      this.hooks.log.info({ room: this.code, id, hands: this.hands.length, players: players.map((p) => p.name) }, 'match finished');
    }
    await this.checkReady();
  }

  /** Deals (or starts the rematch) once every connected human is ready. Nobody connected: the bots go on, and an over match closes. True if everyone has been told what came of it. */
  private async checkReady(): Promise<boolean> {
    if (!this.ready || this.paused) return false;
    const humans = this.humans();
    if (this.match!.over) {
      if (!humans.length && !this.unsaved) return this.close(), true;
      if (!humans.every((s) => this.ready!.has(s))) return false;
      if (this.unsaved) { // `afterHand` comes back here once it's saved
        this.broadcast(null);
        this.tellAll('saving the last match, the rematch starts when it is done');
        return true;
      }
      if (await this.startMatch()) return true;
      this.ready.clear(); // press Rematch again
      this.broadcast(null);
      this.tellAll(NOT_STARTED);
      return true;
    }
    if (!humans.every((s) => this.ready!.has(s))) return false;
    this.deal();
    return true;
  }

  private leave(info: SeatInfo): void {
    this.leaveTimers.delete(info);
    if (this.state || info.conn) return; // play started, or they came back
    this.seats.splice(this.seats.indexOf(info), 1);
    if (this.seats.length === 0) this.close();
    else this.sendLobby();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    if (this.state) this.broadcast(null); // whoever is still on the standings sees there's no rematch to wait for (`ready` is null)
    this.hooks.onClose(this);
  }

  private clearTimers(): void {
    this.clearDecisions();
    for (const t of this.leaveTimers.values()) clearTimeout(t);
    this.clearReady();
    if (this.overTimer) clearTimeout(this.overTimer);
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    if (this.saveTimer) clearTimeout(this.saveTimer);
  }

  private clearReady(): void {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.readyAt = null;
    this.ready = null;
  }

  private clearDecision(s: Seat): void {
    clearTimeout(this.decisionTimers.get(s)?.timer);
    this.decisionTimers.delete(s);
    this.deadlines.delete(s);
  }

  private clearDecisions(): void {
    for (const { timer } of this.decisionTimers.values()) clearTimeout(timer);
    this.decisionTimers.clear();
    this.deadlines.clear();
  }

  private clearLeave(info: SeatInfo): void {
    const t = this.leaveTimers.get(info);
    if (t) clearTimeout(t);
    this.leaveTimers.delete(info);
  }

  // ---- Sending ----------------------------------------------------------------------

  private matchView(): MatchView {
    return matchView({
      id: this.log?.id ?? null,
      outcomes: this.outcomes,
      match: this.match!,
      done: this.state!.phase.kind === 'over',
      ready: this.ready ? { seats: [...this.ready].sort(), humans: this.humans() } : null,
    });
  }

  private sendState(s: Seat, event: GameEvent | null, match = this.matchView()): void {
    // Between hands the clock is the deal's, for every human who hasn't pressed ready.
    const d = this.ready ? (this.readyAt !== null && !this.ready.has(s) ? this.readyAt : undefined) : this.deadlines.get(s);
    const timeLeftMs = d === undefined ? null : Math.max(0, Math.round(d - performance.now()));
    this.seats[s]!.conn?.send({ type: 'state', seq: this.seq, view: viewFor(this.state!, s), event, seats: this.publicSeats(), timeLeftMs, match });
  }

  private broadcast(ev: GameEvent | null): void {
    const match = this.matchView();
    for (const s of SEATS) this.sendState(s, eventFor(ev, s), match);
  }

  private publicSeats(): LobbySeat[] {
    return this.seats.map((s) => ({ name: s.name, connected: s.conn !== null, bot: s.token === null }));
  }

  private sendLobby(): void {
    const seats = this.publicSeats();
    this.seats.forEach((s, you) => s.conn?.send({ type: 'lobby', code: this.code, seats, you }));
  }
}
