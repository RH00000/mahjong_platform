import { createRng, setup, startGame, viewFor, type PlayerView } from '@mahjong/engine';
import { describe, expect, it } from 'vitest';
import { PHONE_POND, phonePond, POND_COLS, POND_MAX_W, POND_SPACE, pondHeight, pondTileW } from '../src/table/layout';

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

describe('phonePond', () => {
  it('for every pair of pond lengths, both ponds of a pair share the biggest size that fits their room', () => {
    // DESIGN.md: 10 a row up to 22px in the middle, 6 a row up to 20px at the sides.
    expect([PHONE_POND.middle.cols, PHONE_POND.middle.maxW, PHONE_POND.side.cols, PHONE_POND.side.maxW]).toEqual([10, 22, 6, 20]);
    for (const me of [0, 1, 2, 3] as const) for (const [across, room] of [[0, PHONE_POND.middle], [1, PHONE_POND.side]] as const) {
      const a = (me + across) % 4;
      for (let n = 0; n <= 30; n++) for (const m of [0, 7, n]) {
        const v: PlayerView = { ...base, seat: me, players: base.players.map((p, i) => ({ ...p, discards: Array.from({ length: i === a ? n : i === (a + 2) % 4 ? m : 0 }, (_, k) => k) })) };
        const { w, cols } = phonePond(v, a);
        expect(cols, `me ${me}, seat ${a}`).toBe(room.cols);
        expect(phonePond(v, (a + 2) % 4)).toEqual({ w, cols });
        const rows = Math.max(1, Math.ceil(Math.max(n, m) / cols));
        expect(pondHeight(w, rows), `seat ${a}: ${n} and ${m} discards`).toBeLessThanOrEqual(room.space);
        if (w < room.maxW) expect(pondHeight(w + 1, rows), `seat ${a}: ${n} and ${m} could be bigger`).toBeGreaterThan(room.space);
      }
    }
  });
});
