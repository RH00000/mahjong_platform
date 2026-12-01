/**
 * Slow, simple references for the gold oracle. Test-only. No golds here:
 * the oracle substitutes them first. Counts may go above 4 (a gold as a 5th copy).
 */
import { total } from '../src/hand.js';

const isSuit = (t: number): boolean => t < 27;

/** Textbook check: pick a pair, then strip triplets and runs from the lowest tile up. */
export const isCompleteNoGold = (c: readonly number[], sets: number): boolean => {
  if (total(c) !== 3 * sets + 2) return false;
  for (let p = 0; p < 34; p++) {
    if (c[p]! < 2) continue;
    const h = c.slice();
    h[p]! -= 2;
    if (stripsClean(h)) return true;
  }
  return false;
};

// Lowest tile first: a triplet if there are 3+, else it must start a run.
const stripsClean = (h: number[]): boolean => {
  for (let i = 0; i < 34; i++) {
    while (h[i]! > 0) {
      if (h[i]! >= 3) h[i]! -= 3;
      else if (isSuit(i) && i % 9 <= 6 && h[i + 1]! > 0 && h[i + 2]! > 0) {
        h[i]!--;
        h[i + 1]!--;
        h[i + 2]!--;
      } else return false;
    }
  }
  return true;
};

/**
 * Fewest tiles to add for `sets` sets + a pair, tiles that don't fit set aside.
 * One search over the whole hand: no per-suit split, no cache, no merge.
 */
export const refNeed = (c: readonly number[], sets: number): number => {
  const h = c.slice();
  let best = Infinity;
  const go = (i: number, k: number, p: number, cost: number): void => {
    if (k > sets || cost >= best) return;
    while (i < 34 && h[i] === 0) i++;
    if (i === 34) {
      best = Math.min(best, cost + 3 * (sets - k) + (p ? 0 : 2));
      return;
    }
    const n = h[i]!;
    for (let u = 1; u <= Math.min(n, 3); u++) {
      h[i]! -= u;
      go(i, k + 1, p, cost + 3 - u);
      h[i]! += u;
    }
    if (!p) {
      for (let u = 1; u <= Math.min(n, 2); u++) {
        h[i]! -= u;
        go(i, k, 1, cost + 2 - u);
        h[i]! += u;
      }
    }
    if (isSuit(i)) runs(i, k, p, cost);
    // Set aside last, so good answers come first and `cost >= best` prunes more.
    h[i]!--;
    go(i, k, p, cost);
    h[i]!++;
  };
  const runs = (i: number, k: number, p: number, cost: number): void => {
    const base = i - (i % 9);
    // Runs containing i. Lower ranks are empty (i is the lowest left); higher ones optional.
    for (let s = Math.max(base, i - 2); s <= Math.min(i, base + 6); s++) {
      const above = [s + 1, s + 2].filter((r) => r > i && h[r]! > 0);
      for (let mask = 0; mask < 1 << above.length; mask++) {
        const used = [i, ...above.filter((_, b) => (mask >> b) & 1)];
        for (const r of used) h[r]!--;
        go(i, k + 1, p, cost + 3 - used.length);
        for (const r of used) h[r]!++;
      }
    }
  };
  go(0, 0, 0, 0);
  return best;
};
