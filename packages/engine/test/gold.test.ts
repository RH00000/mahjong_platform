import { describe, expect, it } from 'vitest';
import { fromString, goldShanten, isWinningHand } from '../src/index.js';

const win = (s: string, golds = 0, melds = 0) => isWinningHand(fromString(s), golds, melds);
const sh = (s: string, golds = 0, melds = 0) => goldShanten(fromString(s), golds, melds);

describe('isWinningHand', () => {
  it('plain win, no gold', () => expect(win('123456789m123456p11z')).toBe(true));
  it('one tile off, no gold', () => {
    expect(win('123456789m123456p12z')).toBe(false);
    expect(sh('123456789m123456p12z')).toBe(0);
  });
  it('gold fills a run gap', () => expect(win('123456789m13p456p11z', 1)).toBe(true));
  it('gold completes the pair', () => expect(win('123456789m123456p1z', 1)).toBe(true));
  it('two golds in different roles: one fills a run gap, one completes the pair', () =>
    expect(win('123456789m13p456p1z', 2)).toBe(true));
  it('two golds are the pair',() => expect(win('123456789m123456p', 2)).toBe(true));
  it('three golds are a whole set', () => expect(win('123456789m123p11z', 3)).toBe(true));
  it('four golds (抢金): one fills a run, three make a set', () => expect(win('123456789m12p11z', 4)).toBe(true));
  it('gold as a 5th copy', () => expect(win('1111m456789p123s777z', 1)).toBe(true));
  it('honors never make runs', () => expect(win('123456789m123p123z5z', 1)).toBe(false));
  it('junk with a gold is not a win', () => expect(win('1357m1357p1357s1357z', 1)).toBe(false));
  it('called sets count toward the 5', () => {
    expect(win('123456789m123p11z', 0, 1)).toBe(true);
    expect(win('1z', 1, 5)).toBe(true);
    expect(win('12z', 0, 5)).toBe(false);
    expect(sh('12z', 0, 5)).toBe(0);
  });
});

describe('goldShanten', () => {
  it('16 tiles one away is tenpai', () => expect(sh('123456789m123456p1z')).toBe(0));
  it('5 sets + a lone gold is tenpai on any tile (游金 shape)', () => expect(sh('123456789m123456p', 1)).toBe(0));
  it('one gold lowers shanten by one', () => {
    expect(sh('123456789m13p46p115z')).toBe(1);
    expect(sh('123456789m13p46p11z', 1)).toBe(0);
  });
});

describe('bad input throws', () => {
  it('wrong size', () => {
    expect(() => win('123456789m123456p1z')).toThrow(RangeError); // 16 is not a full hand
    expect(() => sh('123456789m123456p11z1s')).toThrow(RangeError);
  });
  it('bad golds or melds', () => {
    expect(() => win('123456789m12p', 5)).toThrow(RangeError);
    expect(() => win('', 2, 6)).toThrow(RangeError);
  });
  it('more than 4 of a type', () => expect(() => win('11111m23456789p11z')).toThrow(RangeError));
});
