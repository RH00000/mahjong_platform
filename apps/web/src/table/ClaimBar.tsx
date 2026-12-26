import { useEffect, useState } from 'react';
import type { PlayerView } from '@mahjong/engine';
import type { ClientAction } from '@mahjong/server/src/protocol';
import { Tile } from '../tiles/Tile';
import { claimGroups, type Group, type GroupKind } from './claim';
import s from './ClaimBar.module.css';

interface Props {
  view: PlayerView;
  timeLeftMs: number | null;
  note: string | null;
  act: (a: ClientAction) => void;
  /** On a phone: say tap, not keys. */
  touch?: boolean;
}

const LABEL: Record<GroupKind, { en: string; hz?: string; key: string; keyName: string }> = {
  hu: { en: 'Win', hz: '胡', key: 'w', keyName: 'W' },
  gang: { en: 'Kong', hz: '杠', key: 'k', keyName: 'K' },
  peng: { en: 'Pong', hz: '碰', key: 'p', keyName: 'P' },
  chi: { en: 'Chow', hz: '吃', key: 'c', keyName: 'C' },
  pass: { en: 'Pass', key: 'escape', keyName: 'Esc' },
};

/** The message took a moment to arrive, so count down a little early: never show time you don't have. */
const MARGIN_MS = 250;

export const Countdown = ({ ms }: { ms: number }) => {
  const [left, setLeft] = useState(ms - MARGIN_MS);
  useEffect(() => {
    const t0 = performance.now();
    const id = setInterval(() => setLeft(Math.max(0, ms - MARGIN_MS - (performance.now() - t0))), 100);
    return () => clearInterval(id);
  }, [ms]);
  return (
    <span className={`${s.timer} ${left <= 3000 ? s.danger : ''}`} aria-label={`${Math.ceil(left / 1000)} seconds left`}>
      <b>{Math.ceil(left / 1000)}</b>
      <i>
        <span style={{ width: `${(100 * left) / ms}%` }} />
      </i>
    </span>
  );
};

/** Remount per decision and per reconnect (key = joins + seq), so the pressed state and the picker reset. */
export const ClaimBar = ({ view, timeLeftMs, note, act, touch = false }: Props) => {
  const groups = claimGroups(view);
  const [pressed, setPressed] = useState<GroupKind | null>(null);
  const [picking, setPicking] = useState<Group | null>(null);

  const send = (kind: GroupKind, a: ClientAction) => {
    setPressed(kind);
    setPicking(null);
    act(a);
  };
  const press = (g: Group) => {
    if (pressed) return;
    if (g.options.length === 1) send(g.kind, g.options[0]!.action);
    else setPicking(g);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const key = e.key.toLowerCase();
      if (picking) {
        const n = Number(key);
        if (n >= 1 && n <= picking.options.length) send(picking.kind, picking.options[n - 1]!.action);
        else if (key === 'escape') setPicking(null);
        return;
      }
      const g = groups.find((x) => LABEL[x.kind].key === key);
      if (g) {
        e.preventDefault();
        press(g);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  // DESIGN.md: ← → pick, Enter confirms (the focused option's own click), Esc backs out. Stopped here, so the hand behind doesn't move too.
  const onPickerKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const to = e.key === 'ArrowLeft' ? 'previousElementSibling' : 'nextElementSibling';
      (document.activeElement?.[to] as HTMLElement | null)?.focus();
    } else if (!(e.key === 'Enter' && e.repeat)) return; // held since it opened the picker: not a choice
    e.preventDefault();
    e.stopPropagation();
  };

  const canDiscard = view.legal.some((a) => a.type === 'discard');
  const inWindow = view.phase.kind === 'claim' || view.phase.kind === 'opening';
  const message = note ?? (pressed && inWindow && !groups.length ? 'Waiting for others…' : canDiscard && !groups.length ? (touch ? 'Your turn · Tap a tile, tap again to discard' : 'Your turn · ← → select · Enter or click again to discard') : '');

  return (
    <div className={s.bar}>
      {picking && (
        <div className={s.picker} role="group" aria-label={`Choose a ${LABEL[picking.kind].en}`} onKeyDown={onPickerKey}>
          {picking.options.map((o, i) => (
            <button key={i} className={s.option} autoFocus={i === 0} onClick={() => send(picking.kind, o.action)}>
              <span className={s.optTiles}>{o.tiles.map((id, j) => <Tile key={j} id={id} />)}</span>
              <span className={s.k}>{i + 1}</span>
            </button>
          ))}
        </div>
      )}
      {groups.map((g) => {
        const l = LABEL[g.kind];
        return (
          <button key={g.kind} className={`${s.btn} ${s[g.kind]}`} aria-pressed={pressed === g.kind || picking?.kind === g.kind} disabled={pressed !== null} onClick={() => press(g)}>
            {l.hz && <span className={s.hz}>{l.hz}</span>}
            {l.en}
            {g.options.length > 1 && <span className={s.more}>×{g.options.length}</span>}
            <span className={s.k}>{l.keyName}</span>
          </button>
        );
      })}
      {message && <span className={s.msg} role="status">{message}</span>}
      {timeLeftMs !== null && view.legal.length > 0 && <Countdown ms={timeLeftMs} />}
    </div>
  );
};
