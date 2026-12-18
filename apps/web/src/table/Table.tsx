import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import type { PlayerView, Seat } from '@mahjong/engine';
import type { ClientAction, LobbySeat } from '@mahjong/server/src/protocol';
import { Tile } from '../tiles/Tile';
import { tileName } from '../tiles/faces';
import { ClaimBar } from './ClaimBar';
import { EndPanel } from './EndPanel';
import { Flowers, Melds, nameOf, SeatPlate } from './parts';
import { Hand } from './Hand';
import { handLayout, pondTileW, spotOf, wallBacks } from './layout';
import { ENTER, GoldFlip, MovingTile, StageScale } from './motion';
import s from './Table.module.css';

interface Props {
  view: PlayerView;
  seq: number;
  seats: LobbySeat[];
  timeLeftMs: number | null;
  error: string | null;
  act: (a: ClientAction) => void;
  onNewGame: () => void;
  /** Replay page: its controls take the claim bar's place and the end panel's footer. */
  controls?: ReactNode;
}

const STAGE_W = 1280;
const STAGE_H = 720;

/** The table is laid out on a fixed 1280×720 stage, scaled up to fill bigger windows. */
const useScale = () => {
  const fit = () => Math.max(1, Math.min(innerWidth / STAGE_W, innerHeight / STAGE_H));
  const [k, setK] = useState(fit);
  useEffect(() => {
    const on = () => setK(fit());
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return k;
};

export const Table = ({ view: v, seq, seats, timeLeftMs, error, act, onNewGame, controls }: Props) => {
  const k = useScale();
  const ph = v.phase;
  const acting: Seat | null = ph.kind === 'turn' ? ph.seat : ph.kind === 'claim' ? ph.from : null;

  const pondW = { '--tile-w': `${pondTileW(v)}px` } as React.CSSProperties;
  const others = ([1, 2, 3] as const).map((d) => ((v.seat + d) % 4) as Seat);

  // Nothing enters on the first render (a resume shows the table as it is). The gold flips only if the hand just started.
  const first = useRef(true);
  useEffect(() => void (first.current = false), []);
  const enterFrom = (seat: Seat) => (first.current ? false : ENTER[spotOf(seat, v.seat)]);
  const [flipGold] = useState(() => v.players.every((p) => p.discards.length === 0));
  // My draw slides in once: not again when the hand remounts for a later state of the same turn.
  const drawn = handLayout(v).drawn;
  const lastDrawn = useRef(drawn);
  const freshDraw = drawn !== null && drawn !== lastDrawn.current;
  useEffect(() => void (lastDrawn.current = drawn), [drawn]);

  return (
    <MotionConfig reducedMotion="user">
    <div className={s.viewport}>
      <StageScale.Provider value={k}>
      <main className={s.stage} style={{ width: STAGE_W, height: STAGE_H, transform: `scale(${k})` }}>
        {others.map((seat) => {
          const p = v.players[seat]!;
          return (
            <section key={seat} className={`${s.seat} ${s[spotOf(seat, v.seat)]}`} aria-label={nameOf(seats, seat)}>
              <SeatPlate seat={seat} view={v} seats={seats} active={acting === seat} />
              <div className={s.backs}>
                <div className={s.backRow}>{Array.from({ length: p.handCount }, (_, i) => <Tile key={i} id={null} />)}</div>
                <span className={s.count}>{p.handCount} tiles</span>
              </div>
              <Melds melds={p.melds} moving />
              <Flowers ids={p.flowers} enter={enterFrom(seat)} />
            </section>
          );
        })}

        {v.players.map((p, seat) => {
          const ringLast = ph.kind === 'claim' && ph.from === seat;
          return (
            <div key={seat} style={pondW} className={`${s.pond} ${s['pond_' + spotOf(seat, v.seat)]}`} aria-label={`Discards of ${nameOf(seats, seat as Seat)}`}>
              {/* my discards slide from my hand (layoutId); others' come from their side, since their hand tiles are hidden */}
              {p.discards.map((id, i) => (
                <MovingTile key={id} id={id} enter={seat === v.seat ? false : enterFrom(seat as Seat)} selected={ringLast && i === p.discards.length - 1} />
              ))}
            </div>
          );
        })}

        <div className={s.center}>
          <span className={s.indicator}><GoldFlip id={v.goldIndicator} flip={flipGold} /></span>
          <span>Gold <span className={s.hz}>金</span>: {tileName(v.goldIndicator)}</span>
          <span className={s.wall} aria-hidden>
            {wallBacks(v.wallCount).map((b, i) => <i key={i} className={b.left ? '' : s.gone} />)}
          </span>
          <span className={s.wallLeft}><b>{v.wallCount}</b> tiles left</span>
        </div>

        <div className={s.actionBar}>
          {controls ?? (ph.kind !== 'over' && <ClaimBar key={seq} view={v} timeLeftMs={timeLeftMs} note={error} act={act} />)}
        </div>

        <div className={s.me}>
          <Flowers ids={v.players[v.seat]!.flowers} enter={enterFrom(v.seat)} />
          <SeatPlate seat={v.seat} view={v} seats={seats} active={acting === v.seat} />
        </div>
        <div className={s.myRow}>
          <Melds melds={v.players[v.seat]!.melds} moving />
          <Hand key={seq} view={v} freshDraw={freshDraw} onDiscard={(tile) => act({ type: 'discard', tile })} />
        </div>
        {ph.kind === 'over' && <EndPanel view={v} seats={seats} onNewGame={onNewGame} controls={controls} />}
      </main>
      </StageScale.Provider>
    </div>
    </MotionConfig>
  );
};
