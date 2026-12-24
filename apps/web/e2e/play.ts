import { expect, type Locator, type Page } from '@playwright/test';

/** In a live game the moment can pass (the hand ends, another player acts), so a click gives up after 1 s instead of waiting for the whole test timeout. */
export const tryClick = (l: Locator) => l.click({ timeout: 1000 }).then(() => true, () => false);

/**
 * How many of my own discards the server has sent back, counted from the page's socket.
 * Not from my pond: the next seat can claim the tile out of it before a check looks (phase 12, a CI failure).
 * Call it before the page opens its socket.
 */
const mine = new WeakMap<Page, { n: number }>();
export const watchDiscards = (page: Page) => {
  const c = { n: 0 };
  mine.set(page, c);
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    const m = JSON.parse(String(payload)) as { type: string; event?: { type: string; seat?: number } | null; view?: { seat: number } };
    if (m.type === 'state' && m.event?.type === 'discard' && m.event.seat === m.view?.seat) c.n++;
  }));
};

export const myDiscards = (page: Page) => mine.get(page)!.n;

/** One step of play: take any call offered, else pick a Chow version, else discard the selected tile. Returns true on a discard. */
export const step = async (page: Page) => {
  const call = page.locator('[class*="_btn_"]:not(:disabled)').filter({ hasNotText: 'Pass' }).first();
  if (await call.isVisible().catch(() => false)) return void (await tryClick(call));
  const option = page.getByRole('group', { name: /^Choose/ }).getByRole('button').first();
  if (await option.isVisible().catch(() => false)) return void (await tryClick(option));
  const tile = page.getByLabel('Your hand').locator('button[aria-pressed="true"]:not(:disabled)');
  if (!(await tile.isVisible().catch(() => false))) return false;
  // The server must send my discard back within 2 s. Its bot would play my turn after 20 s, so without this a client whose clicks do nothing still finishes the game.
  const c = mine.get(page)!;
  const before = c.n;
  if (!(await tryClick(tile))) return false;
  await expect.poll(() => c.n, { message: 'my discard reached the server and came back', timeout: 2000 }).toBe(before + 1);
  return true;
};

/** Phase 14: a phone, as the browser reports it (touch, coarse pointer). Sizes are what's left beside the notch and under the browser's bars. */
export const phone = (width: number, height: number) => ({ viewport: { width, height }, hasTouch: true, isMobile: true });

/** Home to a table with 3 bots. */
export const startWithBots = async (page: Page, name: string) => {
  await page.goto('/');
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByRole('button', { name: /with bots/ }).click();
  await expect(page.getByLabel('Your hand')).toBeAttached();
};

/**
 * What's wrong with the phone table right now: parts off the screen, parts on top of each other, buttons under 44 px.
 * The Chow picker is left out: it's a popup, over the table on purpose.
 * Run it with reduced motion, so no tile is caught mid-slide.
 */
export const layoutProblems = (page: Page) =>
  page.evaluate(() => {
    const parts: [string, string][] = [
      ['my tile', '[aria-label="Your hand"] button'], ['my melds', '[class*="_myRow_"] [class*="_meld_"]'],
      ['my plate', '[class*="_me_"] > *'], ['pond tile', '[aria-label^="Discards of"] > *'],
      ['seat', '[class*="_seat_"] > *'], ['gold', '[class*="_center_"]'],
      ['action', '[class*="_actionBar_"] [class*="_btn_"], [class*="_actionBar_"] [role="status"], [class*="_actionBar_"] [class*="_timer_"], [class*="_actionBar_"] [class*="_slim_"] > *'], ['corner', '[class*="_corner_"] > button'], ['Banker', ':is([class*="_left_"], [class*="_right_"]) [class*="_banker_"]'],
    ];
    const boxes = parts.flatMap(([name, sel]) => [...document.querySelectorAll(sel)].map((el) => ({ name, el, r: el.getBoundingClientRect() })).filter(({ el, r }) => r.width > 0 && r.height > 0 && +getComputedStyle(el).opacity > 0.05)); // a tile's entry starts one frame off to the side, invisible
    const out: string[] = [];
    const at = (b: (typeof boxes)[number]) => `${b.name} "${(b.el.getAttribute('aria-label') ?? b.el.textContent ?? '').slice(0, 20)}" [${[b.r.left, b.r.top, b.r.right, b.r.bottom].map(Math.round)}]`;
    boxes.forEach((x, i) => {
      if (x.r.left < -1 || x.r.top < -1 || x.r.right > innerWidth + 1 || x.r.bottom > innerHeight + 1) out.push(`off screen: ${at(x)}`);
      for (const y of boxes.slice(i + 1))
        if (Math.min(x.r.right, y.r.right) - Math.max(x.r.left, y.r.left) > 1 && Math.min(x.r.bottom, y.r.bottom) - Math.max(x.r.top, y.r.top) > 1) out.push(`overlap: ${at(x)} and ${at(y)}`);
    });
    // Hand tiles are the exception (DESIGN.md): 42px before the stage's scale.
    for (const el of document.querySelectorAll<HTMLElement>('[class*="_corner_"] > button, [class*="_actionBar_"] button')) {
      const r = el.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) out.push(`too small to tap: ${el.textContent} ${r.width}×${r.height}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('[aria-label="Your hand"] button')) if (el.offsetWidth < 42) { out.push(`hand tile ${el.offsetWidth} wide`); break; }
    for (const name of ['my tile', 'my plate', 'seat', 'gold', 'corner']) if (!boxes.some((b) => b.name === name)) out.push(`no ${name} found: was a class renamed?`);
    for (const plate of document.querySelectorAll('main [class*="_plate_"]')) {
      const [wind, name] = [...plate.children].map((el) => el.getBoundingClientRect());
      if (wind!.right > name!.left) out.push(`the seat wind isn't left of the name: ${plate.textContent}`);
    }
    return out;
  });
