/**
 * Test-only helpers for rigging a deal. They don't know the wall's shape:
 * they only control what `shuffledWall` returns and what the dice roll.
 */
import { NUM_TILES, isFlower, type Rng, type TileId } from '../src/tiles.js';

/** An Rng whose nextInt returns the scripted values in order. Throws if a value is out of range or the script runs out. */
export const scriptedRng = (values: readonly number[]): Rng => {
  let i = 0;
  return {
    nextInt(n) {
      if (i >= values.length) throw new Error(`scriptedRng: script exhausted after ${i} calls`);
      const v = values[i++]!;
      if (v < 0 || v >= n) throw new RangeError(`scriptedRng: value ${v} not in [0, ${n})`);
      return v;
    },
    nextU32() {
      throw new Error('scriptedRng: nextU32 not scripted');
    },
    serialize() {
      throw new Error('scriptedRng: serialize not supported');
    },
  };
};

/** The nextInt values that make `shuffledWall` (Fisher-Yates, i = 143..1) return exactly `target`. */
export const shuffleScriptFor = (target: readonly TileId[]): number[] => {
  if (target.length !== NUM_TILES) throw new RangeError(`need ${NUM_TILES} ids, got ${target.length}`);
  const w = Array.from({ length: NUM_TILES }, (_, i) => i);
  const pos = w.slice(); // pos[id] = current index of id in w
  const script: number[] = [];
  for (let i = NUM_TILES - 1; i > 0; i--) {
    const j = pos[target[i]!]!;
    if (j > i) throw new RangeError('target is not a permutation of 0..143');
    script.push(j);
    const a = w[i]!, b = w[j]!;
    w[i] = b; w[j] = a;
    pos[b] = i; pos[a] = j;
  }
  return script;
};

/** Script for a whole setup: the shuffle, then two dice (each die d is scripted as d - 1 for nextInt(6)). */
export const setupScript = (order: readonly TileId[], dice: readonly [number, number]): number[] => [
  ...shuffleScriptFor(order),
  dice[0] - 1,
  dice[1] - 1,
];

/**
 * A 144-id order with `pins` (shuffle-order index -> id) placed exactly.
 * Unpinned flowers go to the first free indexes from 72 up, which no deal, tail
 * replacement or gold flip reaches during setup. Other ids fill the rest ascending.
 */
export const orderWith = (pins: Readonly<Record<number, TileId>>): TileId[] => {
  const order = new Array<TileId | undefined>(NUM_TILES);
  const used = new Set<TileId>();
  for (const [k, id] of Object.entries(pins)) {
    if (used.has(id)) throw new Error(`orderWith: id ${id} pinned twice`);
    order[Number(k)] = id;
    used.add(id);
  }
  const rest = Array.from({ length: NUM_TILES }, (_, i) => i).filter((id) => !used.has(id));
  const flowers = rest.filter(isFlower);
  const others = rest.filter((id) => !isFlower(id));
  for (let i = 72; flowers.length && i < NUM_TILES; i++) if (order[i] === undefined) order[i] = flowers.shift();
  for (let i = 0; i < NUM_TILES; i++) if (order[i] === undefined) order[i] = others.shift();
  return order as TileId[];
};

/** Throws unless the groups together hold each of the 144 ids exactly once. */
export const expectAll144 = (...groups: Iterable<TileId>[]): void => {
  const seen = new Array<number>(NUM_TILES).fill(0);
  for (const g of groups) for (const id of g) seen[id]!++;
  const bad = seen.flatMap((n, id) => (n === 1 ? [] : [`${id}x${n}`]));
  if (bad.length) throw new Error(`tile conservation broken: ${bad.join(', ')}`);
};
