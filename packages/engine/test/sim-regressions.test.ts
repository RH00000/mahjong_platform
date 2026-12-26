/**
 * Bugs the rules simulator found (SIM_REPORT.md), each cut down to its shortest case.
 * Gold is 中 (7z). The numbers in the names are the rules in RULES.md.
 */
import { describe, expect, it } from 'vitest';
import { applyAction, legalActions, type Action, type GameState, type Seat } from '../src/index.js';
import { build, drawn, idIn, J147, J369 } from './game-helpers.js';

const act = (st: GameState, a: Action): GameState => {
  const r = applyAction(st, a);
  if (!r.ok) throw new Error(r.reason);
  return r.state;
};
const discard = (st: GameState, seat: Seat, tile: string) => act(st, { seat, type: 'discard', tile: idIn(st, seat, tile) });
const anGang = (st: GameState) => act(st, legalActions(st).find((a) => a.type === 'anGang')!);

describe('simulator regressions', () => {
  // Seat 2 can win on 5s but 碰s it, then gangs 2m. 34m now waits on 2m/5m, and seat 3 throws 5m.
  for (const [gang, hand, pengs] of [
    ['anGang', '55s222234m123p456p99p', {}],
    ['jiaGang', '55s234m123p456p99p', { 2: ['222m'] }],
  ] as const) {
    it(`S3: ${gang} in the turn that kept a skipped win does not clear it`, () => {
      let st = build({
        turn: 0,
        tail: '9s',
        pengs: pengs as Partial<Record<Seat, string[]>>,
        hands: ['5777888s18899m78p123z', J147, hand, '579m369p369s1233456z'],
      });
      st = discard(st, 0, '5s');
      expect(legalActions(st).filter((a) => a.seat === 2).map((a) => a.type)).toEqual(['hu', 'peng', 'pass']);
      st = act(st, { seat: 2, type: 'peng' });
      st = act(st, legalActions(st).find((a) => a.type === gang)!);
      st = discard(st, 2, '9s');
      expect(st.phase).toMatchObject({ kind: 'turn', seat: 3 });
      st = discard(st, 3, '5m');
      expect(legalActions(st).some((a) => a.seat === 2 && a.type === 'hu')).toBe(false);
    });
  }

  // 222m 234m 123p 456p 789p + a gold is 游金. Ganging the 2222m leaves 34m: no longer 5 sets + a gold.
  const youJin = (sets = '222234m', draw = '9s') => {
    let st = build({
      turn: 0,
      head: `5s6s4z${draw}`,
      tail: '9s',
      hands: [`${sets}123p456p789p1s7z`, '589m258p258s1223456z', J147, J369],
    });
    st = discard(st, 0, '1s');
    expect(st.players[0]!.youJin).toBe(true);
    for (const seat of [1, 2, 3] as Seat[]) st = act(st, { seat, type: 'discard', tile: drawn(st, seat) });
    expect(st.phase).toMatchObject({ kind: 'turn', seat: 0, drew: true });
    return st;
  };

  it('Y5: a gang that breaks the 游金 shape ends 游金, so the win is a 自摸', () => {
    const st = act(anGang(youJin()), { seat: 0, type: 'hu' });
    expect(st.phase).toEqual({ kind: 'over', result: { winner: 0, kind: 'ziMo' } });
  });

  it('Y4: without the gang the same draw wins as 游金', () => {
    expect(act(youJin(), { seat: 0, type: 'hu' }).phase).toEqual({ kind: 'over', result: { winner: 0, kind: 'youJin' } });
  });

  it('Y5: a gang that keeps the shape keeps 游金', () => {
    const st = act(anGang(youJin('222456m', '2m')), { seat: 0, type: 'hu' });
    expect(st.phase).toEqual({ kind: 'over', result: { winner: 0, kind: 'youJin' } });
  });

  it('P5: when the last tile of the wall is a flower drawn as a replacement, the hand is a draw game', () => {
    const st = { ...build({ turn: 0, hands: ['1111s123m456m789m123p7s', '589m258p258s1223456z', '147m147p258s1123456z', J369] }), wall: [[136]] };
    const end = anGang(st);
    expect(end.phase).toEqual({ kind: 'over', result: { winner: null } });
    expect(end.players[0]!.flowers).toEqual([136]);
  });
});
