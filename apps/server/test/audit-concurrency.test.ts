/**
 * Audit, concurrency: messages, timers and drops racing each other and a slow store.
 * Tests under "BUG" assert the correct behavior and are red on the audited code.
 */
import { chooseAction, dealHand, legalActions, startMatch, viewFor, type Action, type GameState, type Seat } from '@mahjong/engine';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientAction, ServerMsg } from '../src/protocol.js';
import { replayMatch, step } from '../src/replay.js';
import { DEFAULT_TIMINGS, Room, type Conn } from '../src/room.js';
import { startServer, type RunningServer } from '../src/server.js';
import type { LiveGame, Store } from '../src/store.js';
import { build, J258, J369 } from '../../../packages/engine/test/game-helpers.js';
import { Client, type StateMsg } from './net.js';

const T = DEFAULT_TIMINGS;
const SEATS: Seat[] = [0, 1, 2, 3];
const noSeat = ({ seat: _, ...a }: Action) => a as ClientAction;

class FakeConn implements Conn {
  msgs: ServerMsg[] = [];
  closed = false;
  send(m: ServerMsg) { this.msgs.push(m); }
  close() { this.closed = true; }
  states() { return this.msgs.filter((m): m is StateMsg => m.type === 'state'); }
  last() { return this.states().at(-1); }
  errors() { return this.msgs.flatMap((m) => (m.type === 'error' ? [m.reason] : [])); }
  token() {
    const j = this.msgs.find((m) => m.type === 'joined');
    if (j?.type !== 'joined') throw new Error('never joined');
    return j.token;
  }
}

type Op = 'start' | 'append' | 'finish';
/** Redis in memory (same JSON log). `hold(op)` true: that write waits until `release()`. */
const gated = () => {
  const s = {
    hold: (_: Op): boolean => false,
    fail: (_: Op): boolean => false,
    waiting: [] as (() => void)[],
    game: null as (Omit<LiveGame, 'actions'> & { log: string[] }) | null,
    finished: [] as Action[][][],
    actions: () => s.game!.log.map((a) => JSON.parse(a) as Action),
    release: () => { for (const go of s.waiting.splice(0)) go(); },
    store: null as unknown as Store,
  };
  const wait = async (op: Op) => {
    if (s.hold(op)) await new Promise<void>((go) => s.waiting.push(go));
    if (s.fail(op)) throw new Error(`${op}: store is down`);
  };
  s.store = {
    start: async (g) => { await wait('start'); s.game = { ...g, log: [] }; },
    append: async (_c, a) => { await wait('append'); s.game!.log.push(JSON.stringify(a)); },
    finish: async (m) => { await wait('finish'); s.finished.push(m.hands); },
    live: async () => [], get: async () => null, visit: async () => {}, close: async () => {},
    ping: () => ({ redis: Promise.resolve(), postgres: Promise.resolve() }),
  };
  return s;
};

let closed: Room[] = [];
let failures: string[] = [];
const log = pino({ level: 'error' }, { write: (l: string) => failures.push(l) });
const makeRoom = (seed: string | GameState, store: Store | null = null) =>
  new Room('TEST1', T, { onJoin: () => {}, onClose: (r) => closed.push(r), onMove: () => {}, log }, seed, store);
/** Lets everything already due run, without waiting for the queue to empty (it can't while a write is held). */
const flush = () => vi.advanceTimersByTimeAsync(0);
const settle = async (room: Room, ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  await room.idle();
};
const fullRoom = async (seed: string | GameState, store: Store | null = null) => {
  const room = makeRoom(seed, store);
  const conns = SEATS.map(() => new FakeConn());
  conns.forEach((c, i) => room.join(`p${i}`, c));
  await settle(room);
  return { room, conns };
};
/** Everyone plays the bot's moves and readies up until the match is over. */
const playMatch = async (room: Room, conns: FakeConn[]) => {
  for (let n = 0; n < 20_000; n++) {
    const c = conns.find((x) => x.last()!.view.legal.length);
    if (c) room.act(c, c.last()!.seq, noSeat(chooseAction(c.last()!.view)));
    else if (conns[0]!.last()!.match.over) return;
    else for (const x of conns) room.readyUp(x);
    await flush(); // not idle(): a held write would block it
  }
  throw new Error('no end');
};
/** mulberry32: this file's own seeded randomness. */
const rng = (a: number) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

const fake = () => {
  beforeEach(() => { vi.useFakeTimers(); closed = []; failures = []; });
  afterEach(() => vi.useRealTimers());
};

describe('the 60 s close', () => {
  fake();

  it('a rematch everyone voted for at once survives a save of the finished match that took over 60 s', async () => {
    const g = gated();
    const { room, conns } = await fullRoom('m1', g.store);
    g.hold = (op) => op === 'finish';
    await playMatch(room, conns);
    expect(g.waiting.length).toBe(1);
    for (const c of conns) room.readyUp(c);
    await vi.advanceTimersByTimeAsync(T.overGraceMs);
    g.release();
    await settle(room);
    expect(conns[0]!.last()!.match, 'the rematch was dealt').toMatchObject({ over: false, hand: 0 });
    expect(closed.length, 'rooms closed under the new match').toBe(0);
    const seq = conns[0]!.last()!.seq;
    await settle(room, T.turnMs);
    expect(conns[0]!.last()!.seq).toBeGreaterThan(seq);
  });

  it('players still on the standings are told something when they click Rematch after the room closed', async () => {
    const { room, conns } = await fullRoom('m1');
    await playMatch(room, conns);
    await settle(room, T.overGraceMs);
    expect(closed).toEqual([room]);
    const n = conns[0]!.msgs.length;
    room.readyUp(conns[0]!);
    await settle(room, T.overGraceMs);
    expect(conns[0]!.msgs.length > n || conns[0]!.closed, 'no message, and the socket stays open').toBe(true);
  });

  it('a refresh while the finished match is being saved gets an answer', async () => {
    const g = gated();
    const room = makeRoom('m1', g.store);
    const me = new FakeConn();
    room.join('me', me);
    room.fillBots(me);
    await settle(room);
    g.hold = (op) => op === 'finish';
    for (let n = 0; n < 20_000 && !g.waiting.length; n++) {
      const s = me.last()!;
      if (s.view.legal.length) room.act(me, s.seq, noSeat(chooseAction(s.view)));
      else if (s.match.ready) room.readyUp(me);
      await vi.advanceTimersByTimeAsync(s.view.legal.length || s.match.ready ? 0 : T.botMs);
    }
    expect(me.last()!.match.over).toBe(true);
    const tab = new FakeConn();
    room.disconnect(me);
    room.resume(me.token(), tab);
    await flush();
    g.release();
    await settle(room, 1000);
    expect(tab.msgs.length, 'neither joined nor an error').toBeGreaterThan(0);
  });
});

describe('the 60 s close', () => {
  fake();

  it('a rematch voted 1 ms before it is safe, however long the new match takes to save', async () => {
    const g = gated();
    const { room, conns } = await fullRoom('m1', g.store);
    await playMatch(room, conns);
    await settle(room, T.overGraceMs - 1);
    g.hold = (op) => op === 'start';
    for (const c of conns) {
      room.readyUp(c);
      await flush(); // each vote is its own socket event, so its job runs before any timer can fire
    }
    await vi.advanceTimersByTimeAsync(2 * T.overGraceMs);
    expect(g.waiting.length).toBe(1);
    g.release();
    await settle(room);
    expect(conns[0]!.last()!.match.over).toBe(false);
    expect(closed.length).toBe(0);
  });
});

describe('back before the bot has moved', () => {
  fake();

  it('a refresh on my own turn (100 ms) gives me my turn back: the bot does not play it', async () => {
    for (let i = 0; i < 5; i++) {
      const seed = `s${i}`;
      const { room, conns } = await fullRoom(seed);
      const c = conns.find((x) => x.last()!.view.legal.length)!;
      const s = c.last()!;
      room.disconnect(c);
      await settle(room, 100);
      const tab = new FakeConn();
      room.resume(c.token(), tab);
      await settle(room);
      expect(tab.last()!.seq).toBe(s.seq); // back in time: nothing has moved
      await settle(room, T.botMs);
      expect(tab.last()!.seq, `seed ${seed}: the bot played a connected player's turn`).toBe(s.seq);
    }
  });

  /** A table of 4 whose next decision is of this kind, and who has it. */
  const at = async (kind: 'turn' | 'claim', store: Store | null = null) => {
    for (let i = 0; i < 30; i++) {
      const { room, conns } = await fullRoom(`back-${i}`, store);
      for (let n = 0; n < 40; n++) {
        const deciding = conns.filter((c) => c.last()!.view.legal.length);
        const s = deciding[0]?.last();
        if (!s || s.match.ready) break;
        // Alone in the window: with two deciders, the other one's clock could close it.
        if (n > 2 && s.view.phase.kind === kind && deciding.length === 1) return { room, conns, c: deciding[0]!, seq: s.seq, full: kind === 'turn' ? 20_000 : 8_000, why: `seed back-${i}, move ${n}` };
        room.act(deciding[0]!, s.seq, noSeat(chooseAction(s.view)));
        await settle(room);
      }
      await room.stop();
    }
    throw new Error(`no ${kind} found`);
  };
  const resume = async (room: Room, c: FakeConn) => {
    const tab = new FakeConn();
    room.resume(c.token(), tab);
    await settle(room);
    return tab;
  };

  it.each(['turn', 'claim'] as const)('a %s: each refresh gives back the time left on my clock, however often, and it still runs out on time', async (kind) => {
    const { room, c, seq, full, why } = await at(kind);
    let left = full;
    let me = c;
    for (let n = 0; n < 5; n++) {
      await settle(room, 1000);
      room.disconnect(me);
      await settle(room, 300);
      me = await resume(room, me);
      left -= 1300;
      expect(me.last(), why).toMatchObject({ seq, timeLeftMs: left });
      expect(me.last()!.view.legal.length, why).toBeGreaterThan(0);
    }
    await settle(room, left - 1); // the server's clock is the one it told the page
    expect(me.last()!.seq, `${why}: played early`).toBe(seq);
    await settle(room, 1);
    expect(me.last()!.seq, `${why}: not played on time`).toBeGreaterThan(seq);
    await room.stop();
  });

  it.each(['turn', 'claim'] as const)('a %s: when the time runs out while I am away, the bot plays at that moment, not 0.7 s later', async (kind) => {
    const { room, conns, c, seq, full, why } = await at(kind);
    const other = conns.find((x) => x !== c)!;
    await settle(room, full - 200);
    room.disconnect(c);
    await settle(room, 199);
    expect(other.last()!.seq, why).toBe(seq);
    await settle(room, 1);
    expect(other.last()!.seq, why).toBeGreaterThan(seq);
    await room.stop();
  });

  it.each(['turn', 'claim'] as const)('a %s: drops timed to restart the bot do not hold the table past my own clock', async (kind) => {
    const { room, conns, c, seq, full, why } = await at(kind);
    const other = conns.find((x) => x !== c)!;
    let me = c;
    for (let ms = 0; ms < full; ms += 500) {
      room.disconnect(me); // each one used to give the bot a new 0.7 s
      const tab = new FakeConn();
      room.resume(me.token(), tab);
      me = tab;
      room.disconnect(me);
      await settle(room, 500);
    }
    expect(other.last()!.seq, why).toBeGreaterThan(seq);
    await room.stop();
  });

  it.each(['turn', 'claim'] as const)('a %s with two tabs: the new tab has the time left, and the old one closing late changes nothing', async (kind) => {
    const { room, c, seq, full, why } = await at(kind);
    await settle(room, 3000);
    const tab = await resume(room, c);
    expect(tab.last(), why).toMatchObject({ seq, timeLeftMs: full - 3000 });
    room.disconnect(c); // the old tab's close
    await settle(room, T.botMs);
    expect(tab.last()!.seq, `${why}: the bot played`).toBe(seq);
    await settle(room, full - 3000 - T.botMs - 1);
    expect(tab.last()!.seq, why).toBe(seq);
    await settle(room, 1);
    expect(tab.last()!.seq, why).toBeGreaterThan(seq);
    await room.stop();
  });

  it.each([['back', -600_000], ['forward', 600_000]])("the server's date is set %s 10 min during my turn: a refresh still gives back exactly the time left", async (_, step) => {
    const { room, c, seq, full, why } = await at('turn');
    await settle(room, 5000);
    vi.setSystemTime(Date.now() + step);
    room.disconnect(c);
    const me = await resume(room, c);
    expect(me.last(), why).toMatchObject({ seq, timeLeftMs: full - 5000 });
    await settle(room, full - 5001);
    expect(me.last()!.seq, `${why}: played early`).toBe(seq);
    await settle(room, 1);
    expect(me.last()!.seq, `${why}: stuck`).toBeGreaterThan(seq);
    await room.stop();
  });

  // I drop on my decision, then my friends drop too before the bot moves: the table freezes, and the first one back restarts it.
  describe.each(['turn', 'claim'] as const)('a %s, then my friends drop too before the bot has moved', (kind) => {
    const frozen = async () => {
      const t = await at(kind);
      await settle(t.room, 1000);
      t.room.disconnect(t.c);
      await settle(t.room, 300);
      for (const x of t.conns) if (x !== t.c) t.room.disconnect(x);
      await settle(t.room, 30_000); // long past the bot's 0.7 s and my own clock
      return { ...t, friend: t.conns.find((x) => x !== t.c)! };
    };

    it('I am back first: the same decision, a fresh clock, and it runs out on time', async () => {
      const { room, c, seq, full, why } = await frozen();
      const me = await resume(room, c);
      expect(me.last(), why).toMatchObject({ seq, timeLeftMs: full });
      expect(me.last()!.view.legal.length, why).toBeGreaterThan(0);
      await settle(room, full - 1);
      expect(me.last()!.seq, `${why}: played early`).toBe(seq);
      await settle(room, 1);
      expect(me.last()!.seq, `${why}: stuck`).toBeGreaterThan(seq);
      await room.stop();
    });

    it('a friend is back first: nothing moved meanwhile, and the bot plays for me 0.7 s later', async () => {
      const { room, friend, seq, why } = await frozen();
      const f = await resume(room, friend);
      expect(f.last()!.seq, why).toBe(seq);
      await settle(room, T.botMs - 1);
      expect(f.last()!.seq, `${why}: played early`).toBe(seq);
      await settle(room, 1);
      expect(f.last()!.seq, `${why}: stuck`).toBeGreaterThan(seq);
      await room.stop();
    });

    it('a friend is back first and I am back before the bot moves: the decision is mine, on the clock the friend restarted', async () => {
      const { room, c, friend, seq, full, why } = await frozen();
      await resume(room, friend);
      await settle(room, 400);
      const me = await resume(room, c);
      expect(me.last(), why).toMatchObject({ seq, timeLeftMs: full - 400 });
      await settle(room, full - 401);
      expect(me.last()!.seq, `${why}: played early`).toBe(seq);
      await settle(room, 1);
      expect(me.last()!.seq, `${why}: stuck`).toBeGreaterThan(seq);
      await room.stop();
    });
  });

  it("the bot's move queued behind my return is dropped: I was back first", async () => {
    const g = gated();
    const { room, conns, c, seq, why } = await at('turn', g.store);
    room.disconnect(c);
    await settle(room);
    // Busy: a job ahead holds the queue while I come back, then the bot's 0.7 s run out behind me.
    let free!: () => void;
    (room as unknown as { enqueue(f: () => Promise<void>): void }).enqueue(() => new Promise((r) => (free = r)));
    await flush();
    const tab = new FakeConn();
    room.resume(c.token(), tab);
    await vi.advanceTimersByTimeAsync(T.botMs);
    free();
    await settle(room);
    expect(tab.last(), why).toMatchObject({ seq, timeLeftMs: 20_000 - T.botMs });
    await settle(room, T.botMs);
    expect(conns.find((x) => x !== c)!.last()!.seq, `${why}: the bot played`).toBe(seq);
    await room.stop();
  });

  it('a decision that came up while I was away is mine too if I am back before the bot moves', async () => {
    const { room, conns } = await fullRoom('back-0');
    const s = conns.find((x) => x.last()!.view.legal.length)!.last()!;
    let n = 0;
    for (const me of conns) {
      if (me.last()!.view.legal.length) continue;
      room.disconnect(me);
      for (let k = 0; k < 8 && !n; k++) {
        const c = conns.find((x) => x !== me && x.last()!.view.legal.length);
        if (!c) { // it's my decision, and only I'm away
          await settle(room, 400);
          const tab = await resume(room, me);
          expect(tab.last()!.view.legal.length).toBeGreaterThan(0);
          expect(tab.last()!.timeLeftMs).toBe((tab.last()!.view.phase.kind === 'turn' ? T.turnMs : T.windowMs) - 400);
          n++;
          break;
        }
        room.act(c, c.last()!.seq, noSeat(chooseAction(c.last()!.view)));
        await settle(room);
      }
      break;
    }
    expect(n, `nothing came up from seq ${s.seq}`).toBe(1);
    await room.stop();
  });
});

describe('an error while a join or resume is still queued', () => {
  let server: RunningServer | null = null;
  let clients: Client[] = [];
  const boot = async (store?: Store) => {
    let t = 0;
    server = await startServer({ port: 0, timings: { ...T, lobbyHoldMs: 0 }, newSeed: () => 's1', now: () => (t += 1000), store, log });
    return server.port;
  };
  const connect = async (port: number) => {
    const c = new Client(port);
    clients.push(c);
    await c.open();
    return c;
  };
  const spin = async () => { for (let i = 0; i < 300; i++) await new Promise((r) => setImmediate(r)); };
  afterEach(async () => {
    for (const c of clients) c.ws.terminate();
    clients = [];
    await server?.close();
    server = null;
  });

  it('two resumes on one socket behind a slow save: the seat it gets back is usable', async () => {
    const g = gated();
    const port = await boot(g.store);
    const cs = [await connect(port)];
    cs[0]!.send({ type: 'create', name: 'p0' });
    const j = await cs[0]!.waitFor((m) => m.type === 'joined');
    if (j.type !== 'joined') throw new Error('unreachable');
    for (const i of [1, 2, 3]) {
      const c = await connect(port);
      c.send({ type: 'join', code: j.code, name: `p${i}` });
      await c.waitFor((m) => m.type === 'joined');
      cs.push(c);
    }
    await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state')));
    const mover = cs.find((c) => c.states().at(-1)!.view.legal.length)!;
    const other = cs.find((c) => c !== mover)!;
    const tok = other.msgs.find((m) => m.type === 'joined') as Extract<ServerMsg, { type: 'joined' }>;
    g.hold = (op) => op === 'append';
    mover.act(mover.states().at(-1)!);
    await spin();
    const tab = await connect(port);
    tab.send({ type: 'resume', token: tok.token });
    tab.send({ type: 'resume', token: tok.token });
    await tab.waitFor((m) => m.type === 'error'); // 'already in a room'
    g.hold = () => false;
    g.release();
    await tab.waitFor((m) => m.type === 'state');
    const n = tab.msgs.length;
    tab.send({ type: 'ready' }); // any in-room message: the room itself should answer
    await tab.waitFor((m) => tab.msgs.indexOf(m) >= n && m.type === 'error');
    expect(tab.msgs.slice(n)).toContainEqual({ type: 'error', reason: 'nothing to be ready for' });
  });

});

const perms = <X,>(xs: X[]): X[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => perms(xs.filter((_, k) => k !== i)).map((p) => [x, ...p])));
const RANK: Partial<Record<Action['type'], number>> = { hu: 3, peng: 2, mingGang: 2, chi: 1 };

describe('claims', () => {
  fake();

  it('whatever order the answers arrive in, 胡 > 碰/杠 > 吃 wins, ties go to the seat closest after the discarder', async () => {
    const seen = { pairs: 0, hu: 0, huTie: 0 };
    const states: { why: string; st: GameState }[] = [];
    for (let i = 0; i < 150; i++) {
      const seed = `c${i}`;
      let st = dealHand(startMatch(seed));
      while (st.phase.kind !== 'over') {
        if (st.phase.kind === 'claim' && st.phase.waiting.length > 1) states.push({ why: `seed ${seed}`, st });
        const r = step(st, chooseAction(viewFor(st, legalActions(st)[0]!.seat)));
        if (!r.ok) throw new Error(r.reason);
        st = r.state;
      }
    }
    // Two seats that can both 胡 one discard (rare in seeded play), from every discarder.
    for (const from of SEATS) {
      const hands = ['', '', '', ''] as [string, string, string, string];
      ['3p' + J369, '123456789m12p123s77s', J258, '123456789m45p123s44s'].forEach((h, k) => (hands[(from + k) % 4] = h));
      const st = build({ hands, turn: from, drew: true });
      const r = step(st, { seat: from, type: 'discard', tile: st.players[from]!.hand[0]! });
      if (!r.ok) throw new Error(r.reason);
      states.push({ why: `rigged ${from}`, st: r.state });
    }
    for (const { why, st } of states) {
      const ph = st.phase;
      if (ph.kind !== 'claim') throw new Error('unreachable');
      const dist = (s: Seat) => (s - ph.from + 4) % 4;
      const answers = ph.waiting.map((s) => legalActions(st).filter((a) => a.seat === s && a.type !== 'pass').sort((a, b) => RANK[b.type]! - RANK[a.type]!)[0]!);
      const best = answers.slice().sort((a, b) => RANK[b.type]! - RANK[a.type]! || dist(a.seat) - dist(b.seat))[0]!;
      seen.pairs++;
      const hus = answers.filter((a) => a.type === 'hu').length;
      if (hus) seen.hu++;
      if (hus > 1) seen.huTie++;
      const ends = new Set<string>();
      for (const order of perms(answers)) {
        const { room, conns } = await fullRoom(st);
        for (const a of order) for (const _ of [0, 1]) room.act(conns[a.seat]!, 1, noSeat(a)); // each one a double click
        await settle(room);
        const at = `${why}, order ${order.map((a) => `${a.seat}:${a.type}`)}`;
        for (const c of conns) expect(c.last(), at).toMatchObject({ seq: 2, event: best });
        ends.add(JSON.stringify(conns.map((c) => c.last()!.view)));
        await room.stop();
      }
      expect(ends.size, why).toBe(1);
    }
    expect(seen.pairs).toBeGreaterThan(20);
    expect(seen.hu).toBeGreaterThan(0);
    expect(seen.huTie).toBeGreaterThan(0);
  }, 120_000);

  it('an answer and the timer in the same instant: whichever is queued first counts, once', async () => {
    let n = 0;
    for (let i = 0; n < 20; i++) {
      const seed = `x${i}`;
      const g = gated();
      const { room, conns } = await fullRoom(seed, g.store);
      for (let k = 0; k < i % 40; k++) {
        const c = conns.find((x) => x.last()!.view.legal.length);
        if (!c) break;
        room.act(c, c.last()!.seq, noSeat(chooseAction(c.last()!.view)));
        await settle(room);
      }
      const c = conns.find((x) => x.last()!.view.legal.length);
      if (!c) continue;
      const s = c.last()!;
      const before = g.actions().length;
      const deciding = conns.filter((x) => x.last()!.view.legal.length).length;
      const mine = s.view.legal.at(-1)!;
      const full = s.view.phase.kind === 'turn' ? T.turnMs : T.windowMs;
      if (i % 2) room.act(c, s.seq, noSeat(mine));
      vi.advanceTimersByTime(full); // synchronous: queues every expired decision behind (or ahead of) the click
      if (!(i % 2)) room.act(c, s.seq, noSeat(mine));
      await settle(room);
      const added = g.actions().slice(before);
      const why = `seed ${seed}`;
      expect(added.filter((a) => a.seat === s.view.seat).length, why).toBeLessThanOrEqual(1);
      expect(added.length, why).toBeLessThanOrEqual(deciding);
      if (i % 2) expect(added[0], why).toEqual(mine);
      else expect(c.errors().length, why).toBe(1); // too late, and told so
      expect(c.last()!.seq, why).toBe(s.seq + 1);
      await room.stop();
      n++;
    }
  });
});

describe('random interleavings', () => {
  fake();

  it('the table always moves on, every seat sees the same position, and the saved log replays to it', async () => {
    const seen = { acts: 0, held: 0, drops: 0, resumes: 0, hands: 0, allGone: 0, over: 0, checks: 0 };
    for (let i = 0; i < Number(process.env.AUDIT_RUNS ?? 40); i++) {
      const seed = `mix${i}`;
      const r = rng(i);
      const pick = <X,>(xs: readonly X[]): X => xs[Math.floor(r() * xs.length)]!;
      const g = gated();
      g.hold = () => r() < 0.3;
      const room = makeRoom(seed, g.store);
      const conns = SEATS.map(() => new FakeConn());
      const strangers: FakeConn[] = [];
      const all: FakeConn[] = [...conns];
      const up = [true, true, true, true];
      const n = 1 + (i % 4); // humans
      const quiet = async () => {
        const hold = g.hold;
        g.hold = () => false;
        g.release();
        await room.idle();
        g.hold = hold;
      };
      const over = () => closed.includes(room) || conns.slice(0, n).some((c) => c.last()?.match.over);
      const check = () => {
        const live = replayMatch(seed, g.actions());
        const st = live.hands.at(-1)!;
        for (let s = 0; s < n; s++) {
          if (!up[s]) continue;
          const m = conns[s]!.last()!;
          // Between hands the live room is one deal behind or level, never ahead of the log.
          const dealt = m.seq === live.seq + 1 && st.outcome;
          const want = dealt ? dealHand(live.match) : st.state;
          expect(m.seq, `seed ${seed}, seat ${s}`).toBe(dealt ? live.seq + 1 : live.seq);
          expect(m.view, `seed ${seed}, seat ${s}, seq ${m.seq}`).toEqual(viewFor(want, s as Seat));
        }
        seen.checks++;
      };
      const resume = (s: number) => {
        const c = new FakeConn();
        room.resume(conns[s]!.token(), c);
        all.push(c);
        conns[s] = c;
        up[s] = true;
      };

      for (let s = 0; s < n; s++) {
        room.join(`p${s}`, conns[s]!);
        if (r() < 0.3) await flush();
      }
      if (n < 4) for (let k = 0; k < 2; k++) room.fillBots(conns[k % n]!);
      await quiet();

      for (let k = 0; k < 500 && !over(); k++) {
        const s = Math.floor(r() * n);
        const c = conns[s]!;
        const x = r();
        const m = c.last();
        if (x < 0.55) {
          // Whoever can decide, mostly; sometimes an old view, a double click, or both.
          const who = conns.slice(0, n).find((y, q) => up[q] && y.last()?.view.legal.length) ?? c;
          const st = r() < 0.1 ? pick(who.states().length ? who.states() : [m]) : who.last();
          const a = st?.view.legal.length ? (r() < 0.8 ? chooseAction(st.view) : pick(st.view.legal)) : { seat: 0 as Seat, type: 'pass' as const };
          for (let d = r() < 0.2 ? 2 : 1; d > 0; d--) room.act(who, st?.seq ?? 0, noSeat(a));
          seen.acts++;
        } else if (x < 0.65) for (const y of conns.slice(0, n)) { if (r() < 0.8) room.readyUp(y); }
        else if (x < 0.68) {
          const y = new FakeConn();
          strangers.push(y);
          room.join('late', y);
        } else if (x < 0.70) room.fillBots(c);
        else if (x < 0.75) {
          if (up[s] && c.msgs.some((y) => y.type === 'joined')) {
            room.disconnect(c);
            up[s] = false;
            seen.drops++;
            if (!up.slice(0, n).some(Boolean)) seen.allGone++;
          }
        } else if (x < 0.82) {
          if (c.msgs.some((y) => y.type === 'joined') && (!up[s] || r() < 0.2)) {
            resume(s);
            seen.resumes++;
          }
        } else if (x < 0.95) await vi.advanceTimersByTimeAsync(pick([1, 100, T.botMs, T.botMs, T.windowMs - 1, T.windowMs, T.turnMs]));
        else {
          if (g.waiting.length) seen.held++;
          g.release();
        }
        if (r() < 0.6) await flush();
        if (r() < 0.05) {
          await quiet();
          if (!over()) check();
        }
      }
      await quiet();
      if (!over()) {
        // Nobody clicks any more: the clocks alone must move every table on, whatever the storm left behind.
        g.hold = () => false;
        for (let s = 0; s < n; s++) if (!up[s] && s === 0) resume(s);
        await settle(room);
        if (!up.slice(0, n).some(Boolean)) resume(0);
        const watcher = up.findIndex((u, q) => u && q < n);
        for (let k = 0; k < 8 && !over(); k++) {
          const was = conns[watcher]!.last()!.seq;
          await settle(room, T.turnMs);
          expect(conns[watcher]!.last()!.seq, `seed ${seed}: stuck at ${was}`).toBeGreaterThan(was);
          if (!over()) check();
        }
      }
      if (over()) {
        seen.over++;
        expect(replayMatch(seed, g.actions()).match.over, `seed ${seed}: closed before the end`).toBe(true);
        expect(g.finished.map((h) => h.flat()), `seed ${seed}`).toEqual([g.actions()]);
      }
      seen.hands += replayMatch(seed, g.actions()).hands.length;
      for (const c of all) {
        const seqs = c.states().map((m) => m.seq);
        expect(seqs, `seed ${seed}: seq went back`).toEqual(seqs.slice().sort((a, b) => a - b));
      }
      for (const y of strangers) expect(y.msgs, `seed ${seed}`).toEqual([{ type: 'error', reason: 'the match has already started' }]);
      expect(failures, `seed ${seed}`).toEqual([]);
      await room.stop();
    }
    if (process.env.AUDIT_RUNS) console.log(seen);
    for (const [k, v] of Object.entries(seen)) expect(v, k).toBeGreaterThan(0);
  }, 600_000);
});
