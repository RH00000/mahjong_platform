import type { TileId } from './tiles.js';

/**
 * Stacks of [top, bottom], head stack first, tail stack last.
 * A half-eaten stack is [bottom], so a stack's visible tile is always `stack[0]`.
 * Empty stacks are removed, so `wall.length` is the number of stacks left.
 * The functions below mutate the wall they're given (copy once at the public boundary).
 */
export type Wall = TileId[][];

/** Stack k is [order[2k], order[2k+1]]. */
export const buildWall = (order: ArrayLike<TileId>): Wall =>
  Array.from({ length: order.length >> 1 }, (_, k) => [order[2 * k]!, order[2 * k + 1]!]);

const take = (wall: Wall, k: number): TileId => {
  const stack = wall[k];
  if (!stack) throw new RangeError(`wall: no stack at ${k} (${wall.length} left)`);
  const tile = stack.shift()!;
  if (stack.length === 0) wall.splice(k, 1);
  return tile;
};

export const drawHead = (wall: Wall): TileId => take(wall, 0);

/** Tail order: top of the last stack, then its bottom, then the next stack toward the head. */
export const drawTail = (wall: Wall): TileId => take(wall, wall.length - 1);

/**
 * Takes the visible tile of the n-th stack from the tail (n = 1 is the tail stack).
 * Calling it again with the same n gives the next exposed tile: that stack's bottom,
 * then the top of the next stack toward the head. That's the gold-flip chain.
 */
export const takeVisibleFromTail = (wall: Wall, n: number): TileId => take(wall, wall.length - n);

export const tilesLeft = (wall: Wall): number => wall.reduce((sum, s) => sum + s.length, 0);
