import s from './Home.module.css';

/** Another tab or device resumed this seat. This tab stays quiet until you take the seat back. */
export const Replaced = ({ playHere }: { playHere: () => void }) => (
  <main className={s.home}>
    <header className={s.title}>
      <h1>You're playing in another tab</h1>
      <p>This one stopped, so the two don't fight over your seat.</p>
      <div className={`${s.form} ${s.under}`}>
        <button type="button" className={s.create} onClick={playHere} autoFocus>
          Play here
        </button>
      </div>
    </header>
  </main>
);
