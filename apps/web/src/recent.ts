import type { LobbySeat } from '@mahjong/server/src/protocol';
import type { GameSummary } from '@mahjong/server/src/store';
import { local } from './storage';

const KEY = 'mahjong.recent';
const KEEP = 5;

export type RecentGame = Pick<GameSummary, 'id' | 'players' | 'finishedAt'>;

/** The matches finished in this browser, newest first. Kept here only: the server has no public list, so strangers' names never show up on Home. */
export const recentGames = (): RecentGame[] => {
  try {
    const x: unknown = JSON.parse(local.get(KEY) ?? '[]');
    return Array.isArray(x) ? (x as (RecentGame | null)[]).filter((g): g is RecentGame => Array.isArray(g?.players)) : [];
  } catch {
    return []; // damaged: start a new list
  }
};

/** Safe to repeat: a reload on the standings screen gets the same finished match again. */
export const rememberGame = (id: string, seats: LobbySeat[]) => {
  const games = recentGames();
  if (games.some((g) => g.id === id)) return;
  const game: RecentGame = { id, players: seats.map(({ name, bot }) => ({ name, bot })), finishedAt: new Date().toISOString() };
  local.set(KEY, JSON.stringify([game, ...games].slice(0, KEEP)));
};
