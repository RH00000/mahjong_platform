// A second, brute-force win checker, written from RULES.md (T, G, W, X5-X7) without reading the
// engine's own win code, so the two can be compared.

const HONORS = 27; // types 27..33 make no runs

function countTypes(types: readonly number[]): number[] {
  const counts = new Array<number>(34).fill(0);
  for (const t of types) counts[t]!++;
  return counts;
}

/**
 * Tries every way to split the tiles into `sets` sets, plus a pair if `pair`. Returns the most 水,
 * or null if no split exists. `shui[t]` is what a triplet of three real t is worth.
 * The caller has checked that the number of tiles is right.
 */
function best(counts: number[], golds: number, sets: number, pair: boolean, shui: number[]): number | null {
  const t = counts.findIndex((n) => n > 0);
  if (t === -1) return 0; // only golds left, and they make whatever is missing

  let top: number | null = null;

  // Put `real` in one group, let golds fill it up to `size`, and split the rest.
  const tryGroup = (real: number[], size: 2 | 3, gain: number): void => {
    const paid = size - real.length;
    if (paid > golds) return;
    for (const r of real) counts[r]!--;
    if (real.every((r) => counts[r]! >= 0)) {
      const rest =
        size === 2 ? best(counts, golds - paid, sets, false, shui) : best(counts, golds - paid, sets - 1, pair, shui);
      if (rest !== null && (top === null || rest + gain > top)) top = rest + gain;
    }
    for (const r of real) counts[r]!++;
  };

  // A gold is also tried where a real tile would fit: 1 2 gold + 333 beats 1 2 3 + 3 3 gold.
  if (pair) {
    tryGroup([t, t], 2, 0);
    tryGroup([t], 2, 0);
  }
  if (sets > 0) {
    tryGroup([t, t, t], 3, shui[t]!);
    tryGroup([t, t], 3, 0);
    tryGroup([t], 3, 0); // also covers a run of t and two golds: the same tiles are used up
    if (t < HONORS) {
      const rank = t % 9; // 0..8
      if (rank <= 6) {
        tryGroup([t, t + 1, t + 2], 3, 0);
        tryGroup([t, t + 2], 3, 0);
      }
      if (rank <= 7) tryGroup([t, t + 1], 3, 0); // for 8-9 the gold is the 7
    }
  }
  return top;
}

const NO_SHUI = new Array<number>(34).fill(0);

/** Do all the tiles and golds make exactly `sets` sets and a pair? */
export function canWin(types: readonly number[], golds: number, sets: number): boolean {
  if (types.length + golds !== 3 * sets + 2) return false;
  return best(countTypes(types), golds, sets, true, NO_SHUI) !== null;
}

/** Do all the tiles and golds make exactly `sets` sets, with no pair? */
export function canMakeSets(types: readonly number[], golds: number, sets: number): boolean {
  if (types.length + golds !== 3 * sets) return false;
  return best(countTypes(types), golds, sets, false, NO_SHUI) !== null;
}

/**
 * The most 水 from triplets of three real tiles, over every split into `sets` sets and a pair.
 * `theirs` is the type of the tile won from another player (already in `types`), null on a self-draw.
 */
export function bestPungShui(
  types: readonly number[],
  golds: number,
  sets: number,
  theirs: number | null,
): number | null {
  if (types.length + golds !== 3 * sets + 2) return null;
  const counts = countTypes(types);
  const shui = counts.map((n, t) => {
    const needsTheirs = t === theirs && n < 4; // fewer than 3 others: it's a 碰, worth 1 less
    return (t < HONORS ? 1 : 2) - (needsTheirs ? 1 : 0);
  });
  return best(counts, golds, sets, true, shui);
}
