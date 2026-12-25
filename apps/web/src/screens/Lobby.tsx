import { useState } from 'react';
import type { LobbySeat } from '@mahjong/server/src/protocol';
import { spotOf } from '../table/layout';
import { RulesDrawer } from '../rules/RulesDrawer';
import s from './Lobby.module.css';

interface Props {
  code: string;
  seats: LobbySeat[];
  you: number | null;
  error: string | null;
  fillBots: () => void;
}


export const Lobby = ({ code, seats, you, error, fillBots }: Props) => {
  const [copied, setCopied] = useState(false);
  const me = you ?? 0;
  const empty = 4 - seats.length;
  const copy = () =>
    navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${code}`).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});

  return (
    <main className={s.lobby}>
      {[0, 1, 2, 3].map((seat) => {
        const p = seats[seat];
        const spot = spotOf(seat, me);
        return (
          <div key={seat} className={`${s.plate} ${s[spot]} ${!p ? s.empty : seat === me ? s.me : ''}`}>
            {p ? (
              <>
                <span className={p.connected ? s.on : s.off} title={p.connected ? 'Connected' : 'Disconnected'} />
                <b>{p.name}</b>
                {seat === me && <span className={s.tag}>you</span>}
                {!p.connected && <span className={s.tag}>away</span>}
              </>
            ) : (
              'Waiting for a player…'
            )}
          </div>
        );
      })}

      <section className={s.center}>
        <span className={s.label}>Room code</span>
        <div className={s.code} aria-label={`Room code ${code}`}>
          {[...code].map((c, i) => <span key={i} className={s.letter}>{c}</span>)}
        </div>
        <div className={s.buttons}>
          <button className={s.ghost} onClick={copy}>{copied ? 'Link copied' : 'Copy invite link'}</button>
          <button className={s.start} onClick={fillBots}>
            Fill {empty} {empty === 1 ? 'seat' : 'seats'} with bots · Start
          </button>
        </div>
        <p className={s.label} role="status">{error ?? 'The hand starts when all 4 seats are full.'}</p>
      </section>
      <RulesDrawer />
    </main>
  );
};
