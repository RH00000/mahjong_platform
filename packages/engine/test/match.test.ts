/**
 * Phase 9: whole matches, moves picked by the fuzz driver (greedy discards, declines 1 win in 10
 * and steers into 游金, so the rare wins come up). Every hand must keep the rules.md "Scoring" invariants:
 * stacks total 400 and never go below 0, each loser pays min(pay, their stack), the banker
 * stays on a banker win or a draw and rotates otherwise, and the match ends exactly when
 * someone reaches 0. Replaying a match from its seed and actions gives the same result.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAction, createRng, dealHand, finishHand, legalActions, nextSeat, startMatch,
  type Action, type GameState, type HandOutcome, type Match, type Rng, type WinKind,
} from '../src/index.js';
import { pick } from './driver.js';

const MATCHES = 2000;
// A long synchronous loop starves vitest's worker heartbeat ("Timeout calling onTaskUpdate", seen on CI's 2-core runner); yield now and then.
const breathe = () => new Promise<void>((r) => setTimeout(r));
const MAX_HANDS = 200;
/** rules.md's multiplier table. 三金倒 is ×4 at the deal, ×3 on the last turn. */
const MULTIPLIERS: Record<WinKind, number[]> = {
  pingHu: [1], ziMo: [2], qiangGang: [2], youJin: [4], qiangJin: [4], tianHu: [4], sanJinDao: [4, 3],
};

const playHand = (rng: Rng, st: GameState): { st: GameState; actions: Action[] } => {
  const actions: Action[] = [];
  while (st.phase.kind !== 'over') {
    const a = pick(rng, st, legalActions(st), true);
    const r = applyAction(st, a);
    if (!r.ok) throw new Error(r.reason);
    actions.push(a);
    st = r.state;
  }
  return { st, actions };
};

/** Plays a whole match; checks every hand against the rules as it goes. */
const playMatch = (seed: string) => {
  let m = startMatch(seed);
  const rng = createRng(`moves-${seed}`);
  const log: Action[][] = [];
  const outcomes: HandOutcome[] = [];
  while (!m.over) {
    if (m.hands >= MAX_HANDS) throw new Error(`seed ${seed}: no end after ${MAX_HANDS} hands`);
    const { st, actions } = playHand(rng, dealHand(m));
    const out = finishHand(m, st);
    check(seed, m, out);
    log.push(actions);
    outcomes.push(out);
    m = out.match;
  }
  return { match: m, log, outcomes };
};

const check = (seed: string, before: Match, out: HandOutcome): void => {
  const where = `seed ${seed}, hand ${before.hands}`;
  const { score, delta, match: after } = out;
  const fail = (msg: string) => {
    throw new Error(`${where}: ${msg} (${JSON.stringify({ before, score, delta, after })})`);
  };
  if (after.stacks.reduce((a, b) => a + b, 0) !== 400) fail('stacks do not total 400');
  if (after.stacks.some((n) => n < 0)) fail('a stack went below 0');
  if (after.over !== after.stacks.includes(0)) fail('over does not match a stack at 0');
  if (after.hands !== before.hands + 1) fail('hand count did not go up by 1');

  if (score === null) {
    if (delta.some((d) => d !== 0)) fail('a draw moved money');
  } else {
    // Worked out here from rules.md, not with the engine's own helpers.
    const base = score.winner === before.banker ? 16 * 2 ** (before.bankerStreak - 1) : 8;
    const mult = MULTIPLIERS[score.kind];
    const shui = score.reasons.reduce((n, r) => n + r.shui, 0);
    if (score.base !== base) fail(`base ${score.base}, expected ${base}`);
    if (!mult.includes(score.multiplier)) fail(`multiplier ${score.multiplier} for ${score.kind}`);
    if (score.shui !== shui || score.pay !== (base + shui) * score.multiplier) fail('pay is not (底 + 水) × multiplier');
    for (let s = 0; s < 4; s++) {
      if (s === score.winner) continue;
      if (delta[s] !== -Math.min(score.pay, before.stacks[s]!)) fail(`seat ${s} paid ${-delta[s]!}`);
    }
  }
  const stays = score === null || score.winner === before.banker;
  const banker = stays ? before.banker : nextSeat(before.banker);
  const streak = stays ? before.bankerStreak + 1 : 1;
  if (after.banker !== banker || after.bankerStreak !== streak) fail(`banker ${after.banker}/${after.bankerStreak}, expected ${banker}/${streak}`);
};

describe('match: seeded bot matches', () => {
  it(`${MATCHES} matches keep every scoring invariant and all end`, async () => {
    const kinds = new Map<string, number>();
    let hands = 0;
    for (let i = 0; i < MATCHES; i++) {
      if (i % 50 === 0) await breathe();
      const { outcomes } = playMatch(`match-${i}`);
      hands += outcomes.length;
      for (const o of outcomes) {
        const k = o.score ? o.score.kind : 'draw';
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
      }
    }
    console.log(`${MATCHES} matches, ${hands} hands`, Object.fromEntries(kinds));
    // The rare wins must come up, or the invariants weren't tested on them. 天胡 is too rare to require (1 in 16,000 hands).
    for (const k of ['draw', 'pingHu', 'ziMo', 'youJin', 'qiangGang', 'qiangJin', 'sanJinDao']) expect(kinds.get(k) ?? 0, k).toBeGreaterThan(0);
  });

  it('replaying a match from its seed and actions gives the same scores and stacks', () => {
    for (let i = 0; i < 50; i++) {
      const seed = `replay-${i}`;
      const live = playMatch(seed);
      let m = startMatch(seed);
      live.log.forEach((actions, h) => {
        let st = dealHand(m);
        for (const a of actions) {
          const r = applyAction(st, a);
          if (!r.ok) throw new Error(`seed ${seed}, hand ${h}: ${r.reason}`);
          st = r.state;
        }
        const out = finishHand(m, st);
        expect(out, `seed ${seed}, hand ${h}`).toEqual(live.outcomes[h]);
        m = out.match;
      });
      expect(m).toEqual(live.match);
    }
  });

  it('the first banker is random: 40 seeds cover all 4 seats', () => {
    const seats = new Set(Array.from({ length: 40 }, (_, i) => startMatch(`banker-${i}`).banker));
    expect([...seats].sort()).toEqual([0, 1, 2, 3]);
  });

  it('each hand gets its own shuffle: another match seed or another hand number deals a different wall', () => {
    const m = startMatch('x');
    const wall = (st: GameState) => st.wall.flat();
    expect(wall(dealHand(m))).not.toEqual(wall(dealHand(startMatch('y'))));
    expect(wall(dealHand(m))).not.toEqual(wall(dealHand({ ...m, hands: 1 })));
  });
});
