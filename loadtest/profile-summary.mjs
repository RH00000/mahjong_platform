/**
 * Phase 7: where a server CPU profile spent its time.
 *   node loadtest/profile-summary.mjs loadtest/results/<run>/<file>.cpuprofile [from] [to]
 * from, to: only this part, in seconds since the server started.
 * Make one with `PROFILE=1 LEVELS=800 pnpm loadtest`. Prints self time by group (idle, engine,
 * server, socket writes, ...) and the 25 most expensive functions, as a share of the whole run.
 */
import { readFileSync } from 'node:fs';

const [file, from = 0, to = Infinity] = process.argv.slice(2).map((a, i) => (i ? Number(a) : a));
if (!file) {
  console.log('usage: node loadtest/profile-summary.mjs <file.cpuprofile> [from] [to]');
  process.exit(1);
}
const p = JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n]));

// Self time per node: each sample is the function on top of the stack, for the time until the next sample.
const nodeUs = new Map();
/** Samples come about every 1 ms. A long gap between two means the process got no CPU. Only counted when it had work: while idle, nobody waits. */
const GAP_MS = 20;
const gaps = [];
let at = 0;
p.samples.forEach((id, i) => {
  at += p.timeDeltas[i] ?? 0; // the time since the sample before
  const us = p.timeDeltas[i + 1] ?? 0;
  if (at < from * 1e6 || at > to * 1e6) return;
  nodeUs.set(id, (nodeUs.get(id) ?? 0) + us);
  if (us > GAP_MS * 1000 && byId.get(id).callFrame.functionName !== '(idle)') gaps.push(us / 1000);
});

const self = new Map();
let total = 0;
for (const [id, us] of nodeUs) {
  const f = byId.get(id).callFrame;
  const where = f.url.replace(/^.*node_modules\/(\.pnpm\/)?/, 'nm:').replace(/^.*mahjong_platform\//, '');
  const key = `${f.functionName || '(anonymous)'}  ${where}`;
  self.set(key, (self.get(key) ?? 0) + us);
  total += us;
}

const groupOf = (key) => {
  const [name, where = ''] = key.split('  ');
  if (name === '(idle)') return 'idle (event loop waiting)';
  if (name === '(garbage collector)') return 'garbage collector';
  if (/^(writev|writeUtf8String|writeBuffer)$/.test(name) || where.includes('stream_base_commons') || where === 'node:net') return 'socket writes';
  if (where.includes('packages/engine')) return 'engine';
  if (where.includes('apps/server')) return 'server';
  if (where.includes('nm:ws')) return 'ws library';
  if (where.includes('ioredis')) return 'redis client';
  if (where.includes('nm:pg')) return 'postgres client';
  return 'other';
};
const groups = new Map();
for (const [k, us] of self) groups.set(groupOf(k), (groups.get(groupOf(k)) ?? 0) + us);

const pct = (us) => `${((100 * us) / total).toFixed(1).padStart(5)}%`;
const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
console.log(`${file}\nprofiled ${(total / 1e6).toFixed(1)} s\n`);
for (const [g, us] of top(groups, groups.size)) console.log(pct(us), g);
console.log(`\ngaps over ${GAP_MS} ms with work to do but no CPU: ${gaps.length}, ${(gaps.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s in all, longest ${Math.max(0, ...gaps).toFixed(0)} ms`);
console.log('\nmost expensive functions (self time):');
for (const [k, us] of top(self, 25)) console.log(pct(us), k);
