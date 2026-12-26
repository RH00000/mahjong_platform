/**
 * Phase 10: the Rules button and its drawer (your picks: a side drawer that covers the right of the table,
 * nothing moves; R opens and closes it; Esc closes it first, so it never passes a claim by accident).
 * Fixed to the window's top right, not the table stage: a window wider than 16:9 leaves green beside the stage.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import guide from '../../../../docs/how-to-play.md?raw';
import { local } from '../storage';
import { render } from './markdown';
import s from './RulesDrawer.module.css';

const SLIDE = { duration: 0.25, ease: [0.23, 1, 0.32, 1] } as const; // DESIGN.md: things that appear ease out

/** Drag handle (your pick): 360px up to 70% of the window, so some table always shows; the width is remembered. */
const WIDTH_KEY = 'mahjong.rulesWidth';
const MIN_W = 360;
const DEFAULT_W = 420;
const KEY_STEP = 20;
const maxW = () => Math.max(MIN_W, Math.floor(innerWidth * 0.7));
export const clampWidth = (w: number) => Math.round(Math.min(maxW(), Math.max(MIN_W, w)));

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');

/** `before`: other corner buttons, set left of Rules (the table's Leave). */
export const RulesDrawer = ({ before }: { before?: ReactNode }) => {
  const [open, setOpen] = useState(false);
  const { body, sections } = useMemo(() => render(guide), []);
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidthState] = useState(() => clampWidth(Number(local.get(WIDTH_KEY)) || DEFAULT_W));
  const setWidth = (w: number) => {
    const c = clampWidth(w);
    setWidthState(c);
    local.set(WIDTH_KEY, String(c));
  };
  // Dragging: the drawer's left edge follows the pointer. Pointer capture keeps the drag going if the pointer leaves the thin handle.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault(); // no text selection while dragging
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(innerWidth - e.clientX);
  };

  useEffect(() => {
    // Capture: this runs before the claim bar's own key handler, so Esc closes the drawer and does nothing else.
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'r') setOpen((x) => !x);
      else if (key === 'escape' && open) {
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [open]);

  const jump = (id: string) => scroller.current?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'start' });

  return (
    <>
      {/* Hidden while open: the drawer has its own ✕, and the buttons would sit on the top seat's tiles. */}
      {!open && (
        <div className={s.corner}>
          {before}
          <button className={s.toggle} aria-expanded={false} aria-controls="rules" onClick={() => setOpen(true)}>
            Rules <span className={s.k}>R</span>
          </button>
        </div>
      )}
      <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {open && (
          <motion.aside id="rules" className={s.drawer} aria-label="Rules" initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }} transition={SLIDE} style={{ width }}>
            <div className={s.handle} role="separator" aria-orientation="vertical" aria-label="Rules width"
              aria-valuemin={MIN_W} aria-valuemax={maxW()} aria-valuenow={width} tabIndex={0}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') setWidth(width + KEY_STEP);
                else if (e.key === 'ArrowRight') setWidth(width - KEY_STEP);
                else return;
                e.preventDefault();
              }} />
            <header className={s.head}>
              <h2>Rules</h2>
              <button className={s.close} aria-label="Close the rules" autoFocus onClick={() => setOpen(false)}>✕</button>
            </header>
            <nav className={s.toc} aria-label="Sections">
              {sections.map((x) => <button key={x.id} onClick={() => jump(x.id)}>{x.title.replace(/\s*\(.*\)$/, '')}</button>)}
            </nav>
            <div className={s.body} ref={scroller}>{body.slice(1) /* the guide's own # title: the drawer has one */}</div>
          </motion.aside>
        )}
      </AnimatePresence>
      </MotionConfig>
    </>
  );
};
