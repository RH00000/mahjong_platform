import type { PlayerView } from '@mahjong/engine';
import { Tile } from '../tiles/Tile';
import { Countdown } from './ClaimBar';
import s from './TurnSideways.module.css';

/**
 * Phase 14 (your pick A): covers the table while a phone is upright. CSS shows it, so it's always mounted:
 * its countdown then starts with the claim bar's, not again on each turn of the phone. Remount per decision and per reconnect (key = joins + seq).
 */
export const TurnSideways = ({ view, timeLeftMs }: { view: PlayerView; timeLeftMs: number | null }) => (
  <section className={s.cover} aria-label="Turn your phone sideways">
    <span className={s.phone} aria-hidden><Tile id={null} /><Tile id={null} /><Tile id={null} /></span>
    <h2>Turn your phone sideways</h2>
    <p>The table is played in landscape. If nothing happens, turn off your phone’s rotation lock.</p>
    {/* The same space with or without a countdown, so the text above doesn't jump. */}
    <div className={s.turn}>
      {timeLeftMs !== null && view.legal.length > 0 && <>
        <Countdown ms={timeLeftMs} />
        <span>It’s your move. A bot plays it if time runs out.</span>
      </>}
    </div>
  </section>
);
