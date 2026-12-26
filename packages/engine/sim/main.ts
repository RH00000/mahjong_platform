/**
 * The rules simulator.
 *   pnpm simulate [games=1000] [--seed <name>] [--workers 4] [--hands <n>]
 *   pnpm simulate --replay <seed | failure file>
 * Game i uses the seed `<name>-<i>`. Failures are saved to sim/failures/. Exits 1 if anything failed.
 * `--hands`: random hands to compare between the engine's win check and sim/win-checker.ts (default 20 per game).
 */
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRng, goldShanten, isWinningHand, tileType, type Action, type GameState } from '../src/index.js';
import { makeCase } from '../test/gold-gen.js';
import { playSeed, replay, type Failure, type Played } from './game.js';
import { canWin } from './win-checker.js';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};
const FAILURES = fileURLToPath(new URL('./failures/', import.meta.url));

interface HandTotals { hands: number; wins: number; bad: string[] }
interface Job { seed: string; from: number; to: number; hands: number }

/** Random and nearly finished hands with 0-4 golds: both win checks must agree. Waiting hands check shanten 0 too. */
const compareHands = (seed: string, n: number): HandTotals => {
  const rng = createRng(`hands-${seed}`);
  const out: HandTotals = { hands: 0, wins: 0, bad: [] };
  for (let i = 0; i < n; i++) {
    const golds = i % 5;
    const c = makeCase(rng, golds);
    const types = c.c.flatMap((k, t) => new Array<number>(k).fill(t));
    let engine: boolean;
    let mine: boolean;
    if (c.full) {
      engine = isWinningHand(c.c, golds, c.m);
      mine = canWin(types, golds, 5 - c.m);
    } else {
      // One tile away (shanten 0) means some 17th tile completes it.
      engine = goldShanten(c.c, golds, c.m) === 0;
      mine = Array.from({ length: 34 }, (_, t) => t).some((t) => canWin([...types, t], golds, 5 - c.m));
    }
    out.hands++;
    if (mine) out.wins++;
    if (engine !== mine) out.bad.push(`${c.label} ${c.full ? 'full' : 'waiting'}: engine ${engine}, brute force ${mine}`);
  }
  return out;
};

const work = (job: Job): void => {
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL); // leave the machine to whoever else is using it
  } catch { /* not allowed here: run at normal priority */ }
  for (let i = job.from; i < job.to; i++) process.send!({ played: playSeed(`${job.seed}-${i}`) });
  process.send!({ hands: compareHands(`${job.seed}-${job.from}`, job.hands) }, () => process.disconnect());
};

const tileName = (id: number): string => {
  if (id >= 136) return '春夏秋冬梅兰竹菊'[id - 136]!;
  const t = tileType(id);
  return t < 27 ? `${(t % 9) + 1}${'万筒条'[Math.floor(t / 9)]}` : '东南西北白发中'[t - 27]!;
};
const show = (st: GameState, a: Action): string => {
  const tiles = 'tiles' in a ? a.tiles : 'tile' in a && a.tile !== undefined ? [a.tile] : [];
  const hand = [...st.players[a.seat]!.hand].sort((x, y) => x - y).map(tileName).join(' ');
  return `seat ${a.seat} ${a.type} ${tiles.map((id) => `${tileName(id)}(${id})`).join(' ')}   [${hand}]`;
};

const replayCommand = (what: string): void => {
  const f = existsSync(what) ? (JSON.parse(readFileSync(what, 'utf8')) as Failure) : playSeed(what).failure;
  if (!f) return console.log(`${what}: clean, nothing failed`);
  console.log(`seed ${f.seed} · ${f.rig} deal · bots ${f.bots.join(', ')} · banker ${f.start.banker} · dice ${f.start.dice} · gold rule 白 ${f.start.baiban ? 'on' : 'off'}`);
  let n = 0;
  const r = replay(f, (st, a) => console.log(`${String(++n).padStart(3)}. ${show(st, a)}`));
  if (r.failure) console.log(`\nFAILS after ${r.moves} moves: ${r.failure.message}`);
  else console.log(`\nno failure in the replay (${r.moves} moves). It failed with: ${f.message}`);
  process.exitCode = r.failure ? 1 : 0;
};

const main = async (): Promise<void> => {
  const games = Number(args[0] && !args[0].startsWith('--') ? args[0] : 1000);
  const seed = flag('seed') ?? `run${Date.now()}`;
  const workers = Math.min(Number(flag('workers') ?? 4), games);
  const hands = Number(flag('hands') ?? games * 20);
  if (![games, workers, hands].every((n) => Number.isInteger(n) && n > 0)) throw new Error('games, workers and hands must be positive whole numbers');
  console.log(`${games} games, seeds ${seed}-0 to ${seed}-${games - 1}, ${workers} workers`);

  const t0 = performance.now();
  const count = { done: 0, moves: 0, refused: 0, print: 0 };
  const seen = new Map<string, number>();
  const rigs = new Map<string, number>();
  const seats = new Map<string, number>();
  const add = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const failures: Failure[] = [];
  const all: HandTotals = { hands: 0, wins: 0, bad: [] };

  const onPlayed = (p: Played) => {
    count.done++;
    count.moves += p.moves;
    count.refused += p.refused;
    count.print = (count.print + p.print) >>> 0;
    p.seen.forEach((k) => add(seen, k));
    p.bots.forEach((b) => add(seats, b));
    add(rigs, p.rig);
    if (p.failure) failures.push(p.failure);
    if (count.done % 2000 === 0) console.log(`  ${count.done} games, ${failures.length} failed, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  };
  await Promise.all(Array.from({ length: workers }, (_, w) => new Promise<void>((ok, fail) => {
    const child = fork(fileURLToPath(import.meta.url), ['--worker']);
    const at = (k: number, n: number) => Math.floor((n * k) / workers);
    child.send({ seed, from: at(w, games), to: at(w + 1, games), hands: at(w + 1, hands) - at(w, hands) } satisfies Job);
    child.on('message', (m: { played?: Played; hands?: HandTotals }) => {
      if (m.played) onPlayed(m.played);
      if (m.hands) {
        all.hands += m.hands.hands;
        all.wins += m.hands.wins;
        all.bad.push(...m.hands.bad);
      }
    });
    child.on('error', fail);
    child.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`worker ${w} died with code ${code}`))));
  })));
  if (count.done !== games || all.hands !== hands) throw new Error(`only ${count.done} of ${games} games and ${all.hands} of ${hands} hands came back`);

  const table = (title: string, m: Map<string, number>) => {
    console.log(`\n${title}`);
    for (const [k, n] of [...m].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(7)}  ${k}`);
  };
  table('deals', rigs);
  table('seats played by each bot', seats);
  table('games in which it happened', seen);
  console.log(`\n${count.done} games, ${count.moves} moves checked, ${count.refused} illegal moves refused, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`win check: ${all.hands} hands compared, ${all.wins} complete or one away, ${all.bad.length} disagreements`);
  console.log(`fingerprint ${count.print.toString(16).padStart(8, '0')} (same seeds must print the same, whatever the number of workers)`);
  all.bad.slice(0, 5).forEach((b) => console.log(`  ${b}`));

  if (failures.length) {
    mkdirSync(FAILURES, { recursive: true });
    const groups = new Map<string, Failure[]>();
    for (const f of failures) {
      const k = `${f.rule} · ${f.message.replace(/\d+/g, '#').slice(0, 90)}`;
      groups.set(k, [...(groups.get(k) ?? []), f]);
    }
    console.log(`\n${failures.length} FAILED games in ${groups.size} groups. The shortest of each:`);
    for (const [, fs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      const f = fs.reduce((a, b) => (b.moves.length < a.moves.length ? b : a));
      const file = `${FAILURES}${f.seed}.json`;
      writeFileSync(file, JSON.stringify(f));
      console.log(`  ${String(fs.length).padStart(5)} x  ${f.rig}, ${f.moves.length} moves: ${f.message.slice(0, 300)}\n           pnpm simulate --replay ${f.seed}`);
    }
  }
  if (failures.length || all.bad.length) process.exitCode = 1;
  else console.log('\nCLEAN');
};

const what = flag('replay');
if (args[0] === '--worker') process.once('message', (job: Job) => work(job));
else if (what) replayCommand(what);
else await main();
