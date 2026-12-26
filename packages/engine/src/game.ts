/**
 * Phase 2c: the game state machine. `applyAction(state, action)` copies the state once,
 * checks the action against `legalActions`, applies it, then runs every forced step
 * (draws, flower replacements, the 16-left check, closing a claim window early)
 * until someone has a real decision to make.
 */
import {
  bestPossible, claimOptions, isGold, isYouJinShape, legalActions, openingWin, responseScore,
  takeable, turnWinKind,
} from './legal.js';
import { countsAsType, nextSeat, type Config, type Deal, type Seat } from './setup.js';
import { isFlower, type TileId } from './tiles.js';
import { drawHead, drawTail, tilesLeft, type Wall } from './wall.js';

export type MeldKind = 'chi' | 'peng' | 'mingGang' | 'anGang' | 'jiaGang';

export interface Meld {
  kind: MeldKind;
  tiles: TileId[];
  /** Whose discard was called (chi / peng / mingGang). */
  from?: Seat;
}

export interface Player {
  /** Concealed tiles, golds included. */
  hand: TileId[];
  melds: Meld[];
  flowers: TileId[];
  /** In order. A discard that gets called is removed from here. */
  discards: TileId[];
  /** Passed a win on another player's tile: no discard win or 抢杠 until their next turn. */
  skippedWin: boolean;
  /** Discarded a gold: same restriction, same reset. */
  goldDiscarded: boolean;
  /** Hand is in the 游金 shape (rechecked after each of their discards). */
  youJin: boolean;
}

export type WinKind = 'pingHu' | 'ziMo' | 'qiangGang' | 'youJin' | 'tianHu' | 'sanJinDao' | 'qiangJin';

export type Result =
  /** `opening`: 三金倒 declared right after the deal (×4), not on the last turn (×3). */
  | { winner: Seat; kind: WinKind; tile?: TileId; from?: Seat; opening?: true }
  | { winner: null }; // draw game

export interface ClaimPhase {
  kind: 'claim';
  /** true = a 加杠 tile (only 抢杠 or pass), false = a discard. */
  robKong: boolean;
  tile: TileId;
  from: Seat;
  /** Eligible seats that haven't answered yet. */
  waiting: Seat[];
  best: Action | null;
  /** Seats that could have won on this tile and answered something else. */
  skipped: Seat[];
}

export type Phase =
  | { kind: 'opening'; waiting: Seat[]; best: Action | null }
  /** `drew`: this turn started with a draw (so 自摸 is possible). `qiangJin`: banker's first turn. */
  | { kind: 'turn'; seat: Seat; drew: boolean; qiangJin: boolean }
  | ClaimPhase
  | { kind: 'over'; result: Result };

export interface GameState {
  config: Config;
  banker: Seat;
  dice: [number, number];
  wall: Wall;
  goldIndicator: TileId;
  gold: number;
  /** By seat. */
  players: Player[];
  phase: Phase;
}

export type Action =
  | { seat: Seat; type: 'discard' | 'anGang' | 'jiaGang'; tile: TileId }
  /** The two tiles from hand, lowest ids, lower rank first. */
  | { seat: Seat; type: 'chi'; tiles: [TileId, TileId] }
  | { seat: Seat; type: 'peng' | 'mingGang' | 'pass' }
  /** `tile` only for the banker's 抢金: the tile they drop. */
  | { seat: Seat; type: 'hu'; tile?: TileId };

export type Outcome = { ok: true; state: GameState } | { ok: false; reason: string };

const SEATS: Seat[] = [0, 1, 2, 3];

export const startGame = (deal: Deal): GameState => {
  const st: GameState = {
    config: deal.config,
    banker: deal.banker,
    dice: deal.dice,
    wall: deal.wall.map((s) => s.slice()),
    goldIndicator: deal.goldIndicator,
    gold: deal.gold,
    players: deal.hands.map((hand, s) => ({
      hand: hand.slice(),
      melds: [],
      flowers: deal.flowers[s]!.slice(),
      discards: [],
      skippedWin: false,
      goldDiscarded: false,
      youJin: false,
    })),
    phase: { kind: 'turn', seat: deal.banker, drew: false, qiangJin: true },
  };
  const waiting = SEATS.filter((s) => openingWin(st, s) !== null);
  if (waiting.length) st.phase = { kind: 'opening', waiting, best: null };
  return st;
};

const key = (a: Action): string =>
  JSON.stringify([a.seat, a.type, 'tile' in a ? a.tile : null, 'tiles' in a ? a.tiles : null]);

export const applyAction = (state: GameState, action: Action): Outcome => {
  if (typeof action !== 'object' || action === null) return { ok: false, reason: 'action is not an object' };
  const k = key(action);
  const legal = legalActions(state).find((a) => key(a) === k);
  if (!legal) return { ok: false, reason: `illegal in ${state.phase.kind}: ${k}` };
  const st = clone(state);
  if (st.phase.kind === 'turn') onTurn(st, legal);
  else respond(st, legal);
  return { ok: true, state: st };
};

/** The one copy per action. `config`, `dice`, actions and results are never mutated, so they're shared. */
const clone = (st: GameState): GameState => ({
  ...st,
  wall: st.wall.map((s) => s.slice()),
  players: st.players.map((p) => ({
    ...p,
    hand: p.hand.slice(),
    melds: p.melds.map((m) => ({ ...m, tiles: m.tiles.slice() })),
    flowers: p.flowers.slice(),
    discards: p.discards.slice(),
  })),
  phase: 'waiting' in st.phase ? { ...st.phase, waiting: st.phase.waiting.slice() } : { ...st.phase },
});

const remove = (ids: TileId[], id: TileId): void => {
  const i = ids.indexOf(id);
  if (i < 0) throw new Error(`tile ${id} not found`);
  ids.splice(i, 1);
};

const end = (st: GameState, result: Result): void => {
  st.phase = { kind: 'over', result };
};

/**
 * Start seat `s`'s turn, or carry on after a gang: clear their "until your next turn" flags, draw, replace flowers.
 * `keepSkip`: the turn comes from a call on a tile this seat could have won on, or it's the same turn after a gang.
 */
const beginTurn = (st: GameState, s: Seat, draw: 'head' | 'tail' | 'none', keepSkip = false): void => {
  const p = st.players[s]!;
  if (!keepSkip) p.skippedWin = false;
  p.goldDiscarded = false;
  if (p.youJin) p.youJin = isYouJinShape(st, p); // a call or a gang can break the shape
  if (draw === 'head') {
    if (tilesLeft(st.wall) <= 16) return end(st, { winner: null });
    p.hand.push(drawHead(st.wall));
  } else if (draw === 'tail') p.hand.push(drawTail(st.wall));
  while (isFlower(p.hand[p.hand.length - 1]!)) {
    p.flowers.push(p.hand.pop()!);
    if (tilesLeft(st.wall) === 0) return end(st, { winner: null }); // no replacement left
    p.hand.push(drawTail(st.wall));
  }
  st.phase = { kind: 'turn', seat: s, drew: draw !== 'none', qiangJin: false };
};

/** Open a claim window on `tile`, or skip it if nobody can claim. */
const openClaim = (st: GameState, robKong: boolean, tile: TileId, from: Seat): void => {
  const ph: ClaimPhase = { kind: 'claim', robKong, tile, from, waiting: [], best: null, skipped: [] };
  st.phase = ph;
  ph.waiting = SEATS.filter((s) => s !== from && claimOptions(st, ph, s).length > 0);
  if (!ph.waiting.length) resolve(st);
};

const finishJiaGang = (st: GameState, s: Seat, tile: TileId): void => {
  const p = st.players[s]!;
  remove(p.hand, tile);
  const m = p.melds.find((m) => m.kind === 'peng' && countsAsType(st, m.tiles[0]!) === countsAsType(st, tile))!;
  m.kind = 'jiaGang';
  m.tiles.push(tile);
  beginTurn(st, s, 'tail', true);
};

const onTurn = (st: GameState, a: Action): void => {
  const s = a.seat;
  const p = st.players[s]!;
  switch (a.type) {
    case 'discard': {
      remove(p.hand, a.tile);
      p.discards.push(a.tile);
      p.youJin = isYouJinShape(st, p);
      if (isGold(st, a.tile)) {
        p.goldDiscarded = true; // nobody may claim a gold
        return beginTurn(st, nextSeat(s), 'head');
      }
      return openClaim(st, false, a.tile, s);
    }
    case 'hu': {
      if (a.tile !== undefined) {
        remove(p.hand, a.tile);
        p.discards.push(a.tile);
        return end(st, { winner: s, kind: 'qiangJin', tile: st.goldIndicator });
      }
      return end(st, { winner: s, kind: turnWinKind(st, p)! });
    }
    case 'anGang': {
      const tiles = takeable(st, p, countsAsType(st, a.tile)).slice(0, 4);
      for (const id of tiles) remove(p.hand, id);
      p.melds.push({ kind: 'anGang', tiles });
      return beginTurn(st, s, 'tail', true);
    }
    case 'jiaGang':
      return openClaim(st, true, a.tile, s);
    default:
      throw new Error(`onTurn: unexpected ${a.type}`);
  }
};

/** A response in the opening or a claim window. Resolves as soon as nobody waiting can beat the best answer. */
const respond = (st: GameState, a: Action): void => {
  const ph = st.phase;
  if (ph.kind !== 'opening' && ph.kind !== 'claim') throw new Error(`respond: no window open (${ph.kind})`);
  // Any answer but 胡 to a tile you could win on is a skipped win.
  if (ph.kind === 'claim' && a.type !== 'hu' && claimOptions(st, ph, a.seat).some((o) => o.type === 'hu')) {
    st.players[a.seat]!.skippedWin = true;
    ph.skipped = [...ph.skipped, a.seat];
  }
  ph.waiting = ph.waiting.filter((s) => s !== a.seat);
  if (a.type !== 'pass' && (ph.best === null || responseScore(st, a) > responseScore(st, ph.best))) ph.best = a;
  const top = ph.best ? responseScore(st, ph.best) : 0;
  if (ph.waiting.every((s) => bestPossible(st, s) < top)) resolve(st);
};

const resolve = (st: GameState): void => {
  const ph = st.phase;
  if (ph.kind === 'opening') {
    if (!ph.best) {
      st.phase = { kind: 'turn', seat: st.banker, drew: false, qiangJin: true };
      return;
    }
    const kind = openingWin(st, ph.best.seat)!;
    return end(st, {
      winner: ph.best.seat,
      kind,
      ...(kind === 'qiangJin' ? { tile: st.goldIndicator } : {}),
      ...(kind === 'sanJinDao' ? { opening: true as const } : {}),
    });
  }
  if (ph.kind !== 'claim') throw new Error(`resolve: no window open (${ph.kind})`);
  const { tile, from, best: a } = ph;
  if (!a) return ph.robKong ? finishJiaGang(st, from, tile) : beginTurn(st, nextSeat(from), 'head');

  const p = st.players[a.seat]!;
  // Take the tile off the table: out of the discarder's pile, or out of the 加杠 player's hand.
  if (ph.robKong) remove(st.players[from]!.hand, tile);
  else st.players[from]!.discards.pop();

  switch (a.type) {
    case 'hu':
      p.hand.push(tile);
      return end(st, { winner: a.seat, kind: ph.robKong ? 'qiangGang' : 'pingHu', tile, from });
    case 'chi': {
      for (const id of a.tiles) remove(p.hand, id);
      p.melds.push({ kind: 'chi', tiles: [a.tiles[0], tile, a.tiles[1]].sort((x, y) => countsAsType(st, x) - countsAsType(st, y)), from });
      return beginTurn(st, a.seat, 'none', ph.skipped.includes(a.seat));
    }
    case 'peng':
    case 'mingGang': {
      const n = a.type === 'peng' ? 2 : 3;
      const tiles = takeable(st, p, countsAsType(st, tile)).slice(0, n);
      for (const id of tiles) remove(p.hand, id);
      p.melds.push({ kind: a.type, tiles: [...tiles, tile], from });
      return beginTurn(st, a.seat, a.type === 'peng' ? 'none' : 'tail', ph.skipped.includes(a.seat));
    }
    default:
      throw new Error(`resolve: unexpected ${a.type}`);
  }
};
