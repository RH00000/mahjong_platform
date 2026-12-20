import { expect, test } from '@playwright/test';

// Phase 12: until full mobile (Phase 14), a phone gets a notice instead of a desktop table running off the screen.
const notice = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Continue anyway' });

for (const [name, size] of [['portrait phone', { width: 390, height: 844 }], ['landscape phone', { width: 844, height: 390 }]] as const) {
  test(`${name}: the notice says it's played on a computer; Continue anyway goes home and lasts the session`, async ({ page }, info) => {
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(page.getByText('Open this link on a computer.')).toBeVisible();
    // Nothing of it is cut off or needs a sideways scroll on the phone.
    const box = await page.getByRole('main').evaluate((m) => ({ sw: m.scrollWidth, cw: m.clientWidth }));
    expect(box.sw).toBeLessThanOrEqual(box.cw);
    await page.screenshot({ path: info.outputPath(`notice-${size.width}x${size.height}.png`) });

    await notice(page).click();
    await expect(page.getByLabel('Your name')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Your name')).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
  });
}

test('a desktop window never sees the notice', async ({ page }) => {
  await page.goto('/'); // the config's 1280×720
  await expect(page.getByLabel('Your name')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});
