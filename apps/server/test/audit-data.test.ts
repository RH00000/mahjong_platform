/**
 * Audit, area DATA: what happens to a match when Redis or Postgres fails for a moment.
 * The first half drives rooms on fake timers with an in-memory Store that rejects one chosen call.
 * The second half uses the real databases through a TCP proxy that can cut the link.
 */
import { randomUUID } from 'node:crypto';
import { connect as dial, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { chooseAction, type Action } from '@mahjong/engine';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { log, makeLogger } from '../src/log.js';
import type { ClientAction, ServerMsg } from '../src/protocol.js';
import { replayMatch } from '../src/replay.js';
import { DEFAULT_TIMINGS, type Conn, type Room, type Timings } from '../src/room.js';
import { RoomManager } from '../src/rooms.js';
import { startServer, type RunningServer } from '../src/server.js';
import { openStore, type FinishedMatch, type Store } from '../src/store.js';
import { Client, isMatchOver, type StateMsg } from './net.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong_test';
const REDIS = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';

const T = DEFAULT_TIMINGS;

// ---- One rejected write (fake timers) -------------------------------------------------

class FakeConn implements Conn {
  msgs: ServerMsg[] = [];
  send(m: ServerMsg) {
    this.msgs.push(m);
  }
  close() {}
  last(): StateMsg | undefined {
    return this.msgs.filter((m): m is StateMsg => m.type === 'state').at(-1);
  }
  token(): string {
    const j = this.msgs.find((m) => m.type === 'joined');
    if (j?.type !== 'joined') throw new Error('never joined');
    return j.token;
  }
}

/** Keeps nothing but counts. `fail` picks the call (counted from 1 per method) that rejects; every other one works. */
const flakyStore = (fail: { start?: number; append?: number }) => {
  const n = { start: 0, append: 0 };
  const saved: string[] = [];
  const call = async (what: 'start' | 'append') => {
    if (++n[what] === fail[what]) throw new Error(`${what} ${n[what]} rejected`);
  };
  const store: Store = {
    start: () => call('start'),
    append: () => call('append'),
    finish: async (g) => void saved.push(g.id),
    live: async () => [],
    get: async () => null,
    ping: () => ({ redis: Promise.resolve(), postgres: Promise.resolve() }),
    visit: async () => {},
    close: async () => {},
  };
  return { store, n, saved };
};
const settle = async (room: Room, ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  await room.idle();
};
const soloRoom = async (rooms: RoomManager) => {
  const room = rooms.create('1.2.3.4');
  const c = new FakeConn();
  room.join('me', c);
  room.fillBots(c);
  await settle(room);
  return { room, c };
};
/** The human answers everything with the bot's pick until the match is over. */
const playOut = async (room: Room, c: FakeConn) => {
  for (let i = 0; i < 20_000; i++) {
    const s = c.last()!;
    if (s.match.over) return s;
    if (s.view.phase.kind === 'over') room.readyUp(c);
    else if (s.view.legal.length) {
      const { seat: _, ...a } = chooseAction(s.view);
      room.act(c, s.seq, a as ClientAction);
    }
    await settle(room, T.botMs);
  }
  throw new Error('the match never ended');
};

describe('one rejected Redis write', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([['watches', false], ['answers every decision at once', true]])('on a move: the match goes on once Redis is back (the player %s)', async (_, plays) => {
    const frozen: number[] = [];
    for (let k = 1; k <= 20; k++) {
      const { store, n } = flakyStore({ append: k });
      const { room, c } = await soloRoom(new RoomManager(T, () => 'freeze-1', store));
      // 10 minutes: every clock that exists runs out many times over.
      for (let t = 0; t < 10 * 60_000 && n.append <= k; t += 1000) {
        const s = c.last()!;
        if (plays && s.view.legal.length) {
          const { seat: _s, ...a } = chooseAction(s.view);
          room.act(c, s.seq, a as ClientAction);
        }
        await settle(room, 1000);
      }
      expect(n.append, 'the chosen write was reached').toBeGreaterThanOrEqual(k);
      if (n.append === k) frozen.push(k);
      await room.stop();
    }
    expect(frozen, 'seed freeze-1: rejected write number after which no move was ever tried again').toEqual([]);
  });

  it('while the bots finish a match everyone left: the room still closes', async () => {
    const { store } = flakyStore({ append: 5 });
    const rooms = new RoomManager(T, () => 'left-1', store);
    const { room, c } = await soloRoom(rooms);
    room.disconnect(c);
    await settle(room, 60 * 60_000);
    expect({ rooms: rooms.size, heldByThatIp: rooms.openBy('1.2.3.4') }).toEqual({ rooms: 0, heldByThatIp: 0 });
  });

  it('at the start, then the player leaves: the room closes when the lobby hold runs out', async () => {
    const { store } = flakyStore({ start: 1 });
    const rooms = new RoomManager(T, () => 'start-1', store);
    const { room, c } = await soloRoom(rooms);
    expect(c.last(), 'the start failed').toBeUndefined();
    room.disconnect(c);
    await settle(room, 60 * 60_000);
    expect({ rooms: rooms.size, heldByThatIp: rooms.openBy('1.2.3.4') }).toEqual({ rooms: 0, heldByThatIp: 0 });
  });

  it('at the start with 4 players: the 4th to join is told something', async () => {
    const { store } = flakyStore({ start: 1 });
    const room = new RoomManager(T, () => 'start-2', store).create();
    const cs = [0, 1, 2, 3].map(() => new FakeConn());
    cs.forEach((c, i) => room.join(`p${i}`, c));
    await settle(room, 10 * 60_000);
    // A retry (state), an error, or at least the lobby with all 4 seats.
    expect(cs[3]!.msgs.map((m) => m.type).filter((t) => t !== 'joined')).not.toEqual([]);
    room.fillBots(cs[0]!); // the lobby's Start button
    await settle(room);
    expect(cs.map((c) => c.last()?.seq), 'pressed again, it starts for all 4').toEqual([1, 1, 1, 1]);
    await room.stop();
  });

  it('at a rematch: the finished match keeps its replay id, and the room still closes', async () => {
    const { store, saved } = flakyStore({ start: 2 });
    const rooms = new RoomManager(T, () => 'rematch-1', store);
    const { room, c } = await soloRoom(rooms);
    const end = await playOut(room, c);
    expect(saved).toEqual([end.match.id]);
    room.readyUp(c); // the rematch, whose start is rejected
    await settle(room);
    const back = new FakeConn();
    room.resume(c.token(), back); // the player reloads the page
    await settle(room);
    expect(back.last()!.match.over).toBe(true);
    await settle(room, 60 * 60_000);
    expect({ savedReplay: saved.includes(back.last()!.match.id!), rooms: rooms.size }).toEqual({ savedReplay: true, rooms: 0 });
  });

  it('at the end of the match, for a minute: everyone who votes for a rematch is told why it waits', async () => {
    const { store } = flakyStore({});
    store.finish = async () => { throw new Error('Postgres is down'); };
    const rooms = new RoomManager(T, () => 'outage-1', store);
    const { room, c } = await soloRoom(rooms);
    await playOut(room, c);
    room.readyUp(c);
    await settle(room);
    expect(c.msgs.at(-1), 'last, so no state wipes it off the page').toMatchObject({ type: 'error', reason: expect.stringContaining('saving') });
    await settle(room, T.overGraceMs);
    expect(rooms.size).toBe(0);
  });

  it('nothing is left behind by 20 finished matches and 200 abandoned lobbies', async () => {
    const { store, saved } = flakyStore({});
    let i = 0;
    const rooms = new RoomManager(T, () => `leak-${i++}`, store);
    const tokens: string[] = [];
    for (let g = 0; g < 20; g++) {
      const { room, c } = await soloRoom(rooms);
      await playOut(room, c);
      tokens.push(c.token());
      await settle(room, g % 2 ? T.overGraceMs : 0); // half wait for the room to close, half leave at once
      room.disconnect(c);
      await settle(room);
    }
    for (let g = 0; g < 200; g++) {
      const room = rooms.create('5.6.7.8');
      const c = new FakeConn();
      room.join('gone', c);
      room.disconnect(c);
      await settle(room);
      tokens.push(c.token());
    }
    await vi.advanceTimersByTimeAsync(T.lobbyHoldMs);
    expect(saved).toHaveLength(20);
    expect({ rooms: rooms.size, a: rooms.openBy('1.2.3.4'), b: rooms.openBy('5.6.7.8'), timers: vi.getTimerCount() }).toEqual({ rooms: 0, a: 0, b: 0, timers: 0 });
    expect(tokens.filter((t) => rooms.forToken(t))).toEqual([]);
  });
});

// ---- Real databases, with a link we can cut --------------------------------------------

/** A TCP hop in front of a database. */
class Link {
  private pairs = new Set<[Socket, Socket]>();
  private server: Server | null = null;
  port = 0;
  /** Once: let the next RPUSH reach Redis, then cut the connection instead of passing its reply on. */
  loseNextReply = false;
  /** Connections cut by `loseNextReply`. */
  cuts = 0;

  constructor(private readonly target: number) {}

  up(): Promise<void> {
    this.server = createServer((near) => {
      const far = dial(this.target, 'localhost');
      const pair: [Socket, Socket] = [near, far];
      this.pairs.add(pair);
      const drop = () => {
        near.destroy();
        far.destroy();
        this.pairs.delete(pair);
      };
      let swallow = false;
      near.on('data', (d) => {
        if (this.loseNextReply && d.toString().toLowerCase().includes('rpush')) {
          this.loseNextReply = false;
          swallow = true;
        }
        far.write(d);
      });
      far.on('data', (d) => {
        if (swallow) return this.cuts++, drop();
        near.write(d);
      });
      for (const s of pair) s.on('error', drop).on('close', drop);
    });
    return new Promise((done) => this.server!.listen(this.port, () => {
      this.port = (this.server!.address() as AddressInfo).port;
      done();
    }));
  }

  /** Every connection drops and new ones are refused, like a database that is restarting. */
  down(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (!s) return Promise.resolve();
    return new Promise((done) => {
      s.close(() => done());
      for (const pair of this.pairs) for (const x of pair) x.destroy();
    });
  }
}
const through = (url: string, link: Link) => {
  const u = new URL(url);
  u.port = String(link.port);
  return u.toString();
};

describe('real databases, link cut', () => {
  let store: Store;
  let direct: Store;
  let redisLink: Link;
  let pgLink: Link;
  let servers: RunningServer[] = [];
  let clients: Client[] = [];

  beforeEach(async () => {
    redisLink = new Link(Number(new URL(REDIS).port || 6379));
    pgLink = new Link(Number(new URL(DB).port || 5432));
    await redisLink.up();
    await pgLink.up();
    direct = await openStore({ databaseUrl: DB, redisUrl: REDIS });
    store = await openStore({ databaseUrl: through(DB, pgLink), redisUrl: through(REDIS, redisLink) });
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
    await direct.close();
    await redisLink.down();
    await pgLink.down();
  });

  const boot = async (st: Store, newSeed: () => string, timings: Partial<Timings> = {}, logger = log) => {
    let t = 0;
    const s = await startServer({ port: 0, timings: { ...T, botMs: 0, ...timings }, newSeed, store: st, now: () => (t += 1000), log: logger });
    servers.push(s);
    return s;
  };
  const connect = async (port: number) => {
    const c = new Client(port);
    clients.push(c);
    await c.open();
    return c;
  };
  const solo = async (port: number, name = 'me') => {
    const c = await connect(port);
    c.send({ type: 'create', name });
    const j = await c.waitFor((m) => m.type === 'joined');
    if (j.type !== 'joined') throw new Error('unreachable');
    c.send({ type: 'fillBots' });
    await c.waitFor((m) => m.type === 'state');
    return { c, code: j.code, token: j.token };
  };
  const auto = (c: Client) => {
    c.auto = true;
    const s = c.states().at(-1)!;
    if (s.view.legal.length) c.act(s);
  };
  const decision = (c: Client, after = -1) =>
    c.waitFor((m) => m.type === 'state' && m.view.legal.length > 0 && c.msgs.indexOf(m) > after) as Promise<StateMsg>;
  const actionsOf = async (code: string): Promise<Action[]> => (await direct.live()).find((g) => g.code === code)!.actions;

  it('Redis takes a move but its reply is lost: the move is logged once, and the next server starts with every match', async () => {
    let n = 0;
    const s1 = await boot(store, () => `lost-reply-${n++}`);
    const hit = await solo(s1.port);
    const other = await solo(s1.port); // someone else's match, nothing wrong with it
    const d = await decision(hit.c);
    await s1.rooms.get(hit.code)!.idle();
    const before = (await actionsOf(hit.code)).length;
    redisLink.loseNextReply = true;
    hit.c.act(d);
    await hit.c.waitFor((m) => m.type === 'state' && m.seq > d.seq); // the player sees nothing wrong
    await s1.rooms.get(hit.code)!.idle();
    expect(redisLink.cuts).toBe(1);
    const log = await actionsOf(hit.code);
    expect(log.length).toBeGreaterThan(before);
    await s1.close();
    servers = [];

    const s2 = await boot(direct, () => 'unused');
    const back = await connect(s2.port);
    back.send({ type: 'resume', token: other.token });
    expect((await back.waitFor((m) => m.type === 'state' || m.type === 'error')).type).toBe('state');
    expect(() => replayMatch('lost-reply-0', log)).not.toThrow();
  });

  it('Redis restarts between two moves: the match goes on, with every move logged once', async () => {
    const s = await boot(store, () => 'blip-1');
    const { c, code } = await solo(s.port);
    const d = await decision(c);
    await s.rooms.get(code)!.idle();
    await redisLink.down();
    c.act(d);
    await redisLink.up();
    const next = await decision(c, c.msgs.indexOf(d));
    await s.rooms.get(code)!.idle();
    const r = replayMatch('blip-1', await actionsOf(code));
    expect(r.seq).toBe(c.states().at(-1)!.seq);
    expect(next.seq).toBeGreaterThan(d.seq);
  });

  it('Postgres is down when a match ends: the result is saved once it is back, even after a rematch', async () => {
    let n = 0;
    const failed: string[] = [];
    const errors = makeLogger('error', undefined, { write: (l: string) => void (l.includes('room job failed') && failed.push(l)) });
    const s = await boot(store, () => `pg-down-${n++}`, { nextHandMs: 20 }, errors);
    const { c, code } = await solo(s.port);
    await pgLink.down();
    auto(c);
    const first = (await c.waitFor(isMatchOver)) as StateMsg;
    await vi.waitFor(() => expect(failed, 'the save was tried and failed').not.toEqual([]));
    await pgLink.up();
    expect((await direct.live()).map((g) => g.id), 'so far the match is still in Redis').toEqual([first.match.id]);

    c.send({ type: 'ready' }); // rematch
    const second = (await c.waitFor((m) => isMatchOver(m) && (m as StateMsg).match.id !== first.match.id)) as StateMsg;
    await s.rooms.get(code)!.idle();
    expect(await direct.get(second.match.id!), 'Postgres works again: the rematch is saved').not.toBeNull();
    const kept = { postgres: (await direct.get(first.match.id!)) !== null, redis: (await direct.live()).some((g) => g.id === first.match.id) };
    expect(kept.postgres || kept.redis, `first match, seed pg-down-0: ${JSON.stringify(kept)}`).toBe(true);
  });

  it('Postgres drops its idle connections: the server lives, and the next match is saved with the right stacks', async () => {
    const s = await boot(store, () => 'pg-idle-1', { nextHandMs: 20 });
    const { c, code } = await solo(s.port);
    await pgLink.down();
    expect((await fetch(`http://localhost:${s.port}/games/${randomUUID()}`)).status).toBe(500);
    await pgLink.up();
    auto(c);
    const over = (await c.waitFor(isMatchOver)) as StateMsg;
    await s.rooms.get(code)!.idle();
    expect((await direct.get(over.match.id!)) as FinishedMatch).toMatchObject({ seed: 'pg-idle-1', stacks: over.match.stacks });
    expect(await direct.live()).toEqual([]);
  });
});
