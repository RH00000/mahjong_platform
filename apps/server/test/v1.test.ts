/**
 * Phase 10: old v1 games (rules_version 1) must still replay with today's code. The fixtures are
 * real v1 logs (seed, actions, result) from Postgres, played by the v1 server before scoring existed:
 * 16 from the Phase 7 load test (every win among its 806 games, plus 8 draws) and 1 played in the browser.
 * If an engine change breaks one, this fails: then either keep the old rule behind the version, or freeze a v1 copy.
 * Every field v1 stored must match; fields added later may appear (Phase 9's `opening` on a 三金倒 at the deal).
 */
import { readFileSync } from 'node:fs';
import type { Action, Result } from '@mahjong/engine';
import { describe, expect, it } from 'vitest';
import { replay } from '../src/replay.js';

const GAMES = JSON.parse(readFileSync(new URL('./fixtures/v1-games.json', import.meta.url), 'utf8')) as { seed: string; actions: Action[]; result: Result }[];

describe('v1 games still replay', () => {
  it.each(GAMES.map((g, i) => ({ i, ...g })))('game $i ($result.kind)', ({ seed, actions, result }) => {
    const { state } = replay(seed, actions);
    expect(state.phase.kind, `seed ${seed}`).toBe('over');
    expect(state.phase.kind === 'over' && state.phase.result, `seed ${seed}`).toMatchObject(result);
  });
});
