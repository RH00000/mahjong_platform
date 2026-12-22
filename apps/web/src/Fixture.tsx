import { applyAction, chooseAction, createRng, setup, startGame, viewFor, type Action, type GameState, type PlayerView, type Seat } from '@mahjong/engine';
import type { ClientAction, MatchView } from '@mahjong/server/src/protocol';
import { Table } from './table/Table';

/**
 * Dev and E2E only (`?fixture=chow`): a real position where you're offered a Chow with 2+ versions,
 * found by letting the engine's bots play seeded games right here in the browser (the engine is pure).
 * Nothing goes to a server: each action you send is recorded in `window.__sent` for the E2E test.
 * `?fixture=full` (Phase 14): the same moment, rigged so every seat is as crowded as it gets. Drawing only: the tiles repeat.
 */
const actor = (st: GameState): Seat => {
  const ph = st.phase;
  if (ph.kind === 'turn') return ph.seat;
  if (ph.kind === 'claim' || ph.kind === 'opening') return ph.waiting[0]!;
  throw new Error('nobody to act');
};

const findTwoWayChow = (): PlayerView => {
  for (let i = 0; i < 200; i++) {
    const rng = createRng(`chow-${i}`);
    let st = startGame(setup(rng, rng.nextInt(4) as Seat));
    while (st.phase.kind !== 'over') {
      const v = viewFor(st, 0);
      if (v.legal.filter((a) => a.type === 'chi').length >= 2) return v;
      const r = applyAction(st, chooseAction(viewFor(st, actor(st))));
      if (!r.ok) throw new Error(r.reason);
      st = r.state;
    }
  }
  throw new Error('no two-way Chow in 200 seeded games');
};

declare global {
  interface Window {
    __sent: ClientAction[];
    __legal: Action[];
  }
}

const full = new URLSearchParams(location.search).get('fixture') === 'full';
const crowd = (v: PlayerView): PlayerView => ({
  ...v,
  hand: v.hand.slice(0, 10),
  // Tile ids: 4 copies of a tile are 4 ids in a row, the flowers are the last 8.
  players: v.players.map((p, i) => ({
    ...p,
    handCount: i === 0 ? 10 : 1,
    melds: Array.from({ length: i === 0 ? 2 : 5 }, (_, m) => {
      const t = 4 * (i * 5 + m);
      return m < 2 ? { kind: 'mingGang' as const, tiles: [t, t + 1, t + 2, t + 3] } : { kind: 'peng' as const, tiles: [t, t + 1, t + 2] };
    }),
    flowers: Array.from({ length: 8 }, (_, f) => 136 + f),
    discards: Array.from({ length: 16 }, (_, d) => 4 * ((i * 8 + d) % 34) + (d % 4)),
  })),
  legal: [...v.legal, { seat: 0, type: 'hu' }, { seat: 0, type: 'mingGang' }, ...(v.legal.some((a) => a.type === 'peng') ? [] : [{ seat: 0 as const, type: 'peng' as const }])],
});
const view = full ? crowd(findTwoWayChow()) : findTwoWayChow();
window.__sent = [];
window.__legal = view.legal;
const seats = ['You', 'Bot', 'Bot', 'Bot'].map((name, i) => ({ name, connected: i === 0, bot: i > 0 }));

const people = ['You', 'Maximilian Wellingto', 'Alexandra Fitzgerald', 'Bartholomew Kingsley'].map((name, i) => ({ name, connected: i % 2 === 0, bot: false }));
const match: MatchView = { id: null, hand: 3, stacks: [128, 104, 112, 156], history: [], score: null, next: null, ready: null, over: false };

export const Fixture = () => (
  <Table view={view} seq={1} seats={full ? people : seats} timeLeftMs={full ? 15_000 : null} error={null} act={(a) => window.__sent.push(a)} match={full ? match : null} onReady={() => {}} onLeave={() => {}} />
);
