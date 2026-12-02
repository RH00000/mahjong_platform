/**
 * Builds hand-made game states for the rule tests. Tiles are written like "123m55z",
 * in the order given. Flowers are left out of the wall, so no draw is ever a flower.
 */
import {
  DEFAULT_CONFIG, startGame, tileType, type Action, type Config, type GameState, type Seat, type TileId, type TileType,
} from '../src/index.js';

const SUITS = 'mpsz';

/** "13m5z" -> [0, 2, 31], in written order. */
export const types = (s: string): TileType[] => {
  const out: TileType[] = [];
  let digits: number[] = [];
  for (const ch of s) {
    if (ch >= '1' && ch <= '9') digits.push(Number(ch));
    else {
      const suit = SUITS.indexOf(ch);
      if (suit < 0) throw new SyntaxError(`bad char ${ch} in "${s}"`);
      out.push(...digits.map((d) => suit * 9 + d - 1));
      digits = [];
    }
  }
  return out;
};

export interface Spec {
  /** By seat. The seat about to act holds 17 - 3m tiles, the others 16 - 3m. */
  hands: [string, string, string, string];
  /** The indicator's type. The other 3 copies are the golds. */
  gold?: string;
  banker?: Seat;
  /** Whose turn it is. Leave out to get whatever `startGame` gives (opening or banker's turn). */
  turn?: Seat;
  drew?: boolean;
  /** Pengs already called, by seat, e.g. { 0: ['222s'] }. */
  pengs?: Partial<Record<Seat, string[]>>;
  /** Next draws from the head, in order. */
  head?: string;
  /** Next draws from the tail, in order. */
  tail?: string;
  /** Total tiles in the wall (filler is dropped to fit). */
  wallSize?: number;
  cfg?: Partial<Config>;
}

export const build = (o: Spec): GameState => {
  const used = new Array<number>(34).fill(0);
  const alloc = (s: string): TileId[] =>
    types(s).map((t) => {
      if (used[t]! >= 4) throw new Error(`build: a 5th copy of type ${t}`);
      return t * 4 + used[t]!++;
    });
  const banker = o.banker ?? 0;
  const goldIndicator = alloc(o.gold ?? '7z')[0]!;
  const hands = o.hands.map(alloc);
  const pengs = ([0, 1, 2, 3] as Seat[]).map((s) => (o.pengs?.[s] ?? []).map(alloc));
  const head = alloc(o.head ?? '');
  const tail = alloc(o.tail ?? '');
  const taken = new Set([goldIndicator, ...hands.flat(), ...pengs.flat(2), ...head, ...tail]);
  let rest = Array.from({ length: 136 }, (_, id) => id).filter((id) => !taken.has(id));
  if (o.wallSize !== undefined) rest = rest.slice(0, o.wallSize - head.length - tail.length);
  const restStacks: TileId[][] = [];
  for (let i = 0; i < rest.length; i += 2) restStacks.push(rest.slice(i, i + 2));
  const wall = [...head.map((id) => [id]), ...restStacks, ...tail.reverse().map((id) => [id])];

  const deal = {
    config: { ...DEFAULT_CONFIG, ...o.cfg },
    banker,
    dice: [1, 1] as [number, number],
    wall,
    hands,
    flowers: [[], [], [], []],
    goldIndicator,
    gold: tileType(goldIndicator),
  };
  // Mid-hand states skip startGame: its opening check expects freshly dealt hand sizes.
  const st: GameState =
    o.turn === undefined
      ? startGame(deal)
      : {
          ...deal,
          players: hands.map((hand, s) => ({
            hand,
            melds: pengs[s]!.map((tiles) => ({ kind: 'peng' as const, tiles, from: ((s + 1) % 4) as Seat })),
            flowers: [],
            discards: [],
            skippedWin: false,
            goldDiscarded: false,
            youJin: false,
          })),
          phase: { kind: 'turn', seat: o.turn, drew: o.drew ?? true, qiangJin: false },
        };

  const active = o.turn ?? banker;
  st.players.forEach((p, s) => {
    const want = (s === active ? 17 : 16) - 3 * p.melds.length;
    if (p.hand.length !== want) throw new Error(`build: seat ${s} has ${p.hand.length} tiles, expected ${want}`);
  });
  return st;
};

/** The id of the first tile in `seat`'s hand of the given type ("5s"). */
export const idIn = (st: GameState, seat: Seat, tile: string): TileId => {
  const t = types(tile)[0]!;
  const id = st.players[seat]!.hand.find((x) => tileType(x) === t);
  if (id === undefined) throw new Error(`seat ${seat} holds no ${tile}`);
  return id;
};

/** The tile `seat` just drew (draws go on the end of the hand). */
export const drawn = (st: GameState, seat: Seat): TileId => st.players[seat]!.hand[st.players[seat]!.hand.length - 1]!;

/** Junk hands: no runs, no calls on suited tiles, no wins. One of each per test at most. */
export const J147 = '147m147p147s1123456z';
export const J258 = '258m258p258s1223456z';
export const J369 = '369m369p369s1233456z';

export type { Action };
