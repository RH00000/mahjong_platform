/**
 * Phase 2d: no hidden information leaks into a player's view.
 * Property: scramble everything seat s isn't allowed to know (other hands, the wall, others' 暗杠,
 * others' flags, the window's bookkeeping). viewFor(state, s) must not change.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAction, createRng, isFlower, legalActions, setup, startGame, viewFor,
  type Action, type GameState, type PlayerView, type Rng, type Seat, type TileId,
} from '../src/index.js';
import { pick, pickOne } from './driver.js';
import { build, J258, J369 } from './game-helpers.js';

const GAMES = 200;
const SEATS: Seat[] = [0, 1, 2, 3];

const assert = (cond: boolean, msg: string): void => {
  if (!cond) throw new Error(msg);
};

const act = (st: GameState, a: Action): GameState => {
  const r = applyAction(st, a);
  if (!r.ok) throw new Error(r.reason);
  return r.state;
};

const shuffle = <T>(rng: Rng, xs: T[]): void => {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
};

/** A copy of `st` with everything `me` can't see randomized. Slot sizes stay the same. */
const scramble = (st: GameState, me: Seat, rng: Rng): GameState => {
  const x = structuredClone(st);
  const slots: TileId[][] = [...x.wall];
  x.players.forEach((p, s) => {
    if (s === me) return;
    slots.push(p.hand);
    for (const m of p.melds) if (m.kind === 'anGang') slots.push(m.tiles);
    p.skippedWin = rng.nextInt(2) === 0;
    p.youJin = rng.nextInt(2) === 0;
  });
  // Flowers stay put: one in a hand is a state the engine (rightly) refuses to handle.
  const ids = slots.flat().filter((id) => !isFlower(id));
  shuffle(rng, ids);
  let i = 0;
  for (const slot of slots) for (let k = 0; k < slot.length; k++) if (!isFlower(slot[k]!)) slot[k] = ids[i++]!;
  // Then reorder the wall itself, so flowers move too (they still never reach a hand).
  const wallIds = x.wall.flat();
  shuffle(rng, wallIds);
  let j = 0;
  for (const stack of x.wall) for (let k = 0; k < stack.length; k++) stack[k] = wallIds[j++]!;

  const ph = x.phase;
  if (ph.kind === 'opening' || ph.kind === 'claim') {
    // Whether `me` is still waiting is theirs to know (it decides their legal actions); the rest is random.
    const others = SEATS.filter((s) => s !== me && (ph.kind === 'opening' || s !== ph.from));
    const keepMe = (seats: Seat[]) => (seats.includes(me) ? [me] : []);
    ph.waiting = [...keepMe(ph.waiting), ...others.filter(() => rng.nextInt(2) === 0)];
    ph.best = rng.nextInt(2) === 0 ? null : { seat: pickOne(rng, others), type: rng.nextInt(2) ? 'hu' : 'peng' };
    if (ph.kind === 'claim') ph.skipped = [...keepMe(ph.skipped), ...others.filter(() => rng.nextInt(2) === 0)];
  }
  return x;
};

/** At OVER: every hand and 暗杠 is shown, no wall tile is. */
const checkOver = (st: GameState, v: PlayerView): void => {
  assert(v.phase.kind === 'over', 'not over');
  if (v.phase.kind !== 'over') return;
  expect(v.phase.hands).toEqual(st.players.map((p) => p.hand));
  const wall = new Set(st.wall.flat());
  const shown = [
    v.goldIndicator,
    ...v.hand,
    ...v.phase.hands.flat(),
    ...v.players.flatMap((p) => [...p.flowers, ...p.discards, ...p.melds.flatMap((m) => m.tiles ?? [])]),
  ];
  for (const id of shown) assert(!wall.has(id), `wall tile ${id} shown at the end`);
  for (const p of v.players) for (const m of p.melds) assert(m.tiles !== null, 'a 暗杠 still hidden at the end');
};

const seen = { opening: 0, claim: 0, hiddenAnGang: 0, over: 0 };

const checkState = (st: GameState, rng: Rng): void => {
  for (const s of SEATS) {
    const v = viewFor(st, s);
    for (const a of v.legal) assert(a.seat === s, `seat ${s} sees an action for seat ${a.seat}`);
    if (st.phase.kind === 'over') {
      checkOver(st, v);
      continue;
    }
    const w = viewFor(scramble(st, s, rng), s);
    // JSON compare is fast; fall back to toEqual only to print a readable diff.
    if (JSON.stringify(w) !== JSON.stringify(v)) expect(w).toEqual(v);
    if (st.players.some((p, o) => o !== s && p.melds.some((m) => m.kind === 'anGang'))) seen.hiddenAnGang++;
  }
  if (st.phase.kind === 'opening') seen.opening++;
  if (st.phase.kind === 'claim') seen.claim++;
  if (st.phase.kind === 'over') seen.over++;
};

describe('phase 2d: viewFor', () => {
  it(`${GAMES} games + a rigged opening: hidden info never changes a view`, () => {
    for (let seed = 0; seed < GAMES; seed++) {
      const rng = createRng(`view-${seed}`);
      let st = startGame(setup(createRng(seed), (seed % 4) as Seat));
      for (;;) {
        checkState(st, rng);
        if (st.phase.kind === 'over') break;
        st = act(st, pick(rng, st, legalActions(st), seed % 2 === 0));
      }
    }
    // Random deals almost never open with a 天胡/抢金 window, so check a rigged one too.
    const rng = createRng('view-opening');
    let st = build({ hands: ['123m456m789m123p456p99s', '123456789s345678p4z', J258, J369] });
    checkState(st, rng);
    st = act(st, { seat: 0, type: 'pass' });
    checkState(st, rng);
    st = act(st, { seat: 1, type: 'hu' });
    checkState(st, rng);

    // The property passes trivially if these states never came up.
    for (const [k, n] of Object.entries(seen)) expect(n, `never checked a state with ${k}`).toBeGreaterThan(0);
  });

  it('your own 暗杠 is face up to you, face down to everyone else', () => {
    let st = build({ turn: 0, tail: '9m', hands: ['1111s123m456m789m123p7s', J258, '147m147p258s1123456z', J369] });
    st = act(st, legalActions(st).find((a) => a.type === 'anGang')!);
    expect(viewFor(st, 0).players[0]!.melds[0]!.tiles).toHaveLength(4);
    for (const s of [1, 2, 3] as Seat[]) {
      expect(viewFor(st, s).players[0]!.melds[0]).toEqual({ kind: 'anGang', tiles: null });
      expect(viewFor(st, s).players[0]!.handCount).toBe(14);
    }
  });

  it('a claim window shows only the tile and who discarded it', () => {
    let st = build({ turn: 0, hands: ['123456789m1234567p5s', '258m258p468s1223456z', '147m147p559s1123456z', J369] });
    st = act(st, { seat: 0, type: 'discard', tile: st.players[0]!.hand.find((id) => id >> 2 === 22)! });
    expect(viewFor(st, 3).phase).toEqual({ kind: 'claim', tile: expect.any(Number), from: 0, robKong: false });
    expect(viewFor(st, 3).legal).toEqual([]);
    expect(viewFor(st, 2).legal.map((a) => a.type)).toEqual(['peng', 'pass']);
  });

  it('rejects a bad seat', () => {
    expect(() => viewFor(startGame(setup(createRng(1), 0)), 4 as Seat)).toThrow(RangeError);
  });
});
