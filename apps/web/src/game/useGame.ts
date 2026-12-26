import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ClientAction, ClientMsg, ServerMsg } from '@mahjong/server/src/protocol';
import { SERVER_URL } from '../config';
import { rememberGame } from '../recent';
import { session } from '../storage';
import { initialState, reduce } from './state';

const TOKEN_KEY = 'mahjong.token'; // sessionStorage: per tab, so two tabs are two players

const RETRY_BASE_MS = 500;
const RETRY_CAP_MS = 10_000;
/** A connection that lasted this long was a real one: the next drop starts from the short waits again. */
const STABLE_MS = 5000;
/**
 * Phase 7: wait before reconnect attempt `attempt` (0 = the first retry). "Full jitter": anywhere from 0 to a
 * ceiling that doubles each failure, up to 10 s. After a server restart every client drops at once; the random
 * spread stops them all coming back in the same instant and overflowing the server's queue of new connections.
 */
export const retryDelay = (attempt: number, random: () => number = Math.random): number =>
  random() * Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** attempt);

/** Owns the one WebSocket. Reconnects and resumes the seat if it drops. */
export const useGame = (url: string = SERVER_URL) => {
  const [state, dispatch] = useReducer(reduce, session.get(TOKEN_KEY), initialState);
  const ws = useRef<WebSocket | null>(null);
  const token = useRef(state.token);
  token.current = state.token;
  /** Set by leave(): reconnect at once instead of after the usual retry delay. */
  const leaving = useRef(false);

  useEffect(() => {
    if (state.token) session.set(TOKEN_KEY, state.token);
    else session.remove(TOKEN_KEY);
  }, [state.token]);

  const { match, seats } = state;
  useEffect(() => {
    if (match?.over && match.id) rememberGame(match.id, seats);
  }, [match, seats]);

  const reconnect = useRef<() => void>(() => {});
  useEffect(() => {
    let stopped = false;
    let replaced = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0; // failed tries since the last connection that lasted
    const connect = () => {
      dispatch({ type: 'connecting' });
      const sock = new WebSocket(url);
      ws.current = sock;
      let openedAt = Infinity;
      sock.onopen = () => {
        openedAt = performance.now();
        dispatch({ type: 'open' });
        if (token.current) {
          sock.send(JSON.stringify({ type: 'resume', token: token.current } satisfies ClientMsg));
          dispatch({ type: 'sent', pending: 'resume' });
        }
      };
      sock.onmessage = (e) => {
        const m = JSON.parse(e.data as string) as ServerMsg;
        if (m.type === 'replaced') replaced = true;
        dispatch(m);
      };
      sock.onclose = () => {
        if (ws.current !== sock) return; // an old socket, done closing only after its replacement opened
        dispatch({ type: 'closed' });
        if (performance.now() - openedAt > STABLE_MS) attempt = 0;
        if (stopped || replaced) return; // replaced: reconnecting would take the seat back from the other tab
        retry = setTimeout(connect, leaving.current ? 0 : retryDelay(attempt++));
        leaving.current = false;
      };
    };
    reconnect.current = () => {
      replaced = false;
      connect();
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      ws.current?.close();
    };
  }, [url]);

  const send = useCallback((m: ClientMsg) => {
    if (ws.current?.readyState !== WebSocket.OPEN) return;
    ws.current.send(JSON.stringify(m));
    if (m.type === 'create' || m.type === 'join' || m.type === 'resume') dispatch({ type: 'sent', pending: m.type });
  }, []);

  const seq = state.seq;
  return {
    state,
    create: useCallback((name: string) => send({ type: 'create', name }), [send]),
    join: useCallback((code: string, name: string) => send({ type: 'join', code, name }), [send]),
    fillBots: useCallback(() => send({ type: 'fillBots' }), [send]),
    /** Next hand, or (after the match) rematch. */
    ready: useCallback(() => send({ type: 'ready' }), [send]),
    act: useCallback((action: ClientAction) => { if (seq !== null) send({ type: 'act', seq, action }); }, [send, seq]),
    dismissError: useCallback(() => dispatch({ type: 'dismissError' }), []),
    /** After being replaced: reconnect, and the resume takes the seat back. */
    playHere: useCallback(() => {
      dispatch({ type: 'playHere' });
      reconnect.current();
    }, []),
    /** Leave the room for good (the seat becomes a bot's). The server allows one room per connection, so a new one needs a fresh connection. */
    leave: useCallback(() => {
      dispatch({ type: 'leave' });
      token.current = null; // so the reconnect doesn't resume the old seat
      leaving.current = true;
      ws.current?.close();
    }, []),
  };
};
