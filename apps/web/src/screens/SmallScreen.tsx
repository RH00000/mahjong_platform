import { useState, type ReactNode } from 'react';
import { Tile } from '../tiles/Tile';
import s from './SmallScreen.module.css';

/** Phone-sized: the 1280×720 table can't fit. Checked once when the page opens, so resizing a desktop window never covers a game. */
const SMALL = '(max-width: 899px), (max-height: 499px)';
const SEEN = 'mahjong.smallOk';

/**
 * Phase 12 stopgap until Phase 14 (full mobile): on a phone, say what this is and that it's played on a computer,
 * instead of a desktop table running off the screen. "Continue anyway" lasts for the tab's session.
 */
export const SmallScreen = ({ children }: { children: ReactNode }) => {
  const [show, setShow] = useState(() => matchMedia(SMALL).matches && !sessionStorage.getItem(SEEN));
  if (!show) return children;
  const go = () => {
    sessionStorage.setItem(SEEN, '1');
    setShow(false);
  };
  return (
    <main className={s.notice}>
      <div className={s.tiles} aria-hidden>
        {Array.from({ length: 4 }, (_, i) => <Tile key={i} id={null} />)}
      </div>
      <h1>Xiamen Mahjong</h1>
      <p className={s.sub}><span className={s.hz}>厦门麻将</span> · 4 players, Gold rules</p>
      <p>Live four-player mahjong in the browser, with friends or bots.</p>
      <p>The table needs a bigger screen. Open this link on a computer.</p>
      <button type="button" onClick={go}>Continue anyway</button>
    </main>
  );
};
