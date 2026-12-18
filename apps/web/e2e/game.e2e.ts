import { expect, test, type Locator, type Page } from '@playwright/test';

/** In a live game the moment can pass (the hand ends, another player acts), so a click gives up after 1 s instead of waiting for the whole test timeout. */
const tryClick = (l: Locator) => l.click({ timeout: 1000 }).then(() => true, () => false);

/** One step of play: take any call offered, else pick a Chow version, else discard the selected tile. Returns true on a discard. */
const step = async (page: Page, name = NAME) => {
  const call = page.locator('[class*="_btn_"]:not(:disabled)').filter({ hasNotText: 'Pass' }).first();
  if (await call.isVisible().catch(() => false)) return void (await tryClick(call));
  const option = page.getByRole('group', { name: /^Choose/ }).getByRole('button').first();
  if (await option.isVisible().catch(() => false)) return void (await tryClick(option));
  const tile = page.getByLabel('Your hand').locator('button[aria-pressed="true"]:not(:disabled)');
  if (!(await tile.isVisible().catch(() => false))) return false;
  // The tile must land in my pond within 2 s. The server's bot would play my turn after 15 s, so without this a client whose clicks do nothing still finishes the game.
  const pond = page.getByLabel(`Discards of ${name}`).locator('[aria-label]');
  const before = await pond.count();
  if (!(await tryClick(tile))) return false;
  await expect(pond, 'my discard reached the server and came back').toHaveCount(before + 1, { timeout: 2000 });
  return true;
};

/** The longest name Home allows (20 characters), so the layout is checked at its worst. */
const NAME = 'Maximilian Wellingto';

test('a full game against 3 bots, then a new game', async ({ page }, info) => {
  await page.goto('/');
  await page.getByLabel('Your name').fill(NAME);
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByRole('button', { name: /with bots/ }).click();
  await expect(page.getByLabel('Your hand')).toBeVisible();

  const end = page.getByRole('dialog', { name: 'End of hand' });
  let steps = 0;
  let discards = 0;
  while (!(await end.isVisible())) {
    if (await step(page)) discards++;
    if (++steps === 20) {
      await page.screenshot({ path: info.outputPath('table-mid-game.png') });
    }
    await page.waitForTimeout(150); // a test-side polling pause; the game runs on the server's own clock
  }

  expect(discards, 'I discarded at least once, so the check above ran').toBeGreaterThan(0);
  await expect(end.getByRole('heading')).toHaveText(/ wins!$|^Draw game$/);
  await expect(end.locator('[class*="_row_"]').last()).toHaveCSS('opacity', '1'); // the rows have finished coming in
  // Each row is [seat plate, tiles]: no plate may run into its hand.
  const overlaps = await end.locator('[class*="_row_"]').evaluateAll((rows) =>
    rows.map((r) => r.children[0]!.getBoundingClientRect().right > r.children[1]!.getBoundingClientRect().left),
  );
  expect(overlaps).toEqual([false, false, false, false]);
  await page.screenshot({ path: info.outputPath('end-of-hand.png') });

  await end.getByRole('button', { name: 'New game' }).click();
  await expect(page.getByLabel('Your name')).toHaveValue(NAME);
  await page.getByRole('button', { name: 'Create room' }).click();
  await expect(page.getByRole('button', { name: /with bots/ })).toBeVisible(); // a fresh room, not "already in a room"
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
    await Promise.all(pages.map((p, i) => step(p, names[i])));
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
