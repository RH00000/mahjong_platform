/**
 * Everything the client knows, rebuilt from server messages by one pure function.
 * Same shape as the engine's applyAction: (state, message) -> new state. No game logic here:
 * the server's view already says what's legal.
 */
import type { PlayerView } from '@mahjong/engine';
import type { GameEvent, LobbySeat, MatchView, ServerMsg } from '@mahjong/server/src/protocol';

export type Pending = 'create' | 'join' | 'resume' | null;

export interface ClientState {
  conn: 'connecting' | 'open' | 'closed';
  /** What we asked for and haven't heard back on. */
  pending: Pending;
  code: string | null;
  token: string | null;
  seats: LobbySeat[];
  /** My index in `seats`, from the server (names can repeat, and seats shift when someone leaves). */
  you: number | null;
  /** Times I've been seated, reconnects included. A new one resets the action bar and the countdowns: a move sent just before the drop may be lost, and a fresh clock can have the same number of ms as the old one. */
  joins: number;
  /** From the latest `state`; `act` must send it back. */
  seq: number | null;
  view: PlayerView | null;
  event: GameEvent | null;
  /** Phase 10: the match around the hand, from the latest state. */
  match: MatchView | null;
  /** From the latest state: how long I had left to decide when it arrived. Null when I have nothing to decide. */
  timeLeftMs: number | null;
  error: string | null;
  /** Another tab or device took my seat. Everything else is kept, so Play here resumes straight into it. */
  replaced: boolean;
}

/** Things that happen on our side of the socket. */
export type LocalMsg =
  | { type: 'connecting' }
  | { type: 'open' }
  | { type: 'closed' }
  | { type: 'sent'; pending: Exclude<Pending, null> }
  | { type: 'dismissError' }
  /** Take the seat back from the other tab. */
  | { type: 'playHere' }
  /** Leave after the match: forget the room and the seat, back to the home screen. */
  | { type: 'leave' };

export const initialState = (token: string | null): ClientState => ({
  conn: 'connecting', pending: null, code: null, token, seats: [], you: null, joins: 0, seq: null, view: null, event: null, match: null, timeLeftMs: null, error: null, replaced: false,
});

export const reduce = (s: ClientState, m: ServerMsg | LocalMsg): ClientState => {
  switch (m.type) {
    case 'connecting':
    case 'open':
      return { ...s, conn: m.type };
    case 'closed':
      return { ...s, conn: 'closed', pending: null };
    case 'sent':
      return { ...s, pending: m.pending, error: null };
    case 'dismissError':
      return { ...s, error: null };
    case 'replaced':
      return { ...s, replaced: true };
    case 'playHere':
      return { ...s, replaced: false };
    case 'leave':
      return { ...initialState(null), conn: s.conn };
    case 'joined':
      return { ...s, pending: null, code: m.code, token: m.token, joins: s.joins + 1, error: null };
    case 'lobby':
      return { ...s, code: m.code, seats: m.seats, you: m.you };
    case 'state':
      return { ...s, seq: m.seq, view: m.view, event: m.event, match: m.match, seats: m.seats, timeLeftMs: m.timeLeftMs, error: null };
    case 'error':
      // The seat is gone: forget it and go back to the home screen. Refused for another reason (too many connections): the next reconnect may get it back.
      if (s.pending === 'resume' && m.reason === 'unknown token') return { ...initialState(null), conn: s.conn, error: m.reason };
      // Anything else (a stale act, a full room) keeps what's on screen.
      return { ...s, pending: null, error: m.reason };
  }
};

/** What the server says to a press that crossed a new state on its way: the table already shows what happened, so there's nothing to add. */
const CROSSED = /^stale|^the match has already started$|^nothing to be ready for$/;
/** The server's last error in the player's words. */
export const errorText = ({ error, view }: ClientState): string | null =>
  error === 'unknown token' ? 'That room has closed' : view && error && CROSSED.test(error) ? null : error;

export type Screen = 'home' | 'lobby' | 'table' | 'replaced';
export const screenOf = (s: ClientState): Screen => (s.replaced ? 'replaced' : s.view ? 'table' : s.code ? 'lobby' : 'home');
