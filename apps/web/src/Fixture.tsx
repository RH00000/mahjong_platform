import { applyAction, chooseAction, createRng, setup, startGame, viewFor, type Action, type GameState, type PlayerView, type Seat } from '@mahjong/engine';
import type { ClientAction } from '@mahjong/server/src/protocol';
import { Table } from './table/Table';

/**
 * Dev and E2E only (`?fixture=chow`): a real position where you're offered a Chow with 2+ versions,
 * found by letting the engine's bots play seeded games right here in the browser (the engine is pure).
 * Nothing goes to a server: each action you send is recorded in `window.__sent` for the E2E test.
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

const view = findTwoWayChow();
window.__sent = [];
window.__legal = view.legal;
const seats = ['You', 'Bot', 'Bot', 'Bot'].map((name, i) => ({ name, connected: i === 0, bot: i > 0 }));

export const Fixture = () => (
  <Table view={view} seq={1} seats={seats} timeLeftMs={null} error={null} act={(a) => window.__sent.push(a)} match={null} onReady={() => {}} onLeave={() => {}} />
);
