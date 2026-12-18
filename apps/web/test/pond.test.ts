import { createRng, setup, startGame, viewFor, type PlayerView } from '@mahjong/engine';
import { describe, expect, it } from 'vitest';
import { POND_COLS, POND_MAX_W, POND_SPACE, pondHeight, pondTileW } from '../src/table/layout';

const base = viewFor(startGame(setup(createRng(1), 0)), 0);
/** A view where seat 1 has \`n\` discards and the others a few. */
const withDiscards = (n: number): PlayerView => ({
  ...base,
  players: base.players.map((p, i) => ({ ...p, discards: Array.from({ length: i === 1 ? n : 3 }, (_, k) => k) })),
});

describe('pondTileW', () => {
  it('for every pond length, the longest pond fits above the claim bar, at the biggest size that fits', () => {
    for (let n = 0; n <= 40; n++) {
      const w = pondTileW(withDiscards(n));
      const rows = Math.max(1, Math.ceil(n / POND_COLS));
      expect(pondHeight(w, rows), `${n} discards`).toBeLessThanOrEqual(POND_SPACE);
      if (w < POND_MAX_W) expect(pondHeight(w + 1, rows), `${n} discards: could be bigger`).toBeGreaterThan(POND_SPACE);
    }
  });

  it('nothing shrinks until a pond needs a third row', () => {
    expect(pondTileW(withDiscards(12))).toBe(POND_MAX_W);
    expect(pondTileW(withDiscards(13))).toBeLessThan(POND_MAX_W);
  });
});
