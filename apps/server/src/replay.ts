/**
 * Phase 6: one game, rebuilt from its seed and its action log. The room runs every live move
 * through `step`, so recovery after a restart and the replay page can't drift from live play.
 * Pure (engine only): the browser imports this file too.
 */
import {
  applyAction, createRng, responseScore, setup, startGame,
  type Action, type GameState, type Phase, type Seat,
} from '@mahjong/engine';
import type { GameEvent } from './protocol.js';

/** The deal for a seed. */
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

/** Every decision point from the deal (seq 1) on, and the state after the last action. */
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
