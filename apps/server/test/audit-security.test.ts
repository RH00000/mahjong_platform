/**
 * Audit: cheating and security. Every test states the correct behaviour, so a red one is a proven bug.
 * Real sockets, HTTP, Postgres and Redis; the crash tests run the real main.ts as a child process.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { connect as tcp, createServer as tcpServer, type AddressInfo } from 'node:net';
import { createRng, dealHand, legalActions, setup, startMatch, tileType } from '@mahjong/engine';
import { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeLogger } from '../src/log.js';
import { replayMatch, type Frame } from '../src/replay.js';
import { DEFAULT_TIMINGS, type Timings } from '../src/room.js';
import { startServer, type Limits, type RunningServer } from '../src/server.js';
import { openStore, type FinishedMatch, type Store } from '../src/store.js';
import { Client, isMatchOver, type StateMsg } from './net.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong_test';
const REDIS = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';

let store: Store;
let server: RunningServer | null = null;
let clients: Client[] = [];
let child: ChildProcess | null = null;

beforeEach(async () => {
  store = await openStore({ databaseUrl: DB, redisUrl: REDIS });
  const r = new Redis(REDIS);
  await r.flushdb();
  r.disconnect();
});
afterEach(async () => {
  for (const c of clients) c.ws.terminate();
  clients = [];
  await server?.close();
  server = null;
  await store.close();
  const p = child;
  child = null;
  if (p && p.exitCode === null) {
    const gone = new Promise((r) => p.once('exit', r));
    p.stdin!.end();
    await gone;
  }
});

/** `newSeed` undefined = the server's own random seeds, as in production. */
const boot = async (o: { newSeed?: () => string; timings?: Partial<Timings>; st?: Store; limits?: Limits } = {}) => {
  let t = 0;
  server = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0, ...o.timings }, newSeed: o.newSeed, store: o.st ?? store, limits: o.limits, now: () => (t += 1000) });
  return server;
};
const connect = async (port: number) => {
  const c = new Client(port);
  clients.push(c);
  await c.open();
  return c;
};
/** Humans in seats 0..n-1, bots after them, match started. */
const table = async (port: number, names: string[]) => {
  const cs: Client[] = [];
  let code = '';
  for (const name of names) {
    const c = await connect(port);
    c.send(code ? { type: 'join', code, name } : { type: 'create', name });
    const j = await c.waitFor((m) => m.type === 'joined');
    if (j.type === 'joined') code = j.code;
    cs.push(c);
  }
  if (names.length < 4) cs[0]!.send({ type: 'fillBots' });
  await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state')));
  return cs;
};
/** Everyone plays the bot's moves until the match is over. */
const playOut = async (cs: Client[]) => {
  for (const c of cs) {
    c.auto = true;
    const s = c.states().at(-1)!;
    if (s.view.legal.length) c.act(s);
  }
  await Promise.all(cs.map((c) => c.waitFor(isMatchOver)));
};
const game = async (port: number, id: string) => {
  const r = await fetch(`http://localhost:${port}/games/${id}`);
  return { status: r.status, body: (await r.json()) as FinishedMatch };
};

describe('hidden tiles', () => {
  it('a rematch cannot be computed from the finished match at GET /games/:id', async () => {
    const s = await boot();
    const cs = await table(s.port, ['p0', 'p1', 'p2', 'p3']);
    await playOut(cs);
    const over = cs[0]!.states().find((m) => m.match.over)!;
    let g = await game(s.port, over.match.id!);
    await vi.waitFor(async () => expect((g = await game(s.port, over.match.id!)).status).toBe(200));

    // What any player can do now, before the rematch is dealt.
    const predicted = dealHand(startMatch(`${g.body.seed}#1`)).players.map((p) => p.hand);
    for (const c of cs) {
      c.auto = false;
      c.msgs = [];
    }
    for (const c of cs) c.send({ type: 'ready' });
    const deals = (await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state' && !m.match.over && m.seq === 1)))) as StateMsg[];
    const known = deals.filter((d, i) => JSON.stringify(d.view.hand) === JSON.stringify(predicted[i])).length;
    expect(known, 'rematch hands predicted exactly').toBe(0);
  });

  it('the server deals a match and its rematch from full-strength seeds, and both replay from what was saved', async () => {
    const s = await boot();
    const cs = await table(s.port, ['p0', 'p1', 'p2', 'p3']);
    for (let n = 0; n < 2; n++) {
      if (n) {
        for (const c of cs) {
          c.auto = false;
          c.msgs = [];
        }
        for (const c of cs) c.send({ type: 'ready' });
        await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state' && !m.match.over && m.seq === 1)));
      }
      await playOut(cs);
      const over = cs[0]!.states().find((m) => m.match.over)!;
      let g = await game(s.port, over.match.id!);
      await vi.waitFor(async () => expect((g = await game(s.port, over.match.id!)).status).toBe(200));
      expect(g.body.seed, `match ${n}`).toMatch(/^s2:[0-9a-f]{32}$/);
      expect(replayMatch(g.body.seed, g.body.hands.flat()).match.stacks, `match ${n}`).toEqual(over.match.stacks);
    }
  });

  it.each(['leak-1', 'leak-2', 'leak-3'])('4 sockets, whole match %s: every message to every seat holds only what that seat may know', async (seed) => {
    const s = await boot({ newSeed: () => seed });
    const cs = await table(s.port, ['p0', 'p1', 'p2', 'p3']);
    await playOut(cs);
    const id = cs[0]!.states().at(-1)!.match.id!;
    await vi.waitFor(async () => expect((await game(s.port, id)).status).toBe(200));
    const { body } = await game(s.port, id);
    const frames = new Map<number, Frame>(replayMatch(body.seed, body.hands.flat()).hands.flatMap((h) => h.frames).map((f) => [f.seq, f]));
    const seen = { hiddenKong: 0, claim: 0, own: 0 };

    cs.forEach((c, seat) => {
      const why = (m: StateMsg) => `seed ${seed} seat ${seat} seq ${m.seq}`;
      // Besides these, only "stale": an answer to a window that a better claim had just closed.
      expect(c.msgs.filter((m) => !['joined', 'lobby', 'state'].includes(m.type) && !(m.type === 'error' && m.reason.startsWith('stale'))), `seed ${seed}`).toEqual([]);
      expect(JSON.stringify(c.msgs)).not.toContain(seed);
      const perSeq = new Map<number, number>();
      for (const m of c.states()) {
        const st = frames.get(m.seq)!.state;
        const over = st.phase.kind === 'over';
        perSeq.set(m.seq, (perSeq.get(m.seq) ?? 0) + 1);
        expect(Object.keys(m).sort(), why(m)).toEqual(['event', 'match', 'seats', 'seq', 'timeLeftMs', 'type', 'view']);
        // Every tile id anywhere in the message, against the ones this seat can see on the real table.
        const visible = new Set<number>([
          st.goldIndicator, ...st.players[seat]!.hand,
          ...st.players.flatMap((p, i) => [...p.flowers, ...p.discards, ...p.melds.flatMap((x) => (x.kind === 'anGang' && i !== seat && !over ? [] : x.tiles))]),
          ...(st.phase.kind === 'claim' ? [st.phase.tile] : []),
          ...(over ? st.players.flatMap((p) => p.hand) : []),
        ]);
        const ids: number[] = [];
        const walk = (x: unknown, key = ''): void => {
          if (Array.isArray(x)) x.forEach((y) => walk(y, key));
          else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, k);
          else if (typeof x === 'number' && ['hand', 'hands', 'tile', 'tiles', 'flowers', 'discards', 'goldIndicator'].includes(key)) ids.push(x);
        };
        walk(m.view);
        walk(m.event);
        expect(ids.filter((t) => !visible.has(t)), why(m)).toEqual([]);
        expect(m.view.gold, why(m)).toBe(tileType(st.goldIndicator));
        // Whose decision it is: only your own, and no clock that gives away someone else's.
        expect(m.view.legal.every((a) => a.seat === seat), why(m)).toBe(true);
        const mine = legalActions(st).some((a) => a.seat === seat);
        if (!over && !mine) expect(m.timeLeftMs, why(m)).toBeNull();
        if (mine) seen.own++;
        if (!over) expect(m.view.phase, why(m)).not.toHaveProperty('waiting');
        if (st.phase.kind === 'claim') seen.claim++;
        m.view.players.forEach((p, i) => p.melds.forEach((x) => {
          if (x.kind !== 'anGang' || i === seat || over) return;
          expect(x.tiles, why(m)).toBeNull();
          seen.hiddenKong++;
        }));
        if (m.event?.type === 'anGang' && m.event.seat !== seat) expect(m.event.tile, why(m)).toBeNull();
      }
      // A second state for the same decision point goes only to a seat that answered in that window.
      for (const [seq, n] of perSeq) {
        const st = frames.get(seq)!.state;
        if (n > 1 && st.phase.kind !== 'over') expect(legalActions(st).some((a) => a.seat === seat), `seed ${seed} seat ${seat} seq ${seq}`).toBe(true);
      }
    });
    expect(seen.claim).toBeGreaterThan(0);
    expect(seen.own).toBeGreaterThan(0);
  });
});

/** One WebSocket client as raw TCP, so several messages arrive in one packet. Mask 0 leaves the text as is. */
const frame = (m: unknown) => {
  const b = Buffer.from(JSON.stringify(m));
  return Buffer.concat([Buffer.from([0x81, 0x80 | b.length, 0, 0, 0, 0]), b]);
};
const rawClient = async (port: number, msgs: unknown[]) => {
  const sock = tcp(port, 'localhost');
  let got = '';
  sock.on('data', (d) => (got += d.toString('latin1')));
  sock.on('error', () => {});
  sock.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  await vi.waitFor(() => expect(got).toContain('101 Switching'));
  sock.write(Buffer.concat(msgs.map(frame)));
  await vi.waitFor(() => expect(got).toContain('"joined"'));
  return { gone: () => new Promise<void>((r) => { sock.once('close', () => r()); sock.destroy(); }) };
};

describe('a socket that sends a second message before its join is answered', () => {
  it.each([
    ['control: create alone', []],
    ['create, then junk in the same packet', [{ type: 'junk' }]],
    ['create, then create again in the same packet', [{ type: 'create', name: 'x' }]],
  ])('%s: once it is gone, its rooms close and the IP can open rooms again', async (_, extra) => {
    const s = await boot({ timings: { lobbyHoldMs: 1 } });
    for (let i = 0; i < 4; i++) await (await rawClient(s.port, [{ type: 'create', name: 'x' }, ...extra])).gone();
    await vi.waitFor(() => expect(s.rooms.size, 'rooms still open with nobody connected').toBe(0));
    const c = await connect(s.port);
    c.send({ type: 'create', name: 'friend' });
    expect((await c.waitFor((m) => m.type === 'joined' || m.type === 'error')).type).toBe('joined');
  });
});

describe('names', () => {
  // The name is refused, or the match is saved: never accepted and then lost.
  it.each([['a normal one', 'Ann'], ['a NUL character', 'A\u0000'], ['half an emoji', 'A\ud83d']])('%s does not stop the match from being saved', async (_, name) => {
    const s = await boot({ newSeed: () => 'names-1', timings: { overGraceMs: 600_000 } });
    const good = await connect(s.port);
    good.send({ type: 'create', name: 'Good' });
    const j = await good.waitFor((m) => m.type === 'joined');
    if (j.type !== 'joined') throw new Error('unreachable');
    const bad = await connect(s.port);
    bad.send({ type: 'join', code: j.code, name });
    const r = await bad.waitFor((m) => m.type === 'joined' || m.type === 'error');
    if (r.type === 'error') return; // refused at the door: fine
    good.send({ type: 'fillBots' });
    await Promise.all([good, bad].map((c) => c.waitFor((m) => m.type === 'state')));
    await playOut([good, bad]);
    await s.rooms.get(j.code)!.idle();
    const { status } = await game(s.port, good.states().at(-1)!.match.id!);
    expect({ replay: status, leftInRedis: (await store.live()).length }).toEqual({ replay: 200, leftInRedis: 0 });
  });
});

describe('logs', () => {
  it('a Redis that refuses writes (full, or its disk is) does not put seat tokens or the seed in the log', async () => {
    // A stand-in Redis that answers every write with OOM, as a real one does at maxmemory.
    const redis = tcpServer((c) => {
      c.on('error', () => {});
      c.on('data', (d) => {
        for (const m of d.toString().matchAll(/\*\d+\r\n\$\d+\r\n(\w+)\r\n/g)) {
          const cmd = m[1]!.toLowerCase();
          if (cmd === 'info') c.write('$17\r\nredis_version:8.0\r\n');
          else if (cmd === 'scan') c.write('*2\r\n$1\r\n0\r\n*0\r\n');
          else if (cmd === 'exec') c.write('-EXECABORT Transaction discarded because of previous errors.\r\n');
          else if (['hset', 'rpush'].includes(cmd)) c.write("-OOM command not allowed when used memory > 'maxmemory'.\r\n");
          else c.write(cmd === 'del' ? '+QUEUED\r\n' : '+OK\r\n');
        }
      });
    });
    await new Promise<void>((r) => redis.listen(0, () => r()));
    const logged: string[] = [];
    const log = makeLogger('debug', undefined, { write: (l: string) => void logged.push(l) });
    const st = await openStore({ databaseUrl: DB, redisUrl: `redis://localhost:${(redis.address() as AddressInfo).port}` }, log);
    try {
      server = await startServer({ port: 0, newSeed: () => 'secret-seed-1', store: st, log });
      const c = await connect(server.port);
      c.send({ type: 'create', name: 'Ann' });
      const j = await c.waitFor((m) => m.type === 'joined');
      if (j.type !== 'joined') throw new Error('unreachable');
      c.send({ type: 'fillBots' });
      await vi.waitFor(() => expect(logged.join('')).toContain('room job failed'));
      expect({ token: logged.join('').includes(j.token), seed: logged.join('').includes('secret-seed-1') }, 'in the log').toEqual({ token: false, seed: false });
    } finally {
      await st.close();
      redis.close();
    }
  });
});

/** The real `pnpm start`, on a free port, without Sentry. */
const startMain = async () => {
  const p = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    env: { ...process.env, VITEST: '', NODE_ENV: 'production', PORT: '0', EXIT_ON_STDIN_END: '1', SENTRY_DSN: '', DATABASE_URL: DB, REDIS_URL: REDIS },
  });
  child = p;
  let out = '';
  p.stderr!.on('data', (d) => (out += d));
  const port = await new Promise<number>((res, rej) => {
    p.stdout!.on('data', (d) => {
      out += d;
      const m = /mahjong server on ws:\/\/localhost:(\d+)/.exec(out);
      if (m) res(Number(m[1]));
    });
    p.once('exit', () => rej(new Error(`main.ts did not start: ${out}`)));
  });
  return { p, port };
};
const raw = (port: number, method: string, target: string) =>
  new Promise<string>((res) => {
    const c = tcp(port, 'localhost', () => c.write(`${method} ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let got = '';
    c.on('data', (d) => (got += d));
    c.on('error', () => {});
    c.on('close', () => res(got.split('\r\n')[0]!));
  });

describe('HTTP requests nobody planned for', () => {
  it.each([['GET', '//'], ['GET', '/\\'], ['POST', '///'], ['GET', '//a:99999'], ['GET', 'http://[/']])('%s %s gets an answer and the server stays up', async (method, target) => {
    const { p, port } = await startMain();
    const exited = new Promise<string>((r) => p.once('exit', (code) => r(`the server exited with code ${code}`)));
    // No answer at all: wait for the exit, to say so.
    expect(await Promise.race([raw(port, method, target).then((line) => line || exited), exited])).toMatch(/^HTTP\/1\.1 4\d\d/);
    expect((await fetch(`http://localhost:${port}/health`)).status).toBe(200);
  }, 30_000);

  it('other odd paths and methods are a 404, and the server stays up', async () => {
    const { port } = await startMain();
    for (const [method, target] of [['HEAD', '/health'], ['OPTIONS', '*'], ['GET', '/games/%'], ['GET', '/games/%00'], ['GET', '/games/__proto__'], ['GET', '/games/..%2f..%2fvisits'], ['DELETE', '/visits'], ['GET', '/visits'], ['PUT', '/games/00000000-0000-0000-0000-000000000000']] as const)
      expect(await raw(port, method, target), `${method} ${target}`).toMatch(/^HTTP\/1\.1 404/);
    expect((await fetch(`http://localhost:${port}/health`)).status).toBe(200);
  }, 30_000);
});
