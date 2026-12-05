/**
 * Phase 3: a bot that plays from a PlayerView, the same input a human gets, so it can't cheat.
 * Policy (docs/decisions.md): take every 胡; discard by lowest gold shanten, then most 进张
 * (useful tiles still unseen), then first in `legal`; never discard a gold if anything else is legal;
 * 碰/吃 only if it lowers shanten, any gang if it doesn't raise it. Deterministic: same view, same action.
 *
 * Every comparison is made on the hand as it waits to draw (16 - 3m tiles), so calls and discards share a scale.
 */
import { goldShanten } from './gold.js';
import { emptyCounts, type Counts } from './hand.js';
import { isGold, splitHand } from './legal.js';
import { countsAsType } from './setup.js';
import { NUM_TYPES, NUM_TILES, NUM_FLOWERS, type TileId } from './tiles.js';
import type { Action } from './game.js';
import type { PlayerView } from './view.js';

/** A concealed hand as the shanten code wants it. Mutated in place and restored by the helpers below. */
interface Hand {
  counts: Counts;
  golds: number;
  melds: number;
}

/** Where a tile id sits in a Hand: a counts slot, or GOLD. */
const GOLD = -1;
const slotOf = (v: PlayerView, id: TileId): number => (isGold(v, id) ? GOLD : countsAsType(v, id));

const shanten = (h: Hand): number => goldShanten(h.counts, h.golds, h.melds);

/** Add `d` copies of a slot (negative removes). */
const shift = (h: Hand, slot: number, d: number): void => {
  if (slot === GOLD) h.golds += d;
  else h.counts[slot]! += d;
};

/** Shanten of `h` with one `slot` tile removed. */
const without = (h: Hand, slot: number): number => {
  shift(h, slot, -1);
  const s = shanten(h);
  shift(h, slot, 1);
  return s;
};

/** Copies of each slot this seat can't see: hand, every discard, face-up melds and the indicator are visible. */
const unseen = (v: PlayerView): { counts: Counts; golds: number } => {
  const left = { counts: emptyCounts(), golds: 0 };
  const see = (id: TileId, d: number) => {
    if (isGold(v, id)) left.golds += d;
    else left.counts[countsAsType(v, id)]! += d;
  };
  for (let id = 0; id < NUM_TILES - NUM_FLOWERS; id++) see(id, 1);
  for (const id of v.hand) see(id, -1);
  see(v.goldIndicator, -1);
  for (const p of v.players) {
    for (const id of p.discards) see(id, -1);
    for (const m of p.melds) for (const id of m.tiles ?? []) see(id, -1);
  }
  return left;
};

/** 进张 of a waiting hand (16 - 3m): unseen copies of every tile that would lower its shanten. */
const jinZhang = (h: Hand, left: { counts: Counts; golds: number }): number => {
  const base = shanten(h);
  let n = 0;
  const tryDraw = (slot: number, copies: number) => {
    if (copies <= 0) return;
    shift(h, slot, 1);
    if (shanten(h) < base) n += copies;
    shift(h, slot, -1);
  };
  for (let t = 0; t < NUM_TYPES; t++) tryDraw(t, left.counts[t]!);
  tryDraw(GOLD, left.golds);
  return n;
};

/** Lowest shanten reachable by one discard from a full hand (17 - 3m), golds kept unless nothing else is held. */
const bestDiscardShanten = (h: Hand): number => {
  let best = Infinity;
  for (let t = 0; t < NUM_TYPES; t++) if (h.counts[t]! > 0) best = Math.min(best, without(h, t));
  return best === Infinity ? without(h, GOLD) : best;
};

const handOf = (v: PlayerView): Hand => ({ ...splitHand(v, v.hand), melds: v.players[v.seat]!.melds.length });

// discard, anGang and jiaGang share one union member, so this is all three; callers filter by type.
type Discard = Extract<Action, { tile: TileId }>;

const chooseDiscard = (v: PlayerView, h: Hand, discards: Discard[]): Action => {
  const plain = discards.filter((a) => !isGold(v, a.tile));
  const options = plain.length ? plain : discards;
  const left = unseen(v);
  const scores = new Map<number, [number, number]>(); // slot -> [shanten, 进张]
  let best: Action | null = null;
  let bestScore: [number, number] = [Infinity, -Infinity];
  for (const a of options) {
    const slot = slotOf(v, a.tile);
    let score = scores.get(slot);
    if (!score) {
      shift(h, slot, -1);
      score = [shanten(h), jinZhang(h, left)];
      shift(h, slot, 1);
      scores.set(slot, score);
    }
    if (score[0] < bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
      best = a;
      bestScore = score;
    }
  }
  return best!;
};

const chooseTurn = (v: PlayerView, legal: Action[]): Action => {
  const h = handOf(v);
  const discards = legal.filter((a): a is Discard => a.type === 'discard');
  const now = bestDiscardShanten(h);
  // shortcut: 加杠 ignores the 抢杠 risk (the bot can't see who waits on it); weigh it if bots deal in too often.
  for (const a of legal) {
    if (a.type !== 'anGang' && a.type !== 'jiaGang') continue;
    const slot = slotOf(v, a.tile);
    const n = a.type === 'anGang' ? 4 : 1;
    shift(h, slot, -n);
    if (a.type === 'anGang') h.melds++;
    const after = shanten(h);
    shift(h, slot, n);
    if (a.type === 'anGang') h.melds--;
    if (after <= now) return a;
  }
  return chooseDiscard(v, h, discards);
};

const chooseClaim = (v: PlayerView, legal: Action[], tile: TileId): Action => {
  const h = handOf(v);
  const base = shanten(h);
  const t = slotOf(v, tile);
  let best: Action | null = null;
  let bestAfter = Infinity;
  for (const a of legal) {
    let after: number;
    let ok: boolean;
    if (a.type === 'peng' || a.type === 'chi') {
      const used = a.type === 'chi' ? a.tiles.map((id) => slotOf(v, id)) : [t, t];
      for (const s of used) shift(h, s, -1);
      h.melds++;
      after = bestDiscardShanten(h);
      h.melds--;
      for (const s of used) shift(h, s, 1);
      ok = after < base;
    } else if (a.type === 'mingGang') {
      shift(h, t, -3);
      h.melds++;
      after = shanten(h);
      h.melds--;
      shift(h, t, 3);
      ok = after <= base;
    } else continue;
    if (ok && after < bestAfter) {
      best = a;
      bestAfter = after;
    }
  }
  return best ?? legal.find((a) => a.type === 'pass')!;
};

/** The bot's move for the seat that owns `v`. Throws if that seat has nothing to decide. */
export const chooseAction = (v: PlayerView): Action => {
  const legal = v.legal;
  if (legal.length === 0) throw new Error(`chooseAction: seat ${v.seat} has no legal action`);
  // shortcut: always wins at once, never declines to enter 游金 (v1 has no scoring); revisit when scoring lands.
  const hu = legal.find((a) => a.type === 'hu');
  if (hu) return hu;
  const ph = v.phase;
  if (ph.kind === 'turn') return chooseTurn(v, legal);
  if (ph.kind === 'claim') return chooseClaim(v, legal, ph.tile);
  return legal.find((a) => a.type === 'pass')!; // opening window with no win
};
