import type { LobbySeat } from '@mahjong/server/src/protocol';
import type { MeldView, PlayerView, Seat, TileId } from '@mahjong/engine';
import { Tile } from '../tiles/Tile';
import { MovingTile, type Enter } from './motion';
import { windOf } from './layout';
import s from './Table.module.css';

export const nameOf = (seats: LobbySeat[], seat: Seat) => (seats[seat]?.bot ? 'Bot' : (seats[seat]?.name ?? `Seat ${seat + 1}`));

/** `stack`: the seat's 水 in the match, when there is one. */
export const SeatPlate = ({ seat, view, seats, active, stack }: { seat: Seat; view: PlayerView; seats: LobbySeat[]; active: boolean; stack?: number }) => {
  const p = seats[seat];
  return (
    <div className={`${s.plate} ${active ? s.active : ''}`}>
      <span className={s.wind} title="Seat wind">{windOf(seat, view.banker)}</span>
      <b>{nameOf(seats, seat)}</b>
      {seat === view.seat && <span className={s.tag}>you</span>}
      {seat === view.banker && <span className={`${s.tag} ${s.banker}`}>Banker</span>}
      {p && !p.bot && !p.connected && <span className={`${s.tag} ${s.away}`}>away</span>}
      {stack !== undefined && <span className={s.stack} title="水 left in the match">{stack}<span className={s.shui}>水</span></span>}
    </div>
  );
};

/** `moving`: on the table, a claimed tile slides in from the pond. Off in the end panel, which repeats tiles the table shows. */
export const Melds = ({ melds, moving = false }: { melds: MeldView[]; moving?: boolean }) => (
  <div className={s.melds}>
    {melds.map((m, i) => (
      <span key={i} className={s.meld}>
        {m.tiles === null
          ? [0, 1, 2, 3].map((j) => <Tile key={j} id={null} />)
          : [...m.tiles].sort((a, b) => a - b).map((id) => (moving ? <MovingTile key={id} id={id} /> : <Tile key={id} id={id} />))}
      </span>
    ))}
  </div>
);

/** `enter`: on the table, a new flower comes in from its seat's side. */
export const Flowers = ({ ids, enter }: { ids: TileId[]; enter?: Enter }) =>
  ids.length ? (
    <div className={s.flowers} aria-label="Flowers">
      {ids.map((id) => (enter === undefined ? <Tile key={id} id={id} /> : <MovingTile key={id} id={id} enter={enter} />))}
    </div>
  ) : null;

