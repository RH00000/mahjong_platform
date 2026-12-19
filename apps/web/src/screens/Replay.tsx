import { useEffect, useState } from 'react';
import { startMatch, viewFor, type HandOutcome, type Seat } from '@mahjong/engine';
import type { LobbySeat } from '@mahjong/server/src/protocol';
import { matchView, replay, replayMatch, type Frame } from '@mahjong/server/src/replay';
import type { FinishedGame } from '@mahjong/server/src/store';
import { HTTP_URL } from '../config';
import { windOf } from '../table/layout';
import { Table } from '../table/Table';
import home from './Home.module.css';
import s from './Replay.module.css';

/** Play steps at the bots' pace. */
const STEP_MS = 700;
/** Phase 10: autoplay speeds; the speed button steps through them. 1× is the bots' pace. */
export const SPEEDS = [0.5, 1, 2, 4] as const;
const SEATS: Seat[] = [0, 1, 2, 3];
const toHome = () => location.assign(location.pathname);
const WIND: Record<string, string> = { 東: 'East', 南: 'South', 西: 'West', 北: 'North' };

type Hand = { frames: Frame[]; outcome: HandOutcome | null };
type Loaded = { game: FinishedGame; hands: Hand[] } | { error: string } | null;

/** Phase 10: a match is replayed hand by hand from its seed and every hand's actions; a v1 game is its one hand. */
const load = (game: FinishedGame): Hand[] =>
  game.rulesVersion === 1 ? [{ frames: replay(game.seed, game.actions).frames, outcome: null }] : replayMatch(game.seed, game.hands.flat()).hands;

/** `?replay=<id>`: a finished game, rebuilt move by move, read-only. `&hand=<n>` opens that hand (from 0; the standings link here). */
export const Replay = ({ id, hand: startHand = 0 }: { id: string; hand?: number }) => {
  const [data, setData] = useState<Loaded>(null);
  const [h, setH] = useState(0);
  const [at, setAt] = useState(0);
  const [seat, setSeat] = useState<Seat>(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const last = data && 'hands' in data ? data.hands[h]!.frames.length - 1 : 0;

  useEffect(() => {
    fetch(`${HTTP_URL}/games/${encodeURIComponent(id)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? 'No finished game with that id.' : `Server error (${r.status}).`);
        const game = (await r.json()) as FinishedGame;
        const hands = load(game);
        setH(Math.max(0, Math.min(hands.length - 1, startHand)));
        setData({ game, hands });
      })
      .catch((e: Error) => setData({ error: e instanceof TypeError ? "Can't reach the server." : e.message }));
  }, [id, startHand]);

  useEffect(() => {
    if (!playing) return;
    if (at >= last) return setPlaying(false);
    const t = setTimeout(() => setAt(at + 1), STEP_MS / SPEEDS[speed]!);
    return () => clearTimeout(t);
  }, [playing, at, last, speed]);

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

  const { game, hands } = data;
  const frames = hands[h]!.frames;
  const frame = frames[at]!;
  const done = frame.state.phase.kind === 'over';
  // The score panel and seat stacks, as the players saw them at this point. None for v1 (no scoring).
  const outcomes = hands.slice(0, done ? h + 1 : h).map((x) => x.outcome!);
  const match = game.rulesVersion === 1 ? null
    : matchView({ id, outcomes, match: outcomes.at(-1)?.match ?? startMatch(game.seed), done, ready: null });
  const toHand = (x: number) => (setPlaying(false), setAt(0), setH(x));
  const seats: LobbySeat[] = game.players.map((p) => ({ name: p.name, bot: p.bot, connected: true }));
  const go = (x: number) => (setPlaying(false), setAt(Math.max(0, Math.min(last, x))));
  const controls = (
    <div className={s.controls}>
      <button className={s.ghost} onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous move">◀</button>
      <button className={s.play} onClick={() => (at >= last ? (setAt(0), setPlaying(true)) : setPlaying(!playing))}>
        {playing ? 'Pause' : at >= last ? 'Replay' : 'Play'}
      </button>
      <button className={s.ghost} onClick={() => go(at + 1)} disabled={at === last} aria-label="Next move">▶</button>
      {/* One button that cycles, not four: the bar is already full. */}
      <button className={`${s.ghost} ${s.speed}`} aria-label={`Speed ${SPEEDS[speed]}×, click for ${SPEEDS[(speed + 1) % SPEEDS.length]}×`}
        onClick={() => setSpeed((speed + 1) % SPEEDS.length)}>{SPEEDS[speed]}×</button>
      <span className={s.count}>
        Move <b>{at + 1}</b> / {frames.length}
      </span>
      {hands.length > 1 && (
        <span className={s.hands} role="group" aria-label="Hand">
          <button className={s.ghost} onClick={() => toHand(h - 1)} disabled={h === 0} aria-label="Previous hand">◀</button>
          <span className={s.count}>Hand <b>{h + 1}</b> / {hands.length}</span>
          <button className={s.ghost} onClick={() => toHand(h + 1)} disabled={h === hands.length - 1} aria-label="Next hand">▶</button>
        </span>
      )}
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

  // key = seat and hand: a new chair or hand is a new table, not tiles flying across it. No legal moves: nothing is clickable.
  return (
    <Table key={`${h}-${seat}`} view={{ ...viewFor(frame.state, seat), legal: [] }} seq={frame.seq} seats={seats}
      timeLeftMs={null} error={null} act={() => {}} match={match} onReady={() => {}} onLeave={toHome} controls={controls} />
  );
};
