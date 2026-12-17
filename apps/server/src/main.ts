/** `pnpm start`: PORT env var, default 3000. */
import { startServer } from './server.js';

const s = await startServer({ port: Number(process.env.PORT ?? 3000) });
console.log(`mahjong server on ws://localhost:${s.port}`);
