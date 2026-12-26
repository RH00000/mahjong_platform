import { describe, expect, it } from 'vitest';
import { bestPungShui, canMakeSets, canWin } from '../sim/win-checker.js';

/** '123m 55z' -> types. m/p/s are the suits, z is 东南西北白发中 as 1-7. */
function hand(text: string): number[] {
  return text
    .split(' ')
    .filter((part) => part !== '')
    .flatMap((part) => {
      const base = 'mpsz'.indexOf(part.at(-1)!) * 9;
      return [...part.slice(0, -1)].map((digit) => base + Number(digit) - 1);
    });
}

const EAST = 27;

describe('canWin', () => {
  it.each([
    ['runs and a pair', '123456789m 123456p 11z', 0, 5],
    ['triplets and a pair', '111222m 333p 111z 777z 99s', 0, 5],
    ['tiles in any order', '91m 1z 5p 28m 1z 4p 37m 6p 46m 5m 321p', 0, 5],
    ['gold as the middle of a run', '13m 55z', 1, 1],
    ['gold as the low end of a run (89)', '89m 55z', 1, 1],
    ['gold as the high end of a run (12)', '12m 55z', 1, 1],
    ['gold in a triplet', '11z 55z', 1, 1],
    ['gold in the pair', '123m 5z', 1, 1],
    ['two golds around one tile', '5z 77z', 2, 1],
    ['gold as a 5th copy', '1111m 23m 5z 5z', 0, 2],
    ['gold standing for a 5th copy', '1111m 234m', 1, 2],
    ['real 5th copy', '11111m', 0, 1],
    ['melded hand, 2 sets left', '123m 999s 44p', 0, 2],
    ['melded hand, only the pair left', '44p', 0, 0],
    ['a set of golds only', '55z', 3, 1],
    ['a pair of golds only', '123m', 2, 1],
    ['golds only', '', 5, 1],
    ['pair choice matters', '11123m', 0, 1],
  ])('wins: %s', (_name, text, golds, sets) => {
    expect(canWin(hand(text), golds, sets)).toBe(true);
  });

  it.each([
    ['honors make no runs', '123z 55m', 0, 1],
    ['honors make no runs with a gold', '12z 55m', 1, 1],
    ['dragons make no runs', '567z 55m', 0, 1],
    ['no run 8m 9m 1p', '89m 1p 55z', 0, 1],
    ['no run 9m 1p 2p', '9m 12p 55z', 0, 1],
    ['no run 9m 1p + gold', '9m 1p 55z', 1, 1],
    ['no run 8m 1p + gold', '8m 1p 55z', 1, 1],
    ['no run 9s 1z + gold', '9s 1z 55m', 1, 1],
    ['a gap of 3 with a gold', '14m 55z', 1, 1],
    ['seven pairs and a triplet', '1155m 2288p 3377s 11z 555z', 0, 5],
    ['seven pairs alone', '1155m 2288p 3377s 11z', 0, 4],
    ['thirteen orphans and a triplet', '19m 19p 19s 12345677z 555m', 0, 5],
    ['one tile too few', '123m 5z', 0, 1],
    ['one tile too many', '123m 555z', 0, 1],
    ['a gold too many', '123m 55z', 1, 1],
    ['right tiles, wrong number of sets', '123m 55z', 0, 2],
    ['two pairs left', '11m 22m 123p 4z', 0, 2],
    ['sets but no pair', '123m 45z', 0, 1],
  ])('no win: %s', (_name, text, golds, sets) => {
    expect(canWin(hand(text), golds, sets)).toBe(false);
  });
});

describe('canMakeSets', () => {
  it.each([
    ['123456789m 123p 111z', 0, 5, true],
    ['123456789m 123p 11z', 1, 5, true],
    ['', 3, 1, true],
    ['', 0, 0, true],
    ['123m 11z 2z', 0, 2, false],
    ['123m 55z', 0, 1, false], // a pair is left over
    ['123m', 0, 2, false],
  ])('%s + %i golds in %i sets: %s', (text, golds, sets, expected) => {
    expect(canMakeSets(hand(text), golds, sets)).toBe(expected);
  });
});

describe('bestPungShui', () => {
  it.each<[string, string, number, number, number | null, number | null]>([
    ['three triplets beat three runs', '111222333m 55z', 0, 3, null, 3],
    ['suit triplet 1, honor triplet 2', '111m 111z 55z', 0, 2, null, 3],
    ['runs score 0', '123456m 55z', 0, 2, null, 0],
    ['no split', '124m 55z', 0, 1, null, null],
    ['wrong tile count', '123m 5z', 0, 1, null, null],
    ['suit pung finished by a discard is 碰', '111m 55z', 0, 1, 0, 0],
    ['honor pung finished by a discard is 碰', '111z 55m', 0, 1, EAST, 1],
    ['only the pung holding the discard drops', '111222333m 55z', 0, 3, 0, 2],
    ['the discard elsewhere changes nothing', '111z 55m', 0, 1, 4, 2],
    ['pung with a gold', '11z 55m', 1, 1, null, 0],
    ['pung of golds', '55z', 3, 1, null, 0],
    ['three others exist, suit', '1111m 23m 55z', 0, 2, 0, 1],
    ['three others exist, honor', '1111z', 1, 1, EAST, 2],
    ['gold in the run keeps the pung real', '12333m 55z', 1, 2, null, 1],
    ['gold in the pair keeps the pung real', '1111m', 1, 1, null, 1],
  ])('%s', (_name, text, golds, sets, theirs, expected) => {
    expect(bestPungShui(hand(text), golds, sets, theirs)).toBe(expected);
  });
});

/** A hand without golds: for each pair, peel from the lowest type, triplet first, else a run. */
function naturalWin(counts: readonly number[]): boolean {
  return counts.some((n, pair) => {
    if (n < 2) return false;
    const left = [...counts];
    left[pair]! -= 2;
    for (let t = 0; t < 34; t++) {
      left[t]! %= 3;
      const runs = left[t]!;
      if (runs === 0) continue;
      if (t >= 27 || t % 9 > 6) return false;
      left[t + 1]! -= runs;
      left[t + 2]! -= runs;
      if (left[t + 1]! < 0 || left[t + 2]! < 0) return false;
    }
    return true;
  });
}

/** Replaces each gold with every type (in rising order, since the golds are alike). */
function replaceGolds(counts: number[], golds: number, from = 0): boolean {
  if (golds === 0) return naturalWin(counts);
  for (let t = from; t < 34; t++) {
    counts[t]!++;
    const won = replaceGolds(counts, golds - 1, t);
    counts[t]!--;
    if (won) return true;
  }
  return false;
}

describe('against slower definitions, on random small hands', () => {
  const SEED = 20261226;
  let state = SEED;
  const random = (n: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };

  // Few different types, so that a fair share of the hands win.
  const hands = Array.from({ length: 600 }, () => {
    const sets = 1 + random(3);
    const golds = random(4);
    const start = random(30);
    const width = 3 + random(5);
    const types = Array.from({ length: 3 * sets + 2 - golds }, () => Math.min(33, start + random(width)));
    return { types, golds, sets };
  });

  it('canWin agrees with replacing every gold by every type', () => {
    let wins = 0;
    for (const { types, golds, sets } of hands) {
      const counts = new Array<number>(34).fill(0);
      for (const t of types) counts[t]!++;
      const expected = replaceGolds(counts, golds);
      if (expected) wins++;
      expect(canWin(types, golds, sets), `seed ${SEED}: ${types} + ${golds} golds, ${sets} sets`).toBe(expected);
    }
    expect(wins).toBeGreaterThan(100);
    expect(wins).toBeLessThan(500);
  });

  it('bestPungShui agrees with taking out every choice of real triplets first', () => {
    const slowBest = (types: number[], golds: number, sets: number, from = 0): number | null => {
      let top: number | null = canWin(types, golds, sets) ? 0 : null;
      for (let t = from; t < 34 && sets > 0; t++) {
        if (types.filter((x) => x === t).length < 3) continue;
        const rest = [...types];
        for (let i = 0; i < 3; i++) rest.splice(rest.indexOf(t), 1);
        const below = slowBest(rest, golds, sets - 1, t);
        if (below !== null) top = Math.max(top ?? 0, below + (t < 27 ? 1 : 2));
      }
      return top;
    };
    let scoring = 0;
    for (const { types, golds, sets } of hands) {
      const expected = slowBest(types, golds, sets);
      if (expected) scoring++;
      expect(bestPungShui(types, golds, sets, null), `seed ${SEED}: ${types} + ${golds} golds, ${sets} sets`).toBe(expected);
    }
    expect(scoring).toBeGreaterThan(50);
  });
});
