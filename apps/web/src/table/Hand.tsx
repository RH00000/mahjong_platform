import { useEffect, useRef, useState } from 'react';
import type { PlayerView, TileId } from '@mahjong/engine';
import { DRAW, MovingTile } from './motion';
import { tileName } from '../tiles/faces';
import { handLayout, isGoldTile } from './layout';
import s from './Table.module.css';

interface Props {
  view: PlayerView;
  onDiscard: (tile: TileId) => void;
  /** The drawn tile is new this turn: slide it in. */
  freshDraw?: boolean;
}

/** Remount it per server state (key = seq), so the selection resets each decision. */
export const Hand = ({ view, onDiscard, freshDraw = false }: Props) => {
  const { rest, drawn } = handLayout(view);
  const order = drawn === null ? rest : [...rest, drawn];
  const canDiscard = new Set(view.legal.flatMap((a) => (a.type === 'discard' ? [a.tile] : [])));
  const myTurn = canDiscard.size > 0;
  // Selection starts on the drawn tile (or the rightmost one after a Pong/Chow).
  const [sel, setSel] = useState<TileId | null>(myTurn ? order.at(-1)! : null);
  const hand = useRef<HTMLDivElement>(null);

  const discard = (id: TileId) => {
    if (!canDiscard.has(id)) return;
    setSel(null); // a second click or Enter can't send it twice
    onDiscard(id);
  };

  useEffect(() => {
    if (!myTurn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const i = sel === null ? order.length : order.indexOf(sel);
        const j = Math.min(order.length - 1, Math.max(0, i + (e.key === 'ArrowLeft' ? -1 : 1)));
        setSel(order[j]!);
      } else if (e.key === 'Enter' && sel !== null) {
        if (e.repeat) return; // still held from "Next hand": this tile was never meant
        // Enter on a button outside the hand (Win, Stay, close the Rules) presses that button.
        const on = e.target instanceof Element && e.target.closest('button, a');
        if (on && !hand.current?.contains(on)) return;
        e.preventDefault(); // stops the focused tile from also clicking
        discard(sel);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const tile = (id: TileId) => (
    <button
      key={id}
      className={s.handTile}
      disabled={!canDiscard.has(id)}
      data-live={myTurn || undefined}
      aria-label={tileName(id)}
      aria-pressed={sel === id}
      onClick={() => (sel === id ? discard(id) : setSel(id))}
    >
      <MovingTile id={id} selected={sel === id} gold={isGoldTile(view, id)} enter={freshDraw && id === drawn ? { x: 28 } : false} enterWith={DRAW} />
    </button>
  );

  return (
    <div ref={hand} className={s.hand} aria-label="Your hand">
      {rest.map(tile)}
      {drawn !== null && <span className={s.drawnGap}>{tile(drawn)}</span>}
    </div>
  );
};
