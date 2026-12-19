/**
 * Phase 9: the worked examples from rules.md "Scoring", one test each, in the same order.
 * Players A (banker) = seat 0, B = 1, C = 2, D = 3. Each hand is played to its end with
 * applyAction, then scored. Seats the example doesn't mention get filler tiles.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAction, finishHand, legalActions, scoreHand, tileType,
  type Action, type GameState, type Match, type Seat, type TileId,
} from '../src/index.js';
import { build, drawn, idIn, types, type Spec } from './game-helpers.js';

const SPRING = 136; // 春夏秋冬 = 136..139, 梅兰竹菊 = 140..143
const PLUM = 140;

const act = (st: GameState, a: Action): GameState => {
  const r = applyAction(st, a);
  if (!r.ok) throw new Error(r.reason);
  return r.state;
};

/** Answer an open window: `winner` declares 胡, everyone else passes. */
const settle = (st: GameState, winner: Seat | null): GameState => {
  while (st.phase.kind === 'claim' || st.phase.kind === 'opening') {
    const s = st.phase.waiting[0]!;
    const mine = legalActions(st).filter((a) => a.seat === s);
    st = act(st, mine.find((a) => a.type === (s === winner ? 'hu' : 'pass'))!);
  }
  return st;
};

const SUITS = 'mpsz';
const name = (t: number): string => `${(t % 9) + 1}${SUITS[Math.floor(t / 9)]}`;

/**
 * A hand where `seats` get the written tiles and every other seat filler tiles from what's left,
 * dealt round-robin. "+9s" = filler plus a 9s. `extra`: tiles to keep out of the fillers.
 */
const table = (o: Omit<Spec, 'hands'> & { gold: string; seats: Partial<Record<Seat, string>>; extra?: string }): GameState => {
  const active = o.turn ?? o.banker ?? 0;
  const strip = (x?: string) => (x ?? '').replace('+', '');
  const pengs = (s: Seat) => o.pengs?.[s] ?? [];
  const left = new Array<number>(34).fill(4);
  const seats = [0, 1, 2, 3] as Seat[];
  for (const t of types(o.gold + strip(o.extra) + seats.map((s) => strip(o.seats[s]) + pengs(s).join('')).join(''))) left[t]!--;
  const hands = seats.map((s) => strip(o.seats[s]));
  const need = seats.map((s) =>
    o.seats[s] !== undefined && !o.seats[s]!.startsWith('+') ? 0 : (s === active ? 17 : 16) - 3 * pengs(s).length - types(hands[s]!).length);
  let s = 0;
  for (let t = 0; t < 34; t++)
    for (; left[t]! > 0 && need.some((n) => n > 0); left[t]!--) {
      while (need[s]! === 0) s = (s + 1) % 4;
      hands[s] += name(t);
      need[s]!--;
      s = (s + 1) % 4;
    }
  return build({ ...o, hands: hands as Spec['hands'] });
};

const discard = (st: GameState, seat: Seat, tile: string): GameState => act(st, { seat, type: 'discard', tile: idIn(st, seat, tile) });
const selfDraw = (st: GameState, seat: Seat): GameState => act(st, { seat, type: 'hu' });
const flowers = (st: GameState, seat: Seat, ids: TileId[]): GameState => {
  st.players[seat]!.flowers = ids;
  return st;
};

const EX1_HAND = '123456789m234p567s9s'; // waiting on 9s for the pair

describe('scoring: rules.md worked examples', () => {
  it('1. 平胡: (8 + 1) × 1 = 9 from each', () => {
    let st = table({ gold: '7z', turn: 2, seats: { 1: EX1_HAND, 2: '+9s' } });
    flowers(st, 1, [SPRING]);
    st = settle(discard(st, 2, '9s'), 1);
    expect(scoreHand(st, 1)).toMatchObject({ winner: 1, kind: 'pingHu', base: 8, shui: 1, multiplier: 1, pay: 9 });
  });

  it('2. 自摸 with sets, flowers and a gold: (8 + 9) × 2 = 34', () => {
    // 碰 中中中, 暗杠 东东东东, 555m, 12p+G, 789s, 99p. Gold = 9m.
    let st = table({ gold: '9m', turn: 1, seats: { 1: '555m129p9m789s9p' }, pengs: { 1: ['777z', '111z'] }, extra: '1z' });
    const east = st.players[1]!.melds[1]!;
    st.players[1]!.melds[1] = { kind: 'anGang', tiles: [...east.tiles, tileType(east.tiles[0]!) * 4 + 3] };
    flowers(st, 1, [PLUM, PLUM + 1]);
    st = selfDraw(st, 1);
    const sc = scoreHand(st, 1)!;
    expect(sc).toMatchObject({ kind: 'ziMo', shui: 9, multiplier: 2, pay: 34 });
    expect(sc.reasons.map((r) => [r.what, r.shui])).toEqual(
      expect.arrayContaining([['peng', 1], ['anGang', 4], ['anKe', 1], ['flower', 2], ['gold', 1]]),
    );

    // The side note: with an 11p pair, 111p + 2p/G is the better split, 水 10, (8 + 10) × 2 = 36.
    let alt = table({ gold: '9m', turn: 1, seats: { 1: '555m1112p9m789s' }, pengs: { 1: ['777z', '111z'] }, extra: '1z' });
    alt.players[1]!.melds[1] = { kind: 'anGang', tiles: [...alt.players[1]!.melds[1]!.tiles, tileType(east.tiles[0]!) * 4 + 3] };
    flowers(alt, 1, [PLUM, PLUM + 1]);
    alt = selfDraw(alt, 1);
    expect(scoreHand(alt, 1)).toMatchObject({ shui: 10, pay: 36 });
  });

  it('3. a pung finished by a discard is a 碰 (0); self-drawn it is a 暗刻 (1)', () => {
    const hand = '55m123456789p234s99s';
    let st = table({ gold: '7z', turn: 3, seats: { 1: hand, 3: '+5m' } });
    st = settle(discard(st, 3, '5m'), 1);
    expect(scoreHand(st, 1)).toMatchObject({ kind: 'pingHu', shui: 0, pay: 8 });

    const self = selfDraw(table({ gold: '7z', turn: 1, seats: { 1: `5${hand}` } }), 1);
    expect(scoreHand(self, 1)).toMatchObject({ kind: 'ziMo', shui: 1, pay: 18 });
  });

  it('4. a pung made with a gold scores nothing; a discarded gold scores nothing', () => {
    // B holds a second gold, discards it, and wins on the next draw (9s) after C, D, A draw and discard.
    let st = table({ gold: '7z', turn: 1, seats: { 1: '55m77z123456789p234s9s' }, head: '1z2z3z9s', extra: '1z2z3z9s' });
    st = discard(st, 1, '7z');
    for (const s of [2, 3, 0] as Seat[]) st = settle(act(st, { seat: s, type: 'discard', tile: drawn(st, s) }), null);
    expect(st.players[1]!.discards.map(tileType)).toEqual([tileType(st.goldIndicator)]);
    st = selfDraw(st, 1);
    expect(scoreHand(st, 1)).toMatchObject({ kind: 'ziMo', shui: 1, pay: 18 });
  });

  it('5. flower sets: 春夏秋冬 + 梅 = 9; all eight = 16', () => {
    const play = (ids: TileId[]) => {
      const st = table({ gold: '7z', turn: 2, seats: { 1: EX1_HAND, 2: '+9s' } });
      return scoreHand(settle(discard(flowers(st, 1, ids), 2, '9s'), 1), 1)!;
    };
    expect(play([SPRING, SPRING + 1, SPRING + 2, SPRING + 3, PLUM])).toMatchObject({ shui: 9, pay: 17 });
    expect(play([SPRING, SPRING + 1, SPRING + 2, SPRING + 3, PLUM, PLUM + 1, PLUM + 2, PLUM + 3])).toMatchObject({ shui: 16, pay: 24 });
  });

  it('6. best split: 111222333m scores as three 暗刻, 3 水', () => {
    const st = selfDraw(table({ gold: '7z', turn: 1, seats: { 1: '111222333m456p789s11z' } }), 1);
    expect(scoreHand(st, 1)).toMatchObject({ shui: 3, pay: 22 });
  });

  it('7. banker on streak 2: (32 + 2) × 1 = 34, then streak 3', () => {
    let st = table({ gold: '7z', turn: 1, seats: { 0: EX1_HAND, 1: '+9s' } });
    flowers(st, 0, [SPRING, PLUM]);
    st = settle(discard(st, 1, '9s'), 0);
    const m: Match = { seed: 'x', hands: 3, banker: 0, bankerStreak: 2, stacks: [100, 100, 100, 100], over: false };
    const out = finishHand(m, st);
    expect(out.score).toMatchObject({ base: 32, shui: 2, pay: 34 });
    expect(out.delta).toEqual([102, -34, -34, -34]);
    expect(out.match).toMatchObject({ banker: 0, bankerStreak: 3 });
    // "base 64" on streak 3, and it keeps doubling.
    expect([1, 2, 3, 4].map((k) => scoreHand(st, k)!.base)).toEqual([16, 32, 64, 128]);
  });

  it('8. 游金: (8 + 2) × 4 = 40', () => {
    let st = table({ gold: '7z', turn: 1, seats: { 1: '123456789m234p567s7z1s' } });
    st.players[1]!.youJin = true;
    flowers(st, 1, [SPRING]);
    st = selfDraw(st, 1);
    expect(scoreHand(st, 1)).toMatchObject({ kind: 'youJin', shui: 2, multiplier: 4, pay: 40 });
  });

  it('9. 抢金: the indicator counts as a gold, (8 + 2) × 4 = 40', () => {
    let st = table({ gold: '7z', seats: { 2: '123456789m234p556s7z' } });
    st = settle(st, 2);
    expect(scoreHand(st, 1)).toMatchObject({ winner: 2, kind: 'qiangJin', shui: 2, multiplier: 4, pay: 40 });
  });

  it('10. 天胡: banker base 16, (16 + 2) × 4 = 72', () => {
    let st = table({ gold: '7z', seats: { 0: '123456789m234p5567s7z' } });
    flowers(st, 0, [SPRING]);
    st = settle(st, 0);
    expect(scoreHand(st, 1)).toMatchObject({ winner: 0, kind: 'tianHu', base: 16, shui: 2, pay: 72 });
  });

  it('11. 三金倒: ×4 at the deal (48), ×3 on the last turn with a 碰 发 (39)', () => {
    const junk = '19m19p19s1234z5m';
    let st = table({ gold: '7z', seats: { 1: `777z${junk}56z` } });
    flowers(st, 1, [SPRING]);
    st = settle(st, 1);
    expect(scoreHand(st, 1)).toMatchObject({ kind: 'sanJinDao', shui: 4, multiplier: 4, pay: 48 });

    let late = table({ gold: '7z', turn: 1, wallSize: 19, seats: { 1: `777z${junk}` }, pengs: { 1: ['666z'] } });
    flowers(late, 1, [SPRING]);
    late = selfDraw(late, 1);
    expect(scoreHand(late, 1)).toMatchObject({ kind: 'sanJinDao', shui: 5, multiplier: 3, pay: 39 });
  });

  it('12. 抢杠: ×2, (8 + 1) × 2 = 18', () => {
    let st = table({ gold: '7z', turn: 3, seats: { 1: '123456789m234p45s99s', 3: '+6s' }, pengs: { 3: ['666s'] } });
    flowers(st, 1, [SPRING]);
    st = settle(act(st, { seat: 3, type: 'jiaGang', tile: idIn(st, 3, '6s') }), 1);
    expect(scoreHand(st, 1)).toMatchObject({ kind: 'qiangGang', shui: 1, multiplier: 2, pay: 18 });
  });

  it('13. draw: nobody pays, banker stays, streak 1 -> 2', () => {
    // 16 tiles left in the wall: A discards, B can't draw, and the hand ends.
    let st = table({ gold: '7z', turn: 0, wallSize: 16, seats: { 0: '123456789m234p567s19s' } });
    st = settle(discard(st, 0, '1s'), null);
    expect(st.phase).toEqual({ kind: 'over', result: { winner: null } });
    const m: Match = { seed: 'x', hands: 0, banker: 0, bankerStreak: 1, stacks: [100, 100, 100, 100], over: false };
    const out = finishHand(m, st);
    expect(out.score).toBeNull();
    expect(out.delta).toEqual([0, 0, 0, 0]);
    expect(out.match).toMatchObject({ banker: 0, bankerStreak: 2, stacks: [100, 100, 100, 100], over: false });
  });

  it('14. a short stack pays what it has, and the match ends at 0', () => {
    let st = table({ gold: '7z', turn: 0, seats: { 0: '123456789m234p567s99s' } });
    flowers(st, 0, [SPRING, SPRING + 1, PLUM, PLUM + 1]);
    st = selfDraw(st, 0);
    const m: Match = { seed: 'x', hands: 5, banker: 0, bankerStreak: 1, stacks: [100, 70, 25, 205], over: false };
    const out = finishHand(m, st);
    expect(out.score).toMatchObject({ shui: 4, pay: 40 });
    expect(out.delta).toEqual([105, -40, -25, -40]);
    expect(out.match).toMatchObject({ stacks: [205, 30, 0, 165], over: true });
  });
});

describe('scoring: rules with no worked example of their own', () => {
  it('sets table: suit 明杠 2, honor 加杠 3, suit 暗杠 3, honor 暗刻 2', () => {
    // B: 明杠 5s, 加杠 南, 暗杠 3m laid out; 西西西 123p 99p in hand. Self-draw.
    let st = table({ gold: '7z', turn: 1, seats: { 1: '333z123p99p' }, pengs: { 1: ['555s', '222z', '333m'] }, extra: '5s2z3m' });
    const ms = st.players[1]!.melds;
    const kinds = ['mingGang', 'jiaGang', 'anGang'] as const;
    ms.forEach((m, i) => (ms[i] = { kind: kinds[i]!, tiles: [...m.tiles, tileType(m.tiles[0]!) * 4 + 3] }));
    st = selfDraw(st, 1);
    const sc = scoreHand(st, 1)!;
    expect(sc.reasons.map((r) => [r.what, r.shui])).toEqual(
      expect.arrayContaining([['mingGang', 2], ['jiaGang', 3], ['anGang', 3], ['anKe', 2]]),
    );
    expect(sc).toMatchObject({ shui: 10, pay: 36 });
  });

  it('三金倒: concealed tiles score nothing, even a real 555m', () => {
    let st = table({ gold: '7z', seats: { 1: '777z555m123456p789s9s' } });
    st = settle(st, 1);
    expect(scoreHand(st, 1)).toMatchObject({ kind: 'sanJinDao', shui: 3, multiplier: 4, pay: 44 });
  });
});
