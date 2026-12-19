/** `pnpm start`: PORT env var, default 3000. Needs Postgres + Redis (`docker compose up -d`). BOT_MS: the bots' pace (the browser tests speed it up). */
import { DEFAULT_TIMINGS } from './room.js';
import { startServer } from './server.js';
import { openStore } from './store.js';

const store = await openStore({
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
}).catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
const botMs = process.env.BOT_MS;
const s = await startServer({ port: Number(process.env.PORT ?? 3000), store, timings: botMs ? { ...DEFAULT_TIMINGS, botMs: Number(botMs) } : undefined });
console.log(`mahjong server on ws://localhost:${s.port} (games: http://localhost:${s.port}/games)`);

// Phase 7: the load-test runner stops the server by closing its stdin, since Windows can't send a child a SIGTERM.
// A clean exit is what lets `--cpu-prof` write its profile.
if (process.env.EXIT_ON_STDIN_END) {
  process.stdin.on('end', async () => {
    await s.close();
    await store.close();
    process.exit(0);
  });
  process.stdin.resume();
}
