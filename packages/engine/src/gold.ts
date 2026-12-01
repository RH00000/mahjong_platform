/**
 * Gold-aware hand checking for Xiamen: 5 sets + a pair, golds are wildcards.
 *
 * `need` = the fewest tiles to add to the non-gold tiles (setting aside any
 * that don't fit) to complete the hand. Each gold pays for one of them, so
 * shanten = need - golds - 1, and a win is shanten -1.
 */
import { total } from './hand.js';
import { NUM_TYPES } from './tiles.js';

const SETS = 5;
const INF = 99;
/** A group's table: index k * 2 + p = fewest tiles to add for k sets and p pairs (0/1). */
const WIDTH = (SETS + 1) * 2;
const at = (k: number, p: number): number => k * 2 + p;

// Base 9, not 5: the oracle substitutes up to 4 golds onto a type already held 4 times (up to 8 copies).
const BASE = 9;
const POW = Array.from({ length: 9 }, (_, i) => BASE ** i);
const digit = (key: number, i: number): number => Math.floor(key / POW[i]!) % BASE;

const suitMemo = new Map<number, Uint8Array>();
const honorMemo = new Map<number, Uint8Array>();

/** Table for one suit (runs = true) or the 7 honors (runs = false), cached by base-9 key. */
const groupTable = (key: number, runs: boolean): Uint8Array => {
  const memo = runs ? suitMemo : honorMemo;
  let t = memo.get(key);
  if (t === undefined) {
    t = computeTable(key, runs);
    memo.set(key, t);
  }
  return t;
};

const computeTable = (key: number, runs: boolean): Uint8Array => {
  const t = new Uint8Array(WIDTH).fill(INF);
  if (key === 0) {
    t[0] = 0;
    return t;
  }
  let i = 0;
  while (digit(key, i) === 0) i++;
  const c = digit(key, i);

  // Whatever the lowest tile i does, recurse on the rest and shift by (dk sets, dp pairs).
  const from = (rest: number, cost: number, dk: number, dp: number) => {
    const sub = groupTable(rest, runs);
    for (let k = 0; k + dk <= SETS; k++) {
      for (let p = 0; p + dp <= 1; p++) {
        const v = sub[at(k, p)]! + cost;
        if (v < t[at(k + dk, p + dp)]!) t[at(k + dk, p + dp)] = v;
      }
    }
  };

  from(key - POW[i]!, 0, 0, 0); // set it aside
  for (let u = 1; u <= Math.min(c, 3); u++) from(key - u * POW[i]!, 3 - u, 1, 0); // triplet
  for (let u = 1; u <= Math.min(c, 2); u++) from(key - u * POW[i]!, 2 - u, 0, 1); // pair
  if (runs) {
    // Runs s..s+2 containing i. Ranks below i are empty (always added); ranks above may be used or added.
    for (let s = Math.max(0, i - 2); s <= Math.min(i, 6); s++) {
      const above = [s + 1, s + 2].filter((r) => r > i && digit(key, r) > 0);
      for (let mask = 0; mask < 1 << above.length; mask++) {
        let rest = key - POW[i]!;
        let used = 1;
        above.forEach((r, b) => {
          if ((mask >> b) & 1) {
            rest -= POW[r]!;
            used++;
          }
        });
        from(rest, 3 - used, 1, 0);
      }
    }
  }
  return t;
};

const groupKey = (c: readonly number[], offset: number, len: number): number => {
  let key = 0;
  for (let i = offset + len - 1; i >= offset; i--) key = key * BASE + c[i]!;
  return key;
};

/**
 * Fewest tiles to add to `c` for (5 - meldCount) sets + a pair.
 * Unchecked, and counts may go up to 8 (golds as extra copies); exported for the oracle.
 */
export const goldNeed = (c: readonly number[], meldCount: number): number => {
  const groups = [
    groupTable(groupKey(c, 0, 9), true),
    groupTable(groupKey(c, 9, 9), true),
    groupTable(groupKey(c, 18, 9), true),
    groupTable(groupKey(c, 27, 7), false),
  ];
  let acc = new Uint8Array(WIDTH).fill(INF);
  acc[0] = 0;
  for (const g of groups) {
    const out = new Uint8Array(WIDTH).fill(INF);
    for (let k1 = 0; k1 <= SETS; k1++)
      for (let p1 = 0; p1 <= 1; p1++)
        for (let k2 = 0; k1 + k2 <= SETS; k2++)
          for (let p2 = 0; p1 + p2 <= 1; p2++) {
            const v = acc[at(k1, p1)]! + g[at(k2, p2)]!;
            if (v < out[at(k1 + k2, p1 + p2)]!) out[at(k1 + k2, p1 + p2)] = v;
          }
    acc = out;
  }
  // Sets and the pair with no natural tile at all are made entirely of added tiles.
  const sets = SETS - meldCount;
  let best = INF;
  for (let k = 0; k <= sets; k++)
    for (let p = 0; p <= 1; p++) best = Math.min(best, acc[at(k, p)]! + 3 * (sets - k) + (p ? 0 : 2));
  return best;
};

const isIntIn = (n: number, lo: number, hi: number): boolean => Number.isInteger(n) && n >= lo && n <= hi;

const check = (c: readonly number[], golds: number, meldCount: number, waitingOk: boolean): void => {
  if (c.length !== NUM_TYPES) throw new RangeError(`expected ${NUM_TYPES} counts, got ${c.length}`);
  for (let i = 0; i < NUM_TYPES; i++) if (!isIntIn(c[i]!, 0, 4)) throw new RangeError(`bad count ${c[i]} at type ${i}`);
  if (!isIntIn(golds, 0, 4)) throw new RangeError(`bad gold count ${golds}`);
  if (!isIntIn(meldCount, 0, SETS)) throw new RangeError(`bad meld count ${meldCount}`);
  const n = total(c) + golds;
  const full = 17 - 3 * meldCount;
  if (n !== full && !(waitingOk && n === full - 1)) {
    throw new RangeError(`hand has ${n} tiles, expected ${waitingOk ? `${full - 1} or ` : ''}${full}`);
  }
};

/**
 * Gold-aware shanten. `concealed` = non-gold tiles (白 already converted),
 * `golds` = wildcards held, `meldCount` = called sets. -1 = complete, 0 = one tile away.
 * Hand size must be 17 - 3m (about to discard) or 16 - 3m (waiting to draw).
 */
export const goldShanten = (concealed: readonly number[], golds: number, meldCount: number): number => {
  check(concealed, golds, meldCount, true);
  return goldNeed(concealed, meldCount) - golds - 1;
};

/** True if the full-size hand (17 - 3m tiles) is 5 sets + a pair with golds as wildcards. */
export const isWinningHand = (concealed: readonly number[], golds: number, meldCount: number): boolean => {
  check(concealed, golds, meldCount, false);
  return goldNeed(concealed, meldCount) - golds - 1 === -1;
};
