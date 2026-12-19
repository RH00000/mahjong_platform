import { createRng, setup, startGame, viewFor, type PlayerView } from '@mahjong/engine';
import { describe, expect, it } from 'vitest';
import type { MatchView } from '@mahjong/server/src/protocol';
import { initialState, reduce, screenOf, type ClientState } from '../src/game/state';

const view = (): PlayerView => viewFor(startGame(setup(createRng(1), 0)), 0);
const run = (s: ClientState, ...msgs: Parameters<typeof reduce>[1][]) => msgs.reduce(reduce, s);
const open = () => run(initialState(null), { type: 'open' });
const M: MatchView = { id: null, hand: 0, stacks: [100, 100, 100, 100], history: [], score: null, next: null, ready: null, over: false };

describe('reduce', () => {
  it('joined keeps the room code and token, and moves to the lobby', () => {
    const s = run(open(), { type: 'sent', pending: 'create' }, { type: 'joined', code: 'ABCD', token: 't1' });
    expect(s).toMatchObject({ code: 'ABCD', token: 't1', pending: null });
    expect(screenOf(s)).toBe('lobby');
  });

  it('lobby replaces the seat list and my seat', () => {
    const seats = [{ name: 'Ann', connected: true, bot: false }, { name: 'Bo', connected: true, bot: false }];
    const s = run(open(), { type: 'joined', code: 'ABCD', token: 't1' }, { type: 'lobby', code: 'ABCD', seats, you: 1 });
    expect(s).toMatchObject({ seats, you: 1 });
  });

  it('state replaces view, seq, event, seats, time left and the match, and moves to the table', () => {
    const v = view();
    const seats = [0, 1, 2, 3].map((i) => ({ name: `p${i}`, connected: i < 2, bot: i >= 2 }));
    const s = run(open(), { type: 'joined', code: 'ABCD', token: 't1' }, { type: 'state', seq: 7, view: v, event: { type: 'noClaim' }, seats, timeLeftMs: 15_000, match: M });
    expect(s).toMatchObject({ seq: 7, view: v, event: { type: 'noClaim' }, seats, timeLeftMs: 15_000, match: M });
    expect(screenOf(s)).toBe('table');
  });

  it('an error during the hand keeps the table on screen', () => {
    const v = view();
    const s = run(open(), { type: 'joined', code: 'ABCD', token: 't1' }, { type: 'state', seq: 7, view: v, event: null, seats: [], timeLeftMs: null, match: M },
      { type: 'error', reason: 'stale: you acted on 6, the game is at 7' });
    expect(s).toMatchObject({ seq: 7, view: v, token: 't1', error: 'stale: you acted on 6, the game is at 7' });
    expect(screenOf(s)).toBe('table');
  });

  it('a failed resume forgets the token and goes home', () => {
    const s = run(initialState('dead'), { type: 'open' }, { type: 'sent', pending: 'resume' }, { type: 'error', reason: 'unknown token' });
    expect(s).toMatchObject({ token: null, code: null, error: 'unknown token', conn: 'open' });
    expect(screenOf(s)).toBe('home');
  });

  it('leave after a hand forgets the room and the seat and goes home', () => {
    const s = run(open(), { type: 'joined', code: 'ABCD', token: 't1' }, { type: 'state', seq: 9, view: view(), event: null, seats: [], timeLeftMs: null, match: M }, { type: 'leave' });
    expect(s).toMatchObject({ conn: 'open', code: null, token: null, view: null, seq: null, seats: [], you: null });
    expect(screenOf(s)).toBe('home');
  });

  it('replaced shows the other-tab screen and keeps the table; playHere goes back to it', () => {
    const s = run(open(), { type: 'joined', code: 'ABCD', token: 't1' }, { type: 'state', seq: 9, view: view(), event: null, seats: [], timeLeftMs: null, match: M }, { type: 'replaced' }, { type: 'closed' });
    expect(screenOf(s)).toBe('replaced');
    expect(s).toMatchObject({ token: 't1', seq: 9 });
    expect(screenOf(reduce(s, { type: 'playHere' }))).toBe('table');
  });

  it('a failed join keeps the old token', () => {
    const s = run(initialState('t1'), { type: 'open' }, { type: 'sent', pending: 'join' }, { type: 'error', reason: 'room is full' });
    expect(s).toMatchObject({ token: 't1', error: 'room is full', pending: null });
  });
});
