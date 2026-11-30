import { describe, expect, it } from 'vitest';
import { buildWall, drawHead, drawTail, takeVisibleFromTail, tilesLeft } from '../src/wall.js';

// 4 stacks: [0,1] [2,3] [4,5] [6,7]
const small = () => buildWall([0, 1, 2, 3, 4, 5, 6, 7]);

describe('wall', () => {
  it('head draws top then bottom, stack by stack', () => {
    const w = small();
    expect([drawHead(w), drawHead(w), drawHead(w)]).toEqual([0, 1, 2]);
    expect(tilesLeft(w)).toBe(5);
  });

  it('tail order: top of the last stack, its bottom, then the next stack top', () => {
    const w = small();
    expect([drawTail(w), drawTail(w), drawTail(w)]).toEqual([6, 7, 4]);
  });

  it('a half-eaten stack shows its bottom and still counts as one stack', () => {
    const w = small();
    drawTail(w); // stack 3 is now [7]
    expect(takeVisibleFromTail(w, 1)).toBe(7);
    expect(takeVisibleFromTail(w, 2)).toBe(2); // stack 3 gone: 2nd from tail is now stack 1
  });

  it('same n again chains: that stack bottom, then the next stack top toward the head', () => {
    const w = small();
    expect([1, 2, 3].map(() => takeVisibleFromTail(w, 2))).toEqual([4, 5, 2]);
    expect(w).toEqual([[0, 1], [3], [6, 7]]);
  });

  it('throws when the wall runs out', () => {
    const w = buildWall([0, 1]);
    drawHead(w);
    drawHead(w);
    expect(() => drawHead(w)).toThrow(RangeError);
  });
});
