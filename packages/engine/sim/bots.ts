/** The simulator's players. Each sees only a PlayerView and picks from `legal`, like a human or the real bot. */
import {
  chooseAction, goldShanten, isYouJinShape, splitHand, tileType,
  type Action, type Player, type PlayerView, type Rng,
} from '../src/index.js';

export type Bot = (v: PlayerView, rng: Rng) => Action;
type TileMove = Extract<Action, { tile: number }>;

export const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[rng.nextInt(xs.length)]!;
const chance = (rng: Rng, percent: number) => rng.nextInt(100) < percent;
const find = (v: PlayerView, ...types: Action['type'][]): Action | undefined => {
  for (const t of types) {
    const a = v.legal.find((x) => x.type === t);
    if (a) return a;
  }
  return undefined;
};
const discardsOf = (v: PlayerView) => v.legal.filter((a): a is TileMove => a.type === 'discard');
const passOr = (v: PlayerView, a: Action | undefined) => a ?? find(v, 'pass')!;

/** Any legal move, all equally likely. */
const random: Bot = (v, rng) => pickOne(rng, v.legal);

/** Takes everything it is offered: 胡, then gangs, 碰, 吃. */
const claimer: Bot = (v, rng) => {
  const call = find(v, 'hu', 'mingGang', 'anGang', 'jiaGang', 'peng');
  if (call) return call;
  const chis = v.legal.filter((a) => a.type === 'chi');
  return chis.length ? pickOne(rng, chis) : passOr(v, discardsOf(v).length ? pickOne(rng, discardsOf(v)) : undefined);
};

/** Never takes another player's tile, wins included. Half its discards are the tile it just drew. */
const never: Bot = (v, rng) => {
  if (v.phase.kind !== 'turn') return find(v, 'pass')!;
  const drawn = v.hand[v.hand.length - 1];
  return find(v, 'hu') ?? (chance(rng, 50) ? discardsOf(v).find((a) => a.tile === drawn)! : pickOne(rng, discardsOf(v)));
};

const shantenAfter = (v: PlayerView, tile: number): number => {
  const { counts, golds } = splitHand(v, v.hand.filter((id) => id !== tile));
  return goldShanten(counts, golds, v.players[v.seat]!.melds.length);
};

/** Plays for a ready hand, then gambles: turns down half its wins, goes for 游金, calls and gangs at random. */
const chaser: Bot = (v, rng) => {
  const hu = find(v, 'hu');
  if (hu && chance(rng, 50)) return hu;
  if (v.phase.kind !== 'turn') return pickOne(rng, v.legal.filter((a) => a.type !== 'hu'));
  const gang = find(v, 'anGang', 'jiaGang');
  if (gang && chance(rng, 50)) return gang;
  const discards = discardsOf(v);
  const melds = v.players[v.seat]!.melds;
  const you = discards.filter((a) => isYouJinShape(v, { hand: v.hand.filter((id) => id !== a.tile), melds } as Player));
  if (you.length) return pickOne(rng, you);
  const scored = discards.map((a) => [shantenAfter(v, a.tile), a] as const);
  const min = Math.min(...scored.map(([n]) => n));
  return pickOne(rng, scored.filter(([n]) => n === min).map(([, a]) => a));
};

/** Keeps its triplets and quads and gangs only once the wall is nearly gone. */
const hoarder: Bot = (v, rng) => {
  const late = v.wallCount <= 16;
  if (late) {
    const gang = find(v, 'mingGang', 'anGang', 'jiaGang');
    if (gang) return gang;
  }
  if (v.phase.kind !== 'turn') return passOr(v, undefined);
  const count = (id: number) => v.hand.filter((x) => tileType(x) === tileType(id)).length;
  const loose = discardsOf(v).filter((a) => count(a.tile) < 3);
  return pickOne(rng, loose.length ? loose : discardsOf(v));
};

/** Illegal moves are sent for it by the game loop (`cheats` in game.ts); in between it plays at random. */
const cheater: Bot = random;

/** The product's own bot. */
const shanten: Bot = (v) => chooseAction(v);

export const BOTS = { random, claimer, never, shanten, chaser, hoarder, cheater };
export type BotName = keyof typeof BOTS;
export const BOT_NAMES = Object.keys(BOTS) as BotName[];

/** A rigged deal can lean on a seat so the rare thing actually gets a chance to happen. */
export interface Lean {
  bot?: BotName;
  /** Tile types to throw as soon as possible, in order. */
  drop?: number[];
  /** Action types to take when offered, first one first, once nothing is left to drop. With `saveForLast`, only at the end. */
  prefer?: Action['type'][];
  /** Tile types to keep until 16 tiles are left, then throw first. */
  saveForLast?: number[];
  /** Wins to turn down. */
  refuse?: ('opening' | 'discard' | 'self' | 'rob')[];
}

export const lean = (bot: Bot, how: Lean): Bot => (v, rng) => {
  const isRefused = (a: Action): boolean => {
    if (a.type !== 'hu') return false;
    const ph = v.phase;
    const kind = ph.kind === 'opening' || a.tile !== undefined ? 'opening' : ph.kind === 'turn' ? 'self' : ph.kind === 'claim' ? (ph.robKong ? 'rob' : 'discard') : null;
    return kind !== null && (how.refuse ?? []).includes(kind);
  };
  const late = v.wallCount <= 16;
  const saved = (a: Action) => !late && a.type === 'discard' && (how.saveForLast ?? []).includes(tileType(a.tile));
  const kept = v.legal.filter((a) => !isRefused(a) && !saved(a));
  const view = { ...v, legal: kept.length ? kept : v.legal };
  // Gangs come before the throw, or the hoarder's last chain would stop early.
  if (late && how.saveForLast && find(view, 'mingGang', 'anGang', 'jiaGang')) return bot(view, rng);
  for (const t of [...(how.drop ?? []), ...(late ? how.saveForLast ?? [] : [])]) {
    const a = discardsOf(view).find((x) => tileType(x.tile) === t);
    if (a) return a;
  }
  const wanted = how.saveForLast && !late ? undefined : find(view, ...(how.prefer ?? []));
  if (wanted) return wanted;
  return bot(view, rng);
};
