import { defineConfig } from '@playwright/test';

/** Own ports, so the test never talks to your dev server or game server. */
export const SERVER_PORT = 3100;
/** Phase 10: the bots play fast (not 700 ms a move), so a whole match fits in a test. */
const BOT_MS = '60';
/** The tests' own databases (from docker compose), so test games never land among your dev server's. */
const STORE_ENV = { DATABASE_URL: 'postgres://mahjong:mahjong@localhost:5432/mahjong_test', REDIS_URL: 'redis://localhost:6379/1' };
const WEB_PORT = 5199;
/** Phase 11: parallel workers all connect from localhost; the server's own tests cover the limits. */
const NO_LIMITS = { MAX_CONNS_PER_IP: '100000', MAX_ROOMS_PER_IP: '100000', MAX_ROOMS: '100000' };

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts', // not *.test.ts / *.spec.ts, so Vitest never picks these up
  timeout: 5 * 60_000,
  use: { baseURL: `http://localhost:${WEB_PORT}`, viewport: { width: 1280, height: 720 } },
  // Playwright starts both before the tests and stops them after.
  webServer: [
    { command: 'pnpm --filter @mahjong/server start', port: SERVER_PORT, env: { PORT: String(SERVER_PORT), BOT_MS, ...STORE_ENV, ...NO_LIMITS }, reuseExistingServer: false },
    {
      // --bypass-lock: Vite 8 refuses a second dev server for one project, and yours may be running on 5173.
      command: `pnpm exec vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${WEB_PORT}`,
      env: { VITE_SERVER_URL: `ws://localhost:${SERVER_PORT}` },
      reuseExistingServer: false,
    },
  ],
});
