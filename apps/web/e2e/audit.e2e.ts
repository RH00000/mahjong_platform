import type { ClientMsg, ServerMsg } from '@mahjong/server/src/protocol';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
// Relative paths: see game.e2e.ts.
import { applyAction, chooseAction, dealHand, finishHand, legalActions, startMatch, viewFor, type Action, type GameState, type HandOutcome, type Match } from '../../../packages/engine/src/index';
import { matchView } from '../../server/src/replay';
import { startServer } from '../../server/src/server';
import { phone } from './play';

/** Audit: the client against rare states and message orders. The server is a stand-in unless a test says otherwise. */

/** The game server's address, whichever config runs this file. Vite's own socket has a query, so it doesn't match. */
const GAME_WS = /^ws:\/\/localhost:\d+\/$/;

// ---- Positions, from real engine play ----------------------------------------------

/** One position of a match. */
interface Pos { st: GameState; match: Match; outcomes: HandOutcome[] }

/** A whole match by bots, one position per state. */
const play = function* (seed: string): Generator<Pos> {
  let match = startMatch(seed);
  const outcomes: HandOutcome[] = [];
  while (!match.over) {
    let st = dealHand(match);
    for (;;) {
      if (st.phase.kind === 'over') {
        const out = finishHand(match, st);
        outcomes.push(out);
        match = out.match;
        yield { st, match, outcomes: [...outcomes] };
        break;
      }
      yield { st, match, outcomes: [...outcomes] };
      const r = applyAction(st, chooseAction(viewFor(st, legalActions(st)[0]!.seat)));
      if (!r.ok) throw new Error(`${seed}: ${r.reason}`);
      st = r.state;
    }
  }
};
const find = (want: (p: Pos) => boolean): Pos => {
  for (let i = 0; i < 300; i++) for (const p of play(`audit-${i}`)) if (want(p)) return p;
  throw new Error('no position found in 300 seeds');
};
const mine = (p: Pos) => legalActions(p.st).filter((a) => a.seat === 0);
const myTurn = (p: Pos) => p.st.phase.kind === 'turn' && p.st.phase.seat === 0 && mine(p).every((a) => a.type === 'discard');
const myCall = (p: Pos) => p.st.phase.kind === 'claim' && mine(p).some((a) => a.type === 'peng');
const handOver = (p: Pos) => p.st.phase.kind === 'over' && !p.match.over;
const matchOver = (p: Pos) => p.match.over;
/** A new hand that opens on my own turn, nothing discarded yet. */
const myDeal = (p: Pos) => myTurn(p) && p.st.players.every((x) => x.discards.length === 0);

const SEATS = ['Me', 'Bot', 'Bot', 'Bot'].map((name, i) => ({ name, connected: i === 0, bot: i > 0 }));
const stateMsg = ({ st, match, outcomes }: Pos, seq: number, legal?: Action[]): ServerMsg => {
  const done = st.phase.kind === 'over';
  const view = viewFor(st, 0);
  return {
    type: 'state', seq, event: null, seats: SEATS, view: legal ? { ...view, legal } : view, timeLeftMs: match.over ? null : 20_000,
    match: matchView({ id: null, outcomes, match, done, ready: done ? { seats: [], humans: [0] } : null }),
  };
};

// ---- The stand-in server ------------------------------------------------------------

interface Fake {
  sent: ClientMsg[];
  /** Sockets the page opened. */
  opened: number;
  push: (m: ServerMsg) => void;
  drop: () => Promise<void>;
  /** The page's newest socket. */
  ws: () => WebSocketRoute;
  /** Answers one message of the page. Tests swap it at will. */
  on: (m: ClientMsg, reply: (m: ServerMsg) => void, ws: WebSocketRoute) => void;
  /** Off: a new socket is closed at once, like a server that's down. */
  up: boolean;
}
const fake = async (page: Page, on: Fake['on']): Promise<Fake> => {
  let cur: WebSocketRoute;
  const f: Fake = { sent: [], opened: 0, up: true, on, push: (m) => cur.send(JSON.stringify(m)), drop: () => cur.close(), ws: () => cur };
  await page.routeWebSocket(GAME_WS, (ws) => {
    f.opened++;
    if (!f.up) return void ws.close();
    cur = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as ClientMsg;
      f.sent.push(m);
      f.on(m, (x) => ws.send(JSON.stringify(x)), ws);
    });
  });
  return f;
};
const joined: ServerMsg = { type: 'joined', code: 'ABCDE', token: 't' };
/** The app already holds a seat, and the server answers its resume with `first`. */
const sit = async (page: Page, ...first: ServerMsg[]) => {
  const f = await fake(page, (m, reply) => { if (m.type === 'resume') [joined, ...first].forEach(reply); });
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); sessionStorage.setItem('mahjong.token', 't'); } });
  await page.goto('/');
  if (first.length) await expect(page.getByRole('heading', { name: 'Xiamen Mahjong' }), 'past Home').toHaveCount(0);
  return f;
};
const types = (f: Fake) => f.sent.filter((m) => m.type !== 'resume').map((m) => (m.type === 'act' ? m.action.type : m.type));
const acts = (f: Fake) => types(f).filter((t) => t !== 'ready');
/** Lets anything the page was going to send arrive. */
const settle = (page: Page) => page.waitForTimeout(300);

const end = (page: Page) => page.getByRole('dialog', { name: 'End of hand' });
const standings = (page: Page) => page.getByRole('dialog', { name: 'Final standings' });
const lobby: ServerMsg = { type: 'lobby', code: 'ABCDE', seats: [SEATS[0]!], you: 0 };

// ---- After the match ------------------------------------------------------------------

test('after a rematch, the last hand of the second match shows its score panel before the standings', async ({ page }) => {
  const last = find(matchOver);
  const f = await sit(page, stateMsg(last, 50));
  await end(page).getByRole('button', { name: 'See standings' }).click();
  f.on = (m, reply) => { if (m.type === 'ready') reply(stateMsg(find(myTurn), 1)); };
  await standings(page).getByRole('button', { name: 'Rematch' }).click();
  await expect(standings(page)).toBeHidden();
  f.push(stateMsg(last, 60));
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(end(page), 'who won, and the score').toBeVisible({ timeout: 2000 });
});

test('Rematch after the room has closed says something (the real server, closing 300 ms after the match)', async ({ page }) => {
  let clock = 0;
  const server = await startServer({ port: 0, timings: { turnMs: 20_000, windowMs: 8000, botMs: 1, lobbyHoldMs: 30_000, overGraceMs: 300, nextHandMs: 20_000 }, newSeed: () => 'audit-0', now: () => (clock += 1000) }); // a clock that always refills the rate limit
  try {
    await page.routeWebSocket(GAME_WS, (ws) => {
      const up = new WebSocket(`ws://localhost:${server.port}`);
      const open = new Promise((r) => { up.onopen = r; });
      const send = (m: ClientMsg) => up.send(JSON.stringify(m));
      ws.onMessage((raw) => void open.then(() => up.send(String(raw))));
      ws.onClose(() => up.close());
      up.onclose = () => void ws.close();
      up.onmessage = ({ data }) => {
        const m = JSON.parse(String(data)) as ServerMsg;
        if (m.type !== 'state' || m.match.over) return ws.send(String(data));
        // The match is played here, by the bot's picks: the page only sees its end.
        if (m.match.ready && !m.match.ready.seats.includes(m.view.seat)) send({ type: 'ready' });
        else if (m.view.legal.length) {
          const { seat: _, ...action } = chooseAction(m.view);
          send({ type: 'act', seq: m.seq, action });
        }
      };
    });
    await page.goto('/');
    await page.getByLabel('Your name').fill('Late');
    await page.getByRole('button', { name: 'Create room' }).click();
    await page.getByRole('button', { name: /with bots/ }).click();
    await end(page).getByRole('button', { name: 'See standings' }).click({ timeout: 60_000 });
    await expect.poll(() => server.rooms.size, 'the room closed').toBe(0);
    await expect(standings(page).locator('li').last()).toHaveCSS('opacity', '1');
    const rematch = page.getByRole('button', { name: 'Rematch' });
    // Any fix will do: the button gone or off, or a message after pressing it.
    if (!(await rematch.isVisible()) || (await rematch.isDisabled())) return;
    const before = await page.locator('body').innerText();
    await rematch.click();
    await expect.poll(() => page.locator('body').innerText(), { message: 'something on the page answers the press', timeout: 3000 }).not.toBe(before);
  } finally {
    await server.close();
  }
});

// ---- Keyboard -------------------------------------------------------------------------

for (const [name, open, after] of [
  ['Stay (focused after Leave)', async (p: Page) => p.getByRole('button', { name: 'Leave', exact: true }).click(), (p: Page) => expect(p.getByRole('group', { name: 'Leave the match?' })).toBeHidden()],
  ['the close button of the Rules (focused when they open)', async (p: Page) => p.getByRole('button', { name: /^Rules/ }).click(), (p: Page) => expect(p.getByRole('complementary', { name: 'Rules' })).toBeHidden()],
] as const)
  test(`on my turn, Enter on ${name} presses that button and discards nothing`, async ({ page }) => {
    const f = await sit(page, stateMsg(find(myTurn), 7));
    await expect(page.getByLabel('Your hand').locator('[aria-pressed="true"]')).toBeVisible();
    await open(page);
    await expect(page.locator('button:focus')).toHaveText(/Stay|✕/);
    await page.keyboard.press('Enter');
    await settle(page);
    expect(acts(f)).toEqual([]);
    await after(page);
  });

test('on my turn, Enter on a focused Win button wins, it does not throw a tile', async ({ page }) => {
  const f = await sit(page, stateMsg(find((p) => p.st.phase.kind === 'turn' && mine(p).some((a) => a.type === 'hu')), 7));
  await page.getByRole('button', { name: /Win/ }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => acts(f)).toEqual(['hu']);
});

test('while I pick between two Kongs, Enter does not throw a tile', async ({ page }) => {
  const p = find(myTurn);
  // Rigged: two concealed Kongs on offer. The page only draws what `legal` says.
  const f = await sit(page, stateMsg(p, 7, [...mine(p), { seat: 0, type: 'anGang', tile: 0 }, { seat: 0, type: 'anGang', tile: 4 }]));
  await page.getByRole('button', { name: /Kong/ }).focus();
  await page.keyboard.press('k');
  await expect(page.getByRole('group', { name: 'Choose a Kong' })).toBeVisible();
  const hand = page.getByLabel('Your hand').locator('[aria-pressed="true"]');
  const selected = await hand.getAttribute('aria-label');
  await page.keyboard.press('ArrowRight'); // DESIGN.md: ← → pick, Enter confirms
  await expect(hand, 'the hand behind stays as it was').toHaveAttribute('aria-label', selected!);
  await page.keyboard.press('Enter');
  await settle(page);
  expect(f.sent.at(-1)).toMatchObject({ type: 'act', action: { type: 'anGang', tile: 4 } });
  expect(acts(f)).not.toContain('discard');
});

test('holding Enter on Next hand deals the hand, it does not throw a tile from it', async ({ page }) => {
  const f = await sit(page, stateMsg(find(handOver), 40));
  f.on = (m, reply) => { if (m.type === 'ready') reply(stateMsg(find(myDeal), 41)); };
  await expect(end(page).getByRole('button', { name: 'Next hand' })).toBeFocused();
  await page.keyboard.down('Enter');
  await expect(end(page)).toBeHidden();
  await expect(page.getByLabel('Your hand').locator('[aria-pressed="true"]')).toBeVisible();
  await page.keyboard.down('Enter'); // still held: the browser repeats the key
  await page.keyboard.up('Enter');
  await settle(page);
  expect(acts(f)).toEqual([]);
});

test('holding Enter on "See standings" opens them, and does not vote for a rematch', async ({ page }) => {
  const f = await sit(page, stateMsg(find(matchOver), 50));
  await expect(end(page).getByRole('button', { name: 'See standings' })).toBeFocused();
  await page.keyboard.down('Enter');
  const rematch = standings(page).getByRole('button', { name: 'Rematch' });
  await expect(rematch).toBeFocused();
  await expect(rematch).toBeEnabled(); // half a second later, and the key is still down
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await settle(page);
  expect(types(f)).toEqual([]);
  await page.keyboard.press('Enter'); // a press of its own is a vote
  await expect.poll(() => types(f)).toEqual(['ready']);
});

for (const [where, use] of [['desktop', {}], ['landscape phone', phone(750, 340)]] as const) test.describe(where, () => {
  test.use(use);
  const twice = async (page: Page, name: string) => {
    const b = (await end(page).getByRole('button', { name }).boundingBox())!;
    for (let i = 0; i < 2; i++) { await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(150); }
    await settle(page);
  };
  test('a double click on "See standings" opens them, and does not vote for a rematch', async ({ page }) => {
    const f = await sit(page, stateMsg(find(matchOver), 50));
    await page.waitForTimeout(400); // the panel has settled
    await twice(page, 'See standings');
    await expect(standings(page)).toBeVisible();
    expect(types(f)).toEqual([]);
  });
  test('a double click on Next hand does not throw a tile from the new hand', async ({ page }) => {
    const f = await sit(page, stateMsg(find(handOver), 40));
    f.on = (m, reply) => { if (m.type === 'ready') reply(stateMsg(find(myDeal), 41)); };
    await page.waitForTimeout(400); // the panel has settled
    await twice(page, 'Next hand');
    await expect(end(page)).toBeHidden();
    expect(acts(f)).toEqual([]);
  });
});

// ---- Connection -------------------------------------------------------------------------

for (const [where, first] of [['on my turn', () => stateMsg(find(myTurn), 7)], ['between hands', () => stateMsg(find(handOver), 40)], ['in the lobby', () => lobby]] as const)
  test(`the server is gone ${where}: the page says the connection is lost`, async ({ page }) => {
    const f = await sit(page, first());
    await expect(page.getByRole('button', { name: /^Rules/ })).toBeVisible();
    f.up = false;
    await f.drop();
    await expect.poll(() => f.opened, 'it keeps trying').toBeGreaterThan(2);
    await expect(page.getByText(/connect(ion|ing)/i).first(), 'DESIGN.md Voice: "Connection lost, reconnecting..."').toBeVisible({ timeout: 3000 });
  });

test('a resume refused for now ("too many connections") does not throw my seat away', async ({ page }) => {
  const f = await sit(page, stateMsg(find(myTurn), 7));
  await expect(page.getByLabel('Your hand')).toBeVisible();
  const ok = f.on;
  // What server.ts does over the per-IP limit: accept, say why, close with 1008.
  f.on = (m, reply, ws) => {
    reply({ type: 'error', reason: 'too many connections from your network' });
    f.on = ok; // a moment later there's room again
    void ws.close({ code: 1008, reason: 'too many connections' });
  };
  await f.drop();
  await expect.poll(() => f.opened).toBeGreaterThanOrEqual(3);
  await settle(page);
  expect(await page.evaluate(() => sessionStorage.getItem('mahjong.token')), 'the token is kept').toBe('t');
  await expect(page.getByLabel('Your hand')).toBeVisible();
});

test('a refresh on my turn, with a friend connected, goes on with the time I had left (the real server)', async ({ page }) => {
  // A hand that opens on my turn. The bot's delay is 5 s here, not 0.7, so a slow page load still comes back in time.
  const seed = Array.from({ length: 300 }, (_, i) => `audit-${i}`).find((s) => { const p = play(s).next().value!; return myTurn(p) && mine(p).length > 0; })!;
  const server = await startServer({ port: 0, timings: { turnMs: 20_000, windowMs: 8000, botMs: 5000, lobbyHoldMs: 30_000, overGraceMs: 60_000, nextHandMs: 20_000 }, newSeed: () => seed });
  /** Every state my page gets, and when. */
  const got: { at: number; m: Extract<ServerMsg, { type: 'state' }> }[] = [];
  const friend = new WebSocket(`ws://localhost:${server.port}`);
  try {
    await page.routeWebSocket(GAME_WS, (ws) => {
      const up = new WebSocket(`ws://localhost:${server.port}`);
      const open = new Promise((r) => { up.onopen = r; });
      ws.onMessage((raw) => void open.then(() => up.send(String(raw))));
      ws.onClose(() => up.close());
      up.onclose = () => void ws.close();
      up.onmessage = ({ data }) => {
        const m = JSON.parse(String(data)) as ServerMsg;
        if (m.type === 'state') got.push({ at: performance.now(), m });
        ws.send(String(data));
      };
    });
    await page.goto('/');
    await page.getByLabel('Your name').fill('Me');
    await page.getByRole('button', { name: 'Create room' }).click();
    const code = (await page.getByLabel(/^Room code [A-Z0-9]{5}$/).getAttribute('aria-label'))!.slice(-5);
    friend.send(JSON.stringify({ type: 'join', code, name: 'Friend' } satisfies ClientMsg));
    await expect(page.getByText('Friend')).toBeVisible();
    await page.getByRole('button', { name: /with bots/ }).click();
    const clock = page.getByRole('main').getByLabel(/seconds left/);
    const secs = async () => parseInt((await clock.getAttribute('aria-label'))!);
    await expect.poll(secs, 'the clock runs').toBeLessThanOrEqual(17);
    const before = got.at(-1)!;
    expect(before.m.timeLeftMs).toBeGreaterThan(19_900);
    for (const n of [2, 3]) { // refreshed twice: no refresh wins any time
      await page.reload();
      await expect(clock).toBeVisible();
      expect(got).toHaveLength(n);
      const now = got.at(-1)!;
      expect(now.m.seq, 'nobody has played for me').toBe(before.m.seq);
      expect(Math.abs(now.m.timeLeftMs! - (before.m.timeLeftMs! - (now.at - before.at))), 'the server counts on from the same clock').toBeLessThan(250);
      const left = () => (now.m.timeLeftMs! - (performance.now() - now.at)) / 1000;
      const shown = await secs();
      expect(Math.abs(shown - left()), `the page shows ${shown}`).toBeLessThan(1.3); // whole seconds, and 0.25 s early on purpose
    }
  } finally {
    friend.close();
    await server.close();
  }
});

test('Play here pressed while the old socket is still closing: one new connection, and it counts as connected', async ({ page }) => {
  const f = await sit(page, stateMsg(find(myTurn), 7));
  await expect(page.getByLabel('Your hand')).toBeVisible();
  const old = f.ws();
  f.push({ type: 'replaced' });
  const { opened } = f;
  await page.getByRole('button', { name: 'Play here' }).click();
  await expect(page.getByLabel('Your hand')).toBeVisible();
  await expect.poll(() => f.opened).toBe(opened + 1);
  await old.close(); // its close arrives last
  await page.waitForTimeout(1500); // the notice waits 1 s, the first retry up to 0.5 s
  await expect(page.getByText(/Connection lost/)).toHaveCount(0);
  expect(f.opened, 'no second connection').toBe(opened + 1);
});

test('a server that accepts and closes at once is retried with a growing wait', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => 0.5; }); // waits of 250, 500, 1000, 2000 ms...
  let opened = 0;
  await page.routeWebSocket(GAME_WS, (ws) => {
    opened++;
    // What server.ts does over the per-IP limit.
    setTimeout(() => { ws.send(JSON.stringify({ type: 'error', reason: 'too many connections from your network' })); void ws.close({ code: 1008, reason: 'too many connections' }); }, 20);
  });
  await page.goto('/');
  await expect.poll(() => opened).toBeGreaterThan(0);
  const before = opened;
  await page.waitForTimeout(5000);
  expect(opened - before, 'new sockets in 5 s: 4 or 5 with the doubling wait').toBeLessThanOrEqual(8);
});

test('a late answer refused as stale does not cover the next decision', async ({ page }) => {
  const f = await sit(page, stateMsg(find(myCall), 7));
  // The server's order when the window closes just before my answer arrives: the new state, then the refusal.
  f.on = (m, reply) => { if (m.type === 'act') { reply(stateMsg(find(myTurn), 8)); reply({ type: 'error', reason: 'stale: you acted on 7, the game is at 8' }); } };
  await page.getByRole('button', { name: /Pass/ }).click();
  await expect(page.getByLabel('Your hand').locator('[aria-pressed="true"]')).toBeVisible();
  await settle(page);
  await expect(page.getByText(/^Your turn/)).toBeVisible({ timeout: 1000 });
  await expect(page.getByText(/stale/)).toHaveCount(0);
});

test('Next hand pressed just as the clock dealt it puts no error on the new hand', async ({ page }) => {
  const f = await sit(page, stateMsg(find(handOver), 40));
  // The server's order when its own deal wins the race: the new hand, then the refusal.
  f.on = (m, reply) => { if (m.type === 'ready') { reply(stateMsg(find(myDeal), 41)); reply({ type: 'error', reason: 'nothing to be ready for' }); } };
  await end(page).getByRole('button', { name: 'Next hand' }).click();
  await expect(end(page)).toBeHidden();
  await settle(page);
  await expect(page.getByText(/^Your turn/)).toBeVisible({ timeout: 1000 });
});

test('a resume that is never answered is explained on Home', async ({ page }) => {
  const f = await sit(page);
  f.on = () => {};
  await page.reload();
  await expect.poll(() => f.sent.length).toBeGreaterThan(0);
  const before = f.sent.length;
  await f.drop(); // past the dev build's double mount, whose first socket closes late
  await expect.poll(() => f.sent.length).toBeGreaterThan(before);
  await expect(page.getByRole('button', { name: 'Create room' })).toBeDisabled();
  await expect(page.locator('#form-status'), 'the buttons are off, so the page says why').not.toBeEmpty({ timeout: 10_000 });
});

test('coming back to a room that is gone is said in plain words', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('mahjong.token', 'gone')); // the real server doesn't know it
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('mahjong.token'))).toBeNull();
  await expect(page.getByRole('button', { name: 'Create room' })).toBeEnabled();
  await expect(page.locator('#form-status')).not.toHaveText(/token/);
});

test('a double click on "Start" does not put an error on the table (real server, 100 ms away)', async ({ page }) => {
  await page.routeWebSocket(GAME_WS, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => void setTimeout(() => server.send(m), 50));
    server.onMessage((m) => void setTimeout(() => ws.send(m), 50));
  });
  await page.goto('/');
  await page.getByLabel('Your name').fill('Twice');
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByRole('button', { name: /with bots/ }).dblclick();
  await expect(page.getByLabel('Your hand')).toBeVisible();
  const seen = await page.evaluate(async () => {
    for (const t0 = performance.now(); performance.now() - t0 < 500; await new Promise(requestAnimationFrame))
      if (document.body.innerText.includes('already started')) return true;
    return false;
  });
  expect(seen, 'an error note on the table').toBe(false);
});

// ---- Storage ----------------------------------------------------------------------------

/** Chrome with "block all cookies": touching the storage throws. */
const block = (which: ('localStorage' | 'sessionStorage')[]) => {
  for (const w of which) Object.defineProperty(window, w, { get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } });
};
for (const [what, setup] of [
  ['all browser storage is blocked', (p: Page) => p.addInitScript(block, ['localStorage', 'sessionStorage'] as ('localStorage' | 'sessionStorage')[])],
  ['the recent games are not JSON', (p: Page) => p.addInitScript(() => localStorage.setItem('mahjong.recent', '[{"id":'))],
  ['the recent games are JSON but not a list', (p: Page) => p.addInitScript(() => localStorage.setItem('mahjong.recent', 'null'))],
  ['the recent games hold damaged entries', (p: Page) => p.addInitScript(() => localStorage.setItem('mahjong.recent', '[null,{},{"id":"x","players":null}]'))],
] as const)
  test(`Home still shows when ${what}`, async ({ page }) => {
    await setup(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Xiamen Mahjong' })).toBeVisible({ timeout: 5000 });
  });

test('Create room works when the browser refuses to save (storage full)', async ({ page }) => {
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await page.goto('/');
  await page.getByLabel('Your name').fill('Full');
  await page.getByRole('button', { name: 'Create room' }).click();
  await expect(page.getByLabel(/^Room code [A-Z0-9]{5}$/)).toBeVisible({ timeout: 5000 });
});

test('the end of a match shows when the recent games are not JSON', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mahjong.recent', 'oops'));
  const over = stateMsg(find(matchOver), 50);
  await sit(page, over.type === 'state' ? { ...over, match: { ...over.match, id: '00000000-0000-4000-8000-000000000000' } } : over);
  await expect(end(page)).toBeVisible({ timeout: 5000 });
});

// ---- Replay -------------------------------------------------------------------------------

for (const hand of ['abc', '1.5'])
  test(`a replay link with &hand=${hand} opens the match`, async ({ page }) => {
    const seed = 'audit-0';
    const hands: Action[][] = [];
    let match = startMatch(seed);
    while (!match.over) {
      let st = dealHand(match);
      hands.push([]);
      while (st.phase.kind !== 'over') {
        const a = chooseAction(viewFor(st, legalActions(st)[0]!.seat));
        hands.at(-1)!.push(a);
        const r = applyAction(st, a);
        if (!r.ok) throw new Error(r.reason);
        st = r.state;
      }
      match = finishHand(match, st).match;
    }
    expect(hands.length).toBeGreaterThan(1);
    await page.route('**/games/**', (r) => r.fulfill({ json: { id: 'x', code: 'ABCDE', rulesVersion: 2, seed, hands, stacks: match.stacks, finishedAt: '2026-01-01T00:00:00Z', players: SEATS.map(({ name, bot }) => ({ name, bot })) }, headers: { 'access-control-allow-origin': '*' } }));
    await page.goto(`/?replay=x&hand=${hand}`);
    await expect(page.getByText(/^Move \d+ \/ \d+$/)).toBeVisible({ timeout: 5000 });
  });

// ---- Motion -------------------------------------------------------------------------------

test('the gold flips at the start of every hand, not only the first', async ({ page }) => {
  const deal = stateMsg(find(myDeal), 1);
  const f = await sit(page, stateMsg(find(handOver), 40));
  await expect(end(page)).toBeVisible();
  /** Is the indicator turned at any time in the next 600 ms? */
  const flips = () => page.evaluate(async () => {
    for (const t0 = performance.now(); performance.now() - t0 < 600; await new Promise(requestAnimationFrame))
      if (/rotateY\((?!0)/.test((document.querySelector('[class*="_indicator_"] > span') as HTMLElement | null)?.style.transform ?? '')) return true;
    return false;
  });
  const second = flips();
  f.push(deal);
  await expect(end(page)).toBeHidden();
  const got = await second;
  // The same deal on a fresh page: the check does see a flip when there is one.
  f.on = (m, reply) => { if (m.type === 'resume') { reply(joined); setTimeout(() => reply(deal), 300); } };
  await page.reload();
  expect(await flips(), 'the first hand flips').toBe(true);
  expect(got, 'the next hand flips too').toBe(true);
});

// ---- Works today ----------------------------------------------------------------------------

test('a reconnect keeps the screen: lobby, standings, and the Rules left open on the table', async ({ page }) => {
  const f = await sit(page, lobby);
  const back = async () => { const n = f.sent.length; await f.drop(); await expect.poll(() => f.sent.length).toBeGreaterThan(n); await settle(page); };
  await expect(page.getByLabel('Room code ABCDE')).toBeVisible();
  await back();
  await expect(page.getByLabel('Room code ABCDE')).toBeVisible();

  const turn = stateMsg(find(myTurn), 7);
  f.on = (m, reply) => { if (m.type === 'resume') [joined, turn].forEach(reply); };
  f.push(turn);
  await page.getByRole('button', { name: /^Rules/ }).click();
  await back();
  await expect(page.getByRole('complementary', { name: 'Rules' })).toBeVisible();
  await page.keyboard.press('Escape');
  // The page heard nothing back for its discard: the tile can be thrown again after the reconnect.
  const tile = page.getByLabel('Your hand').locator('button').last();
  await tile.click();
  await back();
  await tile.click();
  await tile.click();
  expect(acts(f)).toEqual(['discard', 'discard']);

  const over = stateMsg(find(matchOver), 50);
  f.on = (m, reply) => { if (m.type === 'resume') [joined, over].forEach(reply); };
  f.push(over);
  await end(page).getByRole('button', { name: 'See standings' }).click();
  await back();
  await expect(standings(page).getByRole('button', { name: 'Rematch' })).toBeEnabled();
});

test('replaced at the table: quiet until Play here, then the table as it is now', async ({ page }) => {
  const f = await sit(page, stateMsg(find(myTurn), 7));
  await expect(page.getByLabel('Your hand')).toBeVisible();
  const { opened } = f;
  f.push({ type: 'replaced' });
  await f.drop();
  await expect(page.getByText("You're playing in another tab")).toBeVisible();
  await page.keyboard.press('ArrowLeft'); // no hand is listening
  await page.waitForTimeout(1500); // longer than the first reconnect wait
  expect(f.opened, 'it does not reconnect by itself').toBe(opened);
  f.on = (m, reply) => { if (m.type === 'resume') [joined, stateMsg(find(handOver), 40)].forEach(reply); };
  await page.keyboard.press('Enter'); // Play here has the focus
  await expect(end(page)).toBeVisible();
});

test.describe('phone', () => {
  test.use(phone(667, 320));
  test('a double tap on Leave never leaves: it lands on Stay or on the question', async ({ page }) => {
    const f = await sit(page, stateMsg(find(myTurn), 7));
    const b = (await page.getByRole('button', { name: 'Leave', exact: true }).boundingBox())!;
    for (let i = 0; i < 2; i++) { await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(120); }
    await settle(page);
    await expect(page.getByLabel('Your hand')).toBeVisible();
    expect(acts(f)).toEqual([]);
  });
});
