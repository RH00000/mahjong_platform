/**
 * Phase 6 "done when": restarting the server mid-game resumes it, and any finished game replays
 * move by move. Real Postgres + Redis from `docker compose up -d` (a test database, Redis db 1).
 * Phase 10: a game is a match. It's stored as one `matches` row and replays hand by hand; v1 rows in `games` still load.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chooseAction, dealHand, finishHand, legalActions, startMatch, viewFor, type Action, type Match } from '@mahjong/engine';
import { Redis } from 'ioredis';
import pg from 'pg';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replay, replayMatch, step } from '../src/replay.js';
import { DEFAULT_TIMINGS, type Timings } from '../src/room.js';
import { startServer, type RunningServer } from '../src/server.js';
import { openStore, type FinishedGame, type FinishedHand, type FinishedMatch, type GameSummary, type Store } from '../src/store.js';
import { Client, isMatchOver, isOver, type StateMsg } from './net.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong_test';
const REDIS = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';

let store: Store;
let servers: RunningServer[] = [];
let clients: Client[] = [];

beforeEach(async () => {
  store = await openStore({ databaseUrl: DB, redisUrl: REDIS }); // fails with "Is Docker running?" if not
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  await db.query('TRUNCATE games, matches, visits');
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
  // The test humans move at machine speed, far past the rate limit: a clock that jumps 1 s per read keeps their bucket full.
  let t = 0;
  const s = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0, ...timings }, newSeed, store: st, now: () => (t += 1000) });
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
    if (!live) throw new Error('the match ended (and was saved) before the restart point');
    const r = replayMatch(live.seed, live.actions);
    const seq = r.seq;
    if (r.hands.at(-1)!.state.phase.kind === 'over') throw new Error(`seed ${live.seed}: the hand ended before the restart point`);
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
  it('every finished match is saved, and its log replays it hand by hand, move by move', async () => {
    let n = 0;
    const s = await boot(() => `store-${n++}`);
    let hands = 0;
    for (let g = 0; g < 30; g++) {
      const seed = `store-${g}`;
      const { c, code } = await solo(s.port);
      c.auto = true;
      const first = c.states().at(-1)!;
      if (first.view.legal.length) c.act(first);
      const last = (await c.waitFor(isMatchOver)) as StateMsg;
      await s.rooms.get(code)!.idle(); // the Postgres write runs after the last state is sent
      c.ws.terminate();

      const list = await get<GameSummary[]>(s.port, '/games');
      const summary = list.body.find((x) => x.code === code);
      expect(summary, `seed ${seed}`).toMatchObject({ rulesVersion: 2 });
      const { status, body } = await get<FinishedMatch>(s.port, `/games/${summary!.id}`);
      expect(status).toBe(200);
      expect(body).toMatchObject({ seed, rulesVersion: 2, stacks: last.match.stacks });
      expect(body.players).toEqual([{ name: 'me', bot: false }, ...Array(3).fill({ name: 'bot', bot: true })]);

      // The replay shows, at every decision point of every hand, exactly what the live match showed.
      const r = replayMatch(body.seed, body.hands.flat());
      expect(r.hands.map((h) => h.actions), `seed ${seed}`).toEqual(body.hands);
      expect(r.match, `seed ${seed}`).toMatchObject({ over: true, stacks: body.stacks });
      const firstOfEach = new Map<number, StateMsg>();
      for (const m of c.states()) if (!firstOfEach.has(m.seq)) firstOfEach.set(m.seq, m);
      const frames = r.hands.flatMap((h) => h.frames);
      expect([...firstOfEach.keys()], `seed ${seed}`).toEqual(frames.map((f) => f.seq));
      for (const f of frames) expect(viewFor(f.state, 0), `seed ${seed}, seq ${f.seq}`).toEqual(firstOfEach.get(f.seq)!.view);
      hands += body.hands.length;
    }
    expect(hands, 'some match had more than one hand').toBeGreaterThan(30);
    expect(await store.live()).toEqual([]); // finished matches leave nothing in Redis
  }, 120_000);

  it('a match that ended just before the server died is saved when it comes back', async () => {
    // Rigged: Redis holds a finished match that never reached Postgres (death between the two writes).
    const seed = 'crash-1';
    let m: Match = startMatch(seed);
    const hands: Action[][] = [];
    while (!m.over) {
      let st = dealHand(m);
      const actions: Action[] = [];
      while (st.phase.kind !== 'over') {
        const a = chooseAction(viewFor(st, legalActions(st)[0]!.seat));
        const r = step(st, a);
        if (!r.ok) throw new Error(r.reason);
        st = r.state;
        actions.push(a);
      }
      hands.push(actions);
      m = finishHand(m, st).match;
    }
    const actions = hands.flat();
    const id = randomUUID();
    await store.start({ code: 'CRASH', id, seed, seats: [{ name: 'a', token: 'tok' }, ...Array(3).fill({ name: 'bot', token: null })] });
    for (const a of actions) await store.append('CRASH', a);

    const s = await boot(() => 'unused');
    for (let i = 0; i < 50 && (await store.live()).length > 0; i++) await spin();
    const { status, body } = await get<FinishedGame>(s.port, `/games/${id}`);
    expect(status).toBe(200);
    expect(body).toEqual({
      id, code: 'CRASH', seed, hands, stacks: m.stacks, rulesVersion: 2,
      players: [{ name: 'a', bot: false }, ...Array(3).fill({ name: 'bot', bot: true })],
      finishedAt: expect.any(String),
    });
    expect(await store.live()).toEqual([]);
  });

  it('nobody comes back after a restart: when the grace runs out, the bots finish the match and it is saved', async () => {
    const s1 = await boot(() => 'grace-1');
    const { cs, code } = await humans(s1.port, ['Ann']);
    await playUntil(s1, code, cs, (_, log) => log.length >= 4);
    await s1.close();
    servers = servers.filter((x) => x !== s1);

    // A zero grace: the pause ends on the next tick, with no one connected.
    const s2 = await boot(() => 'unused', { overGraceMs: 0 });
    // A whole match of bot moves, each saved to Redis first: let the event loop run until it's stored.
    for (let i = 0; i < 5000 && (await store.live()).length > 0; i++) await spin();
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

describe('v1 games', () => {
  it('a v1 row (one hand) still loads, as rules version 1, and lists beside the matches', async () => {
    // A real v1 log (test/fixtures/v1-games.json), inserted the way v1 stored it: no rules_version column given.
    const [g] = JSON.parse(readFileSync(new URL('./fixtures/v1-games.json', import.meta.url), 'utf8')) as Pick<FinishedHand, 'seed' | 'actions' | 'result'>[];
    const id = randomUUID();
    const db = new pg.Client({ connectionString: DB });
    await db.connect();
    await db.query('INSERT INTO games (id, code, seed, players, actions, result) VALUES ($1, $2, $3, $4, $5, $6)', [
      id, 'OLDV1', g!.seed, JSON.stringify([{ name: 'a', bot: false }]), JSON.stringify(g!.actions), JSON.stringify(g!.result),
    ]);
    await db.end();
    const s = await boot(() => 'v1-list');
    const { c, code } = await solo(s.port);
    c.auto = true;
    const first = c.states().at(-1)!;
    if (first.view.legal.length) c.act(first);
    await c.waitFor(isMatchOver);
    await s.rooms.get(code)!.idle();

    const list = await get<GameSummary[]>(s.port, '/games');
    expect(list.body.map((x) => [x.code, x.rulesVersion])).toEqual([[code, 2], ['OLDV1', 1]]);
    const { body } = await get<FinishedHand>(s.port, `/games/${id}`);
    expect(body).toMatchObject({ rulesVersion: 1, seed: g!.seed, actions: g!.actions, result: g!.result });
    const { state } = replay(body.seed, body.actions);
    expect(state.phase.kind === 'over' && state.phase.result).toMatchObject(body.result);
  });
});

describe('restarting the server', () => {
  it('mid-game: the player gets the same seat, seq and view back, and nothing moved while the server was down', async () => {
    // restart-2: the first of restart-1.. whose first hand lasts past my 4th decision (Phase 10 deals hand 0 from `${seed}/0`).
    const seed = 'restart-2';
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

    // And the match plays on to the end, then is saved like any other.
    back.auto = true;
    back.act(first);
    const over = (await back.waitFor(isMatchOver)) as StateMsg;
    await s2.rooms.get(code)!.idle();
    const list = await get<GameSummary[]>(s2.port, '/games');
    expect(list.body.map((g) => g.code)).toEqual([code]);
    const game = await get<FinishedMatch>(s2.port, `/games/${list.body[0]!.id}`);
    expect(replayMatch(game.body.seed, game.body.hands.flat()).seq).toBe(over.seq);
    expect(game.body.stacks).toEqual(over.match.stacks);
    expect(await store.live()).toEqual([]);
  });

  it('between hands: the score and the ready-up come back, with a fresh 20 s, and the next hand deals', async () => {
    const seed = 'restart-between';
    const s1 = await boot(() => seed);
    const { c, code, token } = await solo(s1.port);
    c.auto = true;
    c.autoReady = false;
    const first = c.states().at(-1)!;
    if (first.view.legal.length) c.act(first);
    const end = (await c.waitFor(isOver)) as StateMsg;
    expect(end.match.over, `seed ${seed}: the match ended in one hand`).toBe(false);
    await s1.rooms.get(code)!.idle();
    await s1.close();
    servers = servers.filter((x) => x !== s1);

    const s2 = await boot(() => 'unused');
    await spin();
    const back = await connect(s2.port);
    back.send({ type: 'resume', token });
    const again = (await back.waitFor((m) => m.type === 'state')) as StateMsg;
    expect(again.seq).toBe(end.seq);
    expect(again.view).toEqual(end.view);
    expect(again.match).toEqual({ ...end.match, ready: { seats: [], humans: [0] } });
    expect(again.timeLeftMs).toBeGreaterThan(DEFAULT_TIMINGS.nextHandMs - 1000);
    back.send({ type: 'ready' });
    const next = (await back.waitFor((m) => m.type === 'state' && m.seq === end.seq + 1)) as StateMsg;
    expect(next.match.hand).toBe(1);
  });
});

describe('restarting the server, two humans in different seats', () => {
  const POINTS = [
    // On Ann's or Ben's own turn.
    { name: 'on a turn', seed: 'two-1', stop: (m: StateMsg, log: Action[]) => m.view.phase.kind === 'turn' && log.length >= 6 },
    // Inside a claim window that already has a pass logged: seq didn't move for it, so the replay must not count it.
    // two-9: the first of two-1..two-9 where this point comes up before the hand ends (rare: a human must hold a claim while a bot passes).
    { name: 'mid claim window', seed: 'two-9', stop: (m: StateMsg, log: Action[]) => m.view.phase.kind === 'claim' && log.at(-1)!.type === 'pass' },
  ];

  it.each(POINTS)('$name: each gets their own seat, seq and view back', async ({ seed, stop }) => {
    const s1 = await boot(() => seed);
    const { cs, code, tokens } = await humans(s1.port, ['Ann', 'Ben']);
    const { at, log } = await playUntil(s1, code, cs, stop);
    const before = cs.map((c) => c.states().filter((m) => m.seq === at.seq).at(-1)!);
    await s1.close();
    servers = servers.filter((x) => x !== s1);

    // Bots answer at once here, so the first one back would get the other's seat played if it went to the bot.
    const s2 = await boot(() => 'unused');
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
      if (first.view.legal.length) expect(first.timeLeftMs, `seed ${seed}: seat ${i}`).toBeGreaterThan((first.view.phase.kind === 'turn' ? 20_000 : 8_000) - 1000);
    }
  });
});

describe('without Docker', () => {
  it('says what to do when the databases are unreachable', async () => {
    await expect(openStore({ databaseUrl: DB, redisUrl: 'redis://localhost:1' })).rejects.toThrow(/Is Docker running\?/);
  });
});

describe('shutdown (what SIGTERM runs) while moves are in flight', () => {
  // Not waited to idle, unlike the restarts above: the bots and my auto client keep the room busy when it lands.
  // Each K is a different point: the shutdown starts once I've seen K states.
  it.each([3, 17, 40, 90, 160])('after %i states: the socket closes with 1012, and resume gives back the last state I saw', async (k) => {
    const seed = `sigterm-${k}`;
    const s1 = await boot(() => seed);
    const { c, code, token } = await solo(s1.port);
    c.auto = true;
    const first = c.states().at(-1)!;
    if (first.view.legal.length) c.act(first);
    await c.waitFor(() => c.states().length >= k);
    await s1.close();
    servers = servers.filter((x) => x !== s1);
    expect(await c.closed, `seed ${seed}`).toBe(1012);
    const seen = c.states().at(-1)!;
    expect(seen.match.over, `seed ${seed}: the match ended before the shutdown`).toBe(false);

    // The log in Redis is exactly what I saw: no move lost, none applied that I didn't see.
    const saved = (await store.live()).find((g) => g.code === code)!;
    expect(replayMatch(saved.seed, saved.actions).seq, `seed ${seed}`).toBe(seen.seq);

    const s2 = await boot(() => 'unused');
    const back = await connect(s2.port);
    back.send({ type: 'resume', token });
    const again = (await back.waitFor((m) => m.type === 'state')) as StateMsg;
    expect(again.seq, `seed ${seed}`).toBe(seen.seq);
    expect(again.view, `seed ${seed}`).toEqual(seen.view);
  });
});

describe('GET /health', () => {
  it('200 with both databases up; still 200 once they are gone, with each reported down', async () => {
    const s = await boot(() => 'health');
    expect(await get(s.port, '/health')).toMatchObject({ status: 200, body: { ok: true, redis: 'up', postgres: 'up' } });

    const lost = await openStore({ databaseUrl: DB, redisUrl: REDIS });
    const s2 = await boot(() => 'health', {}, lost);
    await lost.close(); // both connections gone: every ping now fails
    expect(await get(s2.port, '/health')).toMatchObject({ status: 200, body: { ok: true, redis: 'down', postgres: 'down' } });
  });
});

describe('visitors', () => {
  const total = async () => {
    const db = new pg.Client({ connectionString: DB });
    await db.connect();
    const r = await db.query<{ total: string }>('SELECT total FROM visits');
    await db.end();
    return r.rows.map((x) => Number(x.total));
  };

  it('each POST /visits adds one, also at the same moment, and a restarted server keeps counting', async () => {
    const s1 = await boot(() => 'visits');
    expect(await total()).toEqual([]);
    const posts = await Promise.all(Array.from({ length: 10 }, () => get(s1.port, '/visits', 'POST')));
    for (const p of posts) expect(p).toMatchObject({ status: 200, cors: '*' });
    expect(await total()).toEqual([10]);

    await s1.close();
    servers = servers.filter((x) => x !== s1);
    const fresh = await openStore({ databaseUrl: DB, redisUrl: REDIS }); // a new process opens its own store, which runs the schema again
    const s2 = await boot(() => 'visits', {}, fresh);
    await get(s2.port, '/visits', 'POST');
    await fresh.close();
    expect(await total()).toEqual([11]);
  });

  it('nothing public gives the total back', async () => {
    const s = await boot(() => 'visits');
    const posted = await get(s.port, '/visits', 'POST');
    expect(posted.body).toEqual({ ok: true });
    expect(await get(s.port, '/visits')).toMatchObject({ status: 404, body: { error: 'not found' } });
    // Every other public address, whole: an added field would show here.
    expect((await get(s.port, '/health')).body).toEqual({ ok: true, redis: 'up', postgres: 'up' });
    expect(Object.keys((await get<object>(s.port, '/stats')).body)).toEqual(['moves', 'p50', 'p95', 'p99', 'max']);
    expect((await get(s.port, '/games')).body).toEqual([]);
  });

  it("only our own page's visits count, when the allowed sites are set", async () => {
    const s = await startServer({ port: 0, store, allowedOrigins: ['https://ours.test'] });
    servers.push(s);
    const post = async (origin: string) => (await fetch(`http://localhost:${s.port}/visits`, { method: 'POST', headers: { origin } })).status;
    expect(await post('https://other.test')).toBe(403);
    expect(await total()).toEqual([]);
    expect(await post('https://ours.test')).toBe(200);
    expect(await total()).toEqual([1]);
  });

  it('a visit the database could not save is a 500, so the page tries again next time', async () => {
    const lost = await openStore({ databaseUrl: DB, redisUrl: REDIS });
    const s = await boot(() => 'visits', {}, lost);
    await lost.close();
    expect((await get(s.port, '/visits', 'POST')).status).toBe(500);
    expect(await total()).toEqual([]);
  });
});

describe('what is public', () => {
  it("a seat token reaches only its own player: never another player's socket, the HTTP API or the logs", async () => {
    const logged: string[] = [];
    const log = pino({ level: 'debug' }, { write: (line: string) => logged.push(line) });
    let t = 0;
    const s = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0 }, newSeed: () => 'public-1', store, now: () => (t += 1000), log });
    servers.push(s);
    const { cs, code, tokens } = await humans(s.port, ['Ann', 'Ben']);
    // Live, mid-match: the HTTP API has nothing yet, and Redis is the one place the tokens are kept.
    expect(JSON.stringify((await store.live()).find((g) => g.code === code)!.seats)).toContain(tokens[0]);
    for (const c of cs) c.auto = true;
    for (const c of cs) {
      const last = c.states().at(-1)!;
      if (last.view.legal.length) c.act(last);
    }
    await Promise.all(cs.map((c) => c.waitFor(isMatchOver)));
    await s.rooms.get(code)!.idle();

    const heard = cs.map((c) => JSON.stringify(c.msgs));
    expect(heard[0]).not.toContain(tokens[1]);
    expect(heard[1]).not.toContain(tokens[0]);
    const list = await get<GameSummary[]>(s.port, '/games');
    const game = await get<FinishedMatch>(s.port, `/games/${list.body[0]!.id}`);
    const stats = await get<unknown>(s.port, '/stats');
    const health = await get<unknown>(s.port, '/health');
    for (const body of [list.body, game.body, stats.body, health.body]) for (const tk of tokens) expect(JSON.stringify(body)).not.toContain(tk);
    expect(logged.length).toBeGreaterThan(0); // the room, the match and every socket were logged
    for (const tk of tokens) expect(logged.join('')).not.toContain(tk);
    expect(game.body.players).toEqual([{ name: 'Ann', bot: false }, { name: 'Ben', bot: false }, { name: 'bot', bot: true }, { name: 'bot', bot: true }]);
  });
});
