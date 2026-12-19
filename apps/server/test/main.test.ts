/** Phase 11: `pnpm start` itself, as a child process: the settings it reads from env vars. */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** Runs main.ts with these env vars; stdin is empty, so a server that does start stops at once (EXIT_ON_STDIN_END). */
const start = (env: Record<string, string>) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    // No database reachable: a setting check that ran after connecting would fail on that instead, and say so.
    env: { ...process.env, VITEST: '', NODE_ENV: 'production', PORT: '0', EXIT_ON_STDIN_END: '1', REDIS_URL: 'redis://localhost:1', ...env },
    input: '',
    encoding: 'utf8',
    timeout: 30_000,
  });

describe('settings from env vars', () => {
  it.each(['MAX_CONNS_PER_IP', 'MAX_ROOMS_PER_IP', 'MAX_ROOMS', 'TRUST_PROXY', 'PORT'])(
    '%s that is not a whole number stops the server at start, naming it (NaN would turn a limit off)',
    (name) => {
      const r = start({ [name]: '16x' });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain(`${name} must be a whole number`);
    },
  );
});
