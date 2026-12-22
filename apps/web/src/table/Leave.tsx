import { useEffect, useState } from 'react';
import s from './Leave.module.css';

/**
 * Phase 10 (your pick B): Leave, always in the table's corner. The first click asks on the button itself, no popup.
 * `ask` off: nothing to warn about, the match is over.
 * Yes goes home; the server sees the socket close and the bot plays the seat to the end of the match.
 */
export const Leave = ({ onLeave, ask = true, label = 'Leave' }: { onLeave: () => void; ask?: boolean; label?: string }) => {
  const [asking, setAsking] = useState(false);
  // Esc backs out of the question (capture: before the claim bar would read it as Pass).
  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      setAsking(false);
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [asking]);

  if (!asking) return <button className={s.leave} onClick={() => (ask ? setAsking(true) : onLeave())}>{label}</button>;
  return (
    <span className={s.ask} role="group" aria-label="Leave the match?">
      <span><b>Leave the match?</b> A bot plays your seat until it ends.</span>
      <button className={s.yes} onClick={onLeave}>Yes, leave</button>
      <button className={s.leave} autoFocus onClick={() => setAsking(false)}>Stay</button>
    </span>
  );
};
