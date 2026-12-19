/** `pnpm start`: PORT env var, default 3000. Needs Postgres + Redis (`docker compose up -d`). BOT_MS: the bots' pace (the browser tests speed it up). */
import * as Sentry from '@sentry/node';
import { makeLogger } from './log.js';
import { DEFAULT_TIMINGS } from './room.js';
import { DEFAULT_LIMITS, startServer } from './server.js';
import { openStore } from './store.js';

// Phase 11: errors also go to Sentry when SENTRY_DSN is set (off locally and in tests). No IPs or other personal data are sent.
const dsn = process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    // The defaults send request headers (X-Forwarded-For is an IP), bodies, user info and query data: none of it is needed for a stack.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, databaseQueryData: false },
  });
}
const log = makeLogger(process.env.LOG_LEVEL ?? 'info', dsn ? (err, fields) => Sentry.captureException(err, { extra: fields }) : undefined);

// Every setting is checked before connecting: a typo must stop the server, not quietly turn a limit off (NaN compares false).
const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  if (!v) return fallback;
  if (!/^\d+$/.test(v)) {
    log.fatal(`${name} must be a whole number, got "${v}"`);
    process.exit(1);
  }
  return Number(v);
};
const port = num('PORT', 3000);
const botMs = num('BOT_MS', DEFAULT_TIMINGS.botMs);
const limits = {
  connsPerIp: num('MAX_CONNS_PER_IP', DEFAULT_LIMITS.connsPerIp),
  roomsPerIp: num('MAX_ROOMS_PER_IP', DEFAULT_LIMITS.roomsPerIp),
  rooms: num('MAX_ROOMS', DEFAULT_LIMITS.rooms),
};
const trustProxy = num('TRUST_PROXY', 0);

const store = await openStore({
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
}, log).catch(async (e: Error) => {
  log.fatal(e.message);
  await Sentry.close(2000); // send it before exiting (a no-op without a DSN)
  process.exit(1);
});
const s = await startServer({
  port,
  store,
  timings: { ...DEFAULT_TIMINGS, botMs },
  limits,
  trustProxy,
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',').map((o) => o.trim()).filter(Boolean),
  log,
});
log.info({ port: s.port }, `mahjong server on ws://localhost:${s.port} (games: http://localhost:${s.port}/games)`);

/** Phase 11: hosts send SIGTERM on every deploy, Ctrl+C sends SIGINT. Live matches are in Redis; the next server picks them up. */
const shutdown = async () => {
  log.info('shutting down');
  await s.close();
  await store.close();
  await Sentry.close(2000);
  log.info('stopped');
  log.flush();
  process.exit(0);
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

// Phase 7: the load-test runner stops the server by closing its stdin, since Windows can't send a child a SIGTERM.
// A clean exit is what lets `--cpu-prof` write its profile.
if (process.env.EXIT_ON_STDIN_END) {
  process.stdin.on('end', shutdown);
  process.stdin.resume();
}
