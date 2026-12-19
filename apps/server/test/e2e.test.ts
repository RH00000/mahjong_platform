/** Phase 4 "done when": real sockets, a full hand, and a killed connection handed to the bot. */
import { chooseAction, dealHand, legalActions, startMatch } from '@mahjong/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerMsg } from '../src/protocol.js';
import { DEFAULT_TIMINGS } from '../src/room.js';
import { startServer, type RunningServer } from '../src/server.js';
import type { Store } from '../src/store.js';
import { Client, errorMsg, isOver } from './net.js';

/** Lets the server read what the clients sent (sockets are handled in later event-loop turns). */
const spin = async () => {
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
};

let server: RunningServer | null = null;
let clients: Client[] = [];

const boot = async (seed: string, heartbeatMs?: number) => {
  // Bots don't wait: the killed seat's moves come at once.
  server = await startServer({ port: 0, timings: { ...DEFAULT_TIMINGS, botMs: 0 }, newSeed: () => seed, heartbeatMs });
  return server.port;
};
const connect = async (port: number, opts?: { autoPong?: boolean }) => {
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
    const port = await boot(seed);
    const cs = await table(port);
    const joined = cs[0]!.msgs.find((m) => m.type === 'joined');
    if (joined?.type !== 'joined') throw new Error('unreachable');
    const room = server!.rooms.get(joined.code)!;
    // Nobody moves: every seat drops, so the bots play the whole match at once.
    for (const c of cs) c.ws.terminate();
    await spin();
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
        list: async () => [],
        get: async () => null,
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
    const cs = await table(await boot('net-3'));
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
