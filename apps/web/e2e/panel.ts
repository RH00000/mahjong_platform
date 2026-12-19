/** Reads the end-of-hand panel and checks it against the engine's replay of that hand. Shared by the game and replay tests. */
import type { HandReplay } from '../../server/src/replay';
import { expect, type Locator } from '@playwright/test';

export interface Shown {
  hand: string;
  /** One per row: the row's seat wind (東南西北), and its change and stack as shown. */
  rows: { wind: string; delta: string | null; stack: string | null }[];
  /** The tally strip: each item's number in order, the first item's label, and the whole text. Null when there's none (a draw). */
  tally: { nums: string[]; baseLabel: string; text: string } | null;
  note: string;
}

/** The text of anything on the panel that reaches past its left or right edge (a long hand once pushed the totals out). */
export const spill = (end: Locator) =>
  end.evaluate((d) => {
    const p = d.getBoundingClientRect(); // the dialog is the panel itself
    return [...d.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > p.right + 0.5 || r.left < p.left - 0.5); }).map((e) => e.textContent).slice(0, 3);
  });

/** Rigged: give the first row 8 extra sets of 3 (more than any real hand has) and check the row still wraps inside the panel. */
export const expectNoSpillWhenLong = async (end: Locator) => {
  await end.evaluate((d) => {
    const tiles = d.querySelector('[class*="_tiles_"]')!;
    const tile = tiles.querySelector('[class*="_hand_"] > *')!;
    for (let m = 0; m < 8; m++) {
      const set = document.createElement('span');
      set.dataset.pad = '';
      set.style.display = 'flex';
      for (let i = 0; i < 3; i++) set.append(tile.cloneNode(true));
      tiles.append(set);
    }
  });
  expect(await spill(end), 'a very long row still fits the panel').toEqual([]);
  await end.evaluate((d) => d.querySelectorAll('[data-pad]').forEach((x) => x.remove()));
};

export const readPanel = async (end: Locator): Promise<Shown> => {
  await expect(end.locator('[class*="_row_"]').last()).toHaveCSS('opacity', '1'); // the rows have finished coming in
  expect(await spill(end), 'content past the panel edge').toEqual([]);
  const rows = await end.locator('[class*="_row_"]:not([class*="_cols_"])').evaluateAll((rs) =>
    rs.map((r) => ({
      wind: r.querySelector('[title="Seat wind"]')!.textContent!,
      delta: r.querySelector('[aria-label$=" this hand"]')?.textContent ?? null,
      stack: r.querySelector('[aria-label$=" stack"]')?.textContent ?? null,
    })),
  );
  const score = end.getByLabel('Score');
  const tally = (await score.count())
    ? await score.evaluate((t) => ({
        nums: [...t.querySelectorAll('[class*="_chip_"] > b')].map((b) => b.textContent!),
        baseLabel: t.querySelector('[class*="_chip_"] > span')!.textContent!,
        text: t.textContent!,
      }))
    : null;
  return { hand: (await end.getByText(/^Hand \d+ ·/).textContent())!, rows, tally, note: (await end.locator('[class*="_note_"]').allTextContents()).join('') }; // none on the replay page
};

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

/**
 * Every number on the panel, seat by seat, against the replayed hand. `streak`: the banker's streak this hand was played at.
 * `live`: the live panel's footer says the next hand's base; the replay page has its controls there instead.
 */
export const expectPanel = (p: Shown, i: number, h: HandReplay, streak: number, live: boolean) => {
  const where = `hand ${i + 1}`;
  const o = h.outcome!;
  const banker = h.state.banker;
  expect(p.hand, where).toMatch(new RegExp(`^Hand ${i + 1} ·`));
  // A row's wind badge says its seat: 東 is the banker, then 南西北 in seat order.
  const bySeat = p.rows.map((r) => ({ ...r, seat: (banker + '東南西北'.indexOf(r.wind)) % 4 }));
  expect(bySeat.map((r) => r.seat).sort(), `${where}: one row per seat`).toEqual([0, 1, 2, 3]);
  for (const r of bySeat) {
    expect(r.delta, `${where}, seat ${r.seat}: this hand`).toBe(signed(o.delta[r.seat]!));
    expect(r.stack, `${where}, seat ${r.seat}: stack`).toBe(String(o.match.stacks[r.seat]));
  }
  const s = o.score;
  if (!s) expect(p.tally, `${where}: a draw has no tally`).toBeNull();
  else {
    // The base worked out here from rules.md, not read back from the engine: 8, or 16 doubling per stay for the banker.
    const base = s.winner === banker ? 16 * 2 ** (streak - 1) : 8;
    expect(p.tally!.nums, `${where}: base, then each 水 item`).toEqual([String(base), ...s.reasons.map((r) => String(r.shui))]);
    expect(p.tally!.baseLabel, where).toBe(s.winner === banker ? 'banker base' : 'base');
    expect(p.tally!.text, `${where}: multiplier and pay`).toContain(`) × ${s.multiplier}`);
    expect(p.tally!.text, where).toMatch(new RegExp(`= ${s.pay}$`));
  }
  const m = o.match;
  if (live && !m.over) expect(p.note, `${where}: next hand`).toMatch(new RegExp(`, base ${16 * 2 ** (m.bankerStreak - 1)}\\.$`));
};

/** The banker's streak each hand was played at: 1, then +1 on a banker win or draw, else back to 1. */
export const streaks = (hands: HandReplay[]): number[] => {
  let k = 1;
  return hands.map((h) => {
    const at = k;
    const w = h.outcome!.score?.winner ?? null;
    k = w === null || w === h.state.banker ? k + 1 : 1;
    return at;
  });
};
