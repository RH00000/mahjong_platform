/**
 * Phase 4: the WebSocket layer. One connection = one player. It parses each message,
 * hands it to that player's room, and pings every connection to notice dead ones.
 */
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseClientMsg, type ServerMsg } from './protocol.js';
import type { Conn, Room, Timings } from './room.js';
import { RoomManager } from './rooms.js';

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
}

export const startServer = ({ port, timings, newSeed, heartbeatMs = HEARTBEAT_MS }: ServerOptions): Promise<RunningServer> => {
  const rooms = new RoomManager(timings, newSeed);
  const wss = new WebSocketServer({ port, maxPayload: MAX_MESSAGE_BYTES });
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
    wss.once('error', reject);
    wss.once('listening', () =>
      resolve({
        port: (wss.address() as AddressInfo).port,
        rooms,
        close: () =>
          new Promise<void>((done) => {
            for (const ws of wss.clients) ws.terminate();
            wss.close(() => done());
          }),
      }),
    );
  });
};
