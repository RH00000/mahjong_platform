import { expect, test } from '@playwright/test';

test('a posted link has a title, a description and a picture that loads at the size it says', async ({ page, request }) => {
  // Read from the raw HTML: the sites that make previews don't run the page's JavaScript.
  const html = await (await request.get('/')).text();
  const tag = (name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]+)"`).exec(html)?.[1] ?? `no ${name}`;
  expect(tag('og:title')).toBe('Xiamen Mahjong');
  expect(tag('og:description')).toContain('friends or bots');
  expect(tag('description')).toBe(tag('og:description'));
  expect(tag('twitter:card')).toBe('summary_large_image');
  // The address is the live site's, so load the same file from here.
  const site = tag('og:url');
  expect(site).toMatch(/^https:\/\/.+\/$/);
  expect(tag('og:image').startsWith(site), 'a full address on the live site').toBe(true);
  await page.goto('/');
  const size = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight].map(String);
  }, `/${tag('og:image').slice(site.length)}`);
  expect(size).toEqual([tag('og:image:width'), tag('og:image:height')]);
});
