import { expect, test, type Locator } from '@playwright/test';
import { layoutProblems, myDiscards, phone, startWithBots, watchDiscards } from './play';

// Phase 14: the table is landscape only on a phone.
test.describe('phone', () => {
  test.use(phone(750, 340));

  test('upright, the table says to turn the phone, with the clock still running; sideways, it plays by touch', async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    watchDiscards(page);
    await startWithBots(page, 'Phone');
    const cover = page.getByRole('region', { name: 'Turn your phone sideways' });
    const mine = page.getByLabel('Your hand').locator('button:not(:disabled)');
    await expect(cover).toBeHidden();
    // My first turn to discard: pass on calls until then.
    const pass = page.getByRole('button', { name: 'Pass' });
    while (!(await mine.first().isVisible())) {
      if (await pass.isVisible()) await pass.tap({ timeout: 1000 }).catch(() => {});
      await page.waitForTimeout(50); // test-side polling; the game runs on the server's clock
    }

    const secs = async (l: Locator) => parseInt((await l.getByLabel(/seconds left/).getAttribute('aria-label'))!);
    await page.waitForTimeout(1500); // let the clock run, so one that restarts on turning would show more
    const sideways = await secs(page.getByRole('main'));
    await page.setViewportSize({ width: 390, height: 664 });
    await expect(cover).toBeVisible();
    await page.waitForTimeout(200); // the page reacts to the turn a moment after the cover shows
    const clock = () => secs(cover);
    const before = await clock();
    expect(before, 'the same clock, not a new one').toBeLessThanOrEqual(sideways);
    await expect.poll(clock, 'the countdown runs while upright').toBeLessThan(before);
    // Nothing of the table can be tapped through it, not even the corner buttons.
    const box = await cover.boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: 390, height: 664 });
    expect(await page.evaluate(() => [...[...document.querySelectorAll('[class*="_corner_"] > button')].map((b) => { const r = b.getBoundingClientRect(); return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]; }), [5, 5], [195, 330], [195, 655]].every(([x, y]) => document.elementFromPoint(x!, y!)?.closest('section')?.ariaLabel === 'Turn your phone sideways'))).toBe(true);
    await page.screenshot({ path: info.outputPath('upright.png') });

    await page.setViewportSize({ width: 750, height: 340 });
    await expect(cover).toBeHidden();
    await expect.poll(() => layoutProblems(page)).toEqual([]);
    // One tap selects, a second tap discards.
    const first = mine.first();
    await first.tap();
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: info.outputPath('my-turn.png') });
    await first.tap();
    await expect.poll(() => myDiscards(page), 'my discard reached the server and came back').toBe(1);
  });

  for (const [w, h] of [[390, 664], [360, 600], [667, 320]] as const)
    test(`Home and Lobby fit at ${w}×${h}`, async ({ page }, info) => {
      await page.setViewportSize({ width: w, height: h });
      /** Buttons and fields that are off to the side or have something else on top of them. Home may scroll down. */
      const blocked = () => page.evaluate(() => [...(document.documentElement.scrollWidth > innerWidth ? [document.documentElement] : []), ...document.querySelectorAll('button, input, a, [class*="_plate_"]')].filter((el) => {
        el.scrollIntoView({ block: 'nearest' });
        const r = el.getBoundingClientRect();
        const hit = [r.left + 6, (r.left + r.right) / 2, r.right - 6].map((x) => document.elementFromPoint(x, (r.top + r.bottom) / 2));
        return hit.some((h) => !h || !(el === h || el.contains(h)));
      }).map((el) => el.getAttribute('aria-label') ?? el.textContent));
      await page.goto('/');
      await page.getByLabel('Your name').fill('Maximilian Wellingto');
      expect(await blocked()).toEqual([]);
      await page.screenshot({ path: info.outputPath(`home-${w}.png`) });
      await page.getByRole('button', { name: 'Create room' }).tap();
      await expect(page.getByRole('button', { name: /with bots/ })).toBeVisible();
      expect(await blocked()).toEqual([]);
      await page.screenshot({ path: info.outputPath(`lobby-${w}.png`) });
    });

  for (const [w, h] of [[667, 320], [844, 390], [390, 664], [360, 600]] as const)
    test(`Rules at ${w}×${h}: one row on top, the text gets the rest, every topic can be swiped to`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: w, height: h });
      await page.goto(w > h ? '/?fixture=chow' : '/');
      await page.getByRole('button', { name: 'Rules' }).tap();
      const drawer = page.getByRole('complementary', { name: 'Rules' });
      await expect(drawer).toBeVisible();
      const problems = () => drawer.evaluate((d) => {
        const out: string[] = [];
        const box = (el: Element) => el.getBoundingClientRect();
        const text = box(d.querySelector('[class*="_body_"]')!), close = box(d.querySelector('[aria-label="Close the rules"]')!);
        if (box(d).left < 0 || box(d).right > innerWidth) out.push('the drawer is off the screen');
        if (text.top > 60 || text.bottom < innerHeight - 1) out.push(`the text is at ${text.top}-${text.bottom}`);
        for (const b of d.querySelectorAll('button')) {
          const r = box(b);
          if (r.width < 44 || r.height < 44 || r.bottom > text.top) out.push(`${b.textContent}: ${r.width}×${r.height}, ends at ${r.bottom}`);
        }
        const topics = [...d.querySelectorAll('nav button')];
        for (const b of topics) {
          b.scrollIntoView({ inline: 'center' });
          const r = box(b);
          if (r.right > close.left || r.left < box(d.querySelector('h2')!).right) out.push(`can't swipe to ${b.textContent}`);
        }
        if (getComputedStyle(d.querySelector('nav')!).overflowX !== 'auto') out.push("a finger can't swipe the topics");
        topics[0]!.scrollIntoView({ inline: 'center' });
        return out;
      });
      await expect.poll(problems).toEqual([]);
      await page.screenshot({ path: info.outputPath(`rules-${w}.png`) });
      await drawer.getByRole('navigation').getByRole('button', { name: 'Scoring' }).tap();
      const title = drawer.getByRole('heading', { name: /^Scoring/ });
      await expect.poll(async () => (await title.boundingBox())!.y, 'the topic is at the top of the text').toBeLessThan(90);
      await drawer.getByRole('button', { name: 'Close the rules' }).tap();
      await expect(drawer).toBeHidden();
    });

  for (const [w, h] of [[667, 320], [750, 340], [844, 390], [915, 360]] as const)
    test(`a two-way Chow fits at ${w}×${h}: buttons stay tappable and the picker never covers the Gold`, async ({ page }, info) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/?fixture=chow');
      await page.getByRole('button', { name: /Chow/ }).tap();
      const picker = page.getByRole('group', { name: 'Choose a Chow' });
      await expect(picker).toBeVisible();
      await expect.poll(() => layoutProblems(page)).toEqual([]);
      const p = (await picker.boundingBox())!, gold = (await page.locator('[class*="_center_"]').boundingBox())!;
      expect(p.x >= gold.x + gold.width || p.y >= gold.y + gold.height, JSON.stringify({ p, gold })).toBe(true);
      expect(p.x >= 0 && p.x + p.width <= w, `picker on screen: ${JSON.stringify(p)}`).toBe(true);
      await page.screenshot({ path: info.outputPath(`chow-${w}x${h}.png`) });
      await picker.getByRole('button').nth(1).tap();
      const chis = await page.evaluate(() => window.__legal.filter((a) => a.type === 'chi'));
      expect(await page.evaluate(() => window.__sent)).toEqual([chis[1]]);
    });

  // Random deals rarely crowd every seat at once, so this view is rigged: 5 sets each, 8 flowers, long names, every button.
  for (const [w, h] of [[667, 320], [750, 340], [844, 390], [915, 360]] as const)
    test(`the fullest table fits at ${w}×${h}`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/?fixture=full');
      await expect(page.getByRole('button', { name: /Kong/ })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`full-${w}x${h}.png`) });
      await expect.poll(() => layoutProblems(page)).toEqual([]);
    });
});

test('a small desktop window keeps the desktop table, upright or not', async ({ page }) => {
  await page.goto('/?fixture=chow');
  await expect(page.getByLabel('Your hand')).toBeVisible();
  for (const size of [{ width: 600, height: 800 }, { width: 800, height: 400 }]) {
    await page.setViewportSize(size);
    expect((await page.getByRole('main').boundingBox())!.width).toBe(1280);
    await expect(page.getByLabel('Turn your phone sideways')).toHaveCount(0);
  }
});
