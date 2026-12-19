import { expect, test, type Page } from '@playwright/test';

// 1920×1080 scales the 1280×720 stage by 1.5, where a slide measured in the wrong pixels overshoots.
test.use({ viewport: { width: 1920, height: 1080 } });

/** Create a bot game and pass on every call until it's my turn to discard. A hand that ends first goes on to the next. */
const toMyTurn = async (page: Page) => {
  await page.goto('/');
  await page.getByLabel('Your name').fill('Motion');
  const start = async () => {
    await page.getByRole('button', { name: 'Create room' }).click();
    await page.getByRole('button', { name: /with bots/ }).click();
  };
  await start();
  await nextTurn(page);
};

/** Pass on every call until it's my turn to discard. A hand that ends first goes on to the next. */
const nextTurn = async (page: Page) => {
  const selected = page.getByLabel('Your hand').locator('button[aria-pressed="true"]:not(:disabled)');
  const end = page.getByRole('dialog', { name: 'End of hand' });
  while (!(await selected.isVisible())) {
    if (await end.isVisible()) await end.getByRole('button', { name: 'Next hand' }).click({ timeout: 1000 }).catch(() => {});
    const pass = page.getByRole('button', { name: /Pass/ });
    // isVisible first: isEnabled would wait for a Pass button, and my own turn has none.
    if ((await pass.isVisible()) && (await pass.isEnabled())) await pass.click().catch(() => {});
    await page.waitForTimeout(50); // test-side polling; the game runs on the server's clock
  }
};

/** Discard the selected tile and record where the new pond tile is drawn on each frame. */
const trackDiscard = (page: Page) =>
  page.evaluate(async () => {
    const tile = document.querySelector('[aria-label="Your hand"] button[aria-pressed="true"]:not(:disabled)') as HTMLButtonElement;
    const r = tile.firstElementChild!.getBoundingClientRect();
    const ponds = [...document.querySelectorAll('[aria-label^="Discards of"]')];
    const before = ponds.map((p) => p.children.length);
    tile.click();
    const frames: { x: number; y: number }[] = [];
    let claimed = false;
    await new Promise<void>((done) => {
      const t0 = performance.now();
      const frame = () => {
        const j = ponds.findIndex((p, i) => p.children.length > before[i]!);
        // The bots play fast in these tests, so one may call my tile out of the pond while it's watched.
        if (frames.length && j < 0) claimed = true;
        if (claimed) return done();
        if (j >= 0) {
          const b = ponds[j]!.children[before[j]!]!.getBoundingClientRect();
          frames.push({ x: b.left, y: b.top });
        }
        if (performance.now() - t0 < 600) requestAnimationFrame(frame);
        else done();
      };
      requestAnimationFrame(frame);
    });
    return { hand: { x: r.left, y: r.top }, frames, claimed };
  });

/** Watch my discard; if a bot calls it mid-watch, try again on my next turn. */
const discardWatched = async (page: Page) => {
  await toMyTurn(page);
  for (let i = 0; ; i++) {
    const r = await trackDiscard(page);
    if (!r.claimed) return r;
    expect(i, 'a discard nobody called within 5 tries').toBeLessThan(4);
    await nextTurn(page);
  }
};

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('my discard slides from my hand to my pond and stays on screen, on a scaled table', async ({ page }) => {
  const { hand, frames } = await discardWatched(page);
  const first = frames[0]!, last = frames.at(-1)!;
  expect(frames.length, 'frames seen').toBeGreaterThan(5);
  for (const f of frames) {
    expect(f.x, `frame at ${JSON.stringify(f)}`).toBeGreaterThanOrEqual(0);
    expect(f.x).toBeLessThanOrEqual(1920);
    expect(f.y).toBeGreaterThanOrEqual(0);
    expect(f.y).toBeLessThanOrEqual(1080);
  }
  expect(dist(first, hand), 'starts near my hand tile').toBeLessThan(dist(first, last) / 2);
  expect(dist(last, frames.at(-2)!), 'comes to rest').toBeLessThan(1);
});

test('with reduced motion, my discard lands in the pond without travelling', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { frames } = await discardWatched(page);
  expect(frames.length).toBeGreaterThan(5);
  expect(dist(frames[0]!, frames.at(-1)!), JSON.stringify(frames.slice(0, 4))).toBeLessThan(1);
});
