import { expect, test, type Page } from '@playwright/test';

// 1920×1080 scales the 1280×720 stage by 1.5, where a slide measured in the wrong pixels overshoots.
test.use({ viewport: { width: 1920, height: 1080 } });

/** Create a bot game and pass on every call until it's my turn to discard. A hand that ends first starts a new game. */
const toMyTurn = async (page: Page) => {
  await page.goto('/');
  await page.getByLabel('Your name').fill('Motion');
  const start = async () => {
    await page.getByRole('button', { name: 'Create room' }).click();
    await page.getByRole('button', { name: /with bots/ }).click();
  };
  await start();
  const selected = page.getByLabel('Your hand').locator('button[aria-pressed="true"]:not(:disabled)');
  const end = page.getByRole('dialog', { name: 'End of hand' });
  while (!(await selected.isVisible())) {
    if (await end.isVisible()) {
      await end.getByRole('button', { name: 'New game' }).click();
      await start();
    }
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
    await new Promise<void>((done) => {
      const t0 = performance.now();
      const frame = () => {
        const j = ponds.findIndex((p, i) => p.children.length > before[i]!);
        if (j >= 0) {
          const b = ponds[j]!.children[before[j]!]!.getBoundingClientRect();
          frames.push({ x: b.left, y: b.top });
        }
        if (performance.now() - t0 < 600) requestAnimationFrame(frame);
        else done();
      };
      requestAnimationFrame(frame);
    });
    return { hand: { x: r.left, y: r.top }, frames };
  });

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('my discard slides from my hand to my pond and stays on screen, on a scaled table', async ({ page }) => {
  await toMyTurn(page);
  const { hand, frames } = await trackDiscard(page);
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
  await toMyTurn(page);
  const { frames } = await trackDiscard(page);
  expect(frames.length).toBeGreaterThan(5);
  expect(dist(frames[0]!, frames.at(-1)!), JSON.stringify(frames.slice(0, 4))).toBeLessThan(1);
});
