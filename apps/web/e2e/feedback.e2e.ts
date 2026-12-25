import { expect, test, type Page } from '@playwright/test';
import { phone } from './play';

/** Pairs that touch, among the title's words and the two corner buttons, plus any button that is off the screen. */
const clashes = (page: Page) => page.evaluate(() => {
  const words = document.createRange();
  words.selectNodeContents(document.querySelector('h1')!); // the letters, not the heading's box
  const buttons = [...document.querySelectorAll('[class*="_corner_"] > *')].map((el) => ({ name: el.textContent!, r: el.getBoundingClientRect() }));
  const all = [...[...words.getClientRects()].map((r) => ({ name: 'title', r })), ...buttons];
  const out = buttons.filter(({ r }) => r.left < 0 || r.right > innerWidth || r.top < 0).map((b) => `${b.name} is off the screen`);
  all.forEach((a, i) => all.slice(i + 1).forEach((b) => {
    if (a.name === b.name) return;
    if (a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom) out.push(`${a.name} touches ${b.name}`);
  }));
  return out;
});

for (const [where, use] of [
  ['desktop', {}], ['phone sideways', phone(667, 320)], ['phone upright', phone(390, 664)], ['narrow phone', phone(360, 640)], ['smallest phone', phone(320, 568)],
] as const) test.describe(where, () => {
  test.use(use);
  test('Feedback on Home opens a new GitHub issue in its own tab, and is not shown in a room', async ({ page, context }, info) => {
    await context.route('https://github.com/**', (r) => r.fulfill({ body: 'github' })); // no real visit from a test
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create room' })).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    const link = page.getByRole('link', { name: 'Feedback' });
    await expect(link).toBeVisible();
    await page.screenshot({ path: info.outputPath('feedback.png') });
    expect(await clashes(page)).toEqual([]);

    const [tab] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await expect(tab).toHaveURL('https://github.com/RH00000/mahjong_platform/issues/new');
    await tab.close();

    await page.getByLabel('Your name').fill('Ann');
    await page.getByRole('button', { name: 'Create room' }).click();
    await expect(page.getByLabel(/^Room code [A-Z0-9]{5}$/)).toBeVisible();
    await expect(link).toHaveCount(0);
  });
});
