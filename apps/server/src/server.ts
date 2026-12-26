/**
 * Phase 4: the WebSocket layer. One connection = one player. It parses each message,
 * hands it to that player's room, and pings every connection to notice dead ones.
 * Phase 6: the same port answers plain HTTP for finished games, and live games come back from Redis at start.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseClientMsg, type ServerMsg } from './protocol.js';
import type { Conn, Room, Timings } from './room.js';
import { RoomManager } from './rooms.js';
import { log as defaultLog, type Logger } from './log.js';
import type { Store } from './store.js';

/** A check that hasn't answered in this long counts as down: a reconnecting Redis holds commands instead of failing them. */
const PING_TIMEOUT_MS = 1000;
const upOrDown = (p: Promise<unknown>, timeoutMs: number): Promise<'up' | 'down'> =>
  new Promise((done) => {
    const t = setTimeout(() => done('down'), timeoutMs);
    p.then(() => done('up'), () => done('down')).finally(() => clearTimeout(t));
  });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * GET /games/:id, one finished game. Read-only and public, so any page may read it (CORS *). There's no list:
 * it would show everyone's names to everyone.
 * Phase 7: GET /stats, the move latency of every player move since the server started, in ms.
 * Phase 11: GET /health for the host. 200 whenever the process answers: restarting it can't fix a database,
 * so the databases are only reported in the body.
 * Phase 13: POST /visits adds one visitor. Nothing here gives the total back: it's private.
 */
const serveHttp = async (req: IncomingMessage, res: ServerResponse, store: Store | null, rooms: RoomManager, pingTimeoutMs: number, fromOurPage: (origin?: string) => boolean): Promise<void> => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(body));
  };
  const path = (req.url ?? '/').split('?')[0]!; // not `new URL`: it throws on a target like `//`, and one such request took the server down
  const id = /^\/games\/([^/]+)$/.exec(path)?.[1];
  try {
    if (req.method === 'GET' && path === '/stats') {
      const h = rooms.moveLatency;
      const ms = (us: number) => us / 1000;
      return send(200, { moves: h.count, p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), p99: ms(h.percentile(99)), max: ms(h.max) });
    }
    if (req.method === 'GET' && path === '/health') {
      if (!store) return send(200, { ok: true });
      const { redis, postgres } = store.ping();
      const [r, p] = await Promise.all([redis, postgres].map((p) => upOrDown(p, pingTimeoutMs)));
      return send(200, { ok: true, redis: r, postgres: p });
    }
    if (req.method === 'POST' && path === '/visits' && store) {
      if (!fromOurPage(req.headers.origin)) return send(403, { error: 'not from this page' });
      await store.visit();
      return send(200, { ok: true });
    }
    if (req.method !== 'GET' || !store) return send(404, { error: 'not found' });
    const game = id && UUID.test(id) ? await store.get(id) : null;
    if (game) return send(200, game);
    send(404, { error: id ? 'no game with that id' : 'not found' });
  } catch (e) {
    rooms.log.error({ err: e, method: req.method, path }, 'http request failed');
    send(500, { error: 'server error' });
  }
};

const HEARTBEAT_MS = 10_000;
/** On shutdown, how long a socket gets to answer the close before it's cut. Hosts allow about 10 s in all. */
const CLOSE_WAIT_MS = 1000;
/** Our biggest client message is well under this; ws would otherwise accept 100 MiB. */
const MAX_MESSAGE_BYTES = 4096;
/** Phase 11: per-connection token bucket. A human sends about one message every few seconds. */
const RATE_BURST = 20;
const RATE_PER_SEC = 5;
/** Messages dropped in a row before the socket is closed (1008). */
const RATE_CLOSE_AFTER = 50;

/** Phase 11. Per IP: a household behind one router, a few tabs each, plus sockets lingering until the heartbeat clears them. */
export interface Limits {
  connsPerIp: number;
  /** Rooms that IP created and that are still open. */
  roomsPerIp: number;
  /** Open rooms, whole server: 800 tables is what the phase 7 load test held. */
  rooms: number;
}
export const DEFAULT_LIMITS: Limits = { connsPerIp: 16, roomsPerIp: 4, rooms: 800 };

/**
 * Phase 11: with `trustProxy` proxies in front (the host's), the client is the X-Forwarded-For entry the outermost
 * one added, counting from the right. Anything left of it was written by the client and can be faked.
 */
const clientIp = (req: IncomingMessage, trustProxy: number): string => {
  const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return (trustProxy > 0 && (hops.at(-trustProxy) ?? hops[0])) || req.socket.remoteAddress || 'unknown';
};

export interface RunningServer {
  port: number;
  rooms: RoomManager;
  close(): Promise<void>;
}

export interface ServerOptions {
  /** 0 = any free port (tests). */
  port: number;
  timings?: Timings;
  newSeed?: () => string;
  /** How often every connection is pinged. Tests use a short one. */
  heartbeatMs?: number;
  /** Phase 6: Redis + Postgres. None = games live only in memory, and there's no HTTP data. */
  store?: Store;
  /** The clock (ms) the rate limit reads. Tests pass one they move by hand. */
  now?: () => number;
  limits?: Limits;
  /** How many proxies sit in front of the server (TRUST_PROXY). 0: the socket's own address is the client's. */
  trustProxy?: number;
  /** GET /health: how long a database ping gets. Tests use a short one. */
  pingTimeoutMs?: number;
  /** Phase 11: where logs go. Tests pass one that keeps them. */
  log?: Logger;
  /**
   * Phase 11 (ALLOWED_ORIGINS): the sites whose pages may open a socket. None = any (local dev).
   * A socket with no Origin (k6, scripts) is let in: only browsers send one, and anything else could fake it.
   */
  allowedOrigins?: string[];
}

export const startServer = async ({
  port, timings, newSeed, heartbeatMs = HEARTBEAT_MS, store, now = () => performance.now(), limits = DEFAULT_LIMITS, trustProxy = 0, pingTimeoutMs = PING_TIMEOUT_MS, log = defaultLog, allowedOrigins,
}: ServerOptions): Promise<RunningServer> => {
  const rooms = new RoomManager(timings, newSeed, store, log);
  /** Open sockets per client IP. */
  const conns = new Map<string, number>();
  if (store) rooms.restore(await store.live()); // before listening: a resume can't arrive ahead of its room
  const fromOurPage = (origin?: string) => !allowedOrigins || !origin || allowedOrigins.includes(origin);
  const http = createServer((req, res) => void serveHttp(req, res, store ?? null, rooms, pingTimeoutMs, fromOurPage));
  const wss = new WebSocketServer({
    server: http,
    maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: ({ origin }: { origin?: string }, done: (ok: boolean, status?: number) => void) => {
      const ok = fromOurPage(origin);
      if (!ok) log.warn({ origin }, 'origin refused');
      done(ok, 403);
    },
  });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (ws, req) => {
    // Without a listener, a socket error (e.g. an oversized message) would crash the whole process.
    ws.on('error', () => ws.terminate());
    const ip = clientIp(req, trustProxy);
    conns.set(ip, (conns.get(ip) ?? 0) + 1);
    log.debug({ ip }, 'socket open');
    ws.on('close', () => {
      log.debug({ ip }, 'socket closed');
      const n = conns.get(ip)! - 1;
      if (n) conns.set(ip, n);
      else conns.delete(ip);
    });
    // Accepted, then closed: a refused upgrade would look like a network fault to the page, with no reason shown.
    if (conns.get(ip)! > limits.connsPerIp) {
      log.warn({ limit: 'connsPerIp', ip }, 'limit hit');
      ws.send(JSON.stringify({ type: 'error', reason: 'too many connections from your network' } satisfies ServerMsg));
      return ws.close(1008, 'too many connections');
    }
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    /** The room this socket sits in, or has asked to join. */
    let room: Room | undefined;
    /** A create/join/resume is waiting for the room's answer: `joined` keeps the room, an error drops it. */
    let asking = false;
    const conn: Conn = {
      send: (m: ServerMsg) => {
        if (asking && (m.type === 'joined' || m.type === 'error')) {
          asking = false;
          if (m.type === 'error') room = undefined; // e.g. full or already started: free to try another
        }
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
      },
      close: () => ws.close(),
    };
    /** Straight to the socket, not `conn.send`: these aren't the room's answer to a join it may still be working on. */
    const err = (reason: string) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', reason } satisfies ServerMsg)); };

    let tokens = RATE_BURST;
    let last = now();
    let dropped = 0;

    ws.on('message', (data, isBinary) => {
      const t = now();
      tokens = Math.min(RATE_BURST, tokens + ((t - last) / 1000) * RATE_PER_SEC);
      last = t;
      if (tokens < 1) {
        if (dropped++ === 0) err('slow down'); // once per streak, so the flood isn't echoed back
        if (dropped === RATE_CLOSE_AFTER) {
          log.warn({ limit: 'rate', ip }, 'limit hit');
          ws.close(1008, 'too many messages');
        }
        return; // not even parsed
      }
      tokens--;
      dropped = 0;
      const m = parseClientMsg(isBinary ? '' : data.toString());
      if (typeof m === 'string') return err(m);
      if (m.type === 'create' || m.type === 'join' || m.type === 'resume') {
        if (room) return err('already in a room');
        const full = m.type !== 'create' ? null : rooms.size >= limits.rooms ? 'rooms' : rooms.openBy(ip) >= limits.roomsPerIp ? 'roomsPerIp' : null;
        if (full) {
          log.warn({ limit: full, ip }, 'limit hit');
          return err(full === 'rooms' ? 'the server is full, try again later' : `you already have ${limits.roomsPerIp} open rooms`);
        }
        room = m.type === 'create' ? rooms.create(ip) : m.type === 'join' ? rooms.get(m.code) : rooms.forToken(m.token);
        if (!room) return err(m.type === 'join' ? 'no room with that code' : 'unknown token');
        asking = true;
        if (m.type === 'resume') room.resume(m.token, conn);
        else room.join(m.name, conn);
        return;
      }
      if (!room) return err('join a room first');
      if (m.type === 'fillBots') room.fillBots(conn);
      else if (m.type === 'ready') room.readyUp(conn);
      else room.act(conn, m.seq, m.action);
    });
    ws.on('close', () => room?.disconnect(conn));
  });

  // A laptop lid closing sends nothing: a connection that misses one ping is treated as gone.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, heartbeatMs);
  wss.on('close', () => clearInterval(beat));

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, () =>
      resolve({
        port: (http.address() as AddressInfo).port,
        rooms,
        close: async () => {
          const stopped = new Promise<void>((done) => http.close(() => done())); // no new connections from here on
          await rooms.stopAll(); // the job in progress finishes (its move saved, then sent); queued ones are dropped
          // Phase 11: 1012 "service restart", so the page reconnects and resumes. A socket that doesn't answer is cut.
          await Promise.all([...wss.clients].map((ws) => new Promise<void>((done) => {
            const cut = setTimeout(() => ws.terminate(), CLOSE_WAIT_MS);
            ws.once('close', () => {
              clearTimeout(cut);
              done();
            });
            ws.close(1012, 'server restarting');
          })));
          await new Promise<void>((done) => wss.close(() => done()));
          http.closeAllConnections();
          await stopped;
        },
      }),
    );
  });
};
