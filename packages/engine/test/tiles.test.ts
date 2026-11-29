import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeSuit, encodeSuit, fromString, toString } from '../src/hand.js';
import { fromTileIds } from '../src/hand.js';
import { createRng, isFlower, restoreRng, shuffledWall, tileType } from '../src/tiles.js';
import { orderWith, scriptedRng, shuffleScriptFor } from './setup-helpers.js';

describe('tiles', () => {
  it('ids 136..143 are the 8 flowers; they have no type and cannot enter Counts', () => {
    const flowers = Array.from({ length: 144 }, (_, i) => i).filter(isFlower);
    expect(flowers).toEqual([136, 137, 138, 139, 140, 141, 142, 143]);
    expect(tileType(135)).toBe(33);
    expect(() => tileType(136)).toThrow(RangeError);
    expect(() => fromTileIds([0, 140])).toThrow(RangeError);
  });

  it('same seed gives the same stream; different seeds differ', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const sa = Array.from({ length: 100 }, () => a.nextU32());
    expect(Array.from({ length: 100 }, () => b.nextU32())).toEqual(sa);
    expect(Array.from({ length: 100 }, () => c.nextU32())).not.toEqual(sa);
  });

  it('serialize/restore resumes the stream exactly', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffffff }), fc.nat(50), (seed, skip) => {
        const r = createRng(seed);
        for (let i = 0; i < skip; i++) r.nextU32();
        const copy = restoreRng(r.serialize());
        for (let i = 0; i < 20; i++) expect(copy.nextU32()).toBe(r.nextU32());
      }),
    );
  });

  it('nextInt stays in range', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer({ min: 1, max: 1000 }), (seed, n) => {
        const r = createRng(seed >>> 0);
        for (let i = 0; i < 50; i++) {
          const x = r.nextInt(n);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(n);
        }
      }),
    );
  });

  it('wall is a permutation of 0..143: 4 copies per type + 8 flowers, deterministic per seed', () => {
    fc.assert(
      fc.property(fc.string(), (seed) => {
        const w = shuffledWall(createRng(seed));
        expect([...w].sort((x, y) => x - y)).toEqual(Array.from({ length: 144 }, (_, i) => i));
        expect([...w].filter(isFlower)).toHaveLength(8);
        const perType = new Array<number>(34).fill(0);
        for (const id of w) if (!isFlower(id)) perType[tileType(id)]!++;
        expect(perType.every((n) => n === 4)).toBe(true);
        expect([...shuffledWall(createRng(seed))]).toEqual([...w]);
      }),
      { numRuns: 200 },
    );
  });
});

describe('test helpers', () => {
  it('shuffleScriptFor makes shuffledWall produce any chosen order', () => {
    fc.assert(
      fc.property(fc.string(), (seed) => {
        const target = [...shuffledWall(createRng(seed))];
        expect([...shuffledWall(scriptedRng(shuffleScriptFor(target)))]).toEqual(target);
      }),
      { numRuns: 100 },
    );
  });

  it('orderWith pins ids at positions and fills the rest without flowers', () => {
    const o = orderWith({ 0: 136, 143: 137 });
    expect(o[0]).toBe(136);
    expect(o[143]).toBe(137);
    expect([...o].sort((a, b) => a - b)).toEqual(Array.from({ length: 144 }, (_, i) => i));
    expect(o.slice(72, 78)).toEqual([138, 139, 140, 141, 142, 143]);
    expect([...o.slice(1, 72), ...o.slice(78, 143)].some(isFlower)).toBe(false);
  });
});

describe('hand notation and suit keys', () => {
  it('round-trips compact notation', () => {
    for (const s of ['123m456p789s1122z', '19m19p19s1234567z', '5555m']) {
      expect(toString(fromString(s))).toBe(s);
    }
  });

  it('encodes a suit as base-5 and decodes back', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 9, maxLength: 9 }), (s) => {
        const key = encodeSuit(s, 0);
        expect(key).toBeLessThan(5 ** 9);
        expect(decodeSuit(key)).toEqual(s);
      }),
    );
  });
});
