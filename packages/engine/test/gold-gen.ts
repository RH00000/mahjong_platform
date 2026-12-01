/** Seeded test hands and the brute-force gold shanten, shared by the gold oracle and bench. */
import { emptyCounts, goldNeed, toString, total, type Counts, type Rng } from '../src/index.js';

export const addRandom = (rng: Rng, c: Counts, n: number): void => {
  while (n > 0) {
    const t = rng.nextInt(34);
    if (c[t]! < 4) {
      c[t]!++;
      n--;
    }
  }
};

export const removeRandom = (rng: Rng, c: Counts): void => {
  for (;;) {
    const t = rng.nextInt(34);
    if (c[t]! > 0) return void c[t]!--;
  }
};

/** `size` tiles: half random, half built from a pair + sets with 0-3 tiles then changed. */
export const makeHand = (rng: Rng, size: number): Counts => {
  const c = emptyCounts();
  if (rng.nextInt(2)) {
    addRandom(rng, c, size);
    return c;
  }
  let n = 0;
  while (size - n >= 2 && n === 0) {
    const t = rng.nextInt(34);
    if (c[t]! <= 2) (c[t]! += 2), (n = 2);
  }
  while (size - n >= 3) {
    const t = rng.nextInt(34);
    if (rng.nextInt(2) && t < 27 && t % 9 <= 6) {
      if (c[t]! < 4 && c[t + 1]! < 4 && c[t + 2]! < 4) (c[t]!++, c[t + 1]!++, c[t + 2]!++, (n += 3));
    } else if (c[t]! <= 1) (c[t]! += 3), (n += 3);
  }
  addRandom(rng, c, size - n);
  for (let j = rng.nextInt(4); j > 0; j--) {
    removeRandom(rng, c);
    addRandom(rng, c, 1);
  }
  return c;
};

/** Calls f on each multiset of g tile types (non-decreasing), stopping when f returns true. */
export const someCombo = (g: number, f: (sub: number[]) => boolean, start = 0, sub: number[] = []): boolean => {
  if (sub.length === g) return f(sub);
  for (let t = start; t < 34; t++) {
    sub.push(t);
    const hit = someCombo(g, f, t, sub);
    sub.pop();
    if (hit) return true;
  }
  return false;
};

export const withSub = (c: Counts, sub: number[]): Counts => {
  const out = c.slice();
  for (const t of sub) out[t]!++;
  return out;
};

/**
 * Brute-force gold shanten: try each gold combination once, with no golds left.
 * The inner goldNeed is the oracle's layer 1 (checked against refNeed, 5th copies included).
 */
export const bruteShanten = (c: Counts, g: number, m: number): number => {
  const floor = total(c) + g === 17 - 3 * m ? -1 : 0;
  let best = Infinity;
  someCombo(g, (sub) => {
    best = Math.min(best, goldNeed(withSub(c, sub), m) - 1);
    return best === floor; // can't go lower
  });
  return best;
};

/** A random case: meld count, full or waiting, `g` golds removed from the naturals. */
export const makeCase = (rng: Rng, g: number) => {
  for (;;) {
    const m = rng.nextInt(6);
    const full = rng.nextInt(2) === 1;
    const size = 17 - 3 * m - (full ? 0 : 1);
    if (size < g) continue;
    const c = makeHand(rng, size);
    for (let j = 0; j < g; j++) removeRandom(rng, c);
    return { c, m, full, label: `${toString(c)} golds=${g} melds=${m}` };
  }
};
