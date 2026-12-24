/**
 * Phase 7: one k6 virtual user = one table of 4 players, each on its own socket.
 * Every player answers each decision with a random move from `view.legal`, after a random think time.
 * Phase 13: after each hand every player presses ready, until the match ends; then the 4 sockets close and the VU starts a new table.
 * (Leaving after one hand made the server's bots finish every abandoned match at full speed, work no real table causes.)
 *
 * Normally run by `pnpm loadtest` (apps/server/scripts/loadtest.ts), one step at a time. By hand:
 *   k6 run -e TABLES=10 -e DURATION=30s loadtest/table.js
 */
import { WebSocket } from 'k6/websockets';
import { setTimeout, clearTimeout } from 'k6/timers';
import { Counter, Trend } from 'k6/metrics';

const URL = __ENV.WS_URL || 'ws://localhost:3200';
const TABLES = Number(__ENV.TABLES || 1);
const THINK_MIN = Number(__ENV.THINK_MIN_MS || 500);
const THINK_MAX = Number(__ENV.THINK_MAX_MS || 1500);

/** Send → the next state with a higher seq, for turn moves only (a window answer waits for the others). */
const moveRtt = new Trend('move_rtt', true);
/** Errors other than `stale` (a window answer that arrived after the window closed, which real players hit too). */
const errors = new Counter('errors');
const stale = new Counter('stale');
/** A socket that closed mid-hand, or a player who gave up after MAX_TRIES refused connections. */
const dropped = new Counter('dropped');
/** A refused connection tried again (the server's queue of new connections was full). */
const retries = new Counter('retries');
const MAX_TRIES = 6;
const hands = new Counter('hands');

export const options = {
  scenarios: { tables: { executor: 'constant-vus', vus: TABLES, duration: __ENV.DURATION || '2m', gracefulStop: '0s' } },
  thresholds: { errors: ['count==0'], dropped: ['count==0'] },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max', 'count'],
};

const think = () => THINK_MIN + Math.random() * (THINK_MAX - THINK_MIN);
/** Same backoff as the web client's `retryDelay` (apps/web/src/game/useGame.ts): full jitter, 500 ms doubling, 10 s cap. */
const retryDelay = (attempt) => Math.random() * Math.min(10_000, 500 * 2 ** attempt);

export default function () {
  let code = null;

  const player = (i, attempt = 0) => {
    const ws = new WebSocket(URL);
    let timer = null;
    let sent = null; // { seq, at } of a turn move waiting for its result
    let over = false;
    let readied = -1; // the last hand this player pressed ready after
    let opened = false;

    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify(i === 0 ? { type: 'create', name: 'load0' } : { type: 'join', code, name: `load${i}` }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'joined') {
        if (i === 0) for (const j of [1, 2, 3]) player(j); // the others join once the code exists
        code = m.code;
      } else if (m.type === 'error') {
        if (m.reason.startsWith('stale')) stale.add(1);
        else {
          errors.add(1);
          console.error(`seat ${i}: ${m.reason}`);
        }
      } else if (m.type === 'state') {
        if (sent && m.seq > sent.seq) {
          moveRtt.add(Date.now() - sent.at);
          sent = null;
        }
        const handOver = m.view.phase.kind === 'over';
        if (handOver && readied === m.match.hand) return; // someone else pressed ready: my own is already on its way
        if (timer !== null) clearTimeout(timer); // a newer state replaces the decision we were thinking about
        timer = null;
        if (handOver) {
          readied = m.match.hand;
          if (i === 0) hands.add(1);
          if (m.match.over) {
            over = true;
            ws.close();
          } else timer = setTimeout(() => ws.send(JSON.stringify({ type: 'ready' })), think());
          return;
        }
        const legal = m.view.legal;
        if (!legal.length) return;
        timer = setTimeout(() => {
          timer = null;
          const { seat: _, ...action } = legal[Math.floor(Math.random() * legal.length)];
          if (m.view.phase.kind === 'turn') sent = { seq: m.seq, at: Date.now() };
          ws.send(JSON.stringify({ type: 'act', seq: m.seq, action }));
        }, think());
      }
    };
    ws.onclose = () => {
      if (timer !== null) clearTimeout(timer);
      if (over) return;
      // Refused before it opened: try again later. A socket lost mid-hand isn't retried (that needs a resume, and the server's bot takes the seat).
      if (!opened && attempt + 1 < MAX_TRIES) {
        retries.add(1);
        setTimeout(() => player(i, attempt + 1), retryDelay(attempt));
      } else dropped.add(1);
    };
    ws.onerror = (e) => {
      if (opened || attempt + 1 >= MAX_TRIES) console.error(`seat ${i}: ${e.error}`);
    };
  };

  player(0);
}
