/**
 * Phase 6 "done when": restarting the server mid-game resumes it, and any finished game replays
 * move by move. Real Postgres + Redis from `docker compose up -d` (a test database, Redis db 1).
 */
import { randomUUID } from 'node:crypto';
import { chooseAction, legalActions, viewFor, type Action } from '@mahjong/engine';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newGame, replay, step } from '../src/replay.js';
import { DEFAULT_TIMINGS, type Timings } from '../src/room.js';
import { startServer, type RunningServer } from '../src/server.js';
import { openStore, type FinishedGame, type GameSummary, type Store } from '../src/store.js';
import { Client, isOver, type StateMsg } from './net.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong_test';
const REDIS = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';

let store: Store;
let servers: RunningServer[] = [];
let clients: Client[] = [];

beforeEach(async () => {
  store = await openStore({ databaseUrl: DB, redisUrl: REDIS }); // fails with "Is Docker running?" if not
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  await db.query('TRUNCATE games');
  await db.end();
  const r = new Redis(REDIS);
  await r.flushdb();
  r.disconnect();
});

afterEach(async () => {
  for (const c of clients) c.ws.terminate();
  clients = [];
  for (const s of servers) await s.close();
  servers = [];
  await store.close();
});

/** Bots answer at once (unless `timings` says otherwise), so a test only ever waits on its own humans. */
const boot = async (newSeed: () => string, timings: Partial<Timings> = {}, st: Store = store) => {
  const s = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0, ...timings }, newSeed, store: st });
  servers.push(s);
  return s;
};
/** Humans in seats 0..n-1, bots after them, hand started. */
const humans = async (port: number, names: string[]) => {
  const cs: Client[] = [];
  let code = '';
  const tokens: string[] = [];
  for (const name of names) {
    const c = await connect(port);
    c.send(code ? { type: 'join', code, name } : { type: 'create', name });
    const j = await c.waitFor((m) => m.type === 'joined');
    if (j.type !== 'joined') throw new Error('unreachable');
    code = j.code;
    tokens.push(j.token);
    cs.push(c);
  }
  if (names.length < 4) cs[0]!.send({ type: 'fillBots' });
  await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state')));
  return { cs, code, tokens };
};
/**
 * Plays the humans' moves (the bot's pick) until `stop` accepts one of their decisions, and returns it.
 * Waits for the room to go quiet first, so the log and every client's view are current.
 */
const playUntil = async (s: RunningServer, code: string, cs: Client[], stop: (m: StateMsg, log: Action[]) => boolean) => {
  // The message each client last answered: only a later one is a new decision (one window can ask the same seat again).
  const acted = new Map<Client, StateMsg>();
  for (;;) {
    await s.rooms.get(code)!.idle();
    const live = (await store.live())[0];
    if (!live) throw new Error('the hand ended (and was saved) before the restart point');
    const r = replay(live.seed, live.actions);
    const seq = r.frames.length;
    if (r.state.phase.kind === 'over') throw new Error(`seed ${live.seed}: the hand ended before the restart point`);
    await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state' && m.seq === seq)));
    const deciding = cs
      .map((c) => ({ c, m: c.states().filter((m) => m.seq === seq).at(-1)! }))
      .filter(({ c, m }) => m.view.legal.length > 0 && c.msgs.indexOf(m) > c.msgs.indexOf(acted.get(c)!));
    const hit = deciding.find(({ m }) => stop(m, live.actions));
    if (hit) return { at: hit.m, log: live.actions };
    const next = deciding[0];
    if (!next) throw new Error(`seed ${live.seed}: nobody to move at seq ${seq}`);
    next.c.act(next.m);
    acted.set(next.c, next.m);
    // The answer is in once the server sends that player something newer (it always does).
    const i = next.c.msgs.indexOf(next.m);
    await next.c.waitFor((m) => m.type === 'state' && next.c.msgs.indexOf(m) > i);
  }
};
const connect = async (port: number) => {
  const c = new Client(port);
  clients.push(c);
  await c.open();
  return c;
};
/** Me + 3 bots. */
const solo = async (port: number) => {
  const c = await connect(port);
  c.send({ type: 'create', name: 'me' });
  const j = await c.waitFor((m) => m.type === 'joined');
  if (j.type !== 'joined') throw new Error('unreachable');
  c.send({ type: 'fillBots' });
  await c.waitFor((m) => m.type === 'state');
  return { c, code: j.code, token: j.token };
};
const get = async <T>(port: number, path: string, method = 'GET') => {
  const r = await fetch(`http://localhost:${port}${path}`, { method });
  return { status: r.status, body: (await r.json()) as T, cors: r.headers.get('access-control-allow-origin') };
};
/** My next state with something to decide, after message number `after`. */
const nextDecision = (c: Client, after: number) =>
  c.waitFor((m) => isOver(m) || (m.type === 'state' && m.view.legal.length > 0 && c.msgs.indexOf(m) > after)) as Promise<StateMsg>;
const spin = async () => {
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
};

describe('finished games', () => {
  it('every finished game is saved, and its log replays it move by move', async () => {
    let n = 0;
    const s = await boot(() => `store-${n++}`);
    for (let g = 0; g < 30; g++) {
      const seed = `store-${g}`;
      const { c, code } = await solo(s.port);
      c.auto = true;
      const first = c.states().at(-1)!;
      if (first.view.legal.length) c.act(first);
      await c.waitFor(isOver);
      await s.rooms.get(code)!.idle(); // the Postgres write runs after the last state is sent
      c.ws.terminate();

      const list = await get<GameSummary[]>(s.port, '/games');
      const summary = list.body.find((x) => x.code === code);
      expect(summary, `seed ${seed}`).toBeDefined();
      const { status, body } = await get<FinishedGame>(s.port, `/games/${summary!.id}`);
      expect(status).toBe(200);
      expect(body.seed).toBe(seed);
      expect(body.players).toEqual([{ name: 'me', bot: false }, ...Array(3).fill({ name: 'bot', bot: true })]);

      // The replay shows, at every decision point, exactly what the live game showed.
      const { frames, state } = replay(body.seed, body.actions);
      const firstOfEach = new Map<number, StateMsg>();
      for (const m of c.states()) if (!firstOfEach.has(m.seq)) firstOfEach.set(m.seq, m);
      expect([...firstOfEach.keys()], `seed ${seed}`).toEqual(frames.map((f) => f.seq));
      for (const f of frames) expect(viewFor(f.state, 0), `seed ${seed}, seq ${f.seq}`).toEqual(firstOfEach.get(f.seq)!.view);
      expect(state.phase.kind === 'over' && state.phase.result, `seed ${seed}`).toEqual(body.result);
    }
    expect(await store.live()).toEqual([]); // finished games leave nothing in Redis
  });

  it('a game that ended just before the server died is saved when it comes back', async () => {
    // Rigged: Redis holds a finished game that never reached Postgres (death between the two writes).
    const seed = 'crash-1';
    let st = newGame(seed);
    const actions: Action[] = [];
    while (st.phase.kind !== 'over') {
      const a = chooseAction(viewFor(st, legalActions(st)[0]!.seat));
      const r = step(st, a);
      if (!r.ok) throw new Error(r.reason);
      st = r.state;
      actions.push(a);
    }
    const id = randomUUID();
    await store.start({ code: 'CRASH', id, seed, seats: [{ name: 'a', token: 'tok' }, ...Array(3).fill({ name: 'bot', token: null })] });
    for (const a of actions) await store.append('CRASH', a);

    const s = await boot(() => 'unused');
    for (let i = 0; i < 50 && (await store.live()).length > 0; i++) await spin();
    const { status, body } = await get<FinishedGame>(s.port, `/games/${id}`);
    expect(status).toBe(200);
    expect(body).toEqual({
      id, code: 'CRASH', seed, actions,
      players: [{ name: 'a', bot: false }, ...Array(3).fill({ name: 'bot', bot: true })],
      result: st.phase.kind === 'over' && st.phase.result,
      finishedAt: expect.any(String),
    });
    expect(await store.live()).toEqual([]);
  });

  it('nobody comes back after a restart: when the grace runs out, the bots finish it and it is saved', async () => {
    const s1 = await boot(() => 'grace-1');
    const { cs, code } = await humans(s1.port, ['Ann']);
    await playUntil(s1, code, cs, (_, log) => log.length >= 4);
    await s1.close();
    servers = servers.filter((x) => x !== s1);

    // A zero grace: the pause ends on the next tick, with no one connected.
    const s2 = await boot(() => 'unused', { overGraceMs: 0 });
    for (let i = 0; i < 50 && (await store.live()).length > 0; i++) await spin();
    expect(await store.live()).toEqual([]);
    const list = await get<GameSummary[]>(s2.port, '/games');
    expect(list.body.map((g) => g.code)).toEqual([code]);
  });

  it('a move is saved before anyone is shown it', async () => {
    // The real store, but each append waits until the test opens the gate.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const held: Store = { ...store, append: async (code, a) => (await gate, store.append(code, a)) };
    const s = await boot(() => 'gate-1', {}, held);
    const { cs, code } = await humans(s.port, ['Ann']);
    const c = cs[0]!;
    const first = c.states().at(-1)!;
    if (first.view.legal.length) c.act(first); // whoever moves first, bot or me, gets stuck on the save
    await spin();
    expect(c.states().map((m) => m.seq)).toEqual([1]);

    open();
    await c.waitFor((m) => m.type === 'state' && m.seq === 2); // and once saved, the game goes on
    await s.rooms.get(code)!.idle();
    expect((await store.live())[0]!.actions.length).toBeGreaterThan(0);
  });

  it('answers only GET /games and GET /games/<a known id>', async () => {
    const s = await boot(() => 'unused');
    const list = await get<unknown>(s.port, '/games');
    expect([list.status, list.body, list.cors]).toEqual([200, [], '*']);
    expect((await get(s.port, '/games/not-an-id')).status).toBe(404);
    expect((await get(s.port, `/games/${randomUUID()}`)).body).toEqual({ error: 'no game with that id' });
    expect((await get(s.port, '/nope')).status).toBe(404);
    expect((await get(s.port, '/games', 'POST')).status).toBe(404);
  });
});

describe('restarting the server', () => {
  it('mid-game: the player gets the same seat, seq and view back, and nothing moved while the server was down', async () => {
    const seed = 'restart-1';
    const s1 = await boot(() => seed);
    const { c, code, token } = await solo(s1.port);
    // My first 3 decisions by hand (the bots answer at once), then stop at the 4th.
    let mine = await nextDecision(c, -1);
    for (let i = 0; i < 3; i++) {
      expect(isOver(mine), `seed ${seed}: the hand ended too early for this test`).toBe(false);
      c.act(mine);
      mine = await nextDecision(c, c.msgs.indexOf(mine));
    }
    expect(isOver(mine), `seed ${seed}`).toBe(false);
    await s1.rooms.get(code)!.idle();
    const saved = (await store.live())[0]!;

    await s1.close(); // the "crash": every socket drops, the game is only in Redis now
    servers = servers.filter((x) => x !== s1);

    const s2 = await boot(() => 'unused');
    await spin();
    await s2.rooms.get(code)!.idle();
    // Every seat looked away, yet the bots didn't play on: the log is unchanged.
    expect((await store.live())[0]!.actions).toEqual(saved.actions);

    const back = await connect(s2.port);
    back.send({ type: 'resume', token });
    const first = (await back.waitFor((m) => m.type === 'state')) as StateMsg;
    expect(first.seq, `seed ${seed}`).toBe(mine.seq);
    expect(first.view, `seed ${seed}`).toEqual(mine.view);
    expect(first.event).toBeNull();
    // A fresh, full clock: the time the server was down isn't counted against anyone.
    const full = first.view.phase.kind === 'turn' ? DEFAULT_TIMINGS.turnMs : DEFAULT_TIMINGS.windowMs;
    expect(first.timeLeftMs).toBeGreaterThan(full - 1000);

    // And the game plays on to the end, then is saved like any other.
    back.auto = true;
    back.act(first);
    const over = (await back.waitFor(isOver)) as StateMsg;
    await s2.rooms.get(code)!.idle();
    const list = await get<GameSummary[]>(s2.port, '/games');
    expect(list.body.map((g) => g.code)).toEqual([code]);
    const game = await get<FinishedGame>(s2.port, `/games/${list.body[0]!.id}`);
    expect(replay(game.body.seed, game.body.actions).frames.length).toBe(over.seq);
    expect(await store.live()).toEqual([]);
  });
});

describe('restarting the server, two humans in different seats', () => {
  const POINTS = [
    // On Ann's or Ben's own turn.
    { name: 'on a turn', seed: 'two-1', stop: (m: StateMsg, log: Action[]) => m.view.phase.kind === 'turn' && log.length >= 6 },
    // Inside a claim window that already has a pass logged: seq didn't move for it, so the replay must not count it.
    // two-4: the first of two-1..two-8 where this point comes up before the hand ends (rare: a human must hold a claim while a bot passes).
    { name: 'mid claim window', seed: 'two-4', stop: (m: StateMsg, log: Action[]) => m.view.phase.kind === 'claim' && log.at(-1)!.type === 'pass' },
  ];

  it.each(POINTS)('$name: each gets their own seat, seq and view back', async ({ seed, stop }) => {
    const s1 = await boot(() => seed);
    const { cs, code, tokens } = await humans(s1.port, ['Ann', 'Ben']);
    const { at, log } = await playUntil(s1, code, cs, stop);
    const before = cs.map((c) => c.states().filter((m) => m.seq === at.seq).at(-1)!);
    await s1.close();
    servers = servers.filter((x) => x !== s1);

    // Slow bots on the new server: the first one back must not get the other's seat played before they return.
    const s2 = await boot(() => 'unused', { botMs: 60_000 });
    await spin();
    expect((await store.live())[0]!.actions, `seed ${seed}`).toEqual(log);

    // Ben first, so a mix-up of tokens and seats can't hide behind join order.
    for (const i of [1, 0]) {
      const back = await connect(s2.port);
      back.send({ type: 'resume', token: tokens[i]! });
      const reply = await back.waitFor((m) => m.type === 'state' || m.type === 'error');
      expect(reply, `seed ${seed}: seat ${i} resumes`).toMatchObject({ type: 'state' });
      const first = reply as StateMsg;
      expect(first.view.seat, `seed ${seed}`).toBe(i);
      expect(first.seq, `seed ${seed}`).toBe(at.seq);
      expect(first.view, `seed ${seed}`).toEqual(before[i]!.view);
    }
  });
});

describe('without Docker', () => {
  it('says what to do when the databases are unreachable', async () => {
    await expect(openStore({ databaseUrl: DB, redisUrl: 'redis://localhost:1' })).rejects.toThrow(/Is Docker running\?/);
  });
});
