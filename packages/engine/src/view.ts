/**
 * Phase 2d: what one seat is allowed to know. Built field by field (an allowlist):
 * a field added to GameState stays hidden until someone puts it here on purpose.
 * Everything is copied, so a view shares no arrays with the state.
 */
import { legalActions } from './legal.js';
import type { Config, Seat } from './setup.js';
import type { TileId, TileType } from './tiles.js';
import { tilesLeft } from './wall.js';
import type { Action, GameState, Meld, Result } from './game.js';

/** Another seat's 暗杠 shows as face-down: you know it's a gang, not which tile. */
export type MeldView = Meld | { kind: 'anGang'; tiles: null };

/** The public part of one seat. */
export interface SeatView {
  handCount: number;
  melds: MeldView[];
  flowers: TileId[];
  discards: TileId[];
  /** Public anyway: the gold is face up in their discards. */
  goldDiscarded: boolean;
}

export type PhaseView =
  // shortcut: a window only opens if someone can answer, so its existence still says "someone can claim".
  // The Phase 4 server hides who (answers aren't broadcast, bots always wait the same time) but not that.
  // Hiding it means opening a window after every discard (a Phase 2c change); revisit after v1.
  | { kind: 'opening' }
  | { kind: 'turn'; seat: Seat; drew: boolean }
  | { kind: 'claim'; tile: TileId; from: Seat; robKong: boolean }
  /** Every hand and 暗杠 is shown at the end. The wall is not. */
  | { kind: 'over'; result: Result; hands: TileId[][] };

export interface PlayerView {
  seat: Seat;
  banker: Seat;
  dice: [number, number];
  config: Config;
  gold: TileType;
  goldIndicator: TileId;
  /** Tiles left in the wall. Its order stays secret. */
  wallCount: number;
  /** Your concealed tiles in engine order: after a draw, the last one is the drawn tile. */
  hand: TileId[];
  skippedWin: boolean;
  youJin: boolean;
  /** By seat, yours included. */
  players: SeatView[];
  phase: PhaseView;
  /** Your legal actions only. Empty when you have nothing to decide. */
  legal: Action[];
}

const meldView = (m: Meld, hidden: boolean): MeldView => {
  if (hidden && m.kind === 'anGang') return { kind: 'anGang', tiles: null };
  return m.from === undefined ? { kind: m.kind, tiles: m.tiles.slice() } : { kind: m.kind, tiles: m.tiles.slice(), from: m.from };
};

const phaseView = (st: GameState): PhaseView => {
  const ph = st.phase;
  switch (ph.kind) {
    case 'opening':
      return { kind: 'opening' };
    case 'turn':
      return { kind: 'turn', seat: ph.seat, drew: ph.drew };
    case 'claim':
      return { kind: 'claim', tile: ph.tile, from: ph.from, robKong: ph.robKong };
    case 'over':
      return { kind: 'over', result: { ...ph.result }, hands: st.players.map((p) => p.hand.slice()) };
  }
};

export const viewFor = (st: GameState, seat: Seat): PlayerView => {
  // The server picks the seat from its own session, but a bad one must not fall through to undefined.
  if (![0, 1, 2, 3].includes(seat)) throw new RangeError(`viewFor: bad seat ${seat}`);
  const over = st.phase.kind === 'over';
  const me = st.players[seat]!;
  return {
    seat,
    banker: st.banker,
    dice: [st.dice[0], st.dice[1]],
    config: { baibanSubstitutesGold: st.config.baibanSubstitutesGold },
    gold: st.gold,
    goldIndicator: st.goldIndicator,
    wallCount: tilesLeft(st.wall),
    hand: me.hand.slice(),
    skippedWin: me.skippedWin,
    youJin: me.youJin,
    players: st.players.map((p, s) => ({
      handCount: p.hand.length,
      melds: p.melds.map((m) => meldView(m, s !== seat && !over)),
      flowers: p.flowers.slice(),
      discards: p.discards.slice(),
      goldDiscarded: p.goldDiscarded,
    })),
    phase: phaseView(st),
    legal: legalActions(st).filter((a) => a.seat === seat),
  };
};
