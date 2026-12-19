/**
 * Phase 7: `pnpm loadtest` from the root. For each step (a number of tables, 4 k6 players each):
 * wipe the load-test databases, start a fresh server, run loadtest/table.js for STEP_SECONDS,
 * read the server's GET /stats, stop the server. Stops after the first step that misses the bar.
 * Writes loadtest/results/<time>-<git hash>/: one JSON per step + summary.md.
 *
 * Env: LEVELS (default 25,50,100,200,400,800), STEP_SECONDS (120), K6 (path to k6, default `k6`),
 * THINK_MIN_MS / THINK_MAX_MS (passed to k6), PROFILE=1 (CPU profile of the server; its numbers aren't quotable).
 */
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import pg from 'pg';

const P99_BAR_MS = 100;
const PORT = 3200;
const LEVELS = (process.env.LEVELS ?? '25,50,100,200,400,800').split(',').map(Number);
const STEP_SECONDS = Number(process.env.STEP_SECONDS ?? 120);
const K6 = process.env.K6 ?? 'k6';
/** Phase 11: every k6 socket comes from this one machine, so the per-IP and room limits would cut the test off. */
const NO_LIMITS = { MAX_CONNS_PER_IP: '100000', MAX_ROOMS_PER_IP: '100000', MAX_ROOMS: '100000' };
// Their own databases, so load games never reach the home page's recent games or the dev server's restore.
const PG_ADMIN = 'postgres://mahjong:mahjong@localhost:5432/mahjong';
const DATABASE_URL = 'postgres://mahjong:mahjong@localhost:5432/mahjong_load';
const REDIS_URL = 'redis://localhost:6379/2';

const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(serverDir, '..', '..');
const sh = (cmd: string) => execSync(cmd, { cwd: root }).toString().trim();

interface ServerStats { moves: number; p50: number; p95: number; p99: number; max: number }
type K6Metric = Record<string, number>;

const wipe = async () => {
  const admin = new pg.Client(PG_ADMIN);
  await admin.connect();
  const exists = await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'mahjong_load'`);
  if (!exists.rowCount) await admin.query('CREATE DATABASE mahjong_load');
  await admin.end();
  const db = new pg.Client(DATABASE_URL);
  await db.connect();
  await db.query('DROP TABLE IF EXISTS games'); // the server makes it again at start
  await db.end();
  const redis = new Redis(REDIS_URL);
  await redis.flushdb();
  redis.disconnect();
};

const getStats = async (): Promise<ServerStats> => (await fetch(`http://localhost:${PORT}/stats`)).json() as Promise<ServerStats>;

const startServer = async () => {
  // PROFILE=1: the server writes a CPU profile (open it in Chrome DevTools > Performance) next to the results.
  const profile = process.env.PROFILE ? ['--cpu-prof', `--cpu-prof-dir=${outDir}`] : [];
  const child = spawn(process.execPath, [...profile, '--import', 'tsx', 'src/main.ts'], {
    cwd: serverDir,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, REDIS_URL, EXIT_ON_STDIN_END: '1', ...NO_LIMITS },
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`);
    try {
      await getStats();
      return child;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  child.kill();
  throw new Error('server did not start in 20 s');
};

/** Closing stdin asks for a clean exit (main.ts); after 15 s it's killed. */
const stopServer = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    const force = setTimeout(() => child.kill(), 15_000);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.stdin!.end();
  });

const runK6 =(tables: number, exportPath: string) =>
  new Promise<number>((resolve, reject) => {
    const k6 = spawn(
      K6,
      ['run', '--quiet', '-e', `TABLES=${tables}`, '-e', `DURATION=${STEP_SECONDS}s`, '-e', `WS_URL=ws://localhost:${PORT}`,
        ...['THINK_MIN_MS', 'THINK_MAX_MS'].flatMap((k) => (process.env[k] ? ['-e', `${k}=${process.env[k]}`] : [])),
        '--summary-export', exportPath, 'loadtest/table.js'],
      { cwd: root, stdio: 'inherit' },
    );
    k6.on('error', reject);
    k6.on('exit', (code) => resolve(code ?? 1));
  });

const dirty = sh('git status --porcelain') ? '-dirty' : '';
const hash = sh('git rev-parse --short HEAD');
const outDir = join(root, 'loadtest', 'results', `${new Date().toISOString().slice(0, 16).replace(/:/g, '-')}-${hash}${dirty}`);
mkdirSync(outDir, { recursive: true });
const machine = [
  `- Commit: ${hash}${dirty ? ' + uncommitted changes' : ''}`,
  `- CPU: ${cpus()[0]!.model.trim()}`,
  `- Node: ${process.version}`,
  `- ${sh(`"${K6}" version`).split(' (')[0]}`,
  `- Each step: ${STEP_SECONDS} s, think time ${process.env.THINK_MIN_MS ?? 500}-${process.env.THINK_MAX_MS ?? 1500} ms, a fresh server, k6 on the same machine${process.env.PROFILE ? '. **Profiled run: the profiler slows the server, so these numbers are not quotable.**' : ''}`,
];
const rows: string[] = [];
const f = (n: number | undefined) => (n === undefined ? '-' : n.toFixed(1));

for (const tables of LEVELS) {
  console.log(`\n== ${tables} tables (${tables * 4} players) ==`);
  await wipe();
  const server = await startServer();
  const k6Path = join(outDir, `step-${tables}-k6.json`);
  let k6Exit: number;
  let stats: ServerStats;
  try {
    k6Exit = await runK6(tables, k6Path);
    stats = await getStats();
  } finally {
    await stopServer(server);
  }
  const m = (JSON.parse(readFileSync(k6Path, 'utf8')) as { metrics: Record<string, K6Metric> }).metrics;
  const count = (name: string) => m[name]?.count ?? 0;
  const pass = k6Exit === 0 && stats.p99 <= P99_BAR_MS;
  writeFileSync(join(outDir, `step-${tables}.json`), JSON.stringify({ tables, players: tables * 4, seconds: STEP_SECONDS, server: stats, k6Exit, pass }, null, 2));
  const rtt = m.move_rtt ?? {};
  rows.push(
    `| ${tables} | ${tables * 4} | ${stats.moves} | ${(stats.moves / STEP_SECONDS).toFixed(1)} | ${f(stats.p50)} | ${f(stats.p95)} | ${f(stats.p99)} | ${f(stats.max)} ` +
      `| ${f(rtt.med)} | ${f(rtt['p(95)'])} | ${f(rtt['p(99)'])} | ${count('hands')} | ${count('errors')} | ${count('dropped')} | ${count('stale')} | ${count('retries')} | ${pass ? 'yes' : 'no'} |`,
  );
  console.log(rows.at(-1));
  if (!pass) break; // past the knee: higher steps only get worse
}

writeFileSync(
  join(outDir, 'summary.md'),
  [
    `# Load test, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    ...machine,
    `- Bar: server p99 ≤ ${P99_BAR_MS} ms, 0 errors, 0 dropped sockets`,
    '',
    'Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.',
    '',
    '| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries | pass |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n'),
);
console.log(`\nresults: ${outDir}`);
