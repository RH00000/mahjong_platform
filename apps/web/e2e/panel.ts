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
  // On a phone the points have their own strip, above the hands.
  const strip = end.locator('[class*="_points_"] > *');
  const rows = await ((await strip.count()) ? strip : end.locator('[class*="_row_"]:not([class*="_cols_"])')).evaluateAll((rs) =>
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

/** Phase 14, "result first" on a phone: what's wrong with the panel as it opens, before any scrolling. */
export const phonePanelProblems = (end: Locator) =>
  end.evaluate((d) => {
    const out: string[] = [];
    const one = (sel: string) => d.querySelector(sel);
    const body = one('[class*="_body_"]')!.getBoundingClientRect();
    const within = (el: Element | null | undefined, r: DOMRect, what: string) => {
      const b = el?.getBoundingClientRect();
      if (b && (b.top < r.top - 1 || b.bottom > r.bottom + 1 || b.left < r.left - 1 || b.right > r.right + 1)) out.push(`${what} isn't in view`);
    };
    within(d, new DOMRect(0, 0, innerWidth, innerHeight), 'the panel');
    within(one('[class*="_points_"]'), body, 'the points');
    within(one('[aria-label="Score"]'), body, 'the score');
    // Only a score with many items may push the winner's hand below the fold.
    if (d.querySelectorAll('[aria-label="Score"] [class*="_chip_"]').length <= 3) within(one('[class*="_winner_"] [class*="_hand_"]'), body, "the winner's hand");
    const button = [...d.querySelectorAll('footer button')].at(-1)!.getBoundingClientRect();
    if (button.height < 44 || button.bottom > innerHeight) out.push('the button is too small or cut off');
    const corner = document.querySelector('[class*="_corner_"]')!.getBoundingClientRect();
    for (const el of d.querySelectorAll('header > *')) if (el.getBoundingClientRect().right > corner.left) out.push(`under Leave and Rules: ${el.textContent}`);
    // The hands below: all four are there, and the last one can be scrolled to.
    const hands = [...d.querySelectorAll('[class*="_row_"] [class*="_tiles_"]')];
    if (hands.length !== 4) out.push(`${hands.length} hands`);
    if (getComputedStyle(one('[class*="_body_"]')!).overflowY !== 'auto') out.push("a finger can't scroll the hands"); // a script can, even when hidden
    hands.at(-1)!.scrollIntoView({ block: 'end' });
    within(hands.at(-1), body, 'the last hand, scrolled to,');
    one('[class*="_body_"]')!.scrollTop = 0;
    return out;
  });

/** Rigged: pad the score to 7 items with a wide label (seeded bot hands never had more than 5). Needs a score with an item. The caller picks the screen size. */
export const expectLongScoreFits = async (end: Locator) => {
  await end.evaluate((d) => {
    const items = d.querySelectorAll('[aria-label="Score"] [class*="_plus_"]');
    for (let i = items.length; items.length && i < 7; i++) {
      const pad = items[items.length - 1]!.cloneNode(true) as HTMLElement;
      pad.dataset.pad = '';
      pad.querySelector('[class*="_chip_"] > span')!.textContent = 'Concealed pung 暗刻';
      items[items.length - 1]!.after(pad);
    }
  });
  expect(await phonePanelProblems(end), 'a 7-item score').toEqual([]);
  expect(await spill(end), 'a 7-item score').toEqual([]);
  await end.evaluate((d) => d.querySelectorAll('[data-pad]').forEach((x) => x.remove()));
};

/** Phase 14, the standings on a phone: what's wrong with them. The hand-by-hand is padded to 30 hands first, longer than the screen. */
export const phoneStandingsProblems = (standings: Locator) =>
  standings.evaluate((d) => {
    const out: string[] = [];
    const box = (el: Element) => el.getBoundingClientRect();
    const wrap = d.querySelector('[class*="_gridWrap_"]')!;
    const rows = [...wrap.querySelectorAll('tr')];
    const pads = rows.flatMap((tr) => Array.from({ length: Math.max(0, 31 - tr.children.length) }, () => tr.appendChild(tr.lastElementChild!.cloneNode(true))));
    const body = box(d.querySelector('[class*="_body_"]')!);
    if (box(d).left < 0 || box(d).right > innerWidth || box(d).top < 0 || box(d).bottom > innerHeight) out.push('the panel is off the screen');
    if (box(wrap).right > body.right + 1) out.push('a long match is wider than the panel');
    const places = [...d.querySelectorAll('[class*="_ranking_"] li')];
    places.forEach((li, i) => {
      const td = box(rows[i + 1]!.querySelector('td')!), l = box(li);
      if (Math.abs(td.top - l.top) > 1 || Math.abs(td.bottom - l.bottom) > 1) out.push(`row ${i + 1}: hands at ${td.top}-${td.bottom}, name at ${l.top}-${l.bottom}`);
      if (l.top < body.top - 1 || l.bottom > body.bottom + 1) out.push(`row ${i + 1} isn't in view`);
    });
    for (const a of wrap.querySelectorAll('a')) if (box(a).width < 44 || box(a).height < 44) { out.push(`hand link ${box(a).width}×${box(a).height}`); break; }
    if (getComputedStyle(wrap).overflowX !== 'auto') out.push("a finger can't scroll the hand by hand");
    wrap.scrollLeft = 1e6;
    const last = box(rows[1]!.lastElementChild!);
    if (last.right > box(wrap).right + 1) out.push("can't scroll to the last hand");
    wrap.scrollLeft = 0;
    pads.forEach((x) => (x as Element).remove());
    const corner = box(document.querySelector('[class*="_corner_"]')!);
    for (const el of d.querySelectorAll('header > *')) if (box(el).right > corner.left) out.push(`under Leave and Rules: ${el.textContent}`);
    const buttons = [...d.querySelectorAll('footer button')];
    if (buttons.length !== 1 || box(buttons[0]!).height < 44) out.push('the footer has one tappable button, Rematch');
    return out;
  });
