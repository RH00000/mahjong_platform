import { chooseAction, viewFor } from '@mahjong/engine';
import type { ServerMsg } from '@mahjong/server/src/protocol';
// A relative path: Playwright compiles TypeScript only outside node_modules, and the package link lives inside it.
import { replay } from '../../server/src/replay';
import type { FinishedGame } from '@mahjong/server/src/store';
import { expect, test } from '@playwright/test';
import { SERVER_PORT } from '../playwright.config';

/** Plays one hand (me + 3 bots, each of my moves picked by the bot) straight over the socket. */
const playBotGame = (name: string) =>
  new Promise<void>((done, fail) => {
    const ws = new WebSocket(`ws://localhost:${SERVER_PORT}`);
    ws.onerror = () => fail(new Error('no game server'));
    ws.onopen = () => ws.send(JSON.stringify({ type: 'create', name }));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMsg;
      if (m.type === 'joined') ws.send(JSON.stringify({ type: 'fillBots' }));
      if (m.type === 'state' && m.view.phase.kind === 'over') return (ws.close(), done());
      if (m.type === 'state' && m.view.legal.length) {
        const { seat: _, ...action } = chooseAction(m.view);
        ws.send(JSON.stringify({ type: 'act', seq: m.seq, action }));
      }
    };
  });

test('a finished game is listed on Home and replays move by move', async ({ page }) => {
  const name = `Replay ${Date.now() % 100000}`;
  await playBotGame(name);

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Recent games' }).getByRole('link', { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(/\?replay=[0-9a-f-]{36}$/);
  const count = page.getByText(/^Move \d+ \/ \d+$/);
  await expect(count).toHaveText(/^Move 1 \//);

  // What the page should show, worked out here from the same saved game.
  const id = page.url().split('=')[1]!;
  const game = (await (await fetch(`http://localhost:${SERVER_PORT}/games/${id}`)).json()) as FinishedGame;
  const { frames } = replay(game.seed, game.actions);
  const K = 8; // move 9
  expect(frames.length, 'the hand is long enough for this test').toBeGreaterThan(K);
  const st = frames[K]!.state;

  // The ponds hold exactly that move's discards.
  const discards = page.locator('[aria-label^="Discards of"] [aria-label]');
  await expect(discards).toHaveCount(0);
  for (let i = 0; i < K; i++) await page.getByRole('button', { name: 'Next move' }).click();
  await expect(count).toHaveText(new RegExp(`^Move ${K + 1} /`));
  await expect(discards).toHaveCount(st.players.reduce((n, p) => n + p.discards.length, 0));

  // Watch from seat 1: the table turns to that chair (its wind badge carries "you", and its hand is face up).
  await page.getByRole('group', { name: 'Watch from' }).getByRole('button').nth(1).click();
  const you = page.locator('[class*="_plate_"]', { hasText: 'you' });
  await expect(you.locator('[title="Seat wind"]')).toHaveText('東南西北'[(1 - st.banker + 4) % 4]!);
  await expect(page.getByLabel('Your hand').locator('button')).toHaveCount(viewFor(st, 1).hand.length);
  await expect(count).toHaveText(new RegExp(`^Move ${K + 1} /`)); // same move, new chair

  // Play runs to the end of the hand, then one step back closes the end panel again.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const end = page.getByRole('dialog', { name: 'End of hand' });
  await expect(end).toBeVisible({ timeout: 120_000 });
  const total = (await count.first().textContent())!.split('/ ')[1];
  await expect(count.first()).toHaveText(`Move ${total} / ${total}`);
  await end.getByRole('button', { name: 'Previous move' }).click();
  await expect(end).toBeHidden();

  await page.getByRole('button', { name: 'Exit' }).click();
  await expect(page.getByLabel('Your name')).toBeVisible();
});

test('an unknown replay id says so', async ({ page }) => {
  await page.goto('/?replay=00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('status')).toHaveText('No finished game with that id.');
});
