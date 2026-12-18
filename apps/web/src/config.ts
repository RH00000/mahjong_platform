/** Where the game server listens. Override with VITE_SERVER_URL. */
export const SERVER_URL: string = import.meta.env.VITE_SERVER_URL ?? 'ws://localhost:3000';
