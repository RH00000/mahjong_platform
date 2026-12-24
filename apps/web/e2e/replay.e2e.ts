import { chooseAction, viewFor } from '@mahjong/engine';
import type { ServerMsg } from '@mahjong/server/src/protocol';
// A relative path: Playwright compiles TypeScript only outside node_modules, and the package link lives inside it.
import { replay, replayMatch } from '../../server/src/replay';
import type { FinishedGame, FinishedMatch } from '@mahjong/server/src/store';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { SERVER_PORT } from '../playwright.config';
import { layoutProblems, phone } from './play';
import { expectNoSpillWhenLong, expectPanel, phonePanelProblems, readPanel, streaks } from './panel';

/** Plays a whole match (me + 3 bots, each of my moves picked by the bot, ready at once after each hand) straight over the socket. */
const playBotGame = (name: string) =>
  new Promise<void>((done, fail) => {
    const ws = new WebSocket(`ws://localhost:${SERVER_PORT}`);
    ws.onerror = () => fail(new Error('no game server'));
    ws.onopen = () => ws.send(JSON.stringify({ type: 'create', name }));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMsg;
      if (m.type === 'joined') ws.send(JSON.stringify({ type: 'fillBots' }));
      if (m.type === 'state' && m.match.over) return (ws.close(), done());
      if (m.type === 'state' && m.match.ready && !m.match.ready.seats.includes(m.view.seat)) ws.send(JSON.stringify({ type: 'ready' }));
      if (m.type === 'state' && m.view.legal.length) {
        const { seat: _, ...action } = chooseAction(m.view);
        ws.send(JSON.stringify({ type: 'act', seq: m.seq, action }));
      }
    };
  });

test('a finished match is listed on Home and replays move by move, hand by hand', async ({ page }) => {
  const name = `Replay ${Date.now() % 100000}`;
  await playBotGame(name);

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Recent games' }).getByRole('link', { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(/\?replay=[0-9a-f-]{36}$/);
  const count = page.getByText(/^Move \d+ \/ \d+$/);
  await expect(count).toHaveText(/^Move 1 \//);

  // What the page should show, worked out here from the same saved game.
  const id = page.url().split('=')[1]!;
  const game = (await (await fetch(`http://localhost:${SERVER_PORT}/games/${id}`)).json()) as FinishedMatch;
  const { hands } = replayMatch(game.seed, game.hands.flat());
  const K = 8; // move 9
  // The first hand long enough for this (a hand can be a 2-move instant win). A new hand opens at move 1, so only the bar's ▶ shows.
  const L = hands.findIndex((h) => h.frames.length > K);
  expect(L, 'a hand long enough for this test').toBeGreaterThanOrEqual(0);
  for (let i = 0; i < L; i++) await page.getByRole('button', { name: 'Next hand' }).click();
  const { frames } = hands[L]!;
  const st = frames[K]!.state;

  // The ponds hold exactly that move's discards.
  const discards = page.locator('[aria-label^="Discards of"] [aria-label]');
  await expect(discards).toHaveCount(0);
  for (let i = 0; i < K; i++) await page.getByRole('button', { name: 'Next move' }).click();
  await expect(count).toHaveText(new RegExp(`^Move ${K + 1} /`));
  await expect(discards).toHaveCount(st.players.reduce((n, p) => n + p.discards.length, 0));

  // Watch from seat 1: the table turns to that chair (its wind badge carries "you", and its hand is face up).
  await page.getByRole('group', { name: 'Watch from' }).getByRole('button').nth(1).click();
  const you = page.locator('[class*="_plate_"]', { hasText: 'you' });
  await expect(you.locator('[title="Seat wind"]')).toHaveText('東南西北'[(1 - st.banker + 4) % 4]!);
  await expect(page.getByLabel('Your hand').locator('button')).toHaveCount(viewFor(st, 1).hand.length);
  await expect(count).toHaveText(new RegExp(`^Move ${K + 1} /`)); // same move, new chair

  // Play runs to the end of the hand, then one step back closes the end panel again.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const end = page.getByRole('dialog', { name: 'End of hand' });
  await expect(end).toBeVisible({ timeout: 120_000 });
  const total = (await count.first().textContent())!.split('/ ')[1];
  await expect(count.first()).toHaveText(`Move ${total} / ${total}`);
  await end.getByRole('button', { name: 'Previous move' }).click();
  await expect(end).toBeHidden();

  // Every hand: its move count is the engine's, and its last move shows its score.
  const hand = page.getByText(/^Hand \d+ \/ \d+$/);
  expect(hands.length, 'a match of more than one hand').toBeGreaterThan(1);
  await page.goto(`/?replay=${id}`); // back to hand 1, which the steps above may have left
  const k = streaks(hands);
  for (const [i, h] of hands.entries()) {
    if (i > 0) await end.getByRole('button', { name: 'Next hand' }).click(); // the controls are in the end panel now
    await expect(hand).toHaveText(`Hand ${i + 1} / ${hands.length}`);
    await expect(count).toHaveText(`Move 1 / ${h.frames.length}`); // each hand opens at its first move
    for (let k = 0; k < h.frames.length; k++) await page.keyboard.press('ArrowRight'); // stops at the last move
    await expect(end, `hand ${i + 1} ends on its last move`).toBeVisible();
    await expect(page.getByRole('button', { name: 'Exit' }), 'one set of controls: none behind the panel').toHaveCount(1);
    await expect(end.getByText(new RegExp(`^Hand ${i + 1} ·`))).toBeVisible();
    expectPanel(await readPanel(end), i, h, k[i]!, false); // changes, stacks and the tally, as the players saw them
    if (i === 0) {
      // A window wider than 16:9 leaves green beside the stage: the backdrop must cover that too, edge to edge.
      await page.setViewportSize({ width: 1800, height: 720 });
      const under = (x: number) => page.evaluate((px) => document.elementFromPoint(px, 360)?.className ?? '', x);
      expect(await under(3), 'left edge').toContain('_dim_');
      expect(await under(1796), 'right edge').toContain('_dim_');
      await page.screenshot({ path: test.info().outputPath('replay-end.png') });
      await page.setViewportSize({ width: 1280, height: 720 });
      await expectNoSpillWhenLong(end);
    }
  }

  // The standings link for a hand opens it directly.
  await page.goto(`/?replay=${id}&hand=${hands.length - 1}`);
  await expect(hand).toHaveText(`Hand ${hands.length} / ${hands.length}`);

  // Autoplay speed, on a fake clock: 1× steps every 700 ms, 4× every 175 ms, 0.5× every 1400 ms.
  // dispatchEvent, not click: the paused clock freezes animations mid-flight, so a click aimed at a point can hit a frozen tile,
  // and a normal click waits for animation frames to see the button is still.
  /**
   * React sets the next step's timer in an effect that runs a moment after the screen updates, on a real (not faked) task.
   * Wait for those tasks before moving the clock, or the timer may not exist yet. Two rounds: render, then its effects.
   */
  const settle = () => page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
  });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00') });
  await page.goto(`/?replay=${id}&hand=${L}`); // the long hand from above, so it doesn't end mid-check
  await expect(count).toHaveText(/^Move 1 \//);
    await settle();
  await page.clock.pauseAt(new Date('2026-01-01T01:00:00')); // from here, time moves only when the test says so
  const speed = page.getByRole('button', { name: /^Speed / });
  await expect(speed).toHaveText('1×');
  await page.getByRole('button', { name: 'Play', exact: true }).dispatchEvent('click');
  await expect(page.getByRole('button', { name: 'Pause' }), 'Play was pressed').toBeVisible();
  await settle();
  await page.clock.runFor(699);
  await expect(count).toHaveText(/^Move 1 \//);
    await settle();
  await page.clock.runFor(1);
  await expect(count).toHaveText(/^Move 2 \//);
    await settle();
  await speed.dispatchEvent('click'); // 2×
  await settle();
  await speed.dispatchEvent('click'); // 4×
  await settle();
  await expect(speed).toHaveText('4×');
  await page.screenshot({ path: test.info().outputPath('replay-speed.png') });
  // One step at a time: React draws each move between timer ticks, outside the fake clock.
  for (let m = 3; m <= 6; m++) {
    await page.clock.runFor(174);
    await expect(count).toHaveText(new RegExp(`^Move ${m - 1} /`)); // not yet
    await settle();
    await page.clock.runFor(1);
    await expect(count).toHaveText(new RegExp(`^Move ${m} /`));
    await settle();
  }
  await speed.dispatchEvent('click'); // wraps to 0.5×
  await settle();
  await expect(speed).toHaveText('0.5×');
  await page.clock.runFor(1399);
  await expect(count).toHaveText(/^Move 6 \//); // not yet
    await settle();
  await page.clock.runFor(1);
  await expect(count).toHaveText(/^Move 7 \//);
    await settle();

  await page.getByRole('button', { name: 'Exit' }).click();
  await expect(page.getByLabel('Your name')).toBeVisible();
});

test.describe('phone', () => {
  test.use(phone(750, 340));

  test('a slim bar steps through the match; More has speed, hand and seat; Exit is in the corner', async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); // for layoutProblems
    // About 1 bot match in 20 has no hand this long, so play another then.
    let id = '', L = -1;
    let hands: ReturnType<typeof replayMatch>['hands'] = [];
    for (let n = 0; n < 5 && L < 0; n++) {
      const name = `Slim ${Date.now() % 100000}`;
      await playBotGame(name);
      // The match is saved just after its last message, so wait for it to be listed.
      await expect.poll(async () => {
        const list = (await (await fetch(`http://localhost:${SERVER_PORT}/games`)).json()) as { id: string; players: { name: string }[] }[];
        return (id = list.find((g) => g.players.some((p) => p.name === name))?.id ?? '');
      }, 'the match is saved').not.toBe('');
      const game = (await (await fetch(`http://localhost:${SERVER_PORT}/games/${id}`)).json()) as FinishedMatch;
      hands = replayMatch(game.seed, game.hands.flat()).hands;
      L = hands.findIndex((h) => h.frames.length > 40);
    }
    expect(L, 'a hand long enough to fill the ponds').toBeGreaterThanOrEqual(0);

    await page.goto(`/?replay=${id}&hand=${L}`);
    const count = page.getByText(/^Move \d+ \/ \d+$/);
    const more = page.getByRole('button', { name: 'More', exact: true });
    const menu = page.getByRole('group', { name: 'More controls' });
    const end = page.getByRole('dialog', { name: 'End of hand' });
    /** Controls that are off the screen, or have something else on top of them. */
    const blocked = () => page.evaluate(() => [...document.querySelectorAll('[class*="_slim_"] button')].filter((el) => {
      const r = el.getBoundingClientRect();
      const hit = [r.left + 6, (r.left + r.right) / 2, r.right - 6].map((x) => document.elementFromPoint(x, (r.top + r.bottom) / 2));
      return hit.some((h) => !h || !el.contains(h));
    }).map((el) => el.getAttribute('aria-label') ?? el.textContent));

    // Every move of a long hand fits, at the smallest and the usual size.
    for (const [width, height] of [[667, 320], [750, 340]] as const) {
      await page.setViewportSize({ width, height });
      await expect(count).toHaveText(`Move ${width === 667 ? 1 : hands[L]!.frames.length - 1} / ${hands[L]!.frames.length}`);
      const [step, back] = width === 667 ? ['Next move', false] as const : ['Previous move', true] as const;
      for (let m = 1; m < hands[L]!.frames.length - 1; m++) {
        expect(await layoutProblems(page), `${width}, ${back ? 'back' : 'on'} ${m}`).toEqual([]);
        await page.getByRole('button', { name: step }).tap();
      }
      expect(await blocked()).toEqual([]);
      if (!back) await page.screenshot({ path: info.outputPath('slim.png') });
    }

    // More: its buttons are all reachable, it changes the seat and the speed, and a tap elsewhere closes it.
    await page.setViewportSize({ width: 667, height: 320 });
    await expect(menu).toBeHidden();
    await more.tap();
    await expect(menu).toBeVisible();
    expect(await blocked()).toEqual([]);
    await page.screenshot({ path: info.outputPath('more.png') });
    const cut = await menu.getByRole('button', { name: /^Bot / }).evaluateAll((bs) => bs.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent));
    expect(cut, 'bot names cut off').toEqual([]);
    await expect(menu.getByRole('group', { name: 'Hand', exact: true })).toHaveText(new RegExp(`Hand ${L + 1} / ${hands.length}`));
    await menu.getByRole('button', { name: /^Speed 1×/ }).tap();
    await expect(menu.getByRole('button', { name: /^Speed 2×/ })).toBeVisible();
    const seat1 = menu.getByRole('group', { name: 'Watch from' }).getByRole('button').nth(1);
    await seat1.tap();
    await expect(seat1, 'still open, on the new seat').toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => layoutProblems(page), 'from seat 1').toEqual([]);
    await page.getByLabel(/^Your hand/).tap({ position: { x: 5, y: 5 } });
    await expect(menu).toBeHidden();

    // At the end of the hand the bar is in the panel, with the hand picker out in the open.
    for (let m = 0; m < hands[L]!.frames.length; m++) await page.keyboard.press('ArrowRight');
    await expect(end).toBeVisible();
    await expect(end.locator('[class*="_row_"]').last()).toHaveCSS('opacity', '1');
    expect(await phonePanelProblems(end)).toEqual([]);
    expect(await blocked()).toEqual([]);
    await page.screenshot({ path: info.outputPath('slim-end.png') });
    await more.tap();
    expect(await blocked()).toEqual([]);
    const to = L < hands.length - 1 ? L + 1 : L - 1;
    await end.getByRole('button', { name: to > L ? 'Next hand' : 'Previous hand' }).tap();
    await expect(count).toHaveText(`Move 1 / ${hands[to]!.frames.length}`);
    await expect(menu, 'a tap outside closed it').toBeHidden();

    await page.getByRole('button', { name: 'Exit' }).tap();
    await expect(page.getByLabel('Your name')).toBeVisible();
  });
});

test('an old v1 single-hand game still replays', async ({ page }) => {
  // A real v1 game (from the server's golden fixtures), put in the games table the way v1 stored it.
  const g = (JSON.parse(readFileSync(new URL('../../server/test/fixtures/v1-games.json', import.meta.url), 'utf8')) as { seed: string; actions: never[]; result: unknown }[])
    .find((x) => x.actions.length > 20)!;
  // pg is the server's dependency, not the web app's: load it from there.
  const { Client } = createRequire(new URL('../../server/package.json', import.meta.url))('pg') as {
    Client: new (o: { connectionString: string }) => { connect(): Promise<void>; query(q: string, v: unknown[]): Promise<unknown>; end(): Promise<void> };
  };
  const db = new Client({ connectionString: 'postgres://mahjong:mahjong@localhost:5432/mahjong_test' });
  await db.connect();
  const id = randomUUID();
  await db.query('INSERT INTO games (id, code, seed, players, actions, result) VALUES ($1, $2, $3, $4, $5, $6)', [
    id, 'OLDV1', g.seed, JSON.stringify([0, 1, 2, 3].map((i) => ({ name: `v1 ${i}`, bot: i > 0 }))), JSON.stringify(g.actions), JSON.stringify(g.result),
  ]);
  await db.end();

  const game = (await (await fetch(`http://localhost:${SERVER_PORT}/games/${id}`)).json()) as FinishedGame;
  expect(game.rulesVersion).toBe(1);
  const { frames } = replay(game.seed, g.actions);
  await page.goto(`/?replay=${id}`);
  await expect(page.getByText(/^Move \d+ \/ \d+$/)).toHaveText(`Move 1 / ${frames.length}`);
  await expect(page.getByText(/^Hand \d+ \/ \d+$/)).toHaveCount(0); // one hand: no hand picker
  await page.getByRole('button', { name: 'Next move' }).click();
  for (let k = 1; k < frames.length - 1; k++) await page.keyboard.press('ArrowRight');
  const end = page.getByRole('dialog', { name: 'End of hand' });
  await expect(end).toBeVisible();
  await expect(end.getByLabel('Score')).toHaveCount(0); // v1 had no scoring
  await expect(page.locator('[title="水 left in the match"]')).toHaveCount(0);
});

test('an unknown replay id says so', async ({ page }) => {
  await page.goto('/?replay=00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('status')).toHaveText('No finished game with that id.');
});
