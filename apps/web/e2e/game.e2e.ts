import type { ServerMsg } from '@mahjong/server/src/protocol';
import type { FinishedMatch } from '@mahjong/server/src/store';
import { expect, test, type Page } from '@playwright/test';
// A relative path: Playwright compiles TypeScript only outside node_modules, and the package link lives inside it.
import { replayMatch } from '../../server/src/replay';
import { SERVER_PORT } from '../playwright.config';
import { expectLongScoreFits, expectPanel, phonePanelProblems, phoneStandingsProblems, readPanel, streaks, type Shown } from './panel';
import { layoutProblems, phone, startWithBots, step, tryClick, watchDiscards } from './play';

/** The longest name Home allows (20 characters), so the layout is checked at its worst. */
const NAME = 'Maximilian Wellingto';

// Phase 14: the same match on a desktop and on a sideways phone, where the table's own layout is checked all the way through.
for (const [where, use, onPhone] of [['desktop', {}, false], ['landscape phone', phone(750, 340), true]] as const) test.describe(where, () => {
test.use(use);
test('a whole match against 3 bots: each hand scored, the standings match the engine, then a rematch', async ({ page, browser }, info) => {
  watchDiscards(page);
  if (onPhone) await page.emulateMedia({ reducedMotion: 'reduce' }); // for layoutProblems
  // The final state arrives twice, as it does when another player leaves after the match: Home must still list it once.
  if (onPhone) await page.routeWebSocket(`ws://localhost:${SERVER_PORT}/`, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      ws.send(m);
      if ((JSON.parse(String(m)) as ServerMsg & { match?: { over: boolean } }).match?.over) setTimeout(() => ws.send(m), 100); // apart, or React handles both in one update
    });
  });
  await startWithBots(page, NAME);
  // 5 older games, so this match has to push the oldest one out of Home's list.
  if (onPhone) await page.evaluate(() => localStorage.setItem('mahjong.recent', JSON.stringify([1, 2, 3, 4, 5].map((n) =>
    ({ id: `old-${n}`, players: [{ name: `Old ${n}`, bot: false }], finishedAt: '2026-01-01T00:00:00.000Z' })))));

  const end = page.getByRole('dialog', { name: 'End of hand' });
  const standings = page.getByRole('dialog', { name: 'Final standings' });
  /** What each end panel showed, checked against the engine once the match is stored. */
  const shown: Shown[] = [];
  let discards = 0;
  let longScore = false; // checked once, on the first hand whose score has a 水 item
  while (!(await standings.isVisible())) {
    if (await end.isVisible()) {
      const p = await readPanel(end);
      if (shown.at(-1)?.hand !== p.hand) {
        shown.push(p);
        if (onPhone) expect(await phonePanelProblems(end), p.hand).toEqual([]);
        if (onPhone && !longScore && (p.tally?.nums.length ?? 0) > 1) {
          longScore = true;
          await page.setViewportSize({ width: 667, height: 320 });
          await expectLongScoreFits(end);
          await page.setViewportSize({ width: 750, height: 340 });
        }
        if (shown.length === 1) {
          // Each row is [seat plate, tiles, change, stack]: no plate may run into its hand.
          const overlaps = await end.locator('[class*="_row_"]:not([class*="_cols_"])').evaluateAll((rows) =>
            rows.map((r) => r.children[0]!.getBoundingClientRect().right > r.children[1]!.getBoundingClientRect().left),
          );
          expect(overlaps).toEqual([false, false, false, false]);
          await page.screenshot({ path: info.outputPath('end-of-hand.png') });
          if (onPhone) {
            // Upright, the turn-sideways screen covers this panel too, not just the table.
            await page.setViewportSize({ width: 390, height: 664 });
            const onTop = () => page.evaluate(() => [[195, 60], [195, 330], [195, 600]].every(([x, y]) => document.elementFromPoint(x!, y!)?.closest('section')?.ariaLabel === 'Turn your phone sideways'));
            await expect.poll(onTop, 'turn-sideways is over the end panel').toBe(true);
            await page.setViewportSize({ width: 750, height: 340 });
          }
        }
      }
      await tryClick(end.getByRole('button', { name: /^(Next hand|See standings)$/ }));
    } else {
      if (onPhone) expect(await layoutProblems(page)).toEqual([]);
      if (await step(page)) discards++;
    }
    if (discards === 10) await page.screenshot({ path: info.outputPath('table-mid-game.png') });
    await page.waitForTimeout(150); // a test-side polling pause; the game runs on the server's own clock
  }
  expect(discards, 'I discarded at least once, so the check above ran').toBeGreaterThan(0);
  await expect(standings.locator('li').last()).toHaveCSS('opacity', '1');
  await page.screenshot({ path: info.outputPath('standings.png') });
  if (onPhone)
    for (const [width, height] of [[667, 320], [844, 390], [750, 340]] as const) {
      await page.setViewportSize({ width, height });
      expect(await phoneStandingsProblems(standings), `${width}×${height}`).toEqual([]);
    }

  // The engine's own totals for the stored match: replayed from its seed and every hand's actions.
  const link = standings.getByRole('link', { name: '1', exact: true });
  const id = new URL((await link.getAttribute('href'))!, page.url()).searchParams.get('replay')!;
  const game = await expect.poll(async () => (await fetch(`http://localhost:${SERVER_PORT}/games/${id}`)).status).toBe(200)
    .then(async () => (await (await fetch(`http://localhost:${SERVER_PORT}/games/${id}`)).json()) as FinishedMatch);
  const { hands, match } = replayMatch(game.seed, game.hands.flat());
  expect(hands.length).toBe(shown.length);
  const k = streaks(hands);
  hands.forEach((h, i) => expectPanel(shown[i]!, i, h, k[i]!, true));
  // Ranking and grid, row by row: by stack, ties by seat.
  const order = [0, 1, 2, 3].sort((a, b) => match.stacks[b]! - match.stacks[a]! || a - b);
  await expect(standings.locator('li [class*="_stack_"]')).toHaveText(order.map((x) => String(match.stacks[x])));
  // Ranks worked out here: 1 + how many have more, "=" when tied (Standings' rule).
  await expect(standings.locator('li [class*="_rank_"]')).toHaveText(order.map((x) =>
    `${1 + match.stacks.filter((y) => y > match.stacks[x]!).length}${match.stacks.filter((y) => y === match.stacks[x]).length > 1 ? '=' : ''}`));
  const names = order.map((x) => (game.players[x]!.bot ? 'Bot' : game.players[x]!.name));
  await expect(standings.locator('li [class*="_name_"] > span:first-child')).toHaveText(names);
  await expect(standings.locator('tbody th')).toHaveText(names);
  const cell = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '·');
  for (const [r, x] of order.entries())
    await expect(standings.locator('tbody tr').nth(r).locator('td')).toHaveText(hands.map((h) => cell(h.outcome!.delta[x]!)));

  if (onPhone) {
    // The match is over, so the corner's Leave goes home without the "a bot plays your seat" question. (Rematch: the desktop run.)
    await page.getByRole('button', { name: 'Leave', exact: true }).tap();
    await expect(page.getByLabel('Your name')).toHaveValue(NAME);

    // Home lists this browser's games, the new one first, and it opens the replay.
    const recent = page.getByRole('navigation', { name: 'Recent games' }).getByRole('link');
    await expect(recent.locator('span')).toHaveText([`${NAME} + 3 bots`, 'Old 1', 'Old 2', 'Old 3', 'Old 4']);
    await page.screenshot({ path: info.outputPath('recent.png') });
    await recent.first().tap();
    await expect(page).toHaveURL(new RegExp(`\\?replay=${id}$`));
    await expect(page.getByText(/^Move 1 \/ \d+$/)).toBeVisible();

    // Someone else's browser doesn't see it.
    const other = await (await browser.newContext()).newPage();
    await other.goto(new URL('/', page.url()).href);
    await expect(other.getByRole('button', { name: 'Create room' })).toBeEnabled();
    await expect(other.getByText('Recent games')).toHaveCount(0);
    await expect(other.getByText(NAME)).toHaveCount(0);
    await other.context().close();
    return;
  }

  // Rematch (the only human): a new match at once, stacks back to 100.
  await standings.getByRole('button', { name: 'Rematch' }).click();
  await expect(standings).toBeHidden();
  await expect(page.getByLabel('Your hand')).toBeVisible();
  await expect(page.locator('[title="水 left in the match"]')).toHaveText(['100水', '100水', '100水', '100水']);
});
});

for (const [name, use] of [['desktop', {}], ['landscape phone', phone(667, 320)]] as const)
test.describe(name, () => {
test.use(use);
test('Leave in the corner: it asks first, Stay backs out, Yes goes home mid-match', async ({ page }, info) => {
  await page.goto('/');
  await page.getByLabel('Your name').fill('Leaver');
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByRole('button', { name: /with bots/ }).click();
  await expect(page.getByLabel('Your hand')).toBeVisible();

  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  const ask = page.getByRole('group', { name: 'Leave the match?' });
  await expect(ask).toBeVisible();
  await page.screenshot({ path: info.outputPath('leave-ask.png') });
  const box = (await ask.boundingBox())!;
  expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= page.viewportSize()!.width && box.y + box.height <= page.viewportSize()!.height, 'the question is on the screen').toBe(true);
  await ask.getByRole('button', { name: 'Stay' }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByLabel('Your hand')).toBeVisible(); // still at the table

  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await ask.getByRole('button', { name: 'Yes, leave' }).click();
  await expect(page.getByLabel('Your name')).toHaveValue('Leaver');
  await page.reload(); // the seat is given up: a reload doesn't resume it
  await expect(page.getByRole('button', { name: 'Create room' })).toBeEnabled();
  await page.getByRole('button', { name: 'Create room' }).click();
  await expect(page.getByRole('button', { name: /with bots/ })).toBeVisible(); // a fresh room, not "already in a room"
});
});

test('the Rules button opens the guide over the table; Esc closes it first, R toggles it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Rules/ }).click();
  const rules = page.getByRole('complementary', { name: 'Rules' });
  await expect(rules.getByRole('heading', { name: 'Scoring' })).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(rules).toBeHidden();
  await page.locator('body').press('r');
  await expect(rules).toBeVisible();
  await rules.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Scoring' }).click();
  await expect(rules.getByRole('heading', { name: 'Scoring' })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('rules-drawer.png') });

  // Drag the left edge: the drawer follows the pointer, between 360 px and 70% of the 1280 window, and remembers its width.
  const width = () => rules.evaluate((el) => el.getBoundingClientRect().width);
  expect(await width()).toBe(420);
  const handle = rules.getByRole('separator', { name: 'Rules width' });
  const drag = async (toX: number) => {
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(toX, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  };
  await drag(1280 - 700);
  expect(await width()).toBe(700);
  await page.screenshot({ path: test.info().outputPath('rules-dragged.png') });
  await drag(50);
  expect(await width()).toBe(896); // 70% of 1280
  await drag(1200);
  expect(await width()).toBe(360);
  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  expect(await width()).toBe(380);
  await page.reload();
  await page.getByRole('button', { name: /^Rules/ }).click();
  await expect.poll(width).toBe(380);
  await page.locator('body').press('r');
  await expect(rules).toBeHidden();
  // Typing an R into the name field is typing, not the shortcut.
  await page.getByLabel('Your name').fill('');
  await page.getByLabel('Your name').press('r');
  await expect(rules).toBeHidden();
});

test('a two-way Chow: C opens the picker, 2 sends the second version', async ({ page }) => {
  await page.goto('/?fixture=chow');
  const chow = page.getByRole('button', { name: /Chow/ });
  await expect(chow).toBeVisible();
  await page.keyboard.press('c');
  const picker = page.getByRole('group', { name: 'Choose a Chow' });
  const chis = await page.evaluate(() => window.__legal.filter((a) => a.type === 'chi'));
  await expect(picker.getByRole('button')).toHaveCount(chis.length);
  expect(await page.evaluate(() => window.__sent)).toEqual([]); // nothing sent before a version is picked

  await page.keyboard.press('2');
  expect(await page.evaluate(() => window.__sent)).toEqual([chis[1]]);
  await expect(picker).toBeHidden();
});

test('the normal app never runs the Chow fixture', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create room' })).toBeVisible();
  // The fixture plays up to 200 bot games when its code loads and sets window.__sent; that must only happen on ?fixture=chow.
  expect(await page.evaluate(() => '__sent' in window)).toBe(false);
});

test('4 friends: one creates a room, 3 join by its code, and all see the same table', async ({ browser }) => {
  const names = ['Host', 'Friend A', 'Friend B', 'Friend C'];
  // One browser context per player: each has its own sessionStorage, like 4 separate browsers.
  const pages = await Promise.all(names.map(async () => (await browser.newContext()).newPage()));
  pages.forEach(watchDiscards);
  const [host, ...friends] = pages;

  await host!.goto('/');
  await host!.getByLabel('Your name').fill(names[0]!);
  await host!.getByRole('button', { name: 'Create room' }).click();
  const code = (await host!.getByLabel(/^Room code [A-Z0-9]{5}$/).getAttribute('aria-label'))!.slice(-5);

  for (const [i, p] of friends.entries()) {
    await p.goto('/');
    await p.getByLabel('Your name').fill(names[i + 1]!);
    await p.getByLabel('Room code', { exact: true }).fill(code.toLowerCase()); // friends type it however they like
    await p.getByRole('button', { name: 'Join' }).click();
    // The 4th join starts the hand at once, so only the first two friends ever see the lobby.
    if (i < 2) await expect(p.getByLabel(`Room code ${code}`)).toBeVisible();
  }

  // The 4th join starts the hand by itself, with no bots.
  for (const [i, p] of pages.entries()) {
    await expect(p.getByLabel('Your hand'), names[i]).toBeVisible();
    for (const n of names) await expect(p.getByLabel(`Discards of ${n}`), `${names[i]} sees ${n}'s pond`).toBeAttached();
  }

  // Everyone plays until 4 tiles have been discarded, then all 4 tables must show the same ponds.
  const ponds = (p: Page) =>
    Promise.all(names.map((n) => p.getByLabel(`Discards of ${n}`).locator('[aria-label]').evaluateAll((ts) => ts.map((t) => t.getAttribute('aria-label')))));
  const total = async () => (await ponds(host!)).flat().length;
  while ((await total()) < 4 && !(await host!.getByRole('dialog', { name: 'End of hand' }).isVisible())) {
    await Promise.all(pages.map((p) => step(p)));
    await host!.waitForTimeout(150); // a test-side polling pause
  }
  const want = await ponds(host!);
  for (const [i, p] of friends.entries()) await expect.poll(() => ponds(p), `${names[i + 1]} sees the same ponds`).toEqual(want);
  await Promise.all(pages.map((p) => p.context().close()));
});

test('a duplicated tab takes the seat, the old tab stops and says so, and Play here takes it back', async ({ browser }) => {
  const one = await (await browser.newContext()).newPage();
  await one.goto('/');
  await one.getByLabel('Your name').fill('Twin');
  await one.getByRole('button', { name: 'Create room' }).click();
  const lobby = (p: Page) => p.getByLabel(/^Room code [A-Z0-9]{5}$/);
  await expect(lobby(one)).toBeVisible();

  // Chrome's "Duplicate tab" copies sessionStorage, so the copy holds the same session token.
  const token = await one.evaluate(() => sessionStorage.getItem('mahjong.token'));
  const two = await (await browser.newContext()).newPage();
  await two.addInitScript((t) => sessionStorage.setItem('mahjong.token', t!), token);
  await two.goto('/');
  await expect(lobby(two)).toBeVisible();

  const moved = (p: Page) => p.getByText("You're playing in another tab");
  await expect(moved(one)).toBeVisible();
  await one.waitForTimeout(3000); // longer than the 2 s reconnect: the old tab must not take the seat back by itself
  await expect(moved(one)).toBeVisible();
  await expect(lobby(two)).toBeVisible();

  await one.getByRole('button', { name: 'Play here' }).click();
  await expect(lobby(one)).toBeVisible();
  await expect(moved(two)).toBeVisible();
  await Promise.all([one, two].map((p) => p.context().close()));
});

test('a pasted room code with spaces keeps all 5 characters', async ({ page }) => {
  await page.goto('/');
  const code = page.getByLabel('Room code', { exact: true });
  await code.focus();
  await page.keyboard.insertText('  2v 4l5'); // a paste: one insertion, not key by key
  await expect(code).toHaveValue('2V4L5');
});
