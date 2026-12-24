import { expect, test, type Page } from '@playwright/test';

// Phase 13: a browser is counted once, whatever page it opens.
/** Every POST /visits this page sends from now on. */
const visits = (page: Page) => {
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/visits')) sent.push(r.url()); });
  return sent;
};
const counted = (page: Page) => page.waitForResponse((r) => r.url().endsWith('/visits') && r.ok());
const note = (page: Page) => page.evaluate(() => localStorage.getItem('mahjong.visited'));
/** The visit is sent as the page starts, before the socket that lights this button up. */
const started = (page: Page) => expect(page.getByRole('button', { name: 'Create room' })).toBeEnabled();

test('a browser counts once, and another browser counts again', async ({ page, browser }) => {
  const sent = visits(page);
  await Promise.all([counted(page), page.goto('/')]);
  await expect.poll(() => note(page)).toBe('1');
  await page.reload();
  await started(page);
  expect(sent).toHaveLength(1);

  const other = await (await browser.newContext()).newPage();
  await Promise.all([counted(other), other.goto('/')]);
  await other.context().close();
});

test('a visit the server could not count is sent again next time', async ({ page }) => {
  const sent = visits(page);
  await page.route('**/visits', (r) => r.fulfill({ status: 500 }));
  await page.goto('/');
  await started(page);
  expect(sent).toHaveLength(1);
  expect(await note(page)).toBeNull();
  await page.unroute('**/visits');
  await Promise.all([counted(page), page.reload()]);
});

test('a shared replay link counts too', async ({ page }) => {
  await Promise.all([counted(page), page.goto('/?replay=none')]);
});
