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
import type { Store } from './store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * GET /games (the 20 most recent) and GET /games/:id. Read-only and public, so any page may read it (CORS *).
 * Phase 7: GET /stats, the move latency of every player move since the server started, in ms.
 */
const serveHttp = async (req: IncomingMessage, res: ServerResponse, store: Store | null, rooms: RoomManager): Promise<void> => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(body));
  };
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  const id = /^\/games\/([^/]+)$/.exec(path)?.[1];
  try {
    if (req.method === 'GET' && path === '/stats') {
      const h = rooms.moveLatency;
      const ms = (us: number) => us / 1000;
      return send(200, { moves: h.count, p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), p99: ms(h.percentile(99)), max: ms(h.max) });
    }
    if (req.method !== 'GET' || !store) return send(404, { error: 'not found' });
    if (path === '/games') return send(200, await store.list());
    const game = id && UUID.test(id) ? await store.get(id) : null;
    if (game) return send(200, game);
    send(404, { error: id ? 'no game with that id' : 'not found' });
  } catch (e) {
    console.error(`${req.method} ${path}:`, e);
    send(500, { error: 'server error' });
  }
};

const HEARTBEAT_MS = 10_000;
/** Our biggest client message is well under this; ws would otherwise accept 100 MiB. */
const MAX_MESSAGE_BYTES = 4096;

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
}

export const startServer = async ({ port, timings, newSeed, heartbeatMs = HEARTBEAT_MS, store }: ServerOptions): Promise<RunningServer> => {
  const rooms = new RoomManager(timings, newSeed, store);
  if (store) rooms.restore(await store.live()); // before listening: a resume can't arrive ahead of its room
  const http = createServer((req, res) => void serveHttp(req, res, store ?? null, rooms));
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (ws) => {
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
    const err = (reason: string) => conn.send({ type: 'error', reason });

    ws.on('message', (data, isBinary) => {
      const m = parseClientMsg(isBinary ? '' : data.toString());
      if (typeof m === 'string') return err(m);
      if (m.type === 'create' || m.type === 'join' || m.type === 'resume') {
        if (room) return err('already in a room');
        room = m.type === 'create' ? rooms.create() : m.type === 'join' ? rooms.get(m.code) : rooms.forToken(m.token);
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
    // Without a listener, a socket error (e.g. an oversized message) would crash the whole process.
    ws.on('error', () => ws.terminate());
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
          await rooms.stopAll(); // first, so no timer or dropped socket writes to the store after this
          for (const ws of wss.clients) ws.terminate();
          await new Promise<void>((done) => wss.close(() => done()));
          http.closeAllConnections();
          await new Promise<void>((done) => http.close(() => done()));
        },
      }),
    );
  });
};
