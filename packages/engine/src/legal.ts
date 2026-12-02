/**
 * Phase 2c: what each seat may do right now. `legalActions` is the single rulebook:
 * `applyAction` accepts exactly the actions listed here.
 */
import { isWinningHand } from './gold.js';
import { emptyCounts, type Counts } from './hand.js';
import { countsAsType, nextSeat, type Seat } from './setup.js';
import { NUM_TYPES, tileType, type TileId, type TileType } from './tiles.js';
import { tilesLeft } from './wall.js';
import type { Action, ClaimPhase, GameState, Player, WinKind } from './game.js';

type Golds = Pick<GameState, 'config' | 'gold'>;

export const isGold = (st: Golds, id: TileId): boolean => tileType(id) === st.gold;

/** Non-gold tiles as counts (白 converted under the flag), plus the number of golds. */
export const splitHand = (st: Golds, ids: readonly TileId[]): { counts: Counts; golds: number } => {
  const counts = emptyCounts();
  let golds = 0;
  for (const id of ids) {
    if (isGold(st, id)) golds++;
    else counts[countsAsType(st, id)]!++;
  }
  return { counts, golds };
};

/** Is the hand complete, optionally with one outside tile of type `extra` and/or extra golds? */
export const completes = (st: Golds, p: Player, extra?: TileType, extraGolds = 0): boolean => {
  const { counts, golds } = splitHand(st, p.hand);
  if (extra !== undefined) counts[extra]!++;
  return isWinningHand(counts, golds + extraGolds, p.melds.length);
};

/** 游金: waiting with a lone gold as the pair's missing half, so every possible draw wins. */
export const isYouJinShape = (st: Golds, p: Player): boolean => {
  if (p.hand.length !== 16 - 3 * p.melds.length) return false;
  const { counts, golds } = splitHand(st, p.hand);
  if (golds === 0) return false;
  for (let t = 0; t < NUM_TYPES; t++) {
    if (counts[t] === 4) continue; // can't draw a 5th copy
    counts[t]!++;
    const ok = isWinningHand(counts, golds, p.melds.length);
    counts[t]!--;
    if (!ok) return false;
  }
  return true;
};

/** 1..3 = how far after `from` the seat sits in turn order (0 = `from` itself). */
const dist = (from: Seat, s: Seat): number => (s - from + 4) % 4;

/** Lowest non-gold ids in hand that count as type `t`. */
export const takeable = (st: Golds, p: Player, t: TileType): TileId[] =>
  p.hand.filter((id) => !isGold(st, id) && countsAsType(st, id) === t).sort((a, b) => a - b);

// ---- Opening (天胡 > 三金倒 > 抢金) ------------------------------------------

export const openingWin = (st: GameState, s: Seat): WinKind | null => {
  const p = st.players[s]!;
  if (s === st.banker && completes(st, p)) return 'tianHu';
  if (splitHand(st, p.hand).golds === 3) return 'sanJinDao';
  if (s !== st.banker && completes(st, p, undefined, 1)) return 'qiangJin'; // the indicator is a gold
  return null;
};

const OPEN_RANK: Partial<Record<WinKind, number>> = { tianHu: 3, sanJinDao: 2, qiangJin: 1 };
const CLAIM_RANK: Partial<Record<Action['type'], number>> = { hu: 3, peng: 2, mingGang: 2, chi: 1 };

/** Higher wins: rank first, then the seat closest after the discarder (or the banker). */
export const responseScore = (st: GameState, a: Action): number => {
  const ph = st.phase;
  if (a.type === 'pass') return 0;
  if (ph.kind === 'opening') return OPEN_RANK[openingWin(st, a.seat)!]! * 10 + 4 - dist(st.banker, a.seat);
  if (ph.kind === 'claim') return CLAIM_RANK[a.type]! * 10 + 4 - dist(ph.from, a.seat);
  throw new Error(`responseScore: no window open (${ph.kind})`);
};

// ---- Claim windows ------------------------------------------------------------

/** What seat `s` may call on the window's tile (pass not included). */
export const claimOptions = (st: GameState, ph: ClaimPhase, s: Seat): Action[] => {
  const p = st.players[s]!;
  const t = countsAsType(st, ph.tile);
  const out: Action[] = [];
  // 游金, a skipped win and a gold discard all mean "self-draw only": no discard win, no 抢杠.
  if (!p.youJin && !p.skippedWin && !p.goldDiscarded && completes(st, p, t)) out.push({ seat: s, type: 'hu' });
  if (ph.robKong) return out;
  const same = takeable(st, p, t);
  if (same.length >= 2) out.push({ seat: s, type: 'peng' });
  if (same.length >= 3 && tilesLeft(st.wall) > 0) out.push({ seat: s, type: 'mingGang' });
  if (s === nextSeat(ph.from) && t < 27) {
    const rank = t % 9;
    for (const lo of [rank - 2, rank - 1, rank]) {
      if (lo < 0 || lo + 2 > 8) continue;
      const others = [lo, lo + 1, lo + 2].filter((r) => r !== rank).map((r) => takeable(st, p, t - rank + r)[0]);
      if (others[0] !== undefined && others[1] !== undefined) {
        out.push({ seat: s, type: 'chi', tiles: [others[0], others[1]] });
      }
    }
  }
  return out;
};

// ---- A turn -------------------------------------------------------------------

/** 三金倒 outside the opening: only on a drawn turn with 19 or fewer tiles left. */
const sanJinLastTurn = (st: GameState, p: Player): boolean =>
  tilesLeft(st.wall) <= 19 && splitHand(st, p.hand).golds === 3;

/** The kind of a self-drawn win. A complete hand counts as 自摸/游金 before 三金倒. */
export const turnWinKind = (st: GameState, p: Player): WinKind | null =>
  completes(st, p) ? (p.youJin ? 'youJin' : 'ziMo') : sanJinLastTurn(st, p) ? 'sanJinDao' : null;

const turnOptions = (st: GameState, s: Seat, drew: boolean, qiangJin: boolean): Action[] => {
  const p = st.players[s]!;
  const out: Action[] = p.hand.map((tile) => ({ seat: s, type: 'discard', tile }));
  if (drew && turnWinKind(st, p)) out.push({ seat: s, type: 'hu' });
  if (qiangJin) {
    // Banker's 抢金: drop one tile, the other 16 + the indicator (a gold) complete the hand.
    for (const tile of p.hand) {
      const rest = { ...p, hand: p.hand.filter((id) => id !== tile) };
      if (completes(st, rest, undefined, 1)) out.push({ seat: s, type: 'hu', tile });
    }
  }
  if (tilesLeft(st.wall) > 0) {
    const { counts } = splitHand(st, p.hand);
    for (let t = 0; t < NUM_TYPES; t++) if (counts[t] === 4) out.push({ seat: s, type: 'anGang', tile: takeable(st, p, t)[0]! });
    for (const m of p.melds) {
      if (m.kind !== 'peng') continue;
      const fourth = takeable(st, p, countsAsType(st, m.tiles[0]!))[0];
      if (fourth !== undefined) out.push({ seat: s, type: 'jiaGang', tile: fourth });
    }
  }
  return out;
};

export const legalActions = (st: GameState): Action[] => {
  const ph = st.phase;
  switch (ph.kind) {
    case 'over':
      return [];
    case 'turn':
      return turnOptions(st, ph.seat, ph.drew, ph.qiangJin);
    case 'opening':
      return ph.waiting.flatMap((s): Action[] => [{ seat: s, type: 'hu' }, { seat: s, type: 'pass' }]);
    case 'claim':
      return ph.waiting.flatMap((s): Action[] => [...claimOptions(st, ph, s), { seat: s, type: 'pass' }]);
  }
};

/** Best score seat `s` could still answer with in the open window. */
export const bestPossible = (st: GameState, s: Seat): number => {
  const ph = st.phase;
  if (ph.kind === 'opening') return responseScore(st, { seat: s, type: 'hu' });
  if (ph.kind !== 'claim') return 0;
  return Math.max(0, ...claimOptions(st, ph, s).map((a) => responseScore(st, a)));
};
