import { expect, test } from '@playwright/test';
import { phone } from './play';

for (const [where, use] of [['desktop', {}], ['phone upright', phone(390, 664)], ['phone sideways', phone(667, 320)]] as const) test.describe(where, () => {
  test.use(use);
  test('a friend opens the invite link, types a name, and is in the room', async ({ page, browser }, info) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await page.getByLabel('Your name').fill('Host');
    await page.getByRole('button', { name: 'Create room' }).click();
    const code = (await page.getByLabel(/^Room code [A-Z0-9]{5}$/).getAttribute('aria-label'))!.slice(-5);
    await page.getByRole('button', { name: 'Copy invite link' }).click();
    await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());

    const friend = await (await browser.newContext(use)).newPage();
    await friend.goto(link);
    await expect(friend.getByLabel('Room code', { exact: true })).toHaveValue(code);
    const invited = friend.getByText('Enter your name to join this room');
    await expect(invited).toBeVisible();
    await friend.evaluate(() => document.fonts.ready);
    await friend.screenshot({ path: info.outputPath('invited.png') });
    // The message fits the space kept for it: nothing moves when it goes away.
    const top = () => friend.getByLabel('Your name').evaluate((el) => el.getBoundingClientRect().top + scrollY);
    const before = await top();
    await friend.getByLabel('Room code', { exact: true }).fill('');
    await expect(invited).toHaveCount(0);
    expect(await top(), 'nothing moved').toBe(before);
    await friend.getByLabel('Room code', { exact: true }).fill(code);
    await friend.getByLabel('Your name').fill('Friend');
    await expect(friend.getByText('Press Join to enter this room')).toBeVisible();
    await friend.getByRole('button', { name: 'Join' }).click();
    await expect(friend.getByLabel(`Room code ${code}`)).toBeVisible();
    await expect(page.getByText('Friend', { exact: true }), 'the host sees them sit down').toBeVisible();
    expect(new URL(friend.url()).search, 'the used code is gone from the address').toBe('');

    await expect(page.getByRole('button', { name: 'Copy invite link' })).toBeVisible(); // back from "Link copied": the longer label
    // Both buttons are on the screen and clear of every seat.
    const problems = await page.evaluate(() => [...document.querySelectorAll('section button')].filter((b) => {
      const r = b.getBoundingClientRect();
      const corners = [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4]];
      return corners.some(([x, y]) => !b.contains(document.elementFromPoint(x!, y!)));
    }).map((b) => b.textContent));
    await page.screenshot({ path: info.outputPath('lobby.png') });
    expect(problems, 'buttons cut off or covered').toEqual([]);
    await friend.context().close();
  });
});

test('an invite to a room that closed says so, and Create room still works', async ({ page }) => {
  await page.goto('/?room=ZZZZZ');
  await page.getByLabel('Your name').fill('Late');
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByText('no room with that code')).toBeVisible();
  await page.getByRole('button', { name: 'Create room' }).click();
  await expect(page.getByLabel(/^Room code [A-Z0-9]{5}$/)).toBeVisible();
});
