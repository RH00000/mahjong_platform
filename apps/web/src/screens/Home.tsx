import { useRef, useState, type FormEvent } from 'react';
import { recentGames, type RecentGame } from '../recent';
import { local } from '../storage';
import { Tile } from '../tiles/Tile';
import { RulesDrawer } from '../rules/RulesDrawer';
import s from './Home.module.css';

const who = (g: RecentGame) => {
  const bots = g.players.filter((p) => p.bot).length;
  const names = g.players.filter((p) => !p.bot).map((p) => p.name);
  return [names.join(', '), bots && `${bots} bot${bots > 1 ? 's' : ''}`].filter(Boolean).join(' + ');
};
const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** This browser's finished games, newest first; each opens the replay page. Nothing shows if there are none. */
const Recent = () => {
  const [games] = useState(recentGames);
  if (games.length === 0) return null;
  return (
    <nav className={s.recent} aria-label="Recent games">
      <h2>Recent games</h2>
      {games.map((g) => (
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

const cleanCode = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
/** The room code of an invite link (`?room=ABCDE`), or ''. */
const invitedTo = () => cleanCode(new URLSearchParams(location.search).get('room') ?? '');

interface Props {
  ready: boolean;
  busy: boolean;
  error: string | null;
  create: (name: string) => void;
  join: (code: string, name: string) => void;
}

export const Home = ({ ready, busy, error, create, join }: Props) => {
  const [name, setName] = useState(() => local.get(NAME_KEY) ?? '');
  const [invite] = useState(invitedTo);
  const [code, setCode] = useState(invite);
  const n = name.trim();
  const go = () => {
    local.set(NAME_KEY, n);
    if (invite) history.replaceState(null, '', location.pathname); // used up: Home shouldn't offer this room again after the match
  };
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
    go();
    create(n);
  };
  const onJoin = (e: FormEvent) => {
    e.preventDefault();
    if (!can) return;
    if (!n) return ask('name');
    if (code.length !== 5) return ask('code');
    go();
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
            onChange={(e) => (setCode(cleanCode(e.target.value)), setMissing(null))} />
          <button type="submit" className={s.join} disabled={!can}>Join</button>
        </div>
        <p id="form-status" className={s.status} role="status">{!ready ? 'Connecting to the server…' : busy ? 'Waiting for the server…' : missing === 'code' ? 'Enter the 5-character room code' : error ?? (invite && code === invite && (n ? 'Press Join to enter this room' : 'Enter your name to join this room'))}</p>
      </form>

      <Recent />
      <RulesDrawer before={<a className={s.feedback} href="https://github.com/RH00000/mahjong_platform/issues/new" target="_blank">Feedback</a>} />
    </main>
  );
};
