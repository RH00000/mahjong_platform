import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MotionConfig } from 'motion/react';
import type { PlayerView, Seat } from '@mahjong/engine';
import type { ClientAction, LobbySeat, MatchView } from '@mahjong/server/src/protocol';
import { usePhone } from '../phone';
import { RulesDrawer } from '../rules/RulesDrawer';
import { Tile } from '../tiles/Tile';
import { tileName } from '../tiles/faces';
import { ClaimBar } from './ClaimBar';
import { EndPanel } from './EndPanel';
import { Leave } from './Leave';
import { Standings } from './Standings';
import { TurnSideways } from './TurnSideways';
import { Flowers, Melds, nameOf, SeatPlate } from './parts';
import { Hand } from './Hand';
import { handLayout, phonePond, POND_COLS, pondTileW, spotOf, wallBacks } from './layout';
import { ENTER, GoldFlip, MovingTile, StageScale } from './motion';
import s from './Table.module.css';

interface Props {
  view: PlayerView;
  seq: number;
  /** Live play only: see ClientState. The hand doesn't use it, so a reconnect keeps the tile I had selected. */
  joins?: number;
  seats: LobbySeat[];
  timeLeftMs: number | null;
  error: string | null;
  act: (a: ClientAction) => void;
  /** Phase 10: the match around this hand. Null for a v1 single-hand replay (no scoring). */
  match: MatchView | null;
  /** Next hand, or rematch after the match. */
  onReady: () => void;
  /** Leave the room after the match. */
  onLeave: () => void;
  /** Replay page: its controls take the claim bar's place and the end panel's footer. */
  controls?: ReactNode;
}

const DESKTOP = { width: 1280, height: 720 };
/** Phase 14: what a sideways iPhone leaves in the browser, between its notch margins. */
const PHONE = { width: 750, height: 340 };
const PHONE_EDGE = 6; // px kept free left and right, for phones without a notch margin

/** The table is laid out on a fixed stage: 1280×720, scaled up to fill bigger windows, or the phone's, scaled to fit. */
const useStage = () => {
  const phone = usePhone();
  const [win, setWin] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setWin({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  const fit = ({ width, height }: typeof DESKTOP) => Math.min(win.w / width, win.h / height);
  const desktop = fit(DESKTOP);
  const phoneK = Math.min((win.w - 2 * PHONE_EDGE) / PHONE.width, win.h / PHONE.height);
  return phone ? { phone, size: PHONE, k: phoneK, side: (win.w - PHONE.width * phoneK) / 2 } : { phone, size: DESKTOP, k: Math.max(1, desktop), side: 0 };
};

export const Table = ({ view: v, seq, joins = 0, seats, timeLeftMs, error, act, match, onReady, onLeave, controls }: Props) => {
  const { phone, size, k, side } = useStage();
  const ph = v.phase;
  const acting: Seat | null = ph.kind === 'turn' ? ph.seat : ph.kind === 'claim' ? ph.from : null;

  const pondStyle = (seat: number) => {
    const { cols, w } = phone ? phonePond(v, seat) : { cols: POND_COLS, w: pondTileW(v) };
    return { '--tile-w': `${w}px`, '--cols': cols } as React.CSSProperties;
  };
  const others = ([1, 2, 3] as const).map((d) => ((v.seat + d) % 4) as Seat);

  // Nothing enters on the first render (a resume shows the table as it is). The gold flips only if the hand just started, once per hand (its key).
  const first = useRef(true);
  useEffect(() => void (first.current = false), []);
  const enterFrom = (seat: Seat) => (first.current ? false : ENTER[spotOf(seat, v.seat)]);
  const flipGold = v.players.every((p) => p.discards.length === 0);
  // My draw slides in once: not again when the hand remounts for a later state of the same turn.
  const drawn = handLayout(v).drawn;
  const lastDrawn = useRef(drawn);
  const freshDraw = drawn !== null && drawn !== lastDrawn.current;
  useEffect(() => void (lastDrawn.current = drawn), [drawn]);
  // After the last hand the score panel comes first, then the standings on "See standings".
  const [standings, setStandings] = useState(false);
  if (standings && !match?.over) setStandings(false); // a rematch: its last hand shows the score first too
  const stack = (seat: Seat) => match?.stacks[seat];

  return (
    <MotionConfig reducedMotion="user">
    <div className={s.viewport} data-phone={phone || undefined} style={{ '--side': `${side}px`, '--tap': `${Math.max(44, 44 / k)}px` } as React.CSSProperties}>
      <StageScale.Provider value={k}>
      <main className={s.stage} style={{ ...size, transform: `scale(${k})` }}>
        {others.map((seat) => {
          const p = v.players[seat]!;
          return (
            <section key={seat} className={`${s.seat} ${s[spotOf(seat, v.seat)]}`} aria-label={nameOf(seats, seat)}>
              <SeatPlate seat={seat} view={v} seats={seats} active={acting === seat} stack={stack(seat)} />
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
            <div key={seat} style={pondStyle(seat)} className={`${s.pond} ${s['pond_' + spotOf(seat, v.seat)]}`} aria-label={`Discards of ${nameOf(seats, seat as Seat)}`}>
              {/* my discards slide from my hand (layoutId); others' come from their side, since their hand tiles are hidden */}
              {p.discards.map((id, i) => (
                <MovingTile key={id} id={id} enter={seat === v.seat ? false : enterFrom(seat as Seat)} selected={ringLast && i === p.discards.length - 1} />
              ))}
            </div>
          );
        })}

        <div className={s.center}>
          <span className={s.indicator}><GoldFlip key={`${match?.id}-${match?.hand}`} id={v.goldIndicator} flip={flipGold} /></span>
          <span>Gold <span className={s.hz}>金</span><span className={s.goldName}>: {tileName(v.goldIndicator)}</span></span>
          <span className={s.wall} aria-hidden>
            {wallBacks(v.wallCount).map((b, i) => <i key={i} className={b.left ? '' : s.gone} />)}
          </span>
          <span className={s.wallLeft}><b>{v.wallCount}</b> tiles left</span>
        </div>

        <div className={s.actionBar}>
          {/* Nothing here once the hand is over: the end panel has the replay controls, and a copy behind it would stick out. */}
          {ph.kind !== 'over' && (controls ?? <ClaimBar key={`${joins}-${seq}`} view={v} timeLeftMs={timeLeftMs} note={error} act={act} touch={phone} />)}
        </div>

        <div className={s.me}>
          <Flowers ids={v.players[v.seat]!.flowers} enter={enterFrom(v.seat)} />
          <SeatPlate seat={v.seat} view={v} seats={seats} active={acting === v.seat} stack={stack(v.seat)} />
        </div>
        <div className={s.myRow}>
          <Melds melds={v.players[v.seat]!.melds} moving />
          <Hand key={seq} view={v} freshDraw={freshDraw} onDiscard={(tile) => act({ type: 'discard', tile })} />
        </div>
        {/* On the page, not in the stage: its backdrop covers the whole window, which can be wider than the 16:9 stage. --k scales the panel like the stage. */}
        {ph.kind === 'over' && createPortal(
          <div className={s.overlay} style={{ '--k': k } as React.CSSProperties}>
            {standings && match?.over && !controls
              ? <Standings you={v.seat} seats={seats} match={match} error={error} onRematch={onReady} onLeave={onLeave} phone={phone} />
              : <EndPanel joins={joins} view={v} seats={seats} match={match} error={error} timeLeftMs={timeLeftMs} onReady={onReady} onStandings={() => setStandings(true)} controls={controls} phone={phone} />}
          </div>,
          document.body,
        )}
      </main>
      </StageScale.Provider>
      {/* Outside the scaled stage: the drawer is pinned to the window, which can be wider than the 16:9 stage. */}
      {/* The replay page (controls) has Exit instead: in its bar, or on a phone here. */}
      <RulesDrawer before={controls ? phone && <Leave onLeave={onLeave} ask={false} label="Exit" /> : <Leave onLeave={onLeave} ask={!(phone && match?.over)} />} />
      {phone && <TurnSideways key={`${joins}-${seq}`} view={v} timeLeftMs={timeLeftMs} />}
    </div>
    </MotionConfig>
  );
};
