/**
 * Phase 2c fuzzer: thousands of seeded games, invariants checked after every action.
 * Driver: take a win 90% of the time (declining exercises 游金 and the skipped-win rule);
 * half the games discard greedily by gold shanten so hands actually get close to winning.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAction, goldShanten, isYouJinShape, legalActions, setup, splitHand, startGame, tilesLeft,
  createRng, isFlower, type Action, type GameState, type Rng, type Seat,
} from '../src/index.js';
import { expectAll144 } from './setup-helpers.js';

const GAMES = Number(process.env.FUZZ_GAMES ?? 2000);
const STEP_CAP = 2000;

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

// Yield to the event loop now and then so vitest's worker can send status updates (same fix as the gold oracle).
const breathe = () => new Promise<void>((r) => setTimeout(r));

const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[rng.nextInt(xs.length)]!;

const shantenAfter = (st: GameState, seat: Seat, tile: number): number => {
  const p = st.players[seat]!;
  const { counts, golds } = splitHand(st, p.hand.filter((id) => id !== tile));
  return goldShanten(counts, golds, p.melds.length);
};

const pick = (rng: Rng, st: GameState, legal: Action[], greedy: boolean): Action => {
  const hus = legal.filter((a) => a.type === 'hu');
  if (hus.length && rng.nextInt(10) !== 0) return pickOne(rng, hus);
  const rest = legal.filter((a) => a.type !== 'hu');
  if (st.phase.kind !== 'turn') return pickOne(rng, rest);

  const seat = st.phase.seat;
  const gangs = rest.filter((a) => a.type === 'anGang' || a.type === 'jiaGang');
  if (gangs.length && rng.nextInt(2) === 0) return pickOne(rng, gangs);
  const discards = rest.filter((a): a is Extract<Action, { tile: number }> => a.type === 'discard');
  if (hus.length) {
    // Just declined a win: go for 游金 if a discard gets there.
    const p = st.players[seat]!;
    const yj = discards.filter((a) => isYouJinShape(st, { ...p, hand: p.hand.filter((id) => id !== a.tile) }));
    if (yj.length) return pickOne(rng, yj);
  }
  if (!greedy) return pickOne(rng, discards);
  const scored = discards.map((a) => [shantenAfter(st, seat, a.tile), a] as const);
  const min = Math.min(...scored.map(([s]) => s));
  return pickOne(rng, scored.filter(([s]) => s === min).map(([, a]) => a));
};

const allTiles = (st: GameState) => [
  st.wall.flat(),
  [st.goldIndicator],
  ...st.players.flatMap((p) => [p.hand, p.flowers, p.discards, p.melds.flatMap((m) => m.tiles)]),
];

// Plain throws, not expect(): this runs hundreds of thousands of times.
const assert = (cond: boolean, msg: string): void => {
  if (!cond) throw new Error(msg);
};

const checkInvariants = (st: GameState): void => {
  expectAll144(...allTiles(st)); // 1. every tile exactly once
  for (const p of st.players) {
    for (const id of p.hand) assert(!isFlower(id), `flower ${id} in a hand`); // 3.
    for (const m of p.melds) for (const id of m.tiles) assert(!isFlower(id), `flower ${id} in a meld`);
  }
  const ph = st.phase;
  if (ph.kind === 'over') {
    if (ph.result.winner === null) assert(tilesLeft(st.wall) <= 16, `draw game with ${tilesLeft(st.wall)} left`); // 4.
    return;
  }
  // 2. hand sizes: the seat about to act holds 17 - 3m, everyone else 16 - 3m.
  const active =
    ph.kind === 'turn' ? ph.seat : ph.kind === 'claim' && ph.robKong ? ph.from : ph.kind === 'opening' ? st.banker : -1;
  st.players.forEach((p, s) => {
    const want = (s === active ? 17 : 16) - 3 * p.melds.length;
    assert(p.hand.length === want, `seat ${s} holds ${p.hand.length}, expected ${want} (${ph.kind})`);
  });
};

const junk = (rng: Rng): Action => {
  const seat = rng.nextInt(4) as Seat;
  const tile = rng.nextInt(150);
  const kinds: Action[] = [
    { seat, type: 'discard', tile }, { seat, type: 'anGang', tile }, { seat, type: 'jiaGang', tile },
    { seat, type: 'chi', tiles: [tile, tile + 4] }, { seat, type: 'peng' }, { seat, type: 'mingGang' },
    { seat, type: 'pass' }, { seat, type: 'hu' }, { seat, type: 'hu', tile },
  ];
  return pickOne(rng, kinds);
};

const sameAction = (a: Action, b: Action) => JSON.stringify(a) === JSON.stringify(b);

let robWindows = 0;

const play = (seed: number) => {
  const rng = createRng(`driver-${seed}`);
  const banker = (seed % 4) as Seat;
  const greedy = seed % 2 === 0;
  const checkAll = seed % 10 === 0; // 5. every listed action accepted (costly, so 1 game in 10)
  let st = startGame(setup(createRng(seed), banker));
  const log: Action[] = [];
  for (let step = 0; st.phase.kind !== 'over'; step++) {
    assert(step < STEP_CAP, `seed ${seed}: game never ended`); // 8.
    checkInvariants(st);
    deepFreeze(st); // 6. applyAction must not change its input
    const legal = legalActions(st);
    assert(legal.length > 0, `seed ${seed}: no legal action in ${st.phase.kind}`);
    if (checkAll) for (const a of legal) assert(applyAction(st, a).ok, `seed ${seed}: listed action rejected`);
    const j = junk(rng);
    if (!legal.some((a) => sameAction(a, j))) assert(!applyAction(st, j).ok, `seed ${seed}: junk accepted`);
    const a = pick(rng, st, legal, greedy);
    const res = applyAction(st, a);
    if (!res.ok) throw new Error(`seed ${seed}: ${res.reason}`);
    st = res.state;
    log.push(a);
    if (st.phase.kind === 'claim' && st.phase.robKong) robWindows++;
  }
  checkInvariants(st);
  // 7. replay: same seed + same log gives the same final state.
  let re = startGame(setup(createRng(seed), banker));
  for (const a of log) {
    const res = applyAction(re, a);
    if (!res.ok) throw new Error(`seed ${seed} replay: ${res.reason}`);
    re = res.state;
  }
  expect(re).toEqual(st);
  return st.phase.kind === 'over' ? st.phase.result : null;
};

describe('phase 2c: fuzzer', () => {
  it(`${GAMES} random games: invariants hold, every outcome happens`, async () => {
    const seen = new Map<string, number>();
    for (let seed = 0; seed < GAMES; seed++) {
      if (seed % 20 === 0) await breathe();
      const r = play(seed)!;
      const k = r.winner === null ? 'draw' : r.kind;
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    console.log('outcomes:', Object.fromEntries(seen), '抢杠 windows opened:', robWindows);
    // 天胡, 抢金 and an actual 抢杠 win need a lucky deal; rigged tests in game.test.ts cover them.
    for (const k of ['draw', 'pingHu', 'ziMo', 'youJin', 'sanJinDao']) {
      expect(seen.get(k) ?? 0, `never saw ${k}`).toBeGreaterThan(0);
    }
    expect(robWindows, 'no 抢杠 window ever opened').toBeGreaterThan(0);
  });
});
