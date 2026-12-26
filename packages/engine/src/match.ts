/**
 * Phase 9: a match is one 考 (rules.md "A match"). Everyone starts with 100 水; hands go on
 * until one ends with a player at 0. Hand n deals from the seed `${seed}/${n}`.
 */
import { startGame, type GameState } from './game.js';
import { scoreHand, type HandScore } from './score.js';
import { nextSeat, setup, type Config, type Seat } from './setup.js';
import { createRng, createSecureRng, type Rng } from './tiles.js';

export const START_STACK = 100;

/**
 * How a match seed says which generator deals it. New matches start with this and use `createSecureRng`. Seeds without
 * it are older and keep `createRng`, or their stored replays would deal other tiles.
 */
export const SEED_PREFIX = 's2:';

const rngFor = (matchSeed: string, seed: string): Pick<Rng, 'nextInt'> =>
  matchSeed.startsWith(SEED_PREFIX) ? createSecureRng(seed) : createRng(seed);

export interface Match {
  seed: string;
  /** Hands finished so far; also the number of the next hand. */
  hands: number;
  banker: Seat;
  /** Hands in a row the current banker has held it, 1 on their first. */
  bankerStreak: number;
  /** By seat. Always sums to 4 × START_STACK, never below 0. */
  stacks: number[];
  over: boolean;
}

export interface HandOutcome {
  match: Match;
  /** null for a draw game. */
  score: HandScore | null;
  /** By seat: what each stack changed by, after the cap. */
  delta: number[];
}

export const startMatch = (seed: string): Match => ({
  seed,
  hands: 0,
  banker: rngFor(seed, `banker-${seed}`).nextInt(4) as Seat,
  bankerStreak: 1,
  stacks: [START_STACK, START_STACK, START_STACK, START_STACK],
  over: false,
});

export const handSeed = (m: Match): string => `${m.seed}/${m.hands}`;

/** What deals the match's next hand. */
export const handRng = (m: Match): Pick<Rng, 'nextInt'> => rngFor(m.seed, handSeed(m));

export const dealHand = (m: Match, cfg: Partial<Config> = {}): GameState => {
  if (m.over) throw new Error('dealHand: match is over');
  return startGame(setup(handRng(m), m.banker, cfg));
};

/** Score the finished hand, pay it out (capped at each loser's stack), then rotate the banker. */
export const finishHand = (m: Match, st: GameState): HandOutcome => {
  if (m.over) throw new Error('finishHand: match is over');
  const score = scoreHand(st, m.bankerStreak);
  const delta = [0, 0, 0, 0];
  if (score) {
    for (let s = 0; s < 4; s++) {
      if (s === score.winner) continue;
      const paid = Math.min(score.pay, m.stacks[s]!);
      delta[s]! -= paid;
      delta[score.winner]! += paid;
    }
  }
  const stacks = m.stacks.map((n, s) => n + delta[s]!);
  const stays = score === null || score.winner === m.banker;
  const match: Match = {
    seed: m.seed,
    hands: m.hands + 1,
    banker: stays ? m.banker : nextSeat(m.banker),
    bankerStreak: stays ? m.bankerStreak + 1 : 1,
    stacks,
    over: stacks.some((n) => n === 0),
  };
  return { match, score, delta };
};
