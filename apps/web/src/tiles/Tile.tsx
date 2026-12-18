import type { TileId } from '@mahjong/engine';
import { faceUrl, tileName } from './faces';
import s from './Tile.module.css';

interface Props {
  /** null = face down (another player's hand, the wall, a hidden 暗杠). */
  id: TileId | null;
  selected?: boolean;
  /** Marks a gold (wild) tile with a 金 badge. */
  gold?: boolean;
}

export const Tile = ({ id, selected = false, gold = false }: Props) =>
  id === null ? (
    <span className={`${s.tile} ${s.back}`} role="img" aria-label="Face-down tile" />
  ) : (
    <span className={`${s.tile} ${selected ? s.selected : ''} ${gold ? s.gold : ''}`} role="img" aria-label={gold ? `${tileName(id)}, Gold` : tileName(id)}>
      <img src={faceUrl(id)} alt="" draggable={false} />
    </span>
  );
