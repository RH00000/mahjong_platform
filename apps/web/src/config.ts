/** Where the game server listens. Override with VITE_SERVER_URL. */
export const SERVER_URL: string = import.meta.env.VITE_SERVER_URL ?? 'ws://localhost:3000';

/** The same server over plain HTTP: finished games for the replay page (Phase 6). */
export const HTTP_URL: string = SERVER_URL.replace(/^ws/, 'http');
