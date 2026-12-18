import { useEffect, useState } from 'react';
import { viewFor, type Seat } from '@mahjong/engine';
import type { LobbySeat } from '@mahjong/server/src/protocol';
import { replay, type Frame } from '@mahjong/server/src/replay';
import type { FinishedGame } from '@mahjong/server/src/store';
import { HTTP_URL } from '../config';
import { windOf } from '../table/layout';
import { Table } from '../table/Table';
import home from './Home.module.css';
import s from './Replay.module.css';

/** Play steps at the bots' pace. */
const STEP_MS = 700;
const SEATS: Seat[] = [0, 1, 2, 3];
const toHome = () => location.assign(location.pathname);
const WIND: Record<string, string> = { 東: 'East', 南: 'South', 西: 'West', 北: 'North' };

type Loaded = { game: FinishedGame; frames: Frame[] } | { error: string } | null;

/** `?replay=<id>`: a finished game, rebuilt move by move from its seed and actions, read-only. */
export const Replay = ({ id }: { id: string }) => {
  const [data, setData] = useState<Loaded>(null);
  const [at, setAt] = useState(0);
  const [seat, setSeat] = useState<Seat>(0);
  const [playing, setPlaying] = useState(false);
  const last = data && 'frames' in data ? data.frames.length - 1 : 0;

  useEffect(() => {
    fetch(`${HTTP_URL}/games/${encodeURIComponent(id)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? 'No finished game with that id.' : `Server error (${r.status}).`);
        const game = (await r.json()) as FinishedGame;
        setData({ game, frames: replay(game.seed, game.actions).frames });
      })
      .catch((e: Error) => setData({ error: e instanceof TypeError ? "Can't reach the server." : e.message }));
  }, [id]);

  useEffect(() => {
    if (!playing) return;
    if (at >= last) return setPlaying(false);
    const t = setTimeout(() => setAt(at + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [playing, at, last]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') setAt((x) => Math.max(0, x - 1));
      else if (e.key === 'ArrowRight') setAt((x) => Math.min(last, x + 1));
      else return;
      setPlaying(false);
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [last]);

  if (!data || 'error' in data)
    return (
      <main className={home.home}>
        <header className={home.title}>
          <h1>Replay</h1>
          <p role="status">{data ? data.error : 'Loading the game…'}</p>
          {data && <div className={`${home.form} ${home.under}`}><button className={home.create} onClick={toHome}>Back to the lobby</button></div>}
        </header>
      </main>
    );

  const { game, frames } = data;
  const frame = frames[at]!;
  const seats: LobbySeat[] = game.players.map((p) => ({ name: p.name, bot: p.bot, connected: true }));
  const go = (x: number) => (setPlaying(false), setAt(Math.max(0, Math.min(last, x))));
  const controls = (
    <div className={s.controls}>
      <button className={s.ghost} onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous move">◀</button>
      <button className={s.play} onClick={() => (at >= last ? (setAt(0), setPlaying(true)) : setPlaying(!playing))}>
        {playing ? 'Pause' : at >= last ? 'Replay' : 'Play'}
      </button>
      <button className={s.ghost} onClick={() => go(at + 1)} disabled={at === last} aria-label="Next move">▶</button>
      <span className={s.count}>
        Move <b>{at + 1}</b> / {frames.length}
      </span>
      <span className={s.watch} role="group" aria-label="Watch from">
        {SEATS.map((x) => (
          <button key={x} className={x === seat ? s.on : ''} aria-pressed={x === seat} onClick={() => setSeat(x)}>
            {/* Bots go by their seat wind, matching the wind badge on their plate (English: hanzi stay 18px+). */}
            {game.players[x]!.bot ? `Bot ${WIND[windOf(x, frame.state.banker)]}` : game.players[x]!.name}
          </button>
        ))}
      </span>
      <button className={s.ghost} onClick={toHome}>Exit</button>
    </div>
  );

  // key = seat: a new chair is a new table, not tiles flying across it. No legal moves: nothing is clickable.
  return (
    <Table key={seat} view={{ ...viewFor(frame.state, seat), legal: [] }} seq={frame.seq} seats={seats}
      timeLeftMs={null} error={null} act={() => {}} onNewGame={toHome} controls={controls} />
  );
};
