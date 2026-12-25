/** Phase 4 "done when": real sockets, a full hand, and a killed connection handed to the bot. */
import { chooseAction, dealHand, legalActions, startMatch } from '@mahjong/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pino } from 'pino';
import { WebSocket } from 'ws';
import type { ServerMsg } from '../src/protocol.js';
import { makeLogger } from '../src/log.js';
import { DEFAULT_TIMINGS } from '../src/room.js';
import { startServer, type Limits, type RunningServer } from '../src/server.js';
import type { Store } from '../src/store.js';
import { Client, errorMsg, isOver } from './net.js';

/** A logger that keeps every line it writes, parsed. */
type Line = Record<string, unknown> & { level: number; msg: string };
const capture = () => {
  const lines: Line[] = [];
  return { lines, log: pino({ level: 'debug' }, { write: (s: string) => lines.push(JSON.parse(s) as Line) }) };
};
const WARN = 40;
const ERROR = 50;

/** Lets the server read what the clients sent (sockets are handled in later event-loop turns). */
const spin = async () => {
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
};
/** Turns the event loop until `ok()`, for server work behind a timer (timers fire between turns). Gives up after 2 s. */
const until = async (ok: () => boolean) => {
  const end = performance.now() + 2000;
  while (!ok() && performance.now() < end) await new Promise((r) => setImmediate(r));
};

let server: RunningServer | null = null;
let clients: Client[] = [];

/** A clock that jumps 1 s per read: the rate limit never bites clients that answer at machine speed. */
const always = () => {
  let t = 0;
  return () => (t += 1000);
};
/** `overGraceMs` 0: with everyone gone, the bots finish the match without the 60 s wait. */
const boot = async (seed: string, heartbeatMs?: number, now: () => number = always(), log?: ReturnType<typeof capture>['log'], overGraceMs = DEFAULT_TIMINGS.overGraceMs) => {
  // Bots don't wait: the killed seat's moves come at once.
  server = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0, overGraceMs }, newSeed: () => seed, heartbeatMs, now, log });
  return server.port;
};
const connect = async (port: number, opts?: { autoPong?: boolean; headers?: Record<string, string> }) => {
  const c = new Client(port, opts);
  clients.push(c);
  await c.open();
  return c;
};
/** Four connected players in one room, in seat order. */
const table = async (port: number) => {
  const c0 = await connect(port);
  c0.send({ type: 'create', name: 'p0' });
  const joined = await c0.waitFor((m) => m.type === 'joined');
  if (joined.type !== 'joined') throw new Error('unreachable');
  const rest = [];
  for (const i of [1, 2, 3]) {
    const c = await connect(port);
    c.send({ type: 'join', code: joined.code.toLowerCase(), name: `p${i}` }); // codes are case-insensitive
    await c.waitFor((m) => m.type === 'joined');
    rest.push(c);
  }
  const all = [c0, ...rest];
  await Promise.all(all.map((c) => c.waitFor((m) => m.type === 'state')));
  return all;
};

afterEach(async () => {
  for (const c of clients) c.ws.terminate();
  clients = [];
  await server?.close();
  server = null;
});

describe('over the network', () => {
  it('4 socket clients play a full hand', async () => {
    const seed = 'net-1';
    const cs = await table(await boot(seed));
    cs.forEach((c, i) => expect(c.states()[0]!.view.seat, `seed ${seed}`).toBe(i));
    for (const c of cs) {
      c.auto = true;
      const first = c.states().at(-1)!;
      if (first.view.legal.length) c.act(first);
    }
    await Promise.all(cs.map((c) => c.waitFor(isOver)));
    // The only error allowed: a window answer that arrived after the window had already closed.
    for (const c of cs) for (const m of c.msgs) if (m.type === 'error') expect(m.reason, `seed ${seed}`).toMatch(/^stale/);
    expect(server!.rooms.size).toBe(1); // still open: everyone is connected
  });

  it('GET /stats times every player move that reached all 4 seats, and nothing else', async () => {
    const seed = 'net-stats';
    const port = await boot(seed);
    const cs = await table(port);
    for (const c of cs) {
      c.auto = true;
      c.autoReady = false; // stop at the end of the hand: the next deal isn't a player's move
      const first = c.states().at(-1)!;
      if (first.view.legal.length) c.act(first);
    }
    await Promise.all(cs.map((c) => c.waitFor(isOver)));
    // Every seat is connected and answers at once, so every new decision point (seq + 1) came from a player's move.
    const lastSeq = cs[0]!.states().at(-1)!.seq;
    const stats = (await (await fetch(`http://localhost:${port}/stats`)).json()) as Record<string, number>;
    expect(stats.moves, `seed ${seed}`).toBe(lastSeq - 1);
    expect(stats.p50, `seed ${seed}`).toBeGreaterThan(0);
    expect(stats.p50, `seed ${seed}`).toBeLessThanOrEqual(stats.p99!);
    expect(stats.p99, `seed ${seed}`).toBeLessThanOrEqual(stats.max!);
  });

  it('GET /stats leaves out bot moves', async () => {
    const seed = 'net-stats-bots';
    const port = await boot(seed, undefined, undefined, undefined, 0);
    const cs = await table(port);
    const joined = cs[0]!.msgs.find((m) => m.type === 'joined');
    if (joined?.type !== 'joined') throw new Error('unreachable');
    const room = server!.rooms.get(joined.code)!;
    // Nobody moves: every seat drops, so the bots play the whole match at once.
    for (const c of cs) c.ws.terminate();
    await until(() => server!.rooms.size === 0);
    await room.idle();
    expect(server!.rooms.size, `seed ${seed}: the bots should have finished the match and the room closed`).toBe(0);
    const stats = (await (await fetch(`http://localhost:${port}/stats`)).json()) as Record<string, number>;
    expect(stats.moves, `seed ${seed}`).toBe(0);
  });

  it('GET /stats counts the wait in the room queue, in ms', async () => {
    // A move sent while the room is still busy starting the hand (its store write held open) waits in the queue.
    // Only the clock behind performance.now() is fake, so 500 ms "pass" exactly while the move waits.
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      // A seed whose first decision is a discard: a move that reaches all 4 seats.
      let n = 0;
      while (!legalActions(dealHand(startMatch(`net-stats-queue-${n}`))).some((a) => a.type === 'discard')) n++;
      const seed = `net-stats-queue-${n}`;
      const first = legalActions(dealHand(startMatch(seed))).find((a) => a.type === 'discard')!;

      let release!: () => void;
      let startCalled!: () => void;
      const called = new Promise<void>((r) => (startCalled = r));
      const store: Store = {
        start: () => {
          startCalled();
          return new Promise<void>((r) => (release = r));
        },
        append: async () => {},
        finish: async () => {},
        live: async () => [],
        get: async () => null,
        ping: () => ({ redis: Promise.resolve(), postgres: Promise.resolve() }),
        visit: async () => {},
        close: async () => {},
      };
      server = await startServer({ port: 0, newSeed: () => seed, store });
      const cs: Client[] = [];
      for (const i of [0, 1, 2, 3]) {
        const c = new Client(server.port);
        clients.push(c);
        await c.open();
        const code = cs[0]?.msgs.find((m) => m.type === 'joined');
        c.send(i === 0 ? { type: 'create', name: 'p0' } : { type: 'join', code: (code as { code: string }).code, name: `p${i}` });
        if (i < 3) await c.waitFor((m) => m.type === 'joined');
        cs.push(c);
      }
      await called; // the 4th join is starting the hand, and its store write is held
      const { seat, ...action } = first;
      cs[seat]!.send({ type: 'act', seq: 1, action }); // queued behind the start
      await spin();
      vi.advanceTimersByTime(500);
      release();
      await Promise.all(cs.map((c) => c.waitFor((m) => m.type === 'state' && m.seq === 2)));
      const stats = (await (await fetch(`http://localhost:${server.port}/stats`)).json()) as Record<string, number>;
      expect(stats.moves, `seed ${seed}`).toBe(1);
      // 500 ms in the queue, plus the move itself (no fake time passes during it). Microseconds would read 500000.
      expect(stats.max, `seed ${seed}`).toBeGreaterThanOrEqual(500);
      expect(stats.max, `seed ${seed}`).toBeLessThan(501);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a killed connection is played by the bot, and resume gives the seat back', async () => {
    const seed = 'net-2';
    const cs = await table(await boot(seed));
    const [c0, c1, c2, c3] = cs as [Client, Client, Client, Client];
    const token = c2.msgs.find((m) => m.type === 'joined')!;
    if (token.type !== 'joined') throw new Error('unreachable');

    // Seat 2 drops before doing anything; the other three play on.
    c2.ws.terminate();
    for (const c of [c0, c1, c3]) {
      c.auto = true;
      const s = c.states().at(-1)!;
      if (s.view.legal.length) c.act(s);
    }
    // Wait until the bot has made two moves for seat 2.
    const botMoves = (n: number) => (m: ServerMsg) =>
      m.type === 'state' && c0.states().filter((s) => s.event && 'seat' in s.event && s.event.seat === 2).length >= n;
    await c0.waitFor((m) => botMoves(2)(m) || isOver(m));
    expect(c0.states().some((s) => s.event && 'seat' in s.event && s.event.seat === 2), `seed ${seed}: the bot never moved for seat 2`).toBe(true);

    // Seat 2 comes back with its token and plays the rest itself.
    const back = await connect(server!.port);
    back.send({ type: 'resume', token: token.token });
    const view = await back.waitFor((m) => m.type === 'state');
    if (view.type !== 'state') throw new Error('unreachable');
    expect(view.view.seat, `seed ${seed}`).toBe(2);
    expect(view.event).toBeNull();
    back.auto = true;
    // The latest state, not `view`: a newer one can arrive in the same network chunk, before auto was on.
    const now = back.states().at(-1)!;
    if (now.view.legal.length) back.act(now);
    else if (now.match.ready) back.send({ type: 'ready' }); // came back between hands: the others are waiting on it
    await back.waitFor((m) => m.type === 'state' && m.view.phase.kind === 'over' && back.msgs.indexOf(m) > back.msgs.indexOf(view));
  });

  it('when every human drops mid-hand, the bots finish it and the room closes', async () => {
    const cs = await table(await boot('net-3', undefined, undefined, undefined, 0));
    for (const c of cs) c.ws.terminate();
    await Promise.all(cs.map((c) => c.closed));
    // No sleep: the room closes once its bots finish, so poll the event loop, not the clock.
    for (let i = 0; i < 10_000 && server!.rooms.size > 0; i++) await new Promise((r) => setImmediate(r));
    expect(server!.rooms.size).toBe(0);
  });
});

describe('untrusted input', () => {
  it('rejects junk and acting outside a room', async () => {
    const c = await connect(await boot('net-4'));
    c.send('{not json');
    c.send({ type: 'act', seq: 1, action: { type: 'pass' } });
    c.send({ type: 'join', code: 'ZZZZZ', name: 'x' });
    c.send({ type: 'create', name: '' });
    c.send({ type: 'nope' });
    await c.waitFor(() => c.msgs.filter(errorMsg).length === 5);
    expect(c.msgs.map((m) => m.type === 'error' && m.reason)).toEqual([
      'not JSON', 'join a room first', 'no room with that code', 'name must be 1-20 characters', 'unknown message type',
    ]);
  });

  it('ignores a seat sent by the client: nobody can act for someone else', async () => {
    const cs = await table(await boot('net-5'));
    const s = cs.flatMap((c) => c.states().at(-1)!).find((x) => x.view.legal.length)!;
    const deciding = s.view.seat;
    const other = cs.find((_, i) => i !== deciding)!;
    const a = chooseAction(s.view); // a legal move, for the deciding seat
    other.send({ type: 'act', seq: s.seq, action: { ...a } }); // carries seat: deciding
    const e = await other.waitFor(errorMsg);
    expect(e.type === 'error' && e.reason).toMatch(/^illegal/);
    expect(cs[deciding]!.states().at(-1)!.seq).toBe(s.seq); // nothing happened
  });

  it('one socket can only be in one room', async () => {
    const c = await connect(await boot('net-7'));
    c.send({ type: 'create', name: 'a' });
    await c.waitFor((m) => m.type === 'joined');
    c.send({ type: 'create', name: 'a' });
    const e = await c.waitFor(errorMsg);
    expect(e.type === 'error' && e.reason).toBe('already in a room');
    expect(server!.rooms.size).toBe(1);
  });

  it('a failed join leaves the socket free to join or create another room', async () => {
    const port = await boot('net-9');
    const cs = await table(port); // a full room, hand started
    const late = await connect(port);
    const code = cs[0]!.msgs.find((m) => m.type === 'joined');
    late.send({ type: 'join', code: code?.type === 'joined' ? code.code : '', name: 'late' });
    const e = await late.waitFor(errorMsg);
    expect(e.type === 'error' && e.reason).toBe('the match has already started');
    late.send({ type: 'create', name: 'late' });
    const j = await late.waitFor((m) => m.type === 'joined' || (m !== e && errorMsg(m)));
    expect(j.type === 'error' ? j.reason : j.type).toBe('joined');
  });

  it('drops a connection that stops answering pings, and its seat shows as away', async () => {
    // A 50 ms heartbeat: the test waits for the server to act, never for a fixed time.
    const port = await boot('net-8', 50);
    const silent = await connect(port, { autoPong: false });
    const live = await connect(port);
    silent.send({ type: 'create', name: 'silent' });
    const j = await silent.waitFor((m) => m.type === 'joined');
    live.send({ type: 'join', code: j.type === 'joined' ? j.code : '', name: 'live' });
    await live.waitFor((m) => m.type === 'lobby' && m.seats.length === 2);
    expect(await silent.closed).toBe(1006); // terminated by the server, no close handshake
    // The lobby shows the dropped seat as away; the answering client was never dropped.
    await live.waitFor((m) => m.type === 'lobby' && m.seats[0]!.connected === false);
    expect(live.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('closes a connection that sends an oversized message', async () => {
    const c = await connect(await boot('net-6'));
    c.send('x'.repeat(10_000));
    expect(await c.closed).toBe(1009); // "message too big"
  });
});

describe('limits', () => {
  /** The rate limit's clock, moved only by the test. */
  let clock = 0;
  const reasons = (c: Client) => c.msgs.flatMap((m) => (m.type === 'error' ? [m.reason] : []));

  it('a burst of 20 gets through, the rest are dropped with one "slow down"', async () => {
    clock = 0;
    const c = await connect(await boot('lim-1', undefined, () => clock));
    for (let i = 0; i < 30; i++) c.send('junk');
    await c.waitFor((m) => m.type === 'error' && m.reason === 'slow down');
    await spin();
    expect(reasons(c)).toEqual([...Array(20).fill('not JSON'), 'slow down']);
    expect(c.ws.readyState).toBe(WebSocket.OPEN); // 10 drops: far from a close
  });

  it('an idle socket saves up 20 at most, not a minute of refills', async () => {
    clock = 0;
    const c = await connect(await boot('lim-4', undefined, () => clock));
    clock += 60_000;
    for (let i = 0; i < 30; i++) c.send('junk');
    await c.waitFor((m) => m.type === 'error' && m.reason === 'slow down');
    await spin();
    expect(reasons(c)).toEqual([...Array(20).fill('not JSON'), 'slow down']);
  });

  it('refills at 5 a second, and a new streak warns again', async () => {
    clock = 0;
    const c = await connect(await boot('lim-2', undefined, () => clock));
    for (let i = 0; i < 21; i++) c.send('junk');
    await c.waitFor(() => reasons(c).length === 21);
    clock += 1000;
    for (let i = 0; i < 6; i++) c.send('junk');
    await c.waitFor(() => reasons(c).length === 27);
    await spin();
    expect(reasons(c).slice(21)).toEqual([...Array(5).fill('not JSON'), 'slow down']);
  });

  it('a flood closes that socket (1008); the other player in the room plays on', async () => {
    clock = 0;
    const { lines, log } = capture();
    const port = await boot('lim-3', undefined, () => clock, log);
    const flood = await connect(port);
    const other = await connect(port);
    flood.send({ type: 'create', name: 'flood' });
    const j = await flood.waitFor((m) => m.type === 'joined');
    other.send({ type: 'join', code: j.type === 'joined' ? j.code : '', name: 'other' });
    await other.waitFor((m) => m.type === 'joined');
    for (let i = 0; i < 19 + 49; i++) flood.send('junk'); // the create used a token: 19 pass, 49 dropped
    await flood.waitFor((m) => m.type === 'error' && m.reason === 'slow down');
    await spin();
    expect(flood.ws.readyState).toBe(WebSocket.OPEN); // 49 in a row: still open
    flood.send('junk'); // the 50th
    expect(await flood.closed).toBe(1008);
    // Logged once at the close, not once per dropped message.
    expect(lines.filter((l) => l.msg === 'limit hit')).toEqual([expect.objectContaining({ level: WARN, limit: 'rate', ip: expect.any(String) })]);
    other.send({ type: 'fillBots' });
    await other.waitFor((m) => m.type === 'state');
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe('per-IP and room limits', () => {
  /** Small limits; a lobby seat is let go at once, so a room closes as soon as its players leave. */
  let lines: Line[] = [];
  const hits = () => lines.filter((l) => l.msg === 'limit hit').map(({ level, limit, ip }) => ({ level, limit, ip }));
  const bootLimits = async (limits: Limits, trustProxy = 1) => {
    const c = capture();
    lines = c.lines;
    server = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0, lobbyHoldMs: 0 }, limits, trustProxy, log: c.log });
    return server.port;
  };
  /** A client that looks like it comes from `ip`, through a proxy that appended it (anything left of it is the client's own). */
  const from = (port: number, ip: string, spoofed?: string) =>
    connect(port, { headers: { 'x-forwarded-for': spoofed ? `${spoofed}, ${ip}` : ip } });
  const create = async (c: Client) => {
    c.send({ type: 'create', name: 'x' });
    return c.waitFor((m) => m.type === 'joined' || m.type === 'error');
  };
  const reason = (m: ServerMsg) => (m.type === 'error' ? m.reason : m.type);
  /** Waits until the server has seen `c` close (its close handler runs in a later turn). */
  const gone = async (c: Client) => {
    c.ws.close();
    await c.closed;
    await spin();
  };

  it('sockets per IP: the one over is told why and closed; other IPs and the first sockets are untouched', async () => {
    const port = await bootLimits({ connsPerIp: 2, roomsPerIp: 9, rooms: 9 });
    const a1 = await from(port, '1.1.1.1');
    const a2 = await from(port, '1.1.1.1', '9.9.9.9'); // a faked entry left of the proxy's doesn't change the IP
    const a3 = await from(port, '1.1.1.1', '8.8.8.8');
    expect(reason(await a3.waitFor(errorMsg))).toBe('too many connections from your network');
    expect(await a3.closed).toBe(1008);
    expect(hits()).toEqual([{ level: WARN, limit: 'connsPerIp', ip: '1.1.1.1' }]);
    const b = await from(port, '2.2.2.2');
    expect(reason(await create(b))).toBe('joined');
    expect([a1, a2].map((c) => c.ws.readyState)).toEqual([WebSocket.OPEN, WebSocket.OPEN]);
    expect(reason(await create(a1))).toBe('joined');
    // A freed slot can be used again.
    await gone(a2);
    const a4 = await from(port, '1.1.1.1');
    expect(reason(await create(a4))).toBe('joined');
  });

  it('with TRUST_PROXY 2 (a CDN, then a load balancer) the IP is the second entry from the right', async () => {
    const port = await bootLimits({ connsPerIp: 1, roomsPerIp: 9, rooms: 9 }, 2);
    const via = (h: string) => connect(port, { headers: { 'x-forwarded-for': h } });
    await via('9.9.9.9, 1.1.1.1, 10.0.0.1'); // faked, client (written by the CDN), CDN (written by the balancer)
    const again = await via('8.8.8.8, 1.1.1.1, 10.0.0.2'); // same client through another CDN node
    expect(await again.closed).toBe(1008);
    const other = await via('1.1.1.2, 10.0.0.1');
    expect(reason(await create(other))).toBe('joined');
  });

  it('with TRUST_PROXY 0 the header is ignored: one machine is one IP however it fakes it', async () => {
    const port = await bootLimits({ connsPerIp: 2, roomsPerIp: 9, rooms: 9 }, 0);
    await from(port, '1.1.1.1');
    await from(port, '2.2.2.2');
    const c = await from(port, '3.3.3.3');
    expect(await c.closed).toBe(1008);
  });

  it('open rooms per IP: create is refused, but joining by code still works, and a closed room frees the slot', async () => {
    const port = await bootLimits({ connsPerIp: 9, roomsPerIp: 2, rooms: 9 });
    const [a1, a2, a3] = [await from(port, '1.1.1.1'), await from(port, '1.1.1.1'), await from(port, '1.1.1.1')];
    const j = await create(a1);
    expect(reason(await create(a2))).toBe('joined');
    expect(reason(await create(a3))).toBe('you already have 2 open rooms');
    expect(hits()).toEqual([{ level: WARN, limit: 'roomsPerIp', ip: '1.1.1.1' }]);
    a3.send({ type: 'join', code: j.type === 'joined' ? j.code : '', name: 'y' });
    expect(reason(await a3.waitFor((m) => m.type === 'joined'))).toBe('joined');
    expect(reason(await create(await from(port, '2.2.2.2')))).toBe('joined'); // other IPs aren't counted
    await gone(a2); // its room is now empty, so it closes after the lobby hold (a timer: a fixed spin lost that race on CI)
    await until(() => server!.rooms.openBy('1.1.1.1') === 1);
    const a4 = await from(port, '1.1.1.1');
    expect(reason(await create(a4))).toBe('joined');
  });

  it('open rooms on the server: create says full, joining still works', async () => {
    const port = await bootLimits({ connsPerIp: 9, roomsPerIp: 9, rooms: 2 });
    const j = await create(await from(port, '1.1.1.1'));
    await create(await from(port, '2.2.2.2'));
    const late = await from(port, '3.3.3.3');
    expect(reason(await create(late))).toBe('the server is full, try again later');
    expect(hits()).toEqual([{ level: WARN, limit: 'rooms', ip: '3.3.3.3' }]);
    late.send({ type: 'join', code: j.type === 'joined' ? j.code : '', name: 'late' });
    expect(reason(await late.waitFor((m) => m.type === 'joined'))).toBe('joined');
    expect(server!.rooms.size).toBe(2);
  });
});

describe('GET /health', () => {
  const health = async (port: number) => {
    const r = await fetch(`http://localhost:${port}/health`);
    return { status: r.status, body: await r.json() };
  };

  it('without a store: 200, ok', async () => {
    expect(await health(await boot('health-1'))).toEqual({ status: 200, body: { ok: true } });
  });

  it('a ping that never answers counts as down, so the check itself never hangs', async () => {
    // A short real timeout (20 ms) instead of a fake clock: faking setTimeout also stops fetch's own timers.
    // The one real timer wait in the server tests, allowed as an exception to the no-real-waits rule (phase 11).
    const store = {
      live: async () => [],
      ping: () => ({ redis: new Promise<void>(() => {}), postgres: Promise.resolve() }),
    } as unknown as Store; // only what startServer and /health call
    server = await startServer({ port: 0, store, pingTimeoutMs: 20 });
    expect(await health(server.port)).toEqual({ status: 200, body: { ok: true, redis: 'down', postgres: 'up' } });
  });
});

describe('logs', () => {
  it('errors go to the report hook (Sentry in main.ts) with their own Error; info lines do not', async () => {
    const reports: { err: Error; fields: Record<string, unknown> }[] = [];
    const lines: Line[] = [];
    const log = makeLogger('info', (err, fields) => reports.push({ err, fields }), { write: (s: string) => lines.push(JSON.parse(s) as Line) });
    const store = {
      start: async () => {},
      append: async () => {
        throw new Error('disk full');
      },
      live: async () => [],
    } as unknown as Store; // only what a hand's first move calls
    server = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0 }, newSeed: () => 'log-2', store, log });
    const c = await connect(server.port);
    c.send({ type: 'create', name: 'me' });
    const j = await c.waitFor((m) => m.type === 'joined');
    c.send({ type: 'fillBots' });
    await c.waitFor((m) => m.type === 'state');
    c.auto = true;
    const first = c.states().at(-1)!;
    if (first.view.legal.length) c.act(first); // else a bot moves first: its append fails just the same
    await vi.waitFor(() => expect(reports.length).toBeGreaterThan(0));
    expect(lines.some((l) => l.msg === 'room created')).toBe(true); // an info line was written, and not reported
    for (const r of reports) {
      expect(r.err.message).toBe('disk full');
      expect(r.fields).toEqual({ room: j.type === 'joined' ? j.code : '' });
    }
  });

  it('an error inside a room is logged with its room code, and the room carries on answering', async () => {
    const { lines, log } = capture();
    const store = {
      start: async () => {},
      append: async () => {
        throw new Error('disk full');
      },
      live: async () => [],
    } as unknown as Store; // only what a hand's first move calls
    server = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0 }, newSeed: () => 'log-1', store, log });
    const c = await connect(server.port);
    c.send({ type: 'create', name: 'me' });
    const j = await c.waitFor((m) => m.type === 'joined');
    c.send({ type: 'fillBots' });
    await c.waitFor((m) => m.type === 'state');
    c.auto = true;
    const first = c.states().at(-1)!;
    if (first.view.legal.length) c.act(first); // else a bot moves first: its append fails just the same // whoever moves first, the append fails
    await vi.waitFor(() => expect(lines.some((l) => l.level === ERROR)).toBe(true));
    const e = lines.find((l) => l.level === ERROR)!;
    expect(e).toMatchObject({ msg: 'room job failed', room: j.type === 'joined' ? j.code : '', err: { message: 'disk full' } });
    expect(e.err).toHaveProperty('stack');
    c.send('junk');
    await c.waitFor((m) => m.type === 'error' && m.reason === 'not JSON');
  });
});

describe('allowed origins', () => {
  /** Resolves with the HTTP status of a refused upgrade, or 'open'. */
  const tryOpen = (port: number, origin?: string) =>
    new Promise<number | 'open'>((done) => {
      const ws = new WebSocket(`ws://localhost:${port}`, origin ? { origin } : {});
      ws.once('open', () => {
        ws.terminate();
        done('open');
      });
      ws.once('unexpected-response', (_req, res) => done(res.statusCode ?? 0));
    });

  it('with a list: only those sites, plus clients that send no Origin; others get 403', async () => {
    const { lines, log } = capture();
    server = await startServer({ port: 0, allowedOrigins: ['https://mahjong.example', 'http://localhost:5173'], log });
    expect(await tryOpen(server.port, 'https://mahjong.example')).toBe('open');
    expect(await tryOpen(server.port, 'http://localhost:5173')).toBe('open');
    expect(await tryOpen(server.port)).toBe('open');
    expect(await tryOpen(server.port, 'https://evil.example')).toBe(403);
    expect(await tryOpen(server.port, 'https://mahjong.example.evil.example')).toBe(403); // exact match, not a prefix
    expect(lines.filter((l) => l.msg === 'origin refused').map((l) => l.origin)).toEqual(['https://evil.example', 'https://mahjong.example.evil.example']);
  });

  it('without a list: any site', async () => {
    server = await startServer({ port: 0 });
    expect(await tryOpen(server.port, 'https://evil.example')).toBe('open');
  });
});
