/**
 * Phase 3: bot vs 3 opponents over many seeded games.
 *   pnpm sim [games=10000] [seed=1]
 * Run A: vs random players (the plan's bar: low end of the 95% interval above 25%, else exit 1).
 * Run C: vs greedy shanten players (for information).
 * All randomness is seeded, so the same arguments print the same results (timings aside).
 */
import {
  applyAction, chooseAction, createRng, goldShanten, setup, splitHand, startGame, viewFor,
  type Action, type GameState, type PlayerView, type Result, type Rng, type Seat,
} from '../src/index.js';

const GAMES = Number(process.argv[2] ?? 10000);
const SEED = process.argv[3] ?? '1';
const WARMUP = 200;

type Opponent = (v: PlayerView, rng: Rng) => Action;

const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[rng.nextInt(xs.length)]!;

/** Always takes a 胡, otherwise any legal action (calls included). */
const random: Opponent = (v, rng) => v.legal.find((a) => a.type === 'hu') ?? pickOne(rng, v.legal);

/** Always takes a 胡; on a turn, discards for the lowest gold shanten (random ties); never calls or gangs. */
const greedy: Opponent = (v, rng) => {
  const hu = v.legal.find((a) => a.type === 'hu');
  if (hu) return hu;
  if (v.phase.kind !== 'turn') return v.legal.find((a) => a.type === 'pass')!;
  const melds = v.players[v.seat]!.melds.length;
  const scored = v.legal.flatMap((a) => {
    if (a.type !== 'discard') return [];
    const { counts, golds } = splitHand(v, v.hand.filter((id) => id !== a.tile));
    return [[goldShanten(counts, golds, melds), a] as const];
  });
  const min = Math.min(...scored.map(([s]) => s));
  return pickOne(rng, scored.filter(([s]) => s === min).map(([, a]) => a));
};

const actor = (st: GameState): Seat => {
  const ph = st.phase;
  if (ph.kind === 'turn') return ph.seat;
  if (ph.kind === 'claim' || ph.kind === 'opening') return ph.waiting[0]!;
  throw new Error('no one to act');
};

interface Timings { turn: number[]; window: number[] }

/** Game i: banker from the seed, bot at (banker + i) % 4, so the bot is banker in exactly 1/4 of games. */
const play = (opp: Opponent, i: number, times: Timings | null, decisions: { n: number }) => {
  const dealRng = createRng(`${SEED}-deal-${i}`);
  const banker = dealRng.nextInt(4) as Seat;
  const bot = ((banker + i) % 4) as Seat;
  const oppRng = createRng(`${SEED}-opp-${i}`);
  let st = startGame(setup(dealRng, banker));
  while (st.phase.kind !== 'over') {
    const seat = actor(st);
    const v = viewFor(st, seat);
    let a: Action;
    if (seat === bot) {
      const t0 = performance.now();
      a = chooseAction(v);
      const dt = performance.now() - t0;
      if (times && decisions.n++ >= WARMUP) times[v.phase.kind === 'turn' ? 'turn' : 'window'].push(dt);
    } else a = opp(v, oppRng);
    const r = applyAction(st, a);
    if (!r.ok) throw new Error(`game ${i}: ${r.reason}`);
    st = r.state;
  }
  return { bot, result: st.phase.result as Result };
};

// Same seed twice must give the same games, or the printed numbers can't be reproduced.
for (const opp of [random, greedy]) {
  const once = () => JSON.stringify(Array.from({ length: 50 }, (_, i) => play(opp, i, null, { n: 0 })));
  if (once() !== once()) throw new Error('determinism check failed: same seed, different games');
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const us = (ms: number) => `${(ms * 1000).toFixed(1)} µs`;
const quantile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;

const run = (label: string, opp: Opponent): number => {
  const t0 = performance.now();
  const times: Timings = { turn: [], window: [] };
  const decisions = { n: 0 };
  let wins = 0, oppWins = 0, draws = 0, dealIns = 0;
  const byKind = new Map<string, number>();
  for (let i = 0; i < GAMES; i++) {
    const { bot, result: r } = play(opp, i, times, decisions);
    if (r.winner === null) draws++;
    else if (r.winner === bot) {
      wins++;
      byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
    } else {
      oppWins++;
      if (r.from === bot) dealIns++; // 平胡 on the bot's discard or 抢杠 on its 加杠
    }
  }
  const p = wins / GAMES;
  const half = 1.96 * Math.sqrt((p * (1 - p)) / GAMES);
  console.log(`\n== ${label}: ${GAMES} games, seed ${SEED} ==`);
  console.log(`bot win rate        ${pct(p)} ± ${pct(half)}  (95% interval ${pct(p - half)} – ${pct(p + half)})`);
  console.log(`bot win rate, decided games only  ${pct(wins / Math.max(1, wins + oppWins))}`);
  console.log(`opponent wins ${oppWins} · draws ${draws} · bot deal-ins ${dealIns} (${pct(dealIns / GAMES)} of games)`);
  console.log(`bot wins by type    ${[...byKind].map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  for (const k of ['turn', 'window'] as const) {
    const s = times[k].sort((a, b) => a - b);
    console.log(`decision time, ${k.padEnd(6)} n=${s.length}  p50 ${us(quantile(s, 0.5))} · p99 ${us(quantile(s, 0.99))} · max ${us(s[s.length - 1]!)}`);
  }
  console.log(`(first ${WARMUP} bot decisions not timed; max includes GC pauses) · runtime ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return p - half;
};

const low = run('A: bot vs 3 random', random);
run('C: bot vs 3 greedy', greedy);
if (low <= 0.25) {
  console.log(`\nFAIL: run A's 95% interval starts at ${pct(low)}, not above 25%`);
  process.exit(1);
}
console.log(`\nPASS: run A's 95% interval starts at ${pct(low)}, above 25%`);
