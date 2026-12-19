/**
 * Phase 6: one game, rebuilt from its seed and its action log. The room runs every live move
 * through `step`, so recovery after a restart and the replay page can't drift from live play.
 * Pure (engine only): the browser imports this file too.
 */
import {
  applyAction, bankerBase, createRng, dealHand, finishHand, responseScore, setup, startGame, startMatch,
  type Action, type GameState, type HandOutcome, type Match, type Phase, type Seat,
} from '@mahjong/engine';
import type { GameEvent, MatchView } from './protocol.js';

/** v1's deal for a seed (a single hand, not a match). Kept so v1 games replay. */
export const newGame = (seed: string): GameState =>
  startGame(setup(createRng(seed), createRng(`banker-${seed}`).nextInt(4) as Seat));

/** An answer that leaves the same window open is not a new decision point: `seq` stays. */
const sameWindow = (a: Phase, b: Phase): boolean =>
  (a.kind === 'opening' && b.kind === 'opening') ||
  (a.kind === 'claim' && b.kind === 'claim' && a.tile === b.tile && a.from === b.from && a.robKong === b.robKong);

/** `event` null: the same claim window is still open (no new decision point). */
export type Step = { ok: true; state: GameState; event: GameEvent | null } | { ok: false; reason: string };

/** One action: the next state, and what everyone is shown if it opens a new decision point. */
export const step = (old: GameState, action: Action): Step => {
  const r = applyAction(old, action);
  if (!r.ok) return { ok: false, reason: r.reason };
  const ph = old.phase;
  if (sameWindow(ph, r.state.phase)) return { ok: true, state: r.state, event: null };
  if (ph.kind !== 'claim' && ph.kind !== 'opening') return { ok: true, state: r.state, event: action };
  // The window closed: the event is its best answer, counting this one.
  let claim = ph.best;
  if (action.type !== 'pass' && (!claim || responseScore(old, action) > responseScore(old, claim))) claim = action;
  return { ok: true, state: r.state, event: claim ?? { type: 'noClaim' } };
};

/** One decision point. `seq` matches what the live game sent with it. */
export interface Frame {
  seq: number;
  state: GameState;
  event: GameEvent | null;
}

/** One hand of a match: its decision points, its actions, and its outcome once it's over. */
export interface HandReplay {
  frames: Frame[];
  state: GameState;
  actions: Action[];
  outcome: HandOutcome | null;
}

/**
 * Phase 10: a match from its seed and its actions, all hands in one flat list. A hand ends when its
 * state is over, so the next action belongs to the next hand. `seq` counts on across hands, as in the
 * live room. `match` is after the last finished hand; if that hand is over the next one isn't dealt yet.
 */
export const replayMatch = (seed: string, actions: Action[]): { hands: HandReplay[]; match: Match; seq: number } => {
  let match = startMatch(seed);
  const hands: HandReplay[] = [];
  let seq = 0;
  const deal = () => {
    const state = dealHand(match);
    hands.push({ frames: [{ seq: ++seq, state, event: null }], state, actions: [], outcome: null });
  };
  deal();
  actions.forEach((a, i) => {
    if (hands.at(-1)!.outcome) deal(); // throws if the match is over: nothing may follow its last hand
    const h = hands.at(-1)!;
    const s = step(h.state, a);
    if (!s.ok) throw new Error(`action ${i} (hand ${hands.length - 1}) is illegal: ${s.reason}`);
    h.state = s.state;
    h.actions.push(a);
    if (s.event) h.frames.push({ seq: ++seq, state: s.state, event: s.event });
    if (s.state.phase.kind === 'over') match = (h.outcome = finishHand(match, s.state)).match;
  });
  return { hands, match, seq };
};

/** v1 (rules_version 1): one hand dealt by `newGame`. Every decision point from the deal (seq 1) on, and the state after the last action. */
export const replay = (seed: string, actions: Action[]): { frames: Frame[]; state: GameState } => {
  let state = newGame(seed);
  const frames: Frame[] = [{ seq: 1, state, event: null }];
  actions.forEach((a, i) => {
    const s = step(state, a);
    if (!s.ok) throw new Error(`action ${i} is illegal: ${s.reason}`);
    state = s.state;
    if (s.event) frames.push({ seq: frames.length + 1, state, event: s.event });
  });
  return { frames, state };
};

/**
 * Phase 10: the match as a client sees it. The live room and the replay page both build it here, so the
 * score panel can't differ between them. `outcomes`: every finished hand so far; `match`: after the last of them;
 * `done`: the current hand is the last of `outcomes` (it's over).
 */
export const matchView = (o: {
  id: string | null; outcomes: HandOutcome[]; match: Match; done: boolean; ready: MatchView['ready'];
}): MatchView => ({
  id: o.id,
  hand: o.outcomes.length - (o.done ? 1 : 0),
  stacks: o.match.stacks,
  history: o.outcomes.map((x) => ({ winner: x.score?.winner ?? null, kind: x.score?.kind ?? null, delta: x.delta })),
  score: o.done ? o.outcomes.at(-1)!.score : null,
  next: o.done && !o.match.over ? { banker: o.match.banker, base: bankerBase(o.match.bankerStreak) } : null,
  ready: o.ready,
  over: o.match.over,
});
