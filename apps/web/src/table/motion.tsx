import { createContext, useContext } from 'react';
import { motion, useReducedMotion, type Transition } from 'motion/react';
import type { TileId } from '@mahjong/engine';
import { Tile } from '../tiles/Tile';
import type { SPOTS } from './layout';

/** DESIGN.md Motion. The curves mirror --ease-out / --ease-in-out in tokens.css. */
const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;
export const TRAVEL: Transition = { duration: 0.25, ease: EASE_IN_OUT }; // discard, call, flower, hand gap closing
export const DRAW: Transition = { duration: 0.2, ease: EASE_OUT };
export const GOLD_FLIP: Transition = { duration: 0.5, ease: EASE_IN_OUT };
export const PANEL: Transition = { duration: 0.25, ease: EASE_OUT };
export const ROW_STAGGER = 0.06;

/** Where a tile comes in from when it had no spot on screen before (another seat's hidden hand, a flower drawn from the wall). */
export type Enter = { x?: number; y?: number } | false;
export const ENTER: Record<(typeof SPOTS)[number], Enter> = { bottom: { y: 80 }, right: { x: 80 }, top: { y: -80 }, left: { x: -80 } };

/**
 * The table's stage scale (Table's useScale). Motion measures a slide in screen pixels and only divides by
 * parent scales it animates itself, so under our CSS scale(k) every slide overshot by k. Each moving tile
 * divides the slide's translate back down.
 */
export const StageScale = createContext(1);
const unscale = (k: number) => (_: unknown, t: string) =>
  t.replace(/translate(3d)?\(([-\d.e]+)px, ([-\d.e]+)px/, (_m, d: string | undefined, x: string, y: string) => `translate${d ?? ''}(${+x / k}px, ${+y / k}px`);

interface Props {
  id: TileId;
  enter?: Enter;
  enterWith?: Transition;
  selected?: boolean;
  gold?: boolean;
}

/** A face-up tile. If the same tile id was on screen somewhere else (hand, pond), it slides from there (layoutId). */
export const MovingTile = ({ id, enter = false, enterWith = TRAVEL, ...tile }: Props) => {
  const k = useContext(StageScale);
  // Reduced motion: no layoutId at all. Motion would snap the slide, but still draws one frame at the old spot.
  const still = useReducedMotion();
  return (
  <motion.span
    transformTemplate={k === 1 ? undefined : unscale(k)}
    layoutId={still ? undefined : `tile-${id}`}
    initial={enter ? { ...enter, opacity: 0 } : false}
    animate={{ x: 0, y: 0, opacity: 1 }}
    transition={{ ...enterWith, layout: TRAVEL }}
    style={{ display: 'flex' }}
  >
    <Tile id={id} {...tile} />
  </motion.span>
  );
};

/** The gold indicator turns face up once, at the start of a hand. */
export const GoldFlip = ({ id, flip }: { id: TileId; flip: boolean }) => (
  <motion.span
    style={{ display: 'grid', transformStyle: 'preserve-3d' }}
    initial={flip ? { rotateY: 180 } : false}
    animate={{ rotateY: 0 }}
    transition={GOLD_FLIP}
  >
    <span style={{ gridArea: '1/1', backfaceVisibility: 'hidden' }}><Tile id={id} gold /></span>
    <span style={{ gridArea: '1/1', backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}><Tile id={null} /></span>
  </motion.span>
);
