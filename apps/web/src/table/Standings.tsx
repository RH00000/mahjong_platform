import type { Seat } from '@mahjong/engine';
import type { LobbySeat, MatchView } from '@mahjong/server/src/protocol';
import { motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { PANEL, ROW_STAGGER } from './motion';
import { nameOf } from './parts';
import s from './Standings.module.css';

interface Props {
  you: Seat;
  seats: LobbySeat[];
  match: MatchView;
  /** Shown in the footer: the connection is lost, or what the server said to the last thing I pressed. */
  error: string | null;
  onRematch: () => void;
  onLeave: () => void;
  /** Phase 14 (your pick A): the ranking on the left, each player's hands on the same row on the right. */
  phone?: boolean;
}

const START = 100; // rules.md: every 考 starts at 100 水
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

/** Rank by stack. Ties share a rank: "3=" (my call, flagged). */
export const ranks = (stacks: number[]): string[] =>
  stacks.map((x) => {
    const above = stacks.filter((y) => y > x).length;
    const tied = stacks.filter((y) => y === x).length > 1;
    return `${above + 1}${tied ? '=' : ''}`;
  });

/** Phase 10: after the last hand. Ranking with stack bars, then hand by hand (each column opens that hand's replay). */
export const Standings = ({ you, seats, match, error, onRematch, onLeave, phone = false }: Props) => {
  // Rematch lands where "See standings" was: for half a second, the second half of a double click (or an Enter still held) isn't a vote.
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setFresh(false), 500);
    return () => clearTimeout(t);
  }, []);
  const r = ranks(match.stacks);
  const order = ([0, 1, 2, 3] as Seat[]).sort((a, b) => match.stacks[b]! - match.stacks[a]! || a - b);
  const top = Math.max(...match.stacks, 1);
  const ready = match.ready;
  const imIn = ready?.seats.includes(you) ?? false;
  const want = ready ? ready.humans.filter((x) => ready.seats.includes(x)).length : 0;
  const replay = (hand: number) => (match.id ? `?replay=${match.id}&hand=${hand}` : undefined);

  return (
    <motion.div className={s.dim} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={PANEL}>
      <motion.section className={`${s.panel} ${phone ? s.phone : ''}`} role="dialog" aria-label="Final standings" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={PANEL}>
        <header className={s.head}>
          <span className={s.big}>终</span>
          <h2>{match.stacks[you] === top ? 'You win the match!' : `${nameOf(seats, order[0]!)} wins the match`}</h2>
          <span className={s.meta}>{match.history.length} hands · one 考 from 100 水</span>
        </header>

        <div className={s.body}>
        <ol className={s.ranking} aria-label="Ranking">
          {order.map((x, i) => (
            <motion.li key={x} className={x === you ? s.me : ''} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ ...PANEL, delay: 0.1 + i * ROW_STAGGER }}>
              <span className={s.rank}>{r[x]}</span>
              <b className={s.name}><span>{nameOf(seats, x)}</span>{x === you && <span className={s.tag}>you</span>}</b>
              <span className={s.bar} aria-hidden><i style={{ width: `${(100 * match.stacks[x]!) / top}%` }} /></span>
              <span className={s.stack}>{match.stacks[x]}</span>
              <span className={s.net}>{signed(match.stacks[x]! - START)}</span>
            </motion.li>
          ))}
        </ol>

        <div className={s.gridWrap}>
          <table className={s.grid} aria-label="Hand by hand">
            <thead>
              <tr>
                <th />
                {match.history.map((_, h) => (
                  <th key={h}>{replay(h) ? <a href={replay(h)} target="_blank" rel="noreferrer" title={`Replay hand ${h + 1}`}>{h + 1}</a> : h + 1}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {order.map((x) => (
                <tr key={x}>
                  <th>{nameOf(seats, x)}</th>
                  {match.history.map((h, i) => (
                    <td key={i} className={h.winner === x ? s.won : h.delta[x]! < 0 ? s.paid : ''}>{h.delta[x] ? signed(h.delta[x]!) : '·'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </div>

        <footer className={s.foot}>
          <span className={s.note} role="status">{error ?? (ready ? `${want} / ${ready.humans.length} want a rematch` : 'This room has closed')}</span>
          {/* On a phone the corner's Leave is right there. */}
          {!phone && <button className={s.ghost} onClick={onLeave}>Leave</button>}
          {/* autoFocus: Enter is rematch */}
          {ready && <button className={s.cta} autoFocus disabled={imIn} aria-disabled={fresh || undefined} onClick={() => fresh || onRematch()} onKeyDown={(e) => { if (e.key === 'Enter' && e.repeat) e.preventDefault(); }}>{imIn ? 'Waiting for others…' : 'Rematch'}</button>}
        </footer>
      </motion.section>
    </motion.div>
  );
};
