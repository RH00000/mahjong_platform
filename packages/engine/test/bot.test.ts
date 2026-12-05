/**
 * Phase 3 bot tests: hand-built positions for each policy rule, then whole games with 4 bots.
 * Gold is 中 (7z) unless a test says otherwise. Seat s+1 plays after seat s.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAction, chooseAction, createRng, isGold, setup, startGame, tileType, viewFor,
  type Action, type GameState, type Seat,
} from '../src/index.js';
import { build, idIn, J147, J258, J369, types } from './game-helpers.js';

const act = (st: GameState, a: Action): GameState => {
  const r = applyAction(st, a);
  if (!r.ok) throw new Error(r.reason);
  return r.state;
};
const botAt = (st: GameState, seat: Seat): Action => chooseAction(viewFor(st, seat));
const discardType = (a: Action): number => {
  if (a.type !== 'discard') throw new Error(`expected a discard, got ${a.type}`);
  return tileType(a.tile);
};

describe('bot: wins', () => {
  it('declares a self-drawn win', () => {
    const st = build({ turn: 0, hands: ['123456789m123456p55s', J147, J258, J369] });
    expect(botAt(st, 0).type).toBe('hu');
  });

  it('declares 天胡 in the opening window', () => {
    const st = build({ hands: ['123456789m123456p55s', J147, J258, J369] });
    expect(st.phase.kind).toBe('opening');
    expect(botAt(st, 0)).toEqual({ seat: 0, type: 'hu' });
  });
});

describe('bot: discards', () => {
  it('drops the isolated honor and keeps the ready hand', () => {
    const st = build({ turn: 0, hands: ['123456789m12345p55s5z', J147, J258, J369] });
    expect(discardType(botAt(st, 0))).toBe(types('5z')[0]);
  });

  // Two single-tile waits on 5z or 6z: same shanten, so 进张 decides. Copies in discards are dead.
  const tanki = () =>
    build({
      turn: 0,
      hands: ['123234789m789p789s56z', '1111222233334444z', '2222333344446666s', '2222333344446666p'],
    });
  const withDiscards = (st: GameState, tile: string) => {
    const v = viewFor(st, 0);
    const t = types(tile)[0]!;
    // The two copies nobody holds: ids of that type outside every hand.
    const held = new Set(st.players.flatMap((p) => p.hand));
    v.players[2]!.discards.push(...[0, 1, 2, 3].map((k) => t * 4 + k).filter((id) => !held.has(id)).slice(0, 2));
    return v;
  };

  it('keeps the wait with more unseen copies (6z mostly dead -> drop 6z)', () => {
    expect(discardType(chooseAction(withDiscards(tanki(), '6z')))).toBe(types('6z')[0]);
  });

  it('keeps the wait with more unseen copies (5z mostly dead -> drop 5z)', () => {
    expect(discardType(chooseAction(withDiscards(tanki(), '5z')))).toBe(types('5z')[0]);
  });
});

describe('bot: calls', () => {
  it('pengs when it lowers shanten', () => {
    let st = build({
      turn: 0,
      hands: ['1111222233334444z9s', '123456789m1559p599s', '2222333344446666s', '2222333344446666p'],
    });
    st = act(st, { seat: 0, type: 'discard', tile: idIn(st, 0, '9s') });
    expect(botAt(st, 1).type).toBe('peng');
  });

  it("passes on a peng that doesn't lower shanten (already ready)", () => {
    let st = build({
      turn: 0,
      hands: ['1111222233334444z5s', '123456789m789p5578s', '2222333344446666s', '2222333344446666p'],
    });
    st = act(st, { seat: 0, type: 'discard', tile: idIn(st, 0, '5s') });
    expect(viewFor(st, 1).legal.some((a) => a.type === 'peng')).toBe(true);
    expect(botAt(st, 1).type).toBe('pass');
  });

  // Both gangs leave the hand ready, same as the best plain discard, so "not worse" means gang.
  it("暗杠 when it doesn't make the hand worse", () => {
    const st = build({
      turn: 0,
      hands: ['123456789m1234p1111z', '2222333344445555s', '6666777788889999s', '5555666677778888p'],
    });
    expect(botAt(st, 0)).toMatchObject({ type: 'anGang', tile: idIn(st, 0, '1z') });
  });

  it("加杠 when it doesn't make the hand worse", () => {
    const st = build({
      turn: 0,
      pengs: { 0: ['222s'] },
      hands: ['123456789m123p2s9p', '3333444455556666s', '7777888899991111s', '5555666677778888p'],
    });
    expect(botAt(st, 0)).toMatchObject({ type: 'jiaGang', tile: idIn(st, 0, '2s') });
  });
});

describe('bot: whole games', () => {
  it('200 seeded games, 4 bots: every move is legal, golds go only when forced, every game ends', () => {
    const outcomes = new Map<string, number>();
    for (let seed = 0; seed < 200; seed++) {
      let st = startGame(setup(createRng(seed), (seed % 4) as Seat));
      for (let step = 0; st.phase.kind !== 'over'; step++) {
        if (step >= 2000) throw new Error(`seed ${seed}: game never ended`);
        const v = viewFor(st, chooseActor(st));
        const a = chooseAction(v);
        if (!v.legal.some((l) => JSON.stringify(l) === JSON.stringify(a))) {
          throw new Error(`seed ${seed}: illegal ${JSON.stringify(a)}`);
        }
        if (a.type === 'discard' && isGold(v, a.tile)) {
          const others = v.legal.filter((l) => l.type === 'discard' && !isGold(v, l.tile));
          if (others.length) throw new Error(`seed ${seed}: discarded a gold with other options`);
        }
        st = act(st, a);
      }
      const r = st.phase.result;
      const k = r.winner === null ? 'draw' : r.kind;
      outcomes.set(k, (outcomes.get(k) ?? 0) + 1);
    }
    expect(outcomes.get('draw') ?? 0).toBeLessThan(200); // somebody wins sometimes
  });
});

/** The first seat with a decision (the engine resolves claim priority whatever the answer order). */
const chooseActor = (st: GameState): Seat => {
  const ph = st.phase;
  if (ph.kind === 'turn') return ph.seat;
  if (ph.kind === 'claim' || ph.kind === 'opening') return ph.waiting[0]!;
  throw new Error('no one to act');
};
