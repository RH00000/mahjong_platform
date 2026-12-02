/**
 * Phase 2c rule tests: one hand-built scenario per rule in docs/rules.md.
 * Gold is 中 (7z) unless a test says otherwise. Seat s+1 plays after seat s.
 */
import { describe, expect, it } from 'vitest';
import { applyAction, legalActions, tilesLeft, type Action, type GameState, type Seat } from '../src/index.js';
import { build, drawn, idIn, J147, J258, J369, types } from './game-helpers.js';

const act = (st: GameState, a: Action): GameState => {
  const r = applyAction(st, a);
  if (!r.ok) throw new Error(r.reason);
  return r.state;
};
const discard = (st: GameState, seat: Seat, tile: string) => act(st, { seat, type: 'discard', tile: idIn(st, seat, tile) });
const typeOfIds = (ids: number[]) => ids.map((id) => id >> 2);
const phaseOf = (st: GameState) => st.phase;

describe('calls on a discard', () => {
  // Seat 0 discards 5s. Seat 1 (next) can chi 4-5-6, seat 2 can peng.
  const base = () =>
    build({ turn: 0, hands: ['123456789m1234567p5s', '258m258p468s1223456z', '147m147p559s1123456z', J369] });

  it('opens a window for exactly the seats that can call', () => {
    const st = discard(base(), 0, '5s');
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', from: 0, waiting: [1, 2] });
    const legal = legalActions(st);
    expect(legal.filter((a) => a.type === 'chi')).toHaveLength(1);
    expect(legal.some((a) => a.seat === 2 && a.type === 'peng')).toBe(true);
  });

  it('peng beats chi, whatever order they answer in', () => {
    let st = discard(base(), 0, '5s');
    st = act(st, legalActions(st).find((a) => a.type === 'chi')!);
    expect(phaseOf(st).kind).toBe('claim'); // seat 2 could still peng
    st = act(st, { seat: 2, type: 'peng' });
    expect(phaseOf(st)).toEqual({ kind: 'turn', seat: 2, drew: false, qiangJin: false });
    expect(st.players[2]!.melds[0]).toMatchObject({ kind: 'peng', from: 0 });
    expect(typeOfIds(st.players[2]!.melds[0]!.tiles)).toEqual(types('555s'));
    expect(st.players[0]!.discards).toEqual([]);
  });

  it('a peng closes the window at once: chi can no longer beat it', () => {
    let st = discard(base(), 0, '5s');
    st = act(st, { seat: 2, type: 'peng' });
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 2 });
  });

  it('chi wins when the peng passes, and the run is laid out in order', () => {
    let st = discard(base(), 0, '5s');
    st = act(st, { seat: 2, type: 'pass' });
    st = act(st, legalActions(st).find((a) => a.type === 'chi')!);
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 1, drew: false });
    expect(typeOfIds(st.players[1]!.melds[0]!.tiles)).toEqual(types('456s'));
    expect(st.players[1]!.hand).toHaveLength(14);
  });

  it('all pass: the next seat draws', () => {
    let st = discard(base(), 0, '5s');
    st = act(st, { seat: 1, type: 'pass' });
    st = act(st, { seat: 2, type: 'pass' });
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 1, drew: true });
    expect(st.players[1]!.hand).toHaveLength(17);
    expect(st.players[0]!.discards).toHaveLength(1);
  });

  it('明杠: three in hand + the discard, replacement from the tail, beats chi at once', () => {
    let st = build({
      turn: 0,
      tail: '9m',
      hands: ['123456789m1234567p5s', '258m258p468s1223456z', '147m147p555s1123456z', J369],
    });
    st = discard(st, 0, '5s');
    expect(legalActions(st).filter((a) => a.seat === 2).map((a) => a.type)).toEqual(['peng', 'mingGang', 'pass']);
    st = act(st, { seat: 2, type: 'mingGang' });
    expect(st.players[2]!.melds[0]).toMatchObject({ kind: 'mingGang', from: 0 });
    expect(typeOfIds(st.players[2]!.melds[0]!.tiles)).toEqual(types('5555s'));
    expect(drawn(st, 2) >> 2).toBe(types('9m')[0]);
    expect(phaseOf(st)).toEqual({ kind: 'turn', seat: 2, drew: true, qiangJin: false });
    expect(st.players[2]!.hand).toHaveLength(14);
  });

  it('only the next seat may chi', () => {
    // Same tiles, but the chi shape sits at seat 2 and the peng at seat 1.
    const st = discard(
      build({ turn: 0, hands: ['123456789m1234567p5s', '147m147p559s1123456z', '258m258p468s1223456z', J369] }),
      0,
      '5s',
    );
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', waiting: [1] });
    expect(legalActions(st).some((a) => a.type === 'chi')).toBe(false);
  });
});

describe('胡 on a discard: priority, 截胡, skipped wins', () => {
  // Seat 0 discards 9p. Seats 1 and 2 both win on it, seat 3 can peng it, seat 1 can also chi it.
  const base = () =>
    build({
      turn: 0,
      hands: ['9p444z555z666z888s999s7s', '123m456m123s456s22s78p', '789m789m123p456p345s9p', '369m3699p369s123456z'],
    });

  it('the closest winner answering 胡 ends it at once', () => {
    let st = discard(base(), 0, '9p');
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', waiting: [1, 2, 3] });
    st = act(st, { seat: 1, type: 'hu' });
    expect(phaseOf(st)).toEqual({ kind: 'over', result: { winner: 1, kind: 'pingHu', tile: st.players[1]!.hand[16], from: 0 } });
    expect(st.players[1]!.hand).toHaveLength(17);
  });

  it('截胡: a farther 胡 waits for the closer seat, and wins if it passes', () => {
    let st = discard(base(), 0, '9p');
    st = act(st, { seat: 2, type: 'hu' });
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', waiting: [1, 3] });
    st = act(st, { seat: 3, type: 'peng' });
    expect(phaseOf(st).kind).toBe('claim');
    st = act(st, { seat: 1, type: 'pass' });
    expect(phaseOf(st)).toMatchObject({ kind: 'over', result: { winner: 2, kind: 'pingHu', from: 0 } });
  });

  it('胡 beats 碰 and 吃; calling instead of 胡 is a skip', () => {
    let st = discard(base(), 0, '9p');
    st = act(st, { seat: 3, type: 'peng' });
    st = act(st, legalActions(st).find((a) => a.seat === 1 && a.type === 'chi')!);
    expect(st.players[1]!.skippedWin).toBe(true);
    st = act(st, { seat: 2, type: 'hu' });
    expect(phaseOf(st)).toMatchObject({ kind: 'over', result: { winner: 2 } });
  });

  it('a skipped win lasts until that seat\'s next turn', () => {
    let st = discard(base(), 0, '9p');
    for (const seat of [1, 2, 3] as Seat[]) st = act(st, { seat, type: 'pass' });
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 1 });
    expect(st.players.map((p) => p.skippedWin)).toEqual([false, false, true, false]); // seat 1's own turn cleared it
    st = act(st, { seat: 1, type: 'discard', tile: drawn(st, 1) });
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 2 });
    expect(st.players[2]!.skippedWin).toBe(false);
  });

  it('calling on a tile you could win on: the skip survives the call turn, and clears on the next one', () => {
    // Seat 2 waits on 5s or 9p and holds 55s, so it can 胡 or 碰 seat 0's 5s.
    let st = build({
      turn: 0,
      head: '7p1p9s8p',
      hands: ['444p11115777s445566z', J258, '123456789m123p99p55s', J369],
    });
    st = discard(st, 0, '5s');
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', waiting: [2] });
    st = act(st, { seat: 2, type: 'peng' });
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 2, drew: false });
    expect(st.players[2]!.skippedWin).toBe(true);
    st = discard(st, 2, '1m');
    for (const seat of [3, 0, 1] as Seat[]) {
      expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat });
      expect(st.players[2]!.skippedWin).toBe(true);
      st = act(st, { seat, type: 'discard', tile: drawn(st, seat) });
    }
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 2, drew: true });
    expect(st.players[2]!.skippedWin).toBe(false);
  });

  for (const flag of ['skippedWin', 'goldDiscarded', 'youJin'] as const) {
    it(`${flag} means no 胡 on a discard`, () => {
      const st0 = base();
      st0.players[2]![flag] = true;
      const st = discard(st0, 0, '9p');
      expect(phaseOf(st)).toMatchObject({ kind: 'claim', waiting: [1, 3] });
    });
  }
});

describe('gold', () => {
  it('a discarded gold opens no window, and the discarder is self-draw only until their next turn', () => {
    let st = build({ turn: 0, hands: ['123m456m789m123p456p1s7z', J258, J147, J369] });
    st = discard(st, 0, '7z');
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 1, drew: true });
    expect(st.players[0]!.goldDiscarded).toBe(true);
  });

  it('白板 under the flag is a plain tile of the gold\'s type: chi and peng on it', () => {
    let st = build({
      turn: 0,
      gold: '5m',
      cfg: { baibanSubstitutesGold: true },
      hands: ['5m5z111p999s777s222m777z', '468m258p258s1223466z', '147m147p147s1234556z', '3699m369p369s123346z'],
    });
    const before = st;
    st = discard(st, 0, '5z');
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', waiting: [1, 2] });
    expect(legalActions(st).some((a) => a.seat === 1 && a.type === 'chi')).toBe(true);
    st = act(st, { seat: 2, type: 'peng' });
    expect(typeOfIds(st.players[2]!.melds[0]!.tiles)).toEqual(types('555z'));
    // A real 5m is a gold: nobody can call it.
    const g = discard(before, 0, '5m');
    expect(phaseOf(g)).toMatchObject({ kind: 'turn', seat: 1 });
    expect(g.players[0]!.goldDiscarded).toBe(true);
  });
});

describe('gangs', () => {
  it('暗杠: four set aside, replacement from the tail', () => {
    let st = build({ turn: 0, tail: '9m', hands: ['1111s123m456m789m123p7s', J258, '147m147p258s1123456z', J369] });
    st = act(st, legalActions(st).find((a) => a.type === 'anGang')!);
    expect(st.players[0]!.melds[0]!.kind).toBe('anGang');
    expect(typeOfIds(st.players[0]!.melds[0]!.tiles)).toEqual(types('1111s'));
    expect(drawn(st, 0) >> 2).toBe(types('9m')[0]);
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 0, drew: true });
    expect(st.players[0]!.hand).toHaveLength(14);
  });

  // Seat 0 has a 2s peng and holds the 4th; seat 1 wins on 2s.
  const kong = () =>
    build({
      turn: 0,
      tail: '5m',
      pengs: { 0: ['222s'] },
      hands: ['2s44z55z66z777s888m1p', '123456789m99m456p13s', J147, J369],
    });

  it('加杠 can be robbed (抢杠)', () => {
    let st = act(kong(), { seat: 0, type: 'jiaGang', tile: idIn(kong(), 0, '2s') });
    expect(phaseOf(st)).toMatchObject({ kind: 'claim', robKong: true, waiting: [1] });
    expect(legalActions(st).map((a) => a.type)).toEqual(['hu', 'pass']);
    st = act(st, { seat: 1, type: 'hu' });
    expect(phaseOf(st)).toMatchObject({ kind: 'over', result: { winner: 1, kind: 'qiangGang', from: 0 } });
    expect(st.players[0]!.hand).toHaveLength(13);
  });

  it('加杠 goes through when the robber passes, and passing is a skip', () => {
    let st = act(kong(), { seat: 0, type: 'jiaGang', tile: idIn(kong(), 0, '2s') });
    st = act(st, { seat: 1, type: 'pass' });
    expect(st.players[1]!.skippedWin).toBe(true);
    expect(st.players[0]!.melds[0]!.kind).toBe('jiaGang');
    expect(st.players[0]!.melds[0]!.tiles).toHaveLength(4);
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 0, drew: true });
    expect(drawn(st, 0) >> 2).toBe(types('5m')[0]);
  });
});

describe('游金', () => {
  it('discarding the pair half enters 游金: no discard wins, then the next draw wins as 游金', () => {
    let st = build({ turn: 0, head: '5s6s8p9s', hands: ['123m456m789m123p456p1s7z', J258, J147, J369] });
    expect(legalActions(st).some((a) => a.type === 'hu')).toBe(true); // already a win; declining it
    st = discard(st, 0, '1s');
    expect(st.players[0]!.youJin).toBe(true);
    for (const seat of [1, 2, 3] as Seat[]) {
      expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat });
      st = act(st, { seat, type: 'discard', tile: drawn(st, seat) }); // every tile would complete seat 0's pair
    }
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 0, drew: true });
    st = act(st, { seat: 0, type: 'hu' });
    expect(phaseOf(st)).toEqual({ kind: 'over', result: { winner: 0, kind: 'youJin' } });
  });
});

describe('end of the wall', () => {
  it('the hand is a draw when a head draw would start with 16 left', () => {
    let st = build({ turn: 0, head: '5s', wallSize: 17, hands: ['123m456m789m123p456p1s9s', J258, J147, J369] });
    st = discard(st, 0, '9s');
    expect(phaseOf(st)).toMatchObject({ kind: 'turn', seat: 1 });
    expect(tilesLeft(st.wall)).toBe(16);
    st = act(st, { seat: 1, type: 'discard', tile: drawn(st, 1) });
    expect(phaseOf(st)).toEqual({ kind: 'over', result: { winner: null } });
  });

  const threeGolds = (wallSize: number) =>
    build({ turn: 0, wallSize, hands: ['777z456z147m258p369s14p', J258, J147, J369] });

  it('三金倒 on a last turn (19 or fewer left)', () => {
    let st = threeGolds(19);
    st = act(st, { seat: 0, type: 'hu' });
    expect(phaseOf(st)).toEqual({ kind: 'over', result: { winner: 0, kind: 'sanJinDao' } });
  });

  it('no 三金倒 mid-hand', () => {
    expect(legalActions(threeGolds(30)).some((a) => a.type === 'hu')).toBe(false);
  });
});

describe('opening', () => {
  // Banker (seat 0) has 天胡; seat 1 has 抢金 (16 + the indicator).
  const both = () => build({ hands: ['123m456m789m123p456p99s', '123456789s345678p4z', J258, J369] });

  it('天胡 beats 抢金 even when 抢金 answers first', () => {
    let st = both();
    expect(phaseOf(st)).toMatchObject({ kind: 'opening', waiting: [0, 1] });
    st = act(st, { seat: 1, type: 'hu' });
    expect(phaseOf(st).kind).toBe('opening');
    st = act(st, { seat: 0, type: 'hu' });
    expect(phaseOf(st)).toEqual({ kind: 'over', result: { winner: 0, kind: 'tianHu' } });
  });

  it('non-banker 抢金 wins when the banker passes 天胡', () => {
    let st = both();
    st = act(st, { seat: 0, type: 'pass' });
    st = act(st, { seat: 1, type: 'hu' });
    expect(phaseOf(st)).toEqual({ kind: 'over', result: { winner: 1, kind: 'qiangJin', tile: st.goldIndicator } });
  });

  it('passing is final: the banker\'s first turn offers no plain 胡', () => {
    let st = both();
    st = act(st, { seat: 0, type: 'pass' });
    st = act(st, { seat: 1, type: 'pass' });
    expect(phaseOf(st)).toEqual({ kind: 'turn', seat: 0, drew: false, qiangJin: true });
    expect(legalActions(st).some((a) => a.type === 'hu' && a.tile === undefined)).toBe(false);
  });

  it('banker 抢金 on the first discard, and only then', () => {
    const st0 = build({ hands: ['123m456m789m123p456p1s9s', J258, J147, J369] });
    expect(phaseOf(st0)).toMatchObject({ kind: 'turn', seat: 0, qiangJin: true });
    const offers = legalActions(st0).filter((a) => a.type === 'hu');
    expect(offers.map((a) => ('tile' in a ? a.tile! >> 2 : -1)).sort()).toEqual([...types('9s1s')].sort());
    const won = act(st0, { seat: 0, type: 'hu', tile: idIn(st0, 0, '9s') });
    expect(phaseOf(won)).toEqual({ kind: 'over', result: { winner: 0, kind: 'qiangJin', tile: st0.goldIndicator } });
    const passed = discard(st0, 0, '1s');
    expect(legalActions(passed).some((a) => a.type === 'hu')).toBe(false);
  });
});

describe('bad input', () => {
  it('rejects without throwing or changing the state', () => {
    const st = build({ turn: 0, hands: ['123456789m1234567p5s', J258, J147, J369] });
    const copy = structuredClone(st);
    expect(applyAction(st, { seat: 1, type: 'discard', tile: idIn(st, 0, '5s') }).ok).toBe(false); // not their turn
    expect(applyAction(st, { seat: 0, type: 'discard', tile: 135 }).ok).toBe(false); // not in hand
    expect(applyAction(st, { seat: 0, type: 'peng' }).ok).toBe(false);
    expect(applyAction(st, null as unknown as Action).ok).toBe(false);
    expect(st).toEqual(copy);
  });
});
