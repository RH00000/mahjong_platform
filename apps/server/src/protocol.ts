/**
 * Phase 4: every message on the wire, both directions. Each is one JSON object with a `type`.
 * Client messages are untrusted: `parseClientMsg` rebuilds them field by field (an allowlist),
 * so nothing a client adds (like a `seat`) ever reaches the room.
 */
import type { Action, HandScore, PlayerView, Seat, WinKind } from '@mahjong/engine';

/** An action as the client sends it: the server fills in the seat from the connection. */
type NoSeat<A> = A extends Action ? Omit<A, 'seat'> : never; // distributes over the union
export type ClientAction = NoSeat<Action>;

export type ClientMsg =
  | { type: 'create'; name: string }
  | { type: 'join'; code: string; name: string }
  | { type: 'resume'; token: string }
  /** In the lobby: fill the empty seats with bots and start. */
  | { type: 'fillBots' }
  /** `seq` is the one from the view the player acted on. */
  | { type: 'act'; seq: number; action: ClientAction }
  /** Phase 10: after a hand, ready for the next one; after the match, ready for a rematch. */
  | { type: 'ready' };

/**
 * What just happened, sent with each new view. Answers inside a claim window are never
 * sent one by one (a visible pass would show that seat had an option); when the window
 * closes, the event is the winning claim, or `noClaim`.
 */
export type GameEvent =
  | Action
  /** Someone else's 暗杠: which tile stays hidden. */
  | { seat: Seat; type: 'anGang'; tile: null }
  | { type: 'noClaim' };

/** One seat as everyone sees it, in the lobby and with each game state. */
export interface LobbySeat {
  name: string;
  /** False for bots, and for a human who dropped (a bot plays for them until they resume). */
  connected: boolean;
  bot: boolean;
}

/** Phase 10: the match around the hand, the same for every seat. */
export interface MatchView {
  /** The match's id once it's stored (for the replay link), null when it isn't stored. */
  id: string | null;
  /** The current hand's number, from 0. */
  hand: number;
  /** By seat, after every finished hand. */
  stacks: number[];
  /** One entry per finished hand. */
  history: { winner: Seat | null; kind: WinKind | null; delta: number[] }[];
  /** The current hand's score once it's over (null for a draw, or while it's being played). */
  score: HandScore | null;
  /** Who banks the next hand, and their base. Null while a hand is being played, and after the last one. */
  next: { banker: Seat; base: number } | null;
  /** Between hands or after the match: the seats that pressed ready, and the humans still connected. Null while a hand is being played. */
  ready: { seats: Seat[]; humans: Seat[] } | null;
  over: boolean;
}

export type ServerMsg =
  /** Keep `token`: send it in `resume` to get your seat back. */
  | { type: 'joined'; code: string; token: string }
  /** `you` is your own index in `seats`. It can change when an earlier seat leaves the lobby. */
  | { type: 'lobby'; code: string; seats: LobbySeat[]; you: number }
  /**
   * `event` is null for the first view of a hand and for a resume. `seats` is by game seat.
   * `timeLeftMs`: how long you have left to decide, counted from when this message is sent
   * (a duration, not a clock time, so clock differences between machines don't matter). Null when you have nothing to decide.
   * Between hands it's the time until the next hand deals anyway (null once you're ready). After the match there's no clock.
   */
  | { type: 'state'; seq: number; view: PlayerView; event: GameEvent | null; seats: LobbySeat[]; timeLeftMs: number | null; match: MatchView }
  /** Another connection resumed your seat (a duplicated tab, another device). Sent just before this one is closed: don't reconnect on your own. */
  | { type: 'replaced' }
  | { type: 'error'; reason: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isTile = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 144;
const NAME_MAX = 20;

const parseName = (x: unknown): string | null => {
  if (typeof x !== 'string') return null;
  const n = x.replace(/\0|[\ud800-\udfff]/gu, '').trim(); // NUL and half an emoji: Postgres refuses them, and with them the whole finished match
  return n.length >= 1 && n.length <= NAME_MAX ? n : null;
};

const parseAction = (a: unknown): ClientAction | null => {
  if (!isObj(a)) return null;
  switch (a.type) {
    case 'discard':
    case 'anGang':
    case 'jiaGang':
      return isTile(a.tile) ? { type: a.type, tile: a.tile } : null;
    case 'chi':
      if (!Array.isArray(a.tiles) || a.tiles.length !== 2) return null;
      const [t0, t1] = a.tiles as unknown[];
      return isTile(t0) && isTile(t1) ? { type: 'chi', tiles: [t0, t1] } : null;
    case 'peng':
    case 'mingGang':
    case 'pass':
      return { type: a.type };
    case 'hu':
      if (a.tile === undefined) return { type: 'hu' };
      return isTile(a.tile) ? { type: 'hu', tile: a.tile } : null;
    default:
      return null;
  }
};

/** A clean message, or the reason it was rejected. */
export const parseClientMsg = (raw: string): ClientMsg | string => {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return 'not JSON';
  }
  if (!isObj(m)) return 'not an object';
  switch (m.type) {
    case 'create': {
      const name = parseName(m.name);
      return name ? { type: 'create', name } : `name must be 1-${NAME_MAX} characters`;
    }
    case 'join': {
      const name = parseName(m.name);
      if (!name) return `name must be 1-${NAME_MAX} characters`;
      return typeof m.code === 'string' ? { type: 'join', code: m.code.trim().toUpperCase(), name } : 'missing code';
    }
    case 'resume':
      return typeof m.token === 'string' ? { type: 'resume', token: m.token } : 'missing token';
    case 'fillBots':
    case 'ready':
      return { type: m.type };
    case 'act': {
      if (!Number.isInteger(m.seq)) return 'missing seq';
      const action = parseAction(m.action);
      return action ? { type: 'act', seq: m.seq as number, action } : 'bad action';
    }
    default:
      return 'unknown message type';
  }
};
