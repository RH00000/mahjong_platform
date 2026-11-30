/**
 * Phase 2a setup tests.
 * The rigged tests rely on setup calling `shuffledWall(rng)` first, then rolling each die
 * with `rng.nextInt(6) + 1` (see `setupScript` in setup-helpers.ts).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countsAsType, setup, type Config, type Deal, type Seat } from '../src/setup.js';
import { createRng, isFlower, tileType, type TileId } from '../src/tiles.js';
import { tilesLeft } from '../src/wall.js';
import { expectAll144, orderWith, scriptedRng, setupScript } from './setup-helpers.js';

// ---- Adapter ---------------------------------------------------------------
type State = Deal;
const runSetup = setup;
const handOf = (s: State, seat: Seat) => s.hands[seat]!;
const flowersOf = (s: State, seat: Seat) => s.flowers[seat]!; // in the order they were laid out
const indicatorOf = (s: State) => s.goldIndicator;
const goldOf = (s: State) => s.gold;
const tilesLeftOf = (s: State) => tilesLeft(s.wall);
const wallTilesOf = (s: State) => s.wall.flat(); // every tile still in the wall
/** Index into the shuffled order of stack `k` (0 = head stack, 71 = tail stack). */
const orderIndex = (stack: number, layer: 'top' | 'bottom') => 2 * stack + (layer === 'bottom' ? 1 : 0);
// ------------------------------------------------------------------------------

const SEATS: Seat[] = [0, 1, 2, 3];

const rigged = (pins: Record<number, TileId>, dice: [number, number], banker: Seat, cfg?: Config) => {
  const order = orderWith(pins);
  return { order, state: runSetup(scriptedRng(setupScript(order, dice)), banker, cfg) };
};

const BAI = [124, 125, 126, 127]; // 白板 = type 31
const FIVE_MAN = 16; // type 4

describe('phase 2a: setup', () => {
  it('same seed gives the same deal', () => {
    fc.assert(
      fc.property(fc.string(), fc.constantFrom(...SEATS), (seed, banker) => {
        const a = runSetup(createRng(seed), banker);
        const b = runSetup(createRng(seed), banker);
        for (const s of SEATS) {
          expect(handOf(b, s)).toEqual(handOf(a, s));
          expect(flowersOf(b, s)).toEqual(flowersOf(a, s));
        }
        expect(indicatorOf(b)).toBe(indicatorOf(a));
        expect(wallTilesOf(b)).toEqual(wallTilesOf(a));
      }),
      { numRuns: 200 },
    );
  });

  it('17/16 tiles, no flowers in hand, indicator is not a flower, all 144 tiles accounted for', () => {
    fc.assert(
      fc.property(fc.string(), fc.constantFrom(...SEATS), (seed, banker) => {
        const s = runSetup(createRng(seed), banker);
        for (const seat of SEATS) {
          expect(handOf(s, seat)).toHaveLength(seat === banker ? 17 : 16);
          expect(handOf(s, seat).some(isFlower)).toBe(false);
          expect(flowersOf(s, seat).every(isFlower)).toBe(true);
        }
        const ind = indicatorOf(s);
        expect(isFlower(ind)).toBe(false);
        expect(goldOf(s)).toBe(tileType(ind));
        const wall = wallTilesOf(s);
        expectAll144(...SEATS.map((x) => handOf(s, x)), ...SEATS.map((x) => flowersOf(s, x)), wall, [ind]);
        // The indicator is out of the wall and does not count toward the 16-left draw check.
        expect(tilesLeftOf(s)).toBe(wall.length);
      }),
      { numRuns: 500 },
    );
  });

  // After r tail draws, floor(r/2) tail stacks are gone and one more is half-eaten if r is odd.
  // The Nth visible tile from the tail is then the top of stack 71 - floor(r/2) - (N - 1).
  it.each([1, 3])('%i tail replacement(s): gold lands on the top of a full stack', (r) => {
    const dice: [number, number] = [3, 4]; // N = 7
    const pins: Record<number, TileId> = {};
    for (let k = 0; k < r; k++) pins[orderIndex(k, 'top')] = 136 + k; // first stacks are always dealt
    const { order, state } = rigged(pins, dice, 0);
    const landing = 71 - Math.floor(r / 2) - (7 - 1);
    expect(indicatorOf(state)).toBe(order[orderIndex(landing, 'top')]);
    // Banker gets no extra flowers from the flip; the r flowers stay with whoever was dealt them.
    expect(SEATS.flatMap((x) => flowersOf(state, x)).sort()).toEqual(
      Array.from({ length: r }, (_, k) => 136 + k),
    );
    expect(tilesLeftOf(state)).toBe(144 - 65 - r - 1);
  });

  it('rejects a banker outside 0-3', () => {
    for (const bad of [-1, 4, 7, 1.5]) expect(() => runSetup(createRng('x'), bad as Seat)).toThrow(RangeError);
  });

  it('a flower drawn as a replacement is replaced right away, before the next player goes', () => {
    // Banker 0 is dealt 136; its first replacement (stack 71 top) is 137, so it draws again (stack 71 bottom).
    // Seat 1 is dealt 138 (order index 17); its replacement comes after, from stack 70 top.
    const { order, state } = rigged(
      { [orderIndex(0, 'top')]: 136, [orderIndex(71, 'top')]: 137, 17: 138 },
      [1, 1],
      0,
    );
    expect(flowersOf(state, 0)).toEqual([136, 137]);
    expect(handOf(state, 0)).toContain(order[orderIndex(71, 'bottom')]);
    expect(flowersOf(state, 1)).toEqual([138]);
    expect(handOf(state, 1)).toContain(order[orderIndex(70, 'top')]);
    expect(tilesLeftOf(state)).toBe(144 - 65 - 3 - 1);
  });

  it('gold flip chains through 3 flowers: top, bottom, next stack top; all go to the banker', () => {
    const banker: Seat = 2;
    const dice: [number, number] = [1, 1]; // N = 2, no tail draws, so lands on the top of stack 70
    const { order, state } = rigged(
      {
        [orderIndex(70, 'top')]: 136,
        [orderIndex(70, 'bottom')]: 137,
        [orderIndex(69, 'top')]: 138,
      },
      dice,
      banker,
    );
    expect(indicatorOf(state)).toBe(order[orderIndex(69, 'bottom')]);
    expect(flowersOf(state, banker)).toEqual([136, 137, 138]);
    for (const seat of SEATS) if (seat !== banker) expect(flowersOf(state, seat)).toEqual([]);
    expect(handOf(state, banker)).toHaveLength(17); // no replacement draws for flip flowers
    expect(tilesLeftOf(state)).toBe(144 - 65 - 3 - 1);
  });

  // dice (1, 1) with no flowers dealt: the indicator is the top of stack 70.
  const withIndicator = (id: TileId, cfg?: Config) =>
    rigged({ [orderIndex(70, 'top')]: id }, [1, 1], 0, cfg).state;

  it('白板 is a plain dragon by default', () => {
    const s = withIndicator(FIVE_MAN);
    expect(goldOf(s)).toBe(4);
    for (const id of BAI) expect(countsAsType(s, id)).toBe(31);
  });

  it('白板 is a plain dragon when the flag is explicitly off', () => {
    const s = withIndicator(FIVE_MAN, { baibanSubstitutesGold: false });
    for (const id of BAI) expect(countsAsType(s, id)).toBe(31);
  });

  it('with the flag on, 白板 counts as the indicator type; other tiles are unchanged', () => {
    const s = withIndicator(FIVE_MAN, { baibanSubstitutesGold: true });
    for (const id of BAI) expect(countsAsType(s, id)).toBe(4);
    expect(countsAsType(s, 0)).toBe(0); // 1m
    expect(countsAsType(s, 128)).toBe(32); // 发
  });

  it('flag on + 白板 indicator: the other 3 白 are gold, still count as 白, flag has no effect', () => {
    const on = withIndicator(BAI[0]!, { baibanSubstitutesGold: true });
    const off = withIndicator(BAI[0]!, { baibanSubstitutesGold: false });
    expect(indicatorOf(on)).toBe(BAI[0]);
    expect(goldOf(on)).toBe(31);
    for (const id of BAI.slice(1)) expect(countsAsType(on, id)).toBe(31);
    for (const id of [0, 16, 128, 132]) expect(countsAsType(on, id)).toBe(countsAsType(off, id));
  });
});
