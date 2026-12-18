/**
 * Phase 4: one room = one lobby, then one hand. Everything that touches the room goes
 * through `enqueue`, a promise chain: messages, timer expiries and bot moves run one at
 * a time, in order, even once handlers start to `await` (Phase 6 storage).
 */
import { randomBytes } from 'node:crypto';
import {
  applyAction, chooseAction, createRng, legalActions, responseScore, setup, startGame, viewFor,
  type Action, type GameState, type Phase, type Seat,
} from '@mahjong/engine';
import type { ClientAction, GameEvent, LobbySeat, ServerMsg } from './protocol.js';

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
  /** A finished room closes after this, even if someone is still connected. */
  overGraceMs: number;
}
export const DEFAULT_TIMINGS: Timings = { turnMs: 15_000, windowMs: 8_000, botMs: 700, lobbyHoldMs: 30_000, overGraceMs: 60_000 };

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
}

type Timer = ReturnType<typeof setTimeout>;

const SEATS: Seat[] = [0, 1, 2, 3];

/** Another seat's 暗杠 hides its tile. Everything else in an event is public. */
const eventFor = (ev: GameEvent | null, seat: Seat): GameEvent | null =>
  ev && ev.type === 'anGang' && ev.seat !== seat ? { seat: ev.seat, type: 'anGang', tile: null } : ev;

/** An answer that leaves the same window open is not a new decision point: `seq` stays. */
const sameWindow = (a: Phase, b: Phase): boolean =>
  (a.kind === 'opening' && b.kind === 'opening') ||
  (a.kind === 'claim' && b.kind === 'claim' && a.tile === b.tile && a.from === b.from && a.robKong === b.robKong);

export class Room {
  readonly tokens = new Set<string>();
  /** Join order. Index = seat number once the hand starts. */
  private seats: SeatInfo[] = [];
  private state: GameState | null = null;
  /** Goes up at every new decision point; a client must echo the one it acted on. */
  private seq = 0;
  private tail: Promise<void> = Promise.resolve();
  private decisionTimers = new Map<Seat, Timer>();
  /** When each deciding seat's clock runs out (server clock), so a state can say how long is left. */
  private deadlines = new Map<Seat, number>();
  private leaveTimers = new Map<SeatInfo, Timer>();
  private overTimer: Timer | null = null;
  private closed = false;

  constructor(
    readonly code: string,
    private readonly timings: Timings,
    private readonly hooks: RoomHooks,
    /** A seed, or (tests only) a hand-built starting state for deals seeded play never reaches. */
    private readonly game: string | GameState = randomBytes(16).toString('hex'),
  ) {}

  // ---- Public: each call is queued ----------------------------------------------

  join(name: string, conn: Conn): void {
    this.enqueue(() => {
      if (this.state) return conn.send({ type: 'error', reason: 'the hand has already started' });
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
      this.startIfFull();
    });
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
      conn.send({ type: 'joined', code: this.code, token });
      if (this.state) this.sendState(this.seats.indexOf(info) as Seat, null);
      else this.startIfFull();
    });
  }

  fillBots(conn: Conn): void {
    this.enqueue(() => {
      if (!this.seatOf(conn)) return conn.send({ type: 'error', reason: 'not in this room' });
      if (this.state) return conn.send({ type: 'error', reason: 'the hand has already started' });
      while (this.seats.length < 4) this.seats.push({ name: 'bot', token: null, conn: null });
      this.start();
    });
  }

  act(conn: Conn, seq: number, action: ClientAction): void {
    this.enqueue(() => {
      const info = this.seatOf(conn);
      if (!info) return conn.send({ type: 'error', reason: 'not in this room' });
      if (!this.state) return conn.send({ type: 'error', reason: 'the hand has not started' });
      if (seq !== this.seq) return conn.send({ type: 'error', reason: `stale: you acted on ${seq}, the game is at ${this.seq}` });
      const seat = this.seats.indexOf(info) as Seat;
      const reason = this.commit({ ...action, seat } as Action);
      if (reason) conn.send({ type: 'error', reason });
    });
  }

  disconnect(conn: Conn): void {
    this.enqueue(() => {
      const info = this.seatOf(conn);
      if (!info) return; // already replaced by a newer connection
      info.conn = null;
      if (!this.state) {
        this.leaveTimers.set(info, setTimeout(() => this.enqueue(() => this.leave(info)), this.timings.lobbyHoldMs));
        this.sendLobby();
      } else if (this.state.phase.kind === 'over') this.closeIfEmpty();
      else this.schedule(this.seats.indexOf(info) as Seat); // the bot takes over right away
    });
  }

  /** Resolves when everything queued so far has run (for tests). */
  idle(): Promise<void> {
    return this.tail;
  }

  // ---- Inside the queue -----------------------------------------------------------

  /** Returning fn's promise is what makes the next job wait for an async one (Phase 6 storage). */
  private enqueue(fn: () => void | Promise<void>): void {
    this.tail = this.tail
      .then(() => (this.closed ? undefined : fn()))
      .catch((e: unknown) => console.error(`room ${this.code}:`, e));
  }

  private seatOf(conn: Conn): SeatInfo | undefined {
    return this.seats.find((s) => s.conn === conn);
  }

  private humansConnected(): boolean {
    return this.seats.some((s) => s.conn !== null);
  }

  /** The hand starts by itself only with 4 seats and all 4 players connected; a seat on hold waits for its player or a newcomer. */
  private startIfFull(): void {
    if (this.seats.length === 4 && this.seats.every((x) => x.conn)) this.start();
    else this.sendLobby();
  }

  private start(): void {
    for (const info of this.seats) this.clearLeave(info);
    const seed = this.game;
    this.state = typeof seed === 'string' ? startGame(setup(createRng(seed), createRng(`banker-${seed}`).nextInt(4) as Seat)) : seed;
    this.seq = 1;
    this.newDecisionPoint(); // clocks first, so the states below carry the time left
    this.broadcast(null);
  }

  /** Applies one action. Returns the engine's reason if it's illegal. */
  private commit(action: Action): string | null {
    const old = this.state!;
    const r = applyAction(old, action);
    if (!r.ok) return r.reason;
    const ph = old.phase;
    // The best answer so far in this window, counting this one: that's the event when it closes.
    let claim: Action | null = null;
    if (ph.kind === 'claim' || ph.kind === 'opening') {
      claim = ph.best;
      if (action.type !== 'pass' && (!claim || responseScore(old, action) > responseScore(old, claim))) claim = action;
    }
    this.state = r.state;
    this.clearDecision(action.seat);
    if (sameWindow(ph, r.state.phase)) {
      this.sendState(action.seat, null); // only the one who answered sees a change
      return null;
    }
    this.seq++;
    // Clocks first, so the states below carry the time left. At the end, nobody has anything left to decide.
    if (r.state.phase.kind === 'over') this.deadlines.clear();
    else this.newDecisionPoint();
    this.broadcast(ph.kind === 'claim' || ph.kind === 'opening' ? (claim ?? { type: 'noClaim' }) : action);
    if (r.state.phase.kind === 'over') this.onOver();
    return null;
  }

  private newDecisionPoint(): void {
    for (const t of this.decisionTimers.values()) clearTimeout(t);
    this.decisionTimers.clear();
    this.deadlines.clear();
    const deciding = new Set(legalActions(this.state!).map((a) => a.seat));
    for (const s of deciding) this.schedule(s);
  }

  /** Starts seat `s`'s clock: a human gets the full timer, a bot (or a dropped human) the bot delay. */
  private schedule(s: Seat): void {
    this.clearDecision(s);
    const human = this.seats[s]!.conn !== null;
    const ms = human
      ? this.state!.phase.kind === 'turn' ? this.timings.turnMs : this.timings.windowMs
      : this.humansConnected() ? this.timings.botMs : 0; // nobody watching: finish at once
    const seq = this.seq;
    this.deadlines.set(s, Date.now() + ms);
    if (ms === 0) return this.enqueue(() => this.botMove(s, seq));
    this.decisionTimers.set(s, setTimeout(() => this.enqueue(() => this.botMove(s, seq)), ms));
  }

  /** On a bot's turn or a human's timeout, the bot picks from that seat's own view. */
  private botMove(s: Seat, seq: number): void {
    if (seq !== this.seq || !this.state) return;
    const v = viewFor(this.state, s);
    if (v.legal.length === 0) return;
    const reason = this.commit(chooseAction(v));
    if (reason) throw new Error(`bot made an illegal move: ${reason}`); // can't happen: it picks from v.legal
  }

  private onOver(): void {
    for (const t of this.decisionTimers.values()) clearTimeout(t);
    this.decisionTimers.clear();
    this.overTimer = setTimeout(() => this.enqueue(() => this.close()), this.timings.overGraceMs);
    this.closeIfEmpty();
  }

  private leave(info: SeatInfo): void {
    this.leaveTimers.delete(info);
    if (this.state || info.conn) return; // the hand started, or they came back
    this.seats.splice(this.seats.indexOf(info), 1);
    if (this.seats.length === 0) this.close();
    else this.sendLobby();
  }

  /** Before the start the leave timers do this; mid-hand the bots finish first. */
  private closeIfEmpty(): void {
    if (this.state?.phase.kind === 'over' && !this.humansConnected()) this.close();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.decisionTimers.values()) clearTimeout(t);
    for (const t of this.leaveTimers.values()) clearTimeout(t);
    if (this.overTimer) clearTimeout(this.overTimer);
    this.hooks.onClose(this);
  }

  private clearDecision(s: Seat): void {
    const t = this.decisionTimers.get(s);
    if (t) clearTimeout(t);
    this.decisionTimers.delete(s);
    this.deadlines.delete(s);
  }

  private clearLeave(info: SeatInfo): void {
    const t = this.leaveTimers.get(info);
    if (t) clearTimeout(t);
    this.leaveTimers.delete(info);
  }

  // ---- Sending ----------------------------------------------------------------------

  private sendState(s: Seat, event: GameEvent | null): void {
    const d = this.deadlines.get(s);
    const timeLeftMs = d === undefined ? null : Math.max(0, d - Date.now());
    this.seats[s]!.conn?.send({ type: 'state', seq: this.seq, view: viewFor(this.state!, s), event, seats: this.publicSeats(), timeLeftMs });
  }

  private broadcast(ev: GameEvent | null): void {
    for (const s of SEATS) this.sendState(s, eventFor(ev, s));
  }

  private publicSeats(): LobbySeat[] {
    return this.seats.map((s) => ({ name: s.name, connected: s.conn !== null, bot: s.token === null }));
  }

  private sendLobby(): void {
    const seats = this.publicSeats();
    this.seats.forEach((s, you) => s.conn?.send({ type: 'lobby', code: this.code, seats, you }));
  }
}
