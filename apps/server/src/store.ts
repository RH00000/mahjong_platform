/**
 * Phase 6: where games are kept.
 * Redis: each live game's seed, seats and action log (appended move by move), for recovery after a restart.
 * Postgres: one row per finished game, for replays.
 * Phase 10: a live game is a match (all its hands' actions in one list). Finished matches go to `matches`,
 * one row each; v1's single hands stay in `games`. Each row has a rules version, so it replays with its own rules.
 */
import type { Action, Result } from '@mahjong/engine';
import { Redis } from 'ioredis';
import pg from 'pg';
import { log as defaultLog, type Logger } from './log.js';

/** Rows of `games` are v1 (one hand, dealt by `newGame`); rows of `matches` are v2 (Xiamen scoring, `replayMatch`). */
export const RULES_VERSION = 2;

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
  rulesVersion: 1 | 2;
}

/** A finished game, as `GET /games/:id` sends it. Everything is public now: the game is over. */
export type FinishedGame = FinishedHand | FinishedMatch;
/** v1: one hand. */
export interface FinishedHand extends GameSummary {
  rulesVersion: 1;
  seed: string;
  actions: Action[];
  result: Result;
}
/** v2: a match, each hand's actions on their own; hand n deals from `${seed}/${n}`. */
export interface FinishedMatch extends GameSummary {
  rulesVersion: 2;
  seed: string;
  hands: Action[][];
  /** Final, by seat. */
  stacks: number[];
}

export interface Store {
  /** The hand started. */
  start(game: Omit<LiveGame, 'actions'>): Promise<void>;
  /** `n`: how many actions come before this one. Safe to repeat: whatever is at `n` or after it is replaced. */
  append(code: string, action: Action, n: number): Promise<void>;
  /** Saves the finished match for good, then forgets the live copy. Safe to repeat. */
  finish(match: Omit<FinishedMatch, 'finishedAt' | 'rulesVersion'>): Promise<void>;
  live(): Promise<LiveGame[]>;
  get(id: string): Promise<FinishedGame | null>;
  /** Phase 11, for GET /health: one round trip to each. Rejects (or never settles, while reconnecting) when it's down. */
  ping(): { redis: Promise<unknown>; postgres: Promise<unknown> };
  /** Phase 13: one more visitor. The total is read on the VM only (docs/phase-13.md). */
  visit(): Promise<void>;
  close(): Promise<void>;
}

/** v1 rows predate rules_version, so they get 1 from the default. */
const SCHEMA = `CREATE TABLE IF NOT EXISTS games (
  id uuid PRIMARY KEY,
  code text NOT NULL,
  seed text NOT NULL,
  players jsonb NOT NULL,
  actions jsonb NOT NULL,
  result jsonb NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE games ADD COLUMN IF NOT EXISTS rules_version int NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS matches (
  id uuid PRIMARY KEY,
  code text NOT NULL,
  seed text NOT NULL,
  players jsonb NOT NULL,
  hands jsonb NOT NULL,
  stacks jsonb NOT NULL,
  rules_version int NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS visits (id int PRIMARY KEY CHECK (id = 1), total bigint NOT NULL)`;

const key = (code: string) => `room:${code}`;
const actionsKey = (code: string) => `room:${code}:actions`;

/**
 * Not a plain RPUSH: if the reply is lost, ioredis sends the command again, and a move logged twice can't be replayed.
 * (LTRIM can't empty a list from the left end, hence the DEL.)
 */
const APPEND = `if ARGV[1] == '0' then redis.call('DEL', KEYS[1]) else redis.call('LTRIM', KEYS[1], 0, ARGV[1] - 1) end
redis.call('RPUSH', KEYS[1], ARGV[2])`;

interface Row {
  id: string;
  code: string;
  seed: string;
  players: GameSummary['players'];
  finished_at: Date;
  rules_version: 1 | 2;
}
const summary = (r: Row): GameSummary => ({ id: r.id, code: r.code, players: r.players, finishedAt: r.finished_at.toISOString(), rulesVersion: r.rules_version });

export const openStore = async (urls: { databaseUrl: string; redisUrl: string }, log: Logger = defaultLog): Promise<Store> => {
  const db = new pg.Pool({ connectionString: urls.databaseUrl });
  const redis = new Redis(urls.redisUrl, { lazyConnect: true });
  // Without listeners a dropped connection crashes the process (pg) or spams "unhandled" (ioredis); both reconnect on their own.
  redis.on('error', (err: Error) => log.error({ db: 'redis', err }, 'database error'));
  db.on('error', (e) => log.error({ db: 'postgres', err: e }, 'database error'));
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
    async append(code, action, n) {
      await redis.eval(APPEND, 1, actionsKey(code), n, JSON.stringify(action));
    },
    async finish(g) {
      // Postgres first: if the server dies in between, recovery finds the match in Redis and finishes it again.
      await db.query(
        'INSERT INTO matches (id, code, seed, players, hands, stacks, rules_version) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING',
        [g.id, g.code, g.seed, JSON.stringify(g.players), JSON.stringify(g.hands), JSON.stringify(g.stacks), RULES_VERSION],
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
    async get(id) {
      const m = (await db.query<Row & { hands: Action[][]; stacks: number[] }>('SELECT * FROM matches WHERE id = $1', [id])).rows[0];
      if (m) return { ...summary(m), rulesVersion: 2, seed: m.seed, hands: m.hands, stacks: m.stacks };
      const g = (await db.query<Row & { actions: Action[]; result: Result }>('SELECT * FROM games WHERE id = $1', [id])).rows[0];
      return g ? { ...summary(g), rulesVersion: 1, seed: g.seed, actions: g.actions, result: g.result } : null;
    },
    ping() {
      return { redis: redis.ping(), postgres: db.query('SELECT 1') };
    },
    async visit() {
      await db.query('INSERT INTO visits (id, total) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET total = visits.total + 1');
    },
    async close() {
      redis.disconnect();
      await db.end();
    },
  };
};
