/**
 * Phase 9: score a finished hand (rules.md "Scoring"). Each loser owes the winner
 * (底 + 水) × multiplier; the match layer caps that at what the loser has left.
 */
import { isWinningHand } from './gold.js';
import { splitHand } from './legal.js';
import { countsAsType, type Seat } from './setup.js';
import { FIRST_FLOWER, isHonor, type TileType } from './tiles.js';
import type { GameState, MeldKind, WinKind } from './game.js';

export type ShuiItem =
  | { what: 'flower'; count: number }
  | { what: 'flowerSet'; set: 'seasons' | 'plants' }
  | { what: 'gold'; count: number }
  /** `anKe`: concealed pung in hand. `peng` here can also be a hand pung finished by the winning discard. */
  | { what: Exclude<MeldKind, 'chi'> | 'anKe'; tile: TileType };

export type Reason = ShuiItem & { shui: number };

export interface HandScore {
  winner: Seat;
  kind: WinKind;
  base: number;
  multiplier: number;
  shui: number;
  reasons: Reason[];
  /** What each of the other three owes, before the stack cap. */
  pay: number;
}

export const NON_BANKER_BASE = 8;
export const bankerBase = (streak: number): number => 16 * 2 ** (streak - 1);

const MULTIPLIER: Record<WinKind, number> = {
  pingHu: 1, ziMo: 2, qiangGang: 2, youJin: 4, qiangJin: 4, tianHu: 4, sanJinDao: 4,
};

/** [suit, honor] 水 per set kind. */
const SET_SHUI: Record<Exclude<MeldKind, 'chi'> | 'anKe', [number, number]> = {
  peng: [0, 1], anKe: [1, 2], mingGang: [2, 3], jiaGang: [2, 3], anGang: [3, 4],
};
const setShui = (what: keyof typeof SET_SHUI, t: TileType): number => SET_SHUI[what][isHonor(t) ? 1 : 0];

/** null for a draw game. Throws if the hand isn't over. */
export const scoreHand = (st: GameState, bankerStreak: number): HandScore | null => {
  if (st.phase.kind !== 'over') throw new Error(`scoreHand: hand not over (${st.phase.kind})`);
  const r = st.phase.result;
  if (r.winner === null) return null;
  const p = st.players[r.winner]!;
  const reasons: Reason[] = [];

  // Flowers: a full set counts 8 instead of its 4 singles.
  let singles = 0;
  for (const [set, first] of [['seasons', FIRST_FLOWER], ['plants', FIRST_FLOWER + 4]] as const) {
    const n = p.flowers.filter((id) => id >= first && id < first + 4).length;
    if (n === 4) reasons.push({ what: 'flowerSet', set, shui: 8 });
    else singles += n;
  }
  if (singles) reasons.push({ what: 'flower', count: singles, shui: singles });

  // Golds in hand; for 抢金 the indicator counts as one more.
  const { counts, golds: held } = splitHand(st, p.hand);
  const golds = held + (r.kind === 'qiangJin' ? 1 : 0);
  if (golds) reasons.push({ what: 'gold', count: golds, shui: golds });

  for (const m of p.melds) {
    if (m.kind === 'chi') continue;
    const t = countsAsType(st, m.tiles[0]!);
    reasons.push({ what: m.kind, tile: t, shui: setShui(m.kind, t) });
  }

  // 三金倒 needn't be a complete hand, so its concealed tiles score nothing.
  if (r.kind !== 'sanJinDao') {
    // A pung finished by another player's tile (discard or robbed kong) is a 碰.
    const theirs = (r.kind === 'pingHu' || r.kind === 'qiangGang') && r.tile !== undefined ? countsAsType(st, r.tile) : -1;
    reasons.push(...bestPungs(counts, golds, p.melds.length, theirs));
  }

  const filtered = reasons.filter((x) => x.shui > 0);
  const shui = filtered.reduce((n, x) => n + x.shui, 0);
  const base = r.winner === st.banker ? bankerBase(bankerStreak) : NON_BANKER_BASE;
  const multiplier = r.kind === 'sanJinDao' && !r.opening ? 3 : MULTIPLIER[r.kind];
  return { winner: r.winner, kind: r.kind, base, multiplier, shui, reasons: filtered, pay: (base + shui) * multiplier };
};

/** The real-tile pungs in hand worth the most 水, over every split that still completes the hand. */
const bestPungs = (counts: number[], golds: number, melds: number, theirs: TileType): Reason[] => {
  const cands = counts.flatMap((c, t) => (c >= 3 ? [t] : []));
  let best: Reason[] = [];
  let bestShui = -1;
  for (let mask = 0; mask < 1 << cands.length; mask++) {
    const rest = counts.slice();
    const picked: Reason[] = [];
    cands.forEach((t, i) => {
      if (!((mask >> i) & 1)) return;
      rest[t]! -= 3;
      // Still a 暗刻 if the hand held 3 without the other player's tile.
      const what = t === theirs && counts[t]! - 1 < 3 ? 'peng' : 'anKe';
      picked.push({ what, tile: t, shui: setShui(what, t) });
    });
    if (!isWinningHand(rest, golds, melds + picked.length)) continue;
    const total = picked.reduce((n, x) => n + x.shui, 0);
    if (total > bestShui) [best, bestShui] = [picked, total];
  }
  return best;
};
