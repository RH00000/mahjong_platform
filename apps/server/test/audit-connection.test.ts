/**
 * Audit: drops, resumes and restarts. Tests named "BUG" assert the correct behavior, so they fail until the bug is fixed.
 * The hard-kill test runs the real server as a child process, with real Postgres + Redis.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { chooseAction, createRng, dealHand, finishHand, legalActions, startMatch, viewFor, type Action, type Match, type Seat } from '@mahjong/engine';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialState, reduce } from '../../web/src/game/state.js';
import type { ClientAction, ServerMsg } from '../src/protocol.js';
import { replayMatch, step } from '../src/replay.js';
import { DEFAULT_TIMINGS as T, type Conn, type Room, type Timings } from '../src/room.js';
import { RoomManager } from '../src/rooms.js';
import { DEFAULT_LIMITS, startServer, type RunningServer, type ServerOptions } from '../src/server.js';
import { openStore, type LiveGame, type Store } from '../src/store.js';
import { Client, isMatchOver, type StateMsg } from './net.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong_test';
const REDIS = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';

class FakeConn implements Conn {
  msgs: ServerMsg[] = [];
  closed = false;
  send(m: ServerMsg) { this.msgs.push(m); }
  close() { this.closed = true; }
  last(): StateMsg | undefined { return this.msgs.filter((m): m is StateMsg => m.type === 'state').at(-1); }
  token(): string {
    const j = this.msgs.find((m) => m.type === 'joined');
    if (j?.type !== 'joined') throw new Error('never joined');
    return j.token;
  }
}
const noSeat = ({ seat: _, ...a }: Action) => a as ClientAction;

/** Keeps live games in memory, as JSON like Redis. */
const memoryStore = (live: LiveGame[] = []): Store & { games: Map<string, LiveGame>; finished: string[] } => {
  const games = new Map(live.map((g) => [g.code, structuredClone(g)]));
  const finished: string[] = [];
  return {
    games, finished,
    start: async (g) => void games.set(g.code, { ...structuredClone(g), actions: [] }),
    append: async (code, a) => void games.get(code)!.actions.push(a),
    finish: async (m) => { finished.push(m.id); games.delete(m.code); },
    live: async () => structuredClone([...games.values()]),
    get: async () => null,
    ping: () => ({ redis: Promise.resolve(), postgres: Promise.resolve() }),
    visit: async () => {},
    close: async () => {},
  };
};
/** The bots' moves for a seed: the first `n`, or the whole match. */
const playedMatch = (seed: string, n = Infinity): Action[] => {
  let m: Match = startMatch(seed);
  const log: Action[] = [];
  while (!m.over && log.length < n) {
    let st = dealHand(m);
    while (st.phase.kind !== 'over' && log.length < n) {
      const a = chooseAction(viewFor(st, legalActions(st)[0]!.seat));
      const r = step(st, a);
      if (!r.ok) throw new Error(r.reason);
      st = r.state;
      log.push(a);
    }
    if (st.phase.kind === 'over') m = finishHand(m, st).match;
  }
  return log;
};
const saved = (code: string, actions: Action[], seed: string, humans = 1): LiveGame => ({
  code, id: `id-${code}`, seed, actions,
  seats: [0, 1, 2, 3].map((i) => (i < humans ? { name: `p${i}`, token: `${code}-${i}` } : { name: 'bot', token: null })),
});

const silent = pino({ level: 'silent' });
let servers: RunningServer[] = [];
let clients: Client[] = [];
const boot = async (o: Partial<Omit<ServerOptions, 'timings'>> & { timings?: Partial<Timings> } = {}) => {
  let t = 0;
  const s = await startServer({ port: 0, log: silent, now: () => (t += 1000), ...o, timings: { ...T, botMs: 0, ...o.timings } });
  servers.push(s);
  return s;
};
const connect = async (port: number, opts?: ConstructorParameters<typeof Client>[1]) => {
  const c = new Client(port, opts);
  clients.push(c);
  await c.open();
  return c;
};
const until = async (ok: () => boolean, what: string) => {
  const end = performance.now() + 3000;
  while (!ok()) {
    if (performance.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setImmediate(r));
  }
};
const spin = async () => { for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r)); };

afterEach(async () => {
  vi.useRealTimers();
  for (const c of clients) c.ws.terminate();
  clients = [];
  for (const s of servers) await s.close();
  servers = [];
});

// ---- Rooms with fake timers ------------------------------------------------------

const settle = async (room: Room, ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  await room.idle();
};
const fullRoom = async (seed: string) => {
  const rooms = new RoomManager(T, () => seed, null, silent);
  const room = rooms.create('ip');
  const conns = [0, 1, 2, 3].map(() => new FakeConn());
  conns.forEach((c, i) => room.join(`p${i}`, c));
  await settle(room);
  return { rooms, room, conns };
};

describe('a quick reconnect', () => {
  it('back 300 ms after a drop with friends still connected, my decision is mine again, not the bot\'s', async () => {
    vi.useFakeTimers();
    const wrong: string[] = [];
    const seen = { turn: 0, claim: 0, opening: 0 };
    for (let i = 0; i < 40; i++) {
      const { room, conns } = await fullRoom(`quick-${i}`);
      const deciding = () => conns.findIndex((c) => c.last()!.view.legal.length > 0);
      for (let n = 0; n < i; n++) {
        const c = conns[deciding()];
        if (!c || c.last()!.match.ready) break;
        room.act(c, c.last()!.seq, noSeat(chooseAction(c.last()!.view)));
        await settle(room);
      }
      const k = deciding();
      const s = conns[k]?.last();
      if (!s || s.match.ready) continue;
      const kind = s.view.phase.kind as keyof typeof seen;
      seen[kind]++;
      room.disconnect(conns[k]!);
      await settle(room, 300);
      const back = new FakeConn();
      room.resume(conns[k]!.token(), back);
      await settle(room);
      const left = back.last()!.timeLeftMs;
      await settle(room, T.botMs);
      if (left! <= T.botMs || back.last()!.seq !== s.seq || !back.last()!.view.legal.length)
        wrong.push(`quick-${i} (${kind}): told ${left} ms left, seq ${s.seq} -> ${back.last()!.seq}`);
      await room.stop();
    }
    expect(seen.turn).toBeGreaterThan(5);
    expect(wrong, `${JSON.stringify(seen)}`).toEqual([]);
  });
});

describe('what the others see', () => {
  it('a drop, and a return, reach the others within one turn clock', async () => {
    vi.useFakeTimers();
    for (const seed of ['away-1', 'away-2', 'away-3']) {
      const { room, conns } = await fullRoom(seed);
      const y = conns.findIndex((c) => !c.last()!.view.legal.length);
      const other = conns.find((_, i) => i !== y)!;
      room.disconnect(conns[y]!);
      await settle(room, T.turnMs);
      expect(other.last()!.seats[y]!.connected, seed).toBe(false);
      room.resume(conns[y]!.token(), new FakeConn());
      await settle(room, T.turnMs);
      expect(other.last()!.seats[y]!.connected, seed).toBe(true);
      await room.stop();
    }
  });
});

describe('random drops, resumes, tab switches and moves', () => {
  it('never stick the table or hand a seat to the wrong connection, and an abandoned room frees everything', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 40; i++) {
      const seed = `churn-${i}`;
      const rng = createRng(seed);
      const errors: unknown[] = [];
      const log = pino({ level: 'error' }, { write: (l: string) => void errors.push(l) });
      const rooms = new RoomManager(T, () => seed, null, log);
      const room = rooms.create('ip');
      const humans = 1 + rng.nextInt(4);
      const live: (FakeConn | null)[] = Array.from({ length: humans }, () => new FakeConn());
      live.forEach((c, k) => room.join(`p${k}`, c!));
      await settle(room);
      const tokens = live.map((c) => c!.token());
      if (humans < 4) room.fillBots(live[0]!);
      await settle(room);
      const all = [...live] as FakeConn[];
      for (let n = 0; n < 150 && rooms.size; n++) {
        const k = rng.nextInt(humans);
        const c = live[k]!;
        const op = rng.nextInt(6);
        if (op === 0 && c) { room.disconnect(c); live[k] = null; }
        else if (op <= 2) { // back, or a second tab taking over
          const x = new FakeConn();
          room.resume(tokens[k]!, x);
          if (c && rng.nextInt(2)) room.disconnect(c); // the old tab's close can land any time
          live[k] = x;
          all.push(x);
        } else if (c?.last()) {
          const s = c.last()!;
          if (s.view.legal.length) room.act(c, s.seq, noSeat(chooseAction(s.view)));
          else if (s.match.ready) room.readyUp(c);
        }
        await settle(room, [0, 0, 100, T.botMs, T.windowMs][rng.nextInt(5)]);
        live.forEach((x, j) => { if (x?.last()) expect(x.last()!.view.seat, seed).toBe(j); });
        for (const x of all) if (!live.includes(x) && x.closed) expect(x.msgs.at(-1), seed).toEqual({ type: 'replaced' });
      }
      if (rooms.size) {
        // Not stuck: with someone there and nobody touching anything, the clocks alone move it on.
        const w = new FakeConn();
        room.resume(tokens[0]!, w);
        await settle(room);
        if (!w.last()!.match.over) {
          const seq = w.last()!.seq;
          await settle(room, T.turnMs + 1);
          expect(w.last()!.seq, `${seed}: stuck`).toBeGreaterThan(seq);
        }
        for (const x of [...live, w]) if (x) room.disconnect(x);
        await settle(room, T.overGraceMs);
        for (let n = 0; n < 5000 && rooms.size; n++) await settle(room, 1);
      }
      expect([rooms.size, rooms.openBy('ip'), tokens.filter((t) => rooms.forToken(t)).length], seed).toEqual([0, 0, 0]);
      expect(errors, seed).toEqual([]);
      expect(vi.getTimerCount(), `${seed}: timers left behind`).toBe(0);
    }
  }, 120_000);
});

describe('a room that has closed', () => {
  it('a resume that arrives while a restarted server is still saving the finished match gets an answer', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const mem = memoryStore([saved('ENDED', playedMatch('crash-1'), 'crash-1')]);
    const s = await boot({ store: { ...mem, finish: async (m) => (await gate, mem.finish(m)) } });
    const c = await connect(s.port);
    c.send({ type: 'resume', token: 'ENDED-0' });
    await spin();
    release();
    await until(() => s.rooms.size === 0, 'the room closing');
    c.send('junk');
    const seen = await Promise.race([c.waitFor((m) => m.type === 'error' && m.reason === 'not JSON').then(() => 'open'), c.closed]);
    expect(seen !== 'open' || c.msgs.length > 1, 'the page waits on its resume forever').toBe(true);
  });
});

// ---- Restarts --------------------------------------------------------------------

describe('restart', () => {
  it.each([
    ['no longer legal under new rules', (g: LiveGame) => g.actions.splice(3, 1)],
    ['has a doubled entry', (g: LiveGame) => g.actions.splice(3, 0, g.actions[3]!)],
  ])('one stored match whose log %s does not stop the server or the other matches', async (_, spoil) => {
    const good = saved('GOODX', playedMatch('good', 12), 'good');
    const bad = saved('BADXX', playedMatch('bad', 12), 'bad');
    spoil(bad);
    expect(() => replayMatch(bad.seed, bad.actions), 'the log really is unplayable').toThrow();
    const s = await boot({ store: memoryStore([bad, good]) });
    const c = await connect(s.port);
    c.send({ type: 'resume', token: 'GOODX-0' });
    expect(await c.waitFor((m) => m.type === 'state' || m.type === 'error')).toMatchObject({ type: 'state' });
  });

  it('twice in a row, then a rematch, a restart in it and another rematch: same seats, every match its own seed', async () => {
    const seeds: string[] = [];
    const base = memoryStore();
    const store: Store = { ...base, start: async (g) => { seeds.push(g.seed); await base.start(g); } };
    let s = await boot({ store, newSeed: () => 'm1' });
    const restart = async () => {
      await s.close();
      servers = servers.filter((x) => x !== s);
      s = await boot({ store });
    };
    let c = await connect(s.port);
    c.send({ type: 'create', name: 'me' });
    const j = await c.waitFor((m) => m.type === 'joined');
    if (j.type !== 'joined') throw new Error('unreachable');
    c.send({ type: 'fillBots' });
    await c.waitFor((m) => m.type === 'state');
    for (let round = 0; round < 3; round++) {
      await s.rooms.get(j.code)!.idle();
      const seen = c.states().at(-1)!;
      await restart();
      await restart(); // nobody came back in between
      c = await connect(s.port);
      c.send({ type: 'resume', token: j.token });
      const back = (await c.waitFor((m) => m.type === 'state')) as StateMsg;
      expect([back.seq, back.view], `round ${round}`).toEqual([seen.seq, seen.view]);
      c.auto = true;
      if (back.view.legal.length) c.act(back);
      await c.waitFor(isMatchOver);
      await s.rooms.get(j.code)!.idle();
      c.auto = false;
      c.send({ type: 'ready' });
      await c.waitFor((m) => m.type === 'state' && !m.match.over && c.msgs.indexOf(m) > c.msgs.findIndex(isMatchOver));
    }
    expect(new Set(seeds).size, seeds.join()).toBe(4);
    expect(new Set(base.finished).size).toBe(3);
  }, 60_000);
});

describe('half-open sockets', () => {
  it('back on a new socket before the heartbeat notices the dead one: the cut of the old one takes nothing', async () => {
    const s = await boot({ newSeed: () => 'half', heartbeatMs: 30 });
    const old = await connect(s.port, { autoPong: false });
    old.send({ type: 'create', name: 'me' });
    const j = await old.waitFor((m) => m.type === 'joined');
    if (j.type !== 'joined') throw new Error('unreachable');
    old.send({ type: 'fillBots' });
    await old.waitFor((m) => m.type === 'state');
    old.ws.pause(); // a dead line: it neither reads the close nor answers it
    const c = await connect(s.port);
    c.send({ type: 'resume', token: j.token });
    const first = (await c.waitFor((m) => m.type === 'state')) as StateMsg;
    old.ws.resume();
    await old.closed;
    await s.rooms.get(j.code)!.idle();
    c.auto = true;
    if (first.view.legal.length) c.act(first);
    expect(((await c.waitFor((m) => m.type === 'state' && m.seq > first.seq + 5)) as StateMsg).seats[0]!.connected).toBe(true);
  });
});

describe('the real server process, killed hard', () => {
  let child: ChildProcess | null = null;
  let port = 0;
  const start = async () => {
    child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      env: { ...process.env, VITEST: '', NODE_ENV: 'production', SENTRY_DSN: '', PORT: '0', BOT_MS: '0', DATABASE_URL: DB, REDIS_URL: REDIS },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise<void>((ok, no) => {
      let out = '';
      child!.stdout!.on('data', (d: Buffer) => {
        const m = /mahjong server on ws:\/\/localhost:(\d+)/.exec((out += d));
        if (m) ok(void (port = Number(m[1])));
      });
      child!.once('exit', (code) => no(new Error(`the server exited at start: ${code}`)));
    });
  };
  const kill = async () => {
    const gone = new Promise((r) => child!.once('exit', r));
    child!.kill('SIGKILL');
    await gone;
    child = null;
  };
  afterEach(async () => { if (child) await kill(); });

  it('at 12 points of one table: no move anyone saw is ever lost or changed, and both players get their seats back', async () => {
    const r = new Redis(REDIS);
    await r.flushdb();
    const store = await openStore({ databaseUrl: DB, redisUrl: REDIS }, silent);
    const kinds: string[] = [];
    let ended = false; // a short match can end before the 12th kill
    try {
      await start();
      let cs = [await connect(port), await connect(port)];
      cs[0]!.send({ type: 'create', name: 'Ann' });
      const a = await cs[0]!.waitFor((m) => m.type === 'joined');
      if (a.type !== 'joined') throw new Error('unreachable');
      cs[1]!.send({ type: 'join', code: a.code, name: 'Ben' });
      const b = await cs[1]!.waitFor((m) => m.type === 'joined');
      const tokens = [a.token, b.type === 'joined' ? b.token : ''];
      cs[0]!.send({ type: 'fillBots' });
      await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state')));
      for (let round = 0; round < 12; round++) {
        // A new socket has a fresh burst of 20 messages, so stop within it. Round n stops after a different number of states.
        for (const c of cs) {
          c.auto = true;
          const s = c.states().at(-1)!;
          if (s.view.legal.length) c.act(s);
          else if (s.match.ready) c.send({ type: 'ready' });
        }
        const n = 3 + ((round * 7) % 17);
        await cs[round % 2]!.waitFor((m) => cs[round % 2]!.states().length >= n || isMatchOver(m));
        await kill();
        await Promise.all(cs.map((c) => c.closed));
        const live = (await store.live()).find((g) => g.code === a.code);
        if (!live) { ended = true; break; }
        const why = `round ${round}, seed ${live.seed}, ${live.actions.length} actions`;
        const { hands, seq, match } = replayMatch(live.seed, live.actions);
        const frames = new Map(hands.flatMap((h) => h.frames).map((f) => [f.seq, f.state]));
        // The one thing not logged: a deal nobody has moved in yet. The next server deals the same tiles again.
        if (hands.at(-1)!.outcome && !match.over) frames.set(seq + 1, dealHand(match));
        for (const [k, c] of cs.entries()) for (const s of c.states()) {
          expect(frames.has(s.seq), `${why}: Redis forgot seq ${s.seq}`).toBe(true);
          const v = viewFor(frames.get(s.seq)!, k as Seat);
          expect([s.view.hand, s.view.players], `${why}, seq ${s.seq}`).toEqual([v.hand, v.players]);
        }
        kinds.push(hands.at(-1)!.state.phase.kind);
        await start();
        cs = [await connect(port), await connect(port)];
        const states = await Promise.all(cs.map((c, k) => {
          c.send({ type: 'resume', token: tokens[k]! });
          return c.waitFor((m) => m.type === 'state' || m.type === 'error');
        }));
        if (match.over) { // killed between the end and the save: the new server saves it, and with nobody there yet the room is done
          states.forEach((m) => expect(m, why).toEqual(m.type === 'error' ? { type: 'error', reason: 'unknown token' } : m));
          ended = true;
          break;
        }
        states.forEach((m, k) => expect(m, why).toMatchObject({ type: 'state', view: { seat: k } }));
        expect((states[0] as StateMsg).seq, why).toBeGreaterThanOrEqual(seq);
      }
      expect(ended || kinds.length === 12, 'all 12 kills, or a finished match').toBe(true);
    } finally {
      await store.close();
      r.disconnect();
    }
  }, 180_000);
});
