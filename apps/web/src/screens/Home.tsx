import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { GameSummary } from '@mahjong/server/src/store';
import { HTTP_URL } from '../config';
import { Tile } from '../tiles/Tile';
import { RulesDrawer } from '../rules/RulesDrawer';
import s from './Home.module.css';

const RECENT = 5;
const who = (g: GameSummary) => {
  const bots = g.players.filter((p) => p.bot).length;
  const names = g.players.filter((p) => !p.bot).map((p) => p.name);
  return [names.join(', '), bots && `${bots} bot${bots > 1 ? 's' : ''}`].filter(Boolean).join(' + ');
};
const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Finished games, newest first; each opens the replay page. Nothing shows if there are none or the server can't be reached. */
const Recent = () => {
  const [games, setGames] = useState<GameSummary[]>([]);
  useEffect(() => {
    fetch(`${HTTP_URL}/games`).then((r) => (r.ok ? r.json() : [])).then(setGames, () => {});
  }, []);
  if (games.length === 0) return null;
  return (
    <nav className={s.recent} aria-label="Recent games">
      <h2>Recent games</h2>
      {games.slice(0, RECENT).map((g) => (
        <a key={g.id} href={`?replay=${g.id}`}>
          <span>{who(g)}</span>
          <time dateTime={g.finishedAt}>{when(g.finishedAt)}</time>
        </a>
      ))}
    </nav>
  );
};

const NAME_KEY = 'mahjong.name';
const NAME_MAX = 20; // same limit as the server

interface Props {
  ready: boolean;
  busy: boolean;
  error: string | null;
  create: (name: string) => void;
  join: (code: string, name: string) => void;
}

export const Home = ({ ready, busy, error, create, join }: Props) => {
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [code, setCode] = useState('');
  const n = name.trim();
  const remember = () => localStorage.setItem(NAME_KEY, n);
  const can = ready && !busy;
  // The buttons work with an empty box too: they go to it and say what's missing. Greyed out, they looked broken.
  const [missing, setMissing] = useState<'name' | 'code' | null>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  const codeBox = useRef<HTMLInputElement>(null);
  const ask = (what: 'name' | 'code') => {
    setMissing(what);
    (what === 'name' ? nameBox : codeBox).current?.focus();
  };
  const onCreate = () => {
    if (!n) return ask('name');
    remember();
    create(n);
  };
  const onJoin = (e: FormEvent) => {
    e.preventDefault();
    if (!can) return;
    if (!n) return ask('name');
    if (code.length !== 5) return ask('code');
    remember();
    join(code, n);
  };

  return (
    <main className={s.home}>
      <header className={s.title}>
        <h1>Xiamen Mahjong</h1>
        <p>
          <span className={s.hz}>厦门麻将</span> · 4 players, Gold rules
        </p>
      </header>

      <div className={s.decor} aria-hidden>
        <div className={s.wall}>{Array.from({ length: 6 }, (_, i) => <Tile key={i} id={null} />)}</div>
        <div className={s.wall}>{Array.from({ length: 6 }, (_, i) => <Tile key={i} id={null} />)}</div>
      </div>

      <form className={s.form} onSubmit={onJoin}>
        <div className={s.labelRow}>
          <label htmlFor="name">Your name</label>
          <span id="name-hint" role="status">{missing === 'name' && 'Enter your name first'}</span>
        </div>
        <input id="name" ref={nameBox} value={name} maxLength={NAME_MAX} autoComplete="nickname" aria-describedby="name-hint" onChange={(e) => (setName(e.target.value), setMissing(null))} />
        <button type="button" className={s.create} disabled={!can} onClick={onCreate}>
          Create room
        </button>
        <div className={s.joinRow}>
          <input id="code" ref={codeBox} aria-label="Room code" aria-describedby="form-status" placeholder="CODE" value={code}
            // No maxLength: the browser would cut a paste like "  2v 4l5" before the spaces are stripped.
            onChange={(e) => (setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5)), setMissing(null))} />
          <button type="submit" className={s.join} disabled={!can}>Join</button>
        </div>
        <p id="form-status" className={s.status} role="status">{!ready ? 'Connecting to the server…' : missing === 'code' ? 'Enter the 5-character room code' : error}</p>
      </form>

      <Recent />
      <RulesDrawer />
    </main>
  );
};
