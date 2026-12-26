/**
 * The rules simulator.
 *   pnpm simulate [games=1000] [--seed <name>] [--workers 4] [--hands <n>]
 *   pnpm simulate --replay <seed | failure file>
 * Game i uses the seed `<name>-<i>`. Failures are saved to sim/failures/. Exits 1 if anything failed.
 * `--hands`: random hands to compare between the engine's win check and sim/win-checker.ts (default 20 per game).
 * Runs of 5000 games or more also fail if one of the RARE cases never came up.
 */
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createRng, goldShanten, isWinningHand, shuffledWall, startMatch, tileType, type Action, type GameState } from '../src/index.js';
import { makeCase } from '../test/gold-gen.js';
import { playSeed, replay, type Failure, type Played } from './game.js';
import { canWin } from './win-checker.js';

const isWorker = process.argv[2] === '--worker';
const { values: flags, positionals } = parseArgs({
  args: isWorker ? [] : process.argv.slice(2),
  allowPositionals: true,
  options: { seed: { type: 'string' }, workers: { type: 'string' }, hands: { type: 'string' }, replay: { type: 'string' } },
});
const FAILURES = fileURLToPath(new URL('./failures/', import.meta.url));

/** A worker that sends nothing for this long is stuck on one game. */
const STUCK_MS = 60_000;
/** Every rare case must come up in a run this big, or a clean result would mean less than it looks. */
const ENOUGH_GAMES = 5000;
const RARE = [
  '2 players can call one tile', '3 players can call one tile', '2+ players can win on one tile', '截胡',
  '胡 beat another call', '碰/杠 beat another call', '抢杠 offered', '抢杠 passed', '2+ players can rob one gang',
  'win skipped', 'called a tile they could win on', 'gang in a turn that keeps its skip', 'gold discarded',
  'won on a discard holding gold', '2 golds in one hand', '3 golds in one hand', 'indicator was a flower',
  '5+ flowers for one player', '3+ gangs for one player', '暗杠 without a draw', 'last discard can be called',
  'replacement drawn with 16 or fewer left', 'won with 16 or fewer left', 'wall completely empty',
  'wall ran out on a replacement', '吃/碰 with an empty wall', '3 golds on a last turn without a draw',
  'entered 游金', 'gang broke 游金', 'discard broke 游金', 'several opening wins', 'different opening wins clash',
  'end: draw game', 'end: pingHu', 'end: ziMo', 'end: qiangGang', 'end: youJin', 'end: tianHu',
  'end: qiangJin (banker)', 'end: qiangJin (non-banker)', 'end: sanJinDao (opening)', 'end: sanJinDao (last turn)',
];

interface HandTotals { hands: number; wins: number; bad: string[] }
interface Job { seed: string; from: number; to: number; hands: number }

const attempt = (f: () => boolean): boolean | string => {
  try {
    return f();
  } catch (e) {
    return `threw ${e}`;
  }
};

/** Random and nearly finished hands with 0-4 golds: both win checks must agree. Waiting hands check shanten 0 too. */
const compareHands = (seed: string, n: number): HandTotals => {
  const rng = createRng(`hands-${seed}`);
  const out: HandTotals = { hands: 0, wins: 0, bad: [] };
  for (let i = 0; i < n; i++) {
    const golds = i % 5;
    const c = makeCase(rng, golds);
    const types = c.c.flatMap((k, t) => new Array<number>(k).fill(t));
    let engine: boolean | string;
    let mine: boolean;
    if (c.full) {
      engine = attempt(() => isWinningHand(c.c, golds, c.m));
      mine = canWin(types, golds, 5 - c.m);
    } else {
      // One tile away (shanten 0) means some 17th tile completes it.
      engine = attempt(() => goldShanten(c.c, golds, c.m) === 0);
      mine = Array.from({ length: 34 }, (_, t) => t).some((t) => canWin([...types, t], golds, 5 - c.m));
    }
    out.hands++;
    if (mine) out.wins++;
    if (engine !== mine) out.bad.push(`${c.label} ${c.full ? 'full' : 'waiting'}: engine ${engine}, brute force ${mine}`);
  }
  return out;
};

/**
 * The referee takes its wall from the engine's own shuffle, so the shuffle needs its own check: over many match
 * seeds every tile lands everywhere equally often, walls don't repeat, and every seat gets to bank first.
 */
const checkShuffle = (seed: string): string[] => {
  const n = 14_400; // each tile is expected 100 times in each place
  const at = Array.from({ length: 144 }, () => new Array<number>(144).fill(0));
  const walls = new Set<string>();
  const bankers = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const wall = shuffledWall(createRng(`${seed}-shuffle-${i}/0`));
    walls.add(wall.join());
    wall.forEach((id, place) => at[id]![place]!++);
    bankers[startMatch(`${seed}-shuffle-${i}`).banker]!++;
  }
  const chi = (counts: number[], want: number) => counts.reduce((sum, k) => sum + (k - want) ** 2 / want, 0);
  const bad: string[] = [];
  // Chi-square with d degrees of freedom has mean d and variance 2d; 6 sigma is about one false alarm in a billion runs.
  const d = 143 * 143;
  const x = chi(at.flat(), n / 144);
  if (Math.abs(x - d) > 6 * Math.sqrt(2 * d)) bad.push(`shuffle is not even: chi-square ${x.toFixed(0)}, expected about ${d}`);
  if (chi(bankers, n / 4) > 40) bad.push(`first banker is not even: ${bankers}`);
  // Seeds are hashed to 32 bits, so a repeat or two in 14,400 can be chance.
  if (n - walls.size > 3) bad.push(`${n - walls.size} of ${n} walls repeat`);
  return bad;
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
  if (/[\\/]|\.json$/.test(what) && !existsSync(what)) throw new Error(`no such file: ${what}`);
  const f = existsSync(what) ? (JSON.parse(readFileSync(what, 'utf8')) as Failure) : playSeed(what).failure;
  if (!f) return console.log(`${what}: clean, nothing failed`);
  console.log(`seed ${f.seed} · ${f.rig} deal · bots ${f.bots.join(', ')} · banker ${f.start.banker} · dice ${f.start.dice} · gold rule 白 ${f.start.baiban ? 'on' : 'off'}`);
  let n = 0;
  const r = replay(f, (st, a) => console.log(`${String(++n).padStart(3)}. ${show(st, a)}`));
  if (r.failure) console.log(`\nFAILS after ${r.moves} moves: ${r.failure.message}`);
  else console.log(`\nDOES NOT FAIL ANY MORE (${r.moves} moves). It failed with: ${f.message}`);
  process.exitCode = 1; // it failed when it was saved, so "no failure now" is news too
};

const main = async (): Promise<void> => {
  const games = Number(positionals[0] ?? 1000);
  const seed = flags.seed ?? `run${Date.now()}`;
  const workers = Math.min(Number(flags.workers ?? 4), games);
  const hands = Number(flags.hands ?? games * 20);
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
    let done = 0;
    const stuck = () => {
      child.kill();
      const i = at(w, games) + done;
      fail(new Error(i < at(w + 1, games) ? `stuck for ${STUCK_MS / 1000} s on seed ${seed}-${i}` : 'stuck comparing hands'));
    };
    let timer = setTimeout(stuck, STUCK_MS);
    child.on('message', (m: { played?: Played; hands?: HandTotals }) => {
      clearTimeout(timer);
      if (!m.hands) timer = setTimeout(stuck, STUCK_MS);
      if (m.played) (done++, onPlayed(m.played));
      if (m.hands) {
        all.hands += m.hands.hands;
        all.wins += m.hands.wins;
        all.bad.push(...m.hands.bad);
      }
    });
    child.on('error', fail);
    child.on('exit', (code) => (clearTimeout(timer), code === 0 ? ok() : fail(new Error(`worker ${w} died with code ${code}`))));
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
  const shuffle = checkShuffle(seed);
  console.log(`shuffle and first banker: ${shuffle.length ? shuffle.join('; ') : 'even over 14400 matches'}`);
  const never = games >= ENOUGH_GAMES ? RARE.filter((k) => !seen.has(k)) : [];
  if (never.length) console.log(`NEVER HAPPENED, so not tested: ${never.join(', ')}`);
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
  if (failures.length || all.bad.length || shuffle.length || never.length) process.exitCode = 1;
  else console.log('\nCLEAN');
};

if (isWorker) process.once('message', (job: Job) => work(job));
else if (flags.replay !== undefined) replayCommand(flags.replay);
else await main();
