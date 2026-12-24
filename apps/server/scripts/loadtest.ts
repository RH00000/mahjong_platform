/**
 * Phase 7: `pnpm loadtest` from the root. For each step (a number of tables, 4 k6 players each):
 * wipe the load-test databases, start a fresh server, run loadtest/table.js for STEP_SECONDS,
 * read the server's GET /stats, stop the server. Stops after the first step that misses the bar.
 * Writes loadtest/results/<time>-<git hash>/: one JSON per step + summary.md.
 *
 * Env: LEVELS (default 25,50,100,200,400,800), STEP_SECONDS (120), K6 (path to k6, default `k6`),
 * THINK_MIN_MS / THINK_MAX_MS (passed to k6), PROFILE=1 (CPU profile of the server; its numbers aren't quotable).
 *
 * Phase 13: REMOTE=https://xmahjong.duckdns.org tests that VM instead, with k6 still here. THE LIVE SITE IS DOWN MEANWHILE:
 * its containers are stopped (data kept) and a copy, with empty databases of its own and no limits, takes their place.
 * They're swapped back however this process ends, unless it's killed outright: then run the command it printed at the start.
 * SSH: the command that reaches the VM, if not the default below.
 */
import { execFileSync, execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import pg from 'pg';

const P99_BAR_MS = 100;
const PORT = 3200;
const LEVELS = (process.env.LEVELS ?? '25,50,100,200,400,800').split(',').map(Number);
const STEP_SECONDS = Number(process.env.STEP_SECONDS ?? 120);
const K6 = process.env.K6 ?? 'k6';
const REMOTE = process.env.REMOTE?.replace(/\/$/, '');
const HTTP = REMOTE ?? `http://localhost:${PORT}`;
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
  await db.query('DROP TABLE IF EXISTS games, matches, visits'); // the server makes it again at start
  await db.end();
  const redis = new Redis(REDIS_URL);
  await redis.flushdb();
  redis.disconnect();
};

const getStats = async (): Promise<ServerStats> => (await fetch(`${HTTP}/stats`)).json() as Promise<ServerStats>;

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

// ---- Phase 13: the server on the VM ---------------------------------------------

const [ssh, ...sshArgs] = process.env.SSH?.split(' ') ?? ['ssh', '-i', join(homedir(), '.ssh', 'oracle_mahjong'), '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', 'ubuntu@129.146.171.97'];
const onVm = (cmd: string, input = '') => execFileSync(ssh!, [...sshArgs, cmd], { input, stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 2 ** 30 }).toString().trim();

/** The copy lets no web page in: a real visitor's match or visit would be deleted with it. k6 sends no Origin, so it gets in. */
const NO_PAGES = "ALLOWED_ORIGINS: 'https://nobody.invalid'";
/** On top of the VM's own compose.yml, as another project: so other volumes, apart from the TLS certificate's. */
const COPY_YML = `services:
  server:
    environment: { ${Object.entries(NO_LIMITS).map(([k, v]) => `${k}: '${v}'`).join(', ')}, ${NO_PAGES}, SENTRY_DSN: '' }${process.env.PROFILE ? "\n    command: ['node', '--cpu-prof', '--cpu-prof-dir=/tmp/prof', '--import', 'tsx', 'src/main.ts']" : ''}
volumes:
  caddydata: { external: true, name: mahjong_caddydata }
`;
const COPY = 'docker compose -p mahjong-load -f compose.yml -f load.yml';
const SWAP_BACK = `${COPY} down -v; docker compose up -d`;
/** The VM swaps back by itself after this long, in case this laptop dies or loses its network. */
const WATCHDOG_SECONDS = LEVELS.length * (STEP_SECONDS + 120) + 300;
const RESTORE = `cd ~/mahjong && { kill -- -$(cat load.pid); rm -f load.pid; ${SWAP_BACK}; }`;
let k6: ChildProcess | null = null;

/** Checks first, then takes the live site down. From then on, any exit of this process brings it back. */
const takeOver = () => {
  const live = onVm('cd ~/mahjong && docker compose exec -T redis redis-cli --scan --pattern "room:*"');
  if (live) throw new Error(`a match is being played on the live site, try later:\n${live}`);
  onVm('cat > ~/mahjong/load.yml', COPY_YML);
  onVm(`cd ~/mahjong && ${COPY} config -q`);
  console.log(`If this process gets killed, bring the live site back with:\n  ${[ssh, ...sshArgs].join(' ')} '${RESTORE}'\n`);
  onVm(`cd ~/mahjong && { setsid nohup sh -c 'sleep ${WATCHDOG_SECONDS}; rm -f load.pid; ${SWAP_BACK}' > /dev/null 2>&1 < /dev/null & echo $! > load.pid; }`);
  process.on('exit', () => {
    k6?.kill(); // or it would go on playing, on the real site
    console.log('\nbringing the live site back');
    try {
      onVm(RESTORE);
      const health = execFileSync('curl', ['-fsS', '--retry', '30', '--retry-delay', '2', '--retry-all-errors', `${REMOTE}/health`]).toString();
      console.log(health);
      if (!health.includes('"redis":"up","postgres":"up"')) throw new Error('a database is down');
    } catch (e) {
      console.error(`THE LIVE SITE MAY STILL BE DOWN (${(e as Error).message}). Run the command printed at the start.`);
      process.exitCode = 1;
    }
  });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => process.exit(130));
  onVm('cd ~/mahjong && docker compose stop');
};

/** A fresh copy: new containers, empty databases. */
const startCopy = async () => {
  onVm(`cd ~/mahjong && ${COPY} down -v && ${COPY} up -d`);
  for (let i = 0; i < 60; i++) {
    const h = await fetch(`${HTTP}/health`).then((r) => r.json() as Promise<{ redis?: string; postgres?: string }>).catch(() => null);
    if (h?.redis === 'up' && h.postgres === 'up') return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('the copy did not start in 2 min');
};

/** The newest one: a server that started before Postgres was ready exited, left a profile too, and was restarted. Names start with the time. */
const LAST_PROFILE = 'p() { docker cp mahjong-load-server-1:/tmp/prof -; }; p | tar -xO "$(p | tar -t | grep cpuprofile | sort | tail -1)"';
/** With PROFILE: stops the copy's server (Node writes the profile on a clean exit) and brings the file here. */
const fetchProfile = (tables: number) => {
  onVm(`cd ~/mahjong && ${COPY} stop -t 60 server`);
  writeFileSync(join(outDir, `step-${tables}.cpuprofile`), onVm(LAST_PROFILE));
};
/** The profile starts with the server, k6 a little later: this is how much later, in seconds. */
const serverAge = () => Number(onVm('echo $(( $(date +%s) - $(date -d "$(docker inspect -f "{{.State.StartedAt}}" mahjong-load-server-1)" +%s) ))'));

/** With PROFILE: /stats every 5 s. Its numbers cover the step so far, so a p99 that jumps shows when the slow moves came. */
const pollStats = async () => {
  const from = Date.now();
  const seen: (ServerStats & { t: number })[] = [];
  while (Date.now() - from < STEP_SECONDS * 1000) {
    await new Promise((r) => setTimeout(r, 5000));
    const s = await getStats().catch(() => null);
    if (s) seen.push({ t: Math.round((Date.now() - from) / 1000), ...s });
  }
  return seen;
};

const SAMPLE_SECONDS = 5;
interface VmUse { cpu: number; steal: number; minFreeMb: number; maxSwapMb: number; samples: Record<string, number>[] }
/** The VM's CPU and memory during a step, from vmstat. Its first line is an average since boot, so it's left out. */
const watchVm = (): Promise<VmUse> =>
  new Promise((resolve, reject) => {
    const child = spawn(ssh!, [...sshArgs, `vmstat -n -S M ${SAMPLE_SECONDS} ${Math.floor(STEP_SECONDS / SAMPLE_SECONDS) + 1}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code) console.error(`vmstat stopped early (${code}): this step's CPU and memory are partial`);
      const [, head, , ...lines] = out.trim().split('\n').map((l) => l.trim().split(/\s+/));
      const samples = lines.map((l) => Object.fromEntries(head!.map((k, i) => [k, Number(l[i])])));
      if (!samples.length) return reject(new Error(`no vmstat samples:\n${out}`));
      const avg = (k: string) => samples.reduce((n, s) => n + s[k]!, 0) / samples.length;
      resolve({
        cpu: 100 - avg('id') - avg('wa') - avg('st'), steal: avg('st'), samples,
        minFreeMb: Math.min(...samples.map((s) => s.free! + s.buff! + s.cache!)), maxSwapMb: Math.max(...samples.map((s) => s.swpd!)),
      });
    });
  });

const runK6 = (tables: number, exportPath: string) =>
  new Promise<number>((resolve, reject) => {
    k6 = spawn(
      K6,
      ['run', '--quiet', '-e', `TABLES=${tables}`, '-e', `DURATION=${STEP_SECONDS}s`, '-e', `WS_URL=${HTTP.replace(/^http/, 'ws')}`,
        ...['THINK_MIN_MS', 'THINK_MAX_MS'].flatMap((k) => (process.env[k] ? ['-e', `${k}=${process.env[k]}`] : [])),
        '--summary-export', exportPath, 'loadtest/table.js'],
      { cwd: root, stdio: 'inherit' },
    );
    k6.on('error', reject);
    k6.on('exit', (code) => resolve(code ?? 1));
  });

// A deploy would fight the copy for the ports.
if (REMOTE && !process.env.SSH && sh('gh run list --workflow ci.yml --limit 5 --json status --jq "[.[] | select(.status != \\"completed\\")] | length"') !== '0') throw new Error('a deploy is running, try later');

const dirty = sh('git status --porcelain') ? '-dirty' : '';
const hash = sh('git rev-parse --short HEAD');
const outDir = join(root, 'loadtest', 'results', `${new Date().toISOString().slice(0, 16).replace(/:/g, '-')}-${hash}${dirty}${REMOTE ? '-remote' : ''}`);
mkdirSync(outDir, { recursive: true });
const machine = [
  `- Commit: ${hash}${dirty ? ' + uncommitted changes' : ''}`,
  ...(REMOTE ? [
    `- Server: ${REMOTE}, ${onVm(`echo "$(nproc) CPUs ($(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs)), $(free -m | awk '/Mem/ {print $2}') MB of memory, image $(grep IMAGE_TAG ~/mahjong/.env | cut -d= -f2)"`)}`,
    `- k6 on another machine: ${cpus()[0]!.model.trim()}, over a home internet connection (it's in the client times, not the server's)`,
  ] : [`- CPU: ${cpus()[0]!.model.trim()}`, `- Node: ${process.version}`]),
  `- ${sh(`"${K6}" version`).split(' (')[0]}`,
  `- Each step: ${STEP_SECONDS} s, think time ${process.env.THINK_MIN_MS ?? 500}-${process.env.THINK_MAX_MS ?? 1500} ms, a fresh server${REMOTE ? '' : ', k6 on the same machine'}${process.env.PROFILE ? '. **Profiled run: the profiler slows the server, so these numbers are not quotable.**' : ''}`,
];
const rows: string[] = [];
const f = (n: number | undefined) => (n === undefined ? '-' : n.toFixed(1));

/** After every step, so a run that breaks off keeps the steps it finished. */
const writeSummary = () => writeFileSync(
  join(outDir, 'summary.md'),
  [
    `# Load test, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    ...machine,
    `- Bar: server p99 ≤ ${P99_BAR_MS} ms, 0 errors, 0 dropped sockets`,
    '',
    'Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.',
    '',
    ...(REMOTE ? ['CPU = busy, average. Steal = CPU time the host gave to other VMs, average. Memory free (caches included) and swap used are the worst moment, in MB.', ''] : []),
    `| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries |${REMOTE ? ' CPU | steal | memory free | swap |' : ''} pass |`,
    `|${'---|'.repeat(REMOTE ? 21 : 17)}`,
    ...rows,
    '',
  ].join('\n'),
);

if (REMOTE) takeOver();
for (const tables of LEVELS) {
  console.log(`\n== ${tables} tables (${tables * 4} players) ==`);
  if (REMOTE) await startCopy();
  else await wipe();
  const server = REMOTE ? null : await startServer();
  const k6Path = join(outDir, `step-${tables}-k6.json`);
  let k6Exit: number;
  let stats: ServerStats;
  let vm: VmUse | null;
  let overTime: Awaited<ReturnType<typeof pollStats>> | null;
  let k6StartsAt: number | null;
  try {
    k6StartsAt = REMOTE && process.env.PROFILE ? serverAge() : null;
    [k6Exit, vm, overTime] = await Promise.all([runK6(tables, k6Path), REMOTE ? watchVm() : null, process.env.PROFILE ? pollStats() : null]);
    stats = await getStats();
    if (REMOTE && process.env.PROFILE) fetchProfile(tables);
  } finally {
    if (server) await stopServer(server);
  }
  const m = (JSON.parse(readFileSync(k6Path, 'utf8')) as { metrics: Record<string, K6Metric> }).metrics;
  const count = (name: string) => m[name]?.count ?? 0;
  const pass = k6Exit === 0 && stats.p99 <= P99_BAR_MS;
  writeFileSync(join(outDir, `step-${tables}.json`), JSON.stringify({ tables, players: tables * 4, seconds: STEP_SECONDS, server: stats, k6Exit, pass, ...(vm && { vm }), ...(overTime && { k6StartsAt, overTime }) }, null, 2));
  const rtt = m.move_rtt ?? {};
  rows.push(
    `| ${tables} | ${tables * 4} | ${stats.moves} | ${(stats.moves / STEP_SECONDS).toFixed(1)} | ${f(stats.p50)} | ${f(stats.p95)} | ${f(stats.p99)} | ${f(stats.max)} ` +
      `| ${f(rtt.med)} | ${f(rtt['p(95)'])} | ${f(rtt['p(99)'])} | ${count('hands')} | ${count('errors')} | ${count('dropped')} | ${count('stale')} | ${count('retries')} |${vm ? ` ${vm.cpu.toFixed(0)}% | ${vm.steal.toFixed(0)}% | ${vm.minFreeMb} | ${vm.maxSwapMb} |` : ''} ${pass ? 'yes' : 'no'} |`,
  );
  console.log(rows.at(-1));
  writeSummary();
  if (!pass) break; // past the knee: higher steps only get worse
}

console.log(`\nresults: ${outDir}`);
