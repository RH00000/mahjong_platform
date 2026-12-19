import { applyAction, chooseAction, dealHand, finishHand, legalActions, startMatch, viewFor, type GameState, type HandOutcome } from '@mahjong/engine';
import { matchView } from '@mahjong/server/src/replay';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EndPanel } from '../src/table/EndPanel';
import { ranks } from '../src/table/Standings';

/** Plays the first hand of a match with the bot on every seat. */
const firstHand = (seed: string): { st: GameState; out: HandOutcome } => {
  let st = dealHand(startMatch(seed));
  while (st.phase.kind !== 'over') {
    const seats = new Set(legalActions(st).map((a) => a.seat));
    // In a claim window each seat with a choice answers; the bot's pick for the first of them is enough to move on.
    const seat = [...seats][0]!;
    const r = applyAction(st, chooseAction(viewFor(st, seat)));
    if (!r.ok) throw new Error(`${seed}: ${r.reason}`);
    st = r.state;
  }
  return { st, out: finishHand(startMatch(seed), st) };
};

/** The first seeds whose first hand the banker wins, and someone else wins. Random play rarely gives a rigged case on demand, so search for it. */
const find = (want: (st: GameState, out: HandOutcome) => boolean) => {
  for (let i = 0; i < 500; i++) {
    const h = firstHand(`panel-${i}`);
    if (want(h.st, h.out)) return { ...h, seed: `panel-${i}` };
  }
  throw new Error('no seed found in 500');
};

const panel = (st: GameState, out: HandOutcome) =>
  renderToStaticMarkup(
    <EndPanel view={viewFor(st, 0)} seats={[]} timeLeftMs={null} onReady={() => {}} onStandings={() => {}}
      match={matchView({ id: null, outcomes: [out], match: out.match, done: true, ready: null })} />,
  );

describe('the end-of-hand tally', () => {
  it('labels the base "banker base" when the banker wins, and "base" otherwise', () => {
    const b = find((st, o) => o.score?.winner === st.banker);
    expect(panel(b.st, b.out), b.seed).toContain('banker base');
    const n = find((st, o) => !!o.score && o.score.winner !== st.banker);
    const html = panel(n.st, n.out);
    expect(html, n.seed).toContain('>base<');
    expect(html, n.seed).not.toContain('banker base');
  });
});

describe('standings ranks', () => {
  it('rank by stack, ties share a rank marked "="', () => {
    expect(ranks([0, 160, 72, 168])).toEqual(['4', '2', '3', '1']);
    expect(ranks([0, 0, 200, 200])).toEqual(['3=', '3=', '1=', '1=']);
    expect(ranks([100, 100, 100, 100])).toEqual(['1=', '1=', '1=', '1=']);
  });
});
