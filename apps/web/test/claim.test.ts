import { createRng, setup, startGame, viewFor, type Action, type PlayerView } from '@mahjong/engine';
import { describe, expect, it } from 'vitest';
import { claimGroups } from '../src/table/claim';

const base = viewFor(startGame(setup(createRng(1), 0)), 0);
const view = (phase: PlayerView['phase'], legal: Action[]): PlayerView => ({ ...base, seat: 0, phase, legal });

describe('claimGroups', () => {
  it('a claim window: Win first, then Kong, Pong, Chow with each run, Pass last', () => {
    // A 3 Dots (id 44) was discarded; I hold 1-2, 2-4 and 4-5 Dots.
    const legal: Action[] = [
      { seat: 0, type: 'pass' },
      { seat: 0, type: 'chi', tiles: [36, 40] },
      { seat: 0, type: 'peng' },
      { seat: 0, type: 'chi', tiles: [41, 48] },
      { seat: 0, type: 'mingGang' },
      { seat: 0, type: 'chi', tiles: [49, 52] },
      { seat: 0, type: 'hu' },
    ];
    const g = claimGroups(view({ kind: 'claim', tile: 44, from: 3, robKong: false }, legal));
    expect(g.map((x) => [x.kind, x.options.length])).toEqual([['hu', 1], ['gang', 1], ['peng', 1], ['chi', 3], ['pass', 1]]);
    expect(g[3]!.options.map((o) => o.tiles)).toEqual([[36, 40, 44], [41, 44, 48], [44, 49, 52]]);
  });

  it('my turn: both kinds of Kong share one button, discards are left to the hand', () => {
    const legal: Action[] = [
      { seat: 0, type: 'discard', tile: 8 },
      { seat: 0, type: 'anGang', tile: 100 },
      { seat: 0, type: 'jiaGang', tile: 20 },
      { seat: 0, type: 'discard', tile: 20 },
    ];
    const g = claimGroups(view({ kind: 'turn', seat: 0, drew: true }, legal));
    expect(g).toEqual([{ kind: 'gang', options: [{ action: legal[1], tiles: [100, 100, 100, 100] }, { action: legal[2], tiles: [20] }] }]);
  });
});
