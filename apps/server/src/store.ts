/**
 * Phase 6: where games are kept.
 * Redis: each live game's seed, seats and action log (appended move by move), for recovery after a restart.
 * Postgres: one row per finished game, for replays.
 */
import type { Action, Result } from '@mahjong/engine';
import { Redis } from 'ioredis';
import pg from 'pg';

/** A game in progress, as Redis keeps it. Tokens are kept so players' tabs get their seats back. */
export interface LiveGame {
  code: string;
  id: string;
  seed: string;
  seats: { name: string; token: string | null }[];
  actions: Action[];
}

export interface GameSummary {
  id: string;
  code: string;
  players: { name: string; bot: boolean }[];
  finishedAt: string;
}

/** A finished game, as `GET /games/:id` sends it. Everything is public now: the hand is over. */
export interface FinishedGame extends GameSummary {
  seed: string;
  actions: Action[];
  result: Result;
}

export interface Store {
  /** The hand started. */
  start(game: Omit<LiveGame, 'actions'>): Promise<void>;
  append(code: string, action: Action): Promise<void>;
  /** Saves it for good, then forgets the live copy. Safe to repeat. */
  finish(game: Omit<FinishedGame, 'finishedAt'>): Promise<void>;
  live(): Promise<LiveGame[]>;
  /** The 20 most recent. */
  list(): Promise<GameSummary[]>;
  get(id: string): Promise<FinishedGame | null>;
  close(): Promise<void>;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS games (
  id uuid PRIMARY KEY,
  code text NOT NULL,
  seed text NOT NULL,
  players jsonb NOT NULL,
  actions jsonb NOT NULL,
  result jsonb NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now()
)`;

const key = (code: string) => `room:${code}`;
const actionsKey = (code: string) => `room:${code}:actions`;

interface Row {
  id: string;
  code: string;
  seed: string;
  players: GameSummary['players'];
  actions: Action[];
  result: Result;
  finished_at: Date;
}
const summary = (r: Row): GameSummary => ({ id: r.id, code: r.code, players: r.players, finishedAt: r.finished_at.toISOString() });

export const openStore = async (urls: { databaseUrl: string; redisUrl: string }): Promise<Store> => {
  const db = new pg.Pool({ connectionString: urls.databaseUrl });
  const redis = new Redis(urls.redisUrl, { lazyConnect: true });
  // Without listeners a dropped connection crashes the process (pg) or spams "unhandled" (ioredis); both reconnect on their own.
  redis.on('error', (e: Error) => console.error(`redis: ${e.message || e.name}`));
  db.on('error', (e) => console.error(`postgres: ${e.message}`));
  try {
    await redis.connect();
    await db.query(SCHEMA);
  } catch (e) {
    redis.disconnect();
    await db.end();
    throw new Error(`can't reach Postgres/Redis (${(e as Error).message}). Is Docker running? Try: docker compose up -d`);
  }

  return {
    async start({ code, id, seed, seats }) {
      await redis.multi().del(actionsKey(code)).hset(key(code), { id, seed, seats: JSON.stringify(seats) }).exec();
    },
    async append(code, action) {
      await redis.rpush(actionsKey(code), JSON.stringify(action));
    },
    async finish(g) {
      // Postgres first: if the server dies in between, recovery finds the game in Redis and finishes it again.
      await db.query(
        'INSERT INTO games (id, code, seed, players, actions, result) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING',
        [g.id, g.code, g.seed, JSON.stringify(g.players), JSON.stringify(g.actions), JSON.stringify(g.result)],
      );
      await redis.del(key(g.code), actionsKey(g.code));
    },
    async live() {
      const games: LiveGame[] = [];
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', 'room:*', 'COUNT', 100);
        cursor = next;
        for (const k of keys) {
          if (k.endsWith(':actions')) continue;
          const code = k.slice('room:'.length);
          // Both in one transaction, so a move can't land between them.
          const [[, h], [, log]] = (await redis.multi().hgetall(k).lrange(actionsKey(code), 0, -1).exec()) as [
            [Error | null, Record<string, string>], [Error | null, string[]],
          ];
          if (!h.id) continue; // the game finished between the scan and this read
          games.push({ code, id: h.id, seed: h.seed!, seats: JSON.parse(h.seats!), actions: log.map((a) => JSON.parse(a) as Action) });
        }
      } while (cursor !== '0');
      return games;
    },
    async list() {
      const r = await db.query<Row>('SELECT id, code, players, finished_at FROM games ORDER BY finished_at DESC LIMIT 20');
      return r.rows.map(summary);
    },
    async get(id) {
      const r = await db.query<Row>('SELECT * FROM games WHERE id = $1', [id]);
      const row = r.rows[0];
      return row ? { ...summary(row), seed: row.seed, actions: row.actions, result: row.result } : null;
    },
    async close() {
      redis.disconnect();
      await db.end();
    },
  };
};
