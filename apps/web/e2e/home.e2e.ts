import { expect, test } from '@playwright/test';
import { phone } from './play';

// Found in the first match on a phone: with no name, Join was greyed out and nothing said why.
for (const [where, use] of [['desktop', {}], ['phone upright', phone(390, 664)], ['phone sideways', phone(667, 320)]] as const) test.describe(where, () => {
  test.use(use);
  test('Join and Create room say what is missing and go to that box', async ({ page }, info) => {
    const sent: string[] = [];
    page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => sent.push(String(payload))));
    await page.goto('/');
    const name = page.getByLabel('Your name'), code = page.getByLabel('Room code', { exact: true });
    const join = page.getByRole('button', { name: 'Join' }), create = page.getByRole('button', { name: 'Create room' });
    const askName = page.getByText('Enter your name first'), askCode = page.getByText('Enter the 5-character room code');
    await expect(create).toBeEnabled({ timeout: 5000 }); // connected
    await expect(join).toBeEnabled({ timeout: 1000 });
    await expect(askName).toHaveCount(0);
    // On the page, not in the window: a short phone scrolls down to reach Join.
    const places = () => page.evaluate(() => [...document.querySelectorAll('form input, form button')].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height]; }));
    await page.evaluate(() => document.fonts.ready); // the title wraps differently once its font is in
    const before = await places();

    await code.fill('ABCDE');
    await join.click();
    await expect(name).toBeFocused();
    await expect(askName).toBeInViewport({ ratio: 1 });
    expect(await askName.evaluate((el) => { const r = el.getBoundingClientRect(); return [0.02, 0.2, 0.4, 0.6, 0.8, 0.98].every((k) => el.contains(document.elementFromPoint(r.left + r.width * k, (r.top + r.bottom) / 2))); }), 'nothing covers the message (Rules is in that corner)').toBe(true);
    await page.screenshot({ path: info.outputPath('no-name.png') });
    expect(await places(), 'nothing moved').toEqual(before);

    await name.fill('Ann');
    await expect(askName).toHaveCount(0);
    await name.fill('   '); // only spaces is no name
    await create.click();
    await expect(name).toBeFocused();
    await expect(askName).toBeVisible();

    await name.fill('Ann');
    await code.fill('AB');
    await join.click();
    await expect(code).toBeFocused();
    await expect(askCode).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('no-code.png') });
    expect(await places(), 'nothing moved').toEqual(before);
    expect(sent, 'nothing was sent to the server').toEqual([]);

    // Filled in, Join goes through: the server answers that there's no such room.
    await code.fill('ABCDE');
    await expect(askCode).toHaveCount(0);
    await join.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(JSON.parse(sent[0]!)).toEqual({ type: 'join', code: 'ABCDE', name: 'Ann' });
  });
});

for (const [where, use] of [['desktop', {}], ['phone upright', phone(390, 664)], ['phone sideways', phone(667, 320)]] as const) test.describe(where, () => {
  test.use(use);
  test('a recent game with 4 long names keeps its row the same size as the others', async ({ page }, info) => {
    const game = (id: string, names: string[]) => ({ id, players: names.map((name) => ({ name, bot: false })), finishedAt: '2026-12-24T22:41:00.000Z' });
    const open = async (games: object[]) => {
      await page.goto('/');
      await page.evaluate((g) => localStorage.setItem('mahjong.recent', g), JSON.stringify(games));
      await page.reload();
      await page.evaluate(() => document.fonts.ready);
      return page.getByRole('navigation', { name: 'Recent games' }).getByRole('link').evaluateAll((rows) =>
        rows.map((r) => { const { left, right } = r.getBoundingClientRect(); return [left, right]; }));
    };
    const [short] = await open([game('a', ['Ann', 'Ben', 'Cat', 'Dan'])]);
    const long = await open([game('a', ['Ann', 'Ben', 'Cat', 'Dan']), game('b', Array(4).fill('Maximilian Wellingto'))]);
    await page.screenshot({ path: info.outputPath('long-names.png'), fullPage: true });
    expect(long, 'left and right edge of each row').toEqual([short, short]);
  });
});
