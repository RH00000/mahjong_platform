/** `pnpm start`: PORT env var, default 3000. Needs Postgres + Redis (`docker compose up -d`). */
import { startServer } from './server.js';
import { openStore } from './store.js';

const store = await openStore({
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://mahjong:mahjong@localhost:5432/mahjong',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
}).catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
const s = await startServer({ port: Number(process.env.PORT ?? 3000), store });
console.log(`mahjong server on ws://localhost:${s.port} (games: http://localhost:${s.port}/games)`);
