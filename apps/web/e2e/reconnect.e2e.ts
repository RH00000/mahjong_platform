import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
// Relative paths: see game.e2e.ts.
import { applyAction, chooseAction, dealHand, finishHand, legalActions, startMatch, viewFor, type GameState } from '../../../packages/engine/src/index';
import { matchView } from '../../server/src/replay';
import { SERVER_PORT } from '../playwright.config';
import { phone } from './play';

/**
 * After a server restart the same decision comes back (same seq) with a fresh, full clock, so the numbers can be identical
 * to the ones before. The server here is a stand-in: it must send exactly the same state twice, which real play can't promise.
 */
const FULL_MS = 20_000;

/** Plays bot hands until seat 0 is in the wanted spot. */
const find = (want: (s: GameState) => boolean) => {
  for (let i = 0; i < 200; i++) {
    const match = startMatch(`reconnect-${i}`);
    let st = dealHand(match);
    for (;;) {
      if (want(st)) return { st, match };
      if (st.phase.kind === 'over') break;
      const r = applyAction(st, chooseAction(viewFor(st, legalActions(st)[0]!.seat)));
      if (!r.ok) throw new Error(`reconnect-${i}: ${r.reason}`);
      st = r.state;
    }
  }
  throw new Error('no seed found in 200');
};

/** The web app, seated at `st`. `drop` cuts the connection and waits until the app has resumed. `acts` counts the moves it sent. */
const sit = async (page: Page, { st, match }: ReturnType<typeof find>) => {
  const over = st.phase.kind === 'over';
  const out = over ? finishHand(match, st) : null;
  const state = JSON.stringify({
    type: 'state', seq: 7, event: null, timeLeftMs: FULL_MS, view: viewFor(st, 0),
    seats: ['Me', 'Bot', 'Bot', 'Bot'].map((name, i) => ({ name, connected: i === 0, bot: i > 0 })),
    match: matchView({ id: null, outcomes: out ? [out] : [], match: out?.match ?? match, done: over, ready: over ? { seats: [], humans: [0] } : null }),
  });
  const s = { resumes: 0, acts: 0, drop: async () => {} };
  let socket: WebSocketRoute;
  await page.routeWebSocket(new RegExp(`localhost:${SERVER_PORT}`), (ws) => {
    socket = ws;
    ws.onMessage((raw) => {
      const { type } = JSON.parse(String(raw)) as { type: string };
      if (type === 'act') s.acts++; // never answered: the move is lost with the server
      if (type !== 'resume') return;
      ws.send(JSON.stringify({ type: 'joined', code: 'ABCDE', token: 't' }));
      ws.send(state);
      s.resumes++;
    });
  });
  s.drop = async () => {
    const before = s.resumes;
    await socket.close();
    await expect.poll(() => s.resumes, 'the app resumed by itself').toBeGreaterThan(before);
  };
  await page.addInitScript(() => sessionStorage.setItem('mahjong.token', 't'));
  await page.goto('/');
  return s;
};

const myTurn = (s: GameState) => s.phase.kind === 'turn' && s.phase.seat === 0;
const myCall = (s: GameState) => s.phase.kind === 'claim' && legalActions(s).some((a) => a.seat === 0 && a.type === 'peng');
const handOver = (s: GameState) => s.phase.kind === 'over';

for (const [where, want, use, region] of [
  ['on my turn', myTurn, {}, (p: Page) => p.getByRole('main')],
  ['on my turn, phone held upright', myTurn, phone(390, 664), (p: Page) => p.getByRole('region', { name: 'Turn your phone sideways' })],
  ['between hands', handOver, {}, (p: Page) => p.getByRole('dialog', { name: 'End of hand' })],
] as const) test.describe(where, () => {
  test.use(use);
  test('after a reconnect the countdown shows the fresh clock', async ({ page }) => {
    const s = await sit(page, find(want));
    const clock = region(page).getByLabel(/seconds left/);
    const secs = async () => parseInt((await clock.getAttribute('aria-label'))!);
    await expect.poll(secs, 'the clock runs').toBeLessThanOrEqual(17);
    await s.drop();
    await expect.poll(secs, { message: 'a full clock again', timeout: 1500 }).toBeGreaterThanOrEqual(19);
  });
});

test('a call lost in a restart can be pressed again after the reconnect', async ({ page }) => {
  const s = await sit(page, find(myCall));
  const pong = page.getByRole('button', { name: /Pong/ });
  await pong.click();
  await expect(pong).toBeDisabled();
  await expect.poll(() => s.acts).toBe(1);
  await s.drop();
  await expect(pong).toBeEnabled({ timeout: 1500 });
  await pong.click();
  await expect.poll(() => s.acts, 'the second press was sent').toBe(2);
});
