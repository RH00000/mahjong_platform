import { isFlower, tileType, type PlayerView, type Seat, type TileId } from '@mahjong/engine';

/** Where a seat sits relative to me: me at the bottom, the next seat (next to play) on my right. */
export const SPOTS = ['bottom', 'right', 'top', 'left'] as const;
export const spotOf = (seat: number, me: number) => SPOTS[(seat - me + 4) % 4]!;

/** Seat wind, counted from the banker (East). */
export const windOf = (seat: Seat, banker: Seat) => '東南西北'[(seat - banker + 4) % 4]!;

export const isGoldTile = (v: PlayerView, id: TileId) => !isFlower(id) && tileType(id) === v.gold;

/**
 * My hand as drawn on screen: golds first, then by suit and number. Display only.
 * The tile I just drew stays apart at the right end, like a real hand.
 */
export const handLayout = (v: PlayerView): { rest: TileId[]; drawn: TileId | null } => {
  const ph = v.phase;
  const drew = ph.kind === 'turn' && ph.seat === v.seat && ph.drew;
  const rest = sortTiles(v, drew ? v.hand.slice(0, -1) : v.hand);
  return { rest, drawn: drew ? v.hand.at(-1)! : null };
};

/** Golds first, then by suit and number. Display only. */
export const sortTiles = (v: PlayerView, ids: TileId[]) =>
  [...ids].sort((a, b) => Number(isGoldTile(v, b)) - Number(isGoldTile(v, a)) || a - b);

/** Ponds keep 6 tiles per row (DESIGN.md). Vertical room for the bottom pond: from its top (372px) to the claim bar (516px) in Table.module.css. */
export const POND_COLS = 6;
export const POND_SPACE = 516 - 372;
export const POND_MAX_W = 34;
const ROW_GAP = 4;

/** Height of a pond with `rows` rows of tiles `w` wide: the faces, the gaps, and the side edge under the last row. */
export const pondHeight = (w: number, rows: number) => rows * w * 1.36 + (rows - 1) * ROW_GAP + w * 0.13;

/** All four ponds share one tile size: the biggest that fits the longest pond (your pick A). */
export const pondTileW = (v: PlayerView) => {
  const rows = Math.max(1, ...v.players.map((p) => Math.ceil(p.discards.length / POND_COLS)));
  return Math.min(POND_MAX_W, Math.floor((POND_SPACE + ROW_GAP - rows * ROW_GAP) / (rows * 1.36 + 0.13)));
};

/** The wall strip (DESIGN.md): 20 tile backs of 4 tiles each. Backs leave from the left. */
export const WALL_BACKS = 20;
export const wallBacks = (wallCount: number) =>
  Array.from({ length: WALL_BACKS }, (_, i) => ({ left: i >= WALL_BACKS - Math.ceil(wallCount / 4) }));
