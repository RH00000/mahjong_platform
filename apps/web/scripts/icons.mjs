// Phase 12: render public/favicon.svg to the home-screen PNGs. Run: pnpm --filter @mahjong/web icons
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const pub = new URL('../public/', import.meta.url);
// Phones round the corners themselves, so the PNGs fill the whole square.
const svg = readFileSync(new URL('favicon.svg', pub), 'utf8').replace('rx="14"', 'rx="0"');

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
  await page.screenshot({ path: fileURLToPath(new URL(name, pub)) });
}
await browser.close();
