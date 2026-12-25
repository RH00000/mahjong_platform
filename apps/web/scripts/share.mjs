// Draws public/share.jpg, the picture shown when someone posts the link. It uses the app's own fonts, colors and tiles. Run: pnpm --filter @mahjong/web share
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const web = new URL('../', import.meta.url);
const css = ['node_modules/@fontsource/alfa-slab-one/index.css', 'node_modules/@fontsource/rubik/500.css', 'node_modules/@fontsource/zcool-qingke-huangyou/index.css', 'src/tokens.css', 'src/tiles/Tile.module.css'];
const hand = ['Sou3', 'Sou4', 'Sou5', 'Hatsu', 'Hatsu', 'Hatsu', 'Chun', 'Pin4']; // the last one is the Gold
const html = `<!DOCTYPE html>${css.map((f) => `<link rel="stylesheet" href="/${f}">`).join('')}
<style>
  body { min-width: 0; min-height: 0; padding: 62px 80px; --tile-w: 120px; }
  h1 { margin: 0; font: 400 112px/1.05 var(--font-display); white-space: nowrap; }
  p { margin: 18px 0 0; font-size: 40px; color: var(--cream-muted); }
  .hz { font: 400 56px/1 var(--font-hanzi); color: var(--cream); }
  .hand { display: flex; justify-content: space-between; margin-top: 84px; }
  .gold::after { --badge: 44px; }
</style>
<h1>Xiamen Mahjong</h1>
<p><span class="hz">厦门麻将</span> · Play with friends or bots</p>
<div class="hand">${hand.map((t, i) => `<span class="tile ${i === hand.length - 1 ? 'gold' : ''}"><img src="/src/tiles/faces/${t}.svg"></span>`).join('')}</div>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
page.on('requestfailed', (r) => { throw new Error(`missing: ${r.url()}`); });
// A made-up address that serves this folder, so the fonts and tiles load without a dev server.
await page.route('http://web/**', (r) => {
  const { pathname } = new URL(r.request().url());
  return pathname === '/' ? r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : r.fulfill({ path: fileURLToPath(new URL(`.${pathname}`, web)) });
});
await page.goto('http://web/', { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: fileURLToPath(new URL('public/share.jpg', web)), type: 'jpeg', quality: 90 });
await browser.close();
