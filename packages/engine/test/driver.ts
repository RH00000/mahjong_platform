/**
 * How the test games pick moves (shared by the fuzzer and the view test).
 * Take a win 90% of the time (declining exercises 游金 and the skipped-win rule);
 * `greedy` games discard by lowest gold shanten so hands actually get close to winning.
 */
import { goldShanten, isYouJinShape, splitHand, type Action, type GameState, type Rng, type Seat } from '../src/index.js';

export const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[rng.nextInt(xs.length)]!;

const shantenAfter = (st: GameState, seat: Seat, tile: number): number => {
  const p = st.players[seat]!;
  const { counts, golds } = splitHand(st, p.hand.filter((id) => id !== tile));
  return goldShanten(counts, golds, p.melds.length);
};

export const pick = (rng: Rng, st: GameState, legal: Action[], greedy: boolean): Action => {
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
