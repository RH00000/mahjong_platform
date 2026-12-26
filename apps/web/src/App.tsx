import { lazy, Suspense, useEffect, useState } from 'react';
import { useGame } from './game/useGame';
import { errorText, screenOf } from './game/state';
import { Home } from './screens/Home';
import { Lobby } from './screens/Lobby';
import { Replaced } from './screens/Replaced';
import { Replay } from './screens/Replay';
import { Table } from './table/Table';
import { TileSheet } from './TileSheet';
// Loaded only on ?fixture=: its module plays bot games as soon as it loads.
const Fixture = lazy(() => import('./Fixture').then((m) => ({ default: m.Fixture })));

/** True once the socket has been down for a second. A blink, like the reconnect after Leave, isn't worth a message. */
const useLost = (open: boolean) => {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (open) return setLost(false);
    const t = setTimeout(() => setLost(true), 1000);
    return () => clearTimeout(t);
  }, [open]);
  return lost;
};

const Game = () => {
  const g = useGame();
  const st = g.state;
  const error = errorText(st);
  const note = useLost(st.conn === 'open') ? 'Connection lost, reconnecting…' : error; // DESIGN.md Voice
  switch (screenOf(st)) {
    case 'home':
      return <Home ready={st.conn === 'open'} busy={st.pending !== null} error={error} create={g.create} join={g.join} />;
    case 'lobby':
      return <Lobby code={st.code!} seats={st.seats} you={st.you} error={note} fillBots={g.fillBots} />;
    case 'replaced':
      return <Replaced playHere={g.playHere} />;
    case 'table':
      return <Table view={st.view!} seq={st.seq!} joins={st.joins} seats={st.seats} timeLeftMs={st.timeLeftMs} error={note} act={g.act}
        match={st.match} onReady={g.ready} onLeave={g.leave} />;
  }
};

const params = new URLSearchParams(location.search);
const replayId = params.get('replay');

/** `?replay=<id>[&hand=<n>]` replays a finished game. `?sheet` opens the tile sheet, `?fixture=chow` a two-way Chow and `?fixture=full` a crowded table for the E2E tests (dev only). */
export const App = () =>
  replayId ? <Replay id={replayId} hand={Math.trunc(Number(params.get('hand'))) || 0} />
  : params.has('sheet') ? <TileSheet />
  : ['chow', 'full'].includes(params.get('fixture') ?? '') ? <Suspense><Fixture /></Suspense>
  : <Game />;
