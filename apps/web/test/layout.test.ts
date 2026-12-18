import { createRng, setup, startGame, viewFor, type PlayerView, type TileId } from '@mahjong/engine';
import { describe, expect, it } from 'vitest';
import { handLayout, WALL_BACKS, wallBacks } from '../src/table/layout';

const base = viewFor(startGame(setup(createRng(1), 0)), 0);
// Ids: 4×type + copy. Type 0 = 1 Characters, 9 = 1 Dots, 15 = 7 Dots (the gold here), 27 = East.
const hand: TileId[] = [4 * 27, 4 * 9, 4 * 15 + 1, 0, 4 * 15, 4 * 9 + 1];
const view = (phase: PlayerView['phase']): PlayerView => ({ ...base, seat: 0, gold: 15, hand, phase });

describe('handLayout', () => {
  it('after my draw: golds first, then sorted, and the drawn tile kept apart', () => {
    expect(handLayout(view({ kind: 'turn', seat: 0, drew: true }))).toEqual({ rest: [4 * 15, 4 * 15 + 1, 0, 4 * 9, 4 * 27], drawn: 4 * 9 + 1 });
  });

  it('with no draw (after a Pong, or not my turn) every tile is sorted in', () => {
    const sorted = [4 * 15, 4 * 15 + 1, 0, 4 * 9, 4 * 9 + 1, 4 * 27];
    expect(handLayout(view({ kind: 'turn', seat: 0, drew: false }))).toEqual({ rest: sorted, drawn: null });
    expect(handLayout(view({ kind: 'turn', seat: 1, drew: true }))).toEqual({ rest: sorted, drawn: null });
  });
});

describe('wallBacks', () => {
  it('for every wall count, shows one back per 4 tiles left, gone from the left', () => {
    for (let n = 0; n <= 80; n++) {
      const backs = wallBacks(n);
      expect(backs).toHaveLength(WALL_BACKS);
      const left = backs.filter((b) => b.left).length;
      expect(left, `${n} tiles`).toBe(Math.ceil(n / 4));
      expect(backs.slice(WALL_BACKS - left).every((b) => b.left), `${n} tiles: the backs still there are the rightmost`).toBe(true);
    }
  });
});
