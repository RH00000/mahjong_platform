import { isFlower, shuffledWall, tileType, type Rng, type TileId, type TileType } from './tiles.js';
import { buildWall, drawHead, drawTail, takeVisibleFromTail, type Wall } from './wall.js';

/** Seat s+1 (mod 4) plays right after seat s. */
export type Seat = 0 | 1 | 2 | 3;

export interface Config {
  /** 白板 counts as the gold's type (written Xiamen rules). Our table: off. */
  baibanSubstitutesGold: boolean;
}

export const DEFAULT_CONFIG: Config = { baibanSubstitutesGold: false };

/** Everything setup produces. Phase 2c's GameState builds on this. */
export interface Deal {
  config: Config;
  banker: Seat;
  dice: [number, number];
  wall: Wall;
  /** By seat. Tile ids in the order received, flowers removed. */
  hands: TileId[][];
  /** By seat, in the order laid out. */
  flowers: TileId[][];
  /** Face-up, out of the wall, never drawable. */
  goldIndicator: TileId;
  /** The type of the other 3 copies of the indicator. */
  gold: TileType;
}

const BAI: TileType = 31;

export const nextSeat = (s: Seat): Seat => ((s + 1) % 4) as Seat;

/** Shuffle, deal 17/16 from the head, replace flowers from the tail, roll the dice, open the gold. */
export const setup = (rng: Pick<Rng, 'nextInt'>, banker: Seat, cfg: Partial<Config> = {}): Deal => {
  // Seat is compile-time only; a banker from JSON can be anything at runtime.
  if (![0, 1, 2, 3].includes(banker)) throw new RangeError(`setup: bad banker ${banker}`);
  const wall = buildWall(shuffledWall(rng));
  const order: Seat[] = [banker, nextSeat(banker), nextSeat(nextSeat(banker)), nextSeat(nextSeat(nextSeat(banker)))];

  const hands: TileId[][] = [[], [], [], []];
  for (const s of order) for (let i = s === banker ? 17 : 16; i > 0; i--) hands[s]!.push(drawHead(wall));

  // From the banker in turn order: each player keeps replacing until they draw no flower.
  const flowers: TileId[][] = [[], [], [], []];
  for (const s of order) {
    let need = hands[s]!.filter(isFlower).length;
    flowers[s]!.push(...hands[s]!.filter(isFlower));
    hands[s] = hands[s]!.filter((id) => !isFlower(id));
    for (; need > 0; need--) {
      const t = drawTail(wall);
      if (isFlower(t)) {
        flowers[s]!.push(t);
        need++;
      } else hands[s]!.push(t);
    }
  }

  const dice: [number, number] = [rng.nextInt(6) + 1, rng.nextInt(6) + 1];
  let goldIndicator = takeVisibleFromTail(wall, dice[0] + dice[1]);
  while (isFlower(goldIndicator)) {
    flowers[banker]!.push(goldIndicator); // banker keeps it, no replacement
    goldIndicator = takeVisibleFromTail(wall, dice[0] + dice[1]);
  }

  return {
    config: { ...DEFAULT_CONFIG, ...cfg },
    banker,
    dice,
    wall,
    hands,
    flowers,
    goldIndicator,
    gold: tileType(goldIndicator),
  };
};

/** The type a tile counts as in a hand. A gold counts as its own face type here. */
export const countsAsType = (d: Pick<Deal, 'config' | 'gold'>, id: TileId): TileType => {
  const t = tileType(id);
  return d.config.baibanSubstitutesGold && t === BAI && d.gold !== BAI ? d.gold : t;
};
