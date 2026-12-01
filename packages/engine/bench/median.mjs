// Runs every bench RUNS times and prints a bench-log entry with per-bench medians.
// Raw runs are kept in bench/runs/ (gitignored) so the medians can be checked.
import { execSync, spawnSync } from 'node:child_process';
import { cpus } from 'node:os';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const RUNS = 5;
const DIR = 'bench/runs';
mkdirSync(DIR, { recursive: true });

const rows = new Map(); // "group · bench" -> { hz: [], rme: [] }
for (let i = 1; i <= RUNS; i++) {
  console.error(`run ${i}/${RUNS}...`);
  const file = `${DIR}/run-${i}.json`;
  const r = spawnSync(`pnpm exec vitest bench --run --outputJson ${file}`, { stdio: 'ignore', shell: true });
  if (r.status !== 0) throw new Error(`bench run ${i} failed (exit ${r.status})`);
  for (const f of JSON.parse(readFileSync(file, 'utf8')).files)
    for (const g of f.groups)
      for (const b of g.benchmarks) {
        const key = `${g.fullName.split(' > ').pop()} · ${b.name}`;
        if (!rows.has(key)) rows.set(key, { hz: [], rme: [] });
        rows.get(key).hz.push(b.hz);
        rows.get(key).rme.push(b.rme);
      }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (n) => n.toLocaleString('en-US', { maximumSignificantDigits: 6 });
const commit = execSync('git rev-parse --short HEAD').toString().trim();
const dirty = execSync('git status --porcelain').toString().trim() ? ' + uncommitted changes' : '';

const out = [
  `## ${new Date().toLocaleDateString('sv') /* local YYYY-MM-DD */} · ${commit}${dirty}`,
  `- CPU: ${cpus()[0].model.trim()}`,
  `- Node: ${process.version}`,
  `- Runs: ${RUNS}, median of each bench (\`pnpm bench:median\`, raw runs in \`bench/runs/\`)`,
  '',
  '| bench | ops/s (median) | ± margin (median) | ops/s range |',
  '|---|---|---|---|',
  ...[...rows].map(([k, v]) =>
    `| ${k} | ${fmt(median(v.hz))} | ±${median(v.rme).toFixed(2)}% | ${fmt(Math.min(...v.hz))} – ${fmt(Math.max(...v.hz))} |`),
  '',
].join('\n');
writeFileSync(`${DIR}/median.md`, out);
console.log(out);
