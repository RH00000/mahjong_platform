import type { PlayerView, Reason, Seat, WinKind } from '@mahjong/engine';
import type { LobbySeat, MatchView } from '@mahjong/server/src/protocol';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { Tile } from '../tiles/Tile';
import { Countdown } from './ClaimBar';
import { PANEL, ROW_STAGGER } from './motion';
import { isGoldTile, sortTiles } from './layout';
import { Flowers, Melds, nameOf, SeatPlate } from './parts';
import s from './EndPanel.module.css';

interface Props {
  view: PlayerView;
  seats: LobbySeat[];
  /** Null for a v1 single-hand replay: no scoring then. */
  match: MatchView | null;
  /** Shown in the footer: the connection is lost, or what the server said to the last thing I pressed. */
  error?: string | null;
  timeLeftMs: number | null;
  /** See ClientState: a reconnect restarts the countdown. */
  joins?: number;
  /** Next hand (between hands). */
  onReady: () => void;
  /** After the last hand: open the final standings. */
  onStandings: () => void;
  /** Replay page: its controls instead of the footer. */
  controls?: ReactNode;
  /** Phase 14 (your pick A): result first. The score and everyone's points up top, the hands scroll below, the button stays put. */
  phone?: boolean;
}

/** English first, hanzi beside it. Xiamen-only wins keep pinyin + a one-line explanation (DESIGN.md Voice). */
export const WINS: Record<WinKind, { en: string; hz: string; explain?: string }> = {
  pingHu: { en: 'Win on a discard', hz: '平胡' },
  ziMo: { en: 'Self-drawn', hz: '自摸' },
  qiangGang: { en: 'Robbing the Kong', hz: '抢杠' },
  youJin: { en: 'Youjin', hz: '游金', explain: "One gold left as your pair's missing half, so any draw wins. You can only win on your own draw." },
  qiangJin: { en: 'Qiangjin', hz: '抢金', explain: 'Right after the gold opens: win by taking the face-up indicator.' },
  sanJinDao: { en: 'Sanjindao', hz: '三金倒', explain: 'Hold all 3 golds and win, whatever the rest of your hand is.' },
  tianHu: { en: 'Tianhu', hz: '天胡', explain: "The banker's opening hand is already complete." },
};

const SETS = {
  peng: ['Pong', '碰'], anKe: ['Concealed pung', '暗刻'], mingGang: ['Kong', '明杠'], jiaGang: ['Added Kong', '加杠'], anGang: ['Concealed Kong', '暗杠'],
} as const;

/** One 水 item of the tally: a picture of the set's tile where there is one, then what it is. */
const Item = ({ r }: { r: Reason }) => {
  let label: ReactNode;
  if (r.what === 'flower') label = `${r.count} flower${r.count > 1 ? 's' : ''}`;
  else if (r.what === 'flowerSet') label = r.set === 'seasons' ? 'Season set' : 'Flower set';
  else if (r.what === 'gold') label = <>{r.count} Gold <span className={s.hz}>金</span></>;
  else label = <><Tile id={r.tile * 4} /> {SETS[r.what][0]} <span className={s.hz}>{SETS[r.what][1]}</span></>;
  return <span className={s.chip}><b>{r.shui}</b><span>{label}</span></span>;
};

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

export const EndPanel = ({ view: v, seats, match, error = null, timeLeftMs, joins = 0, onReady, onStandings, controls, phone = false }: Props) => {
  if (v.phase.kind !== 'over') return null;
  const { result, hands } = v.phase;
  const winner = result.winner;
  const others = ([0, 1, 2, 3] as const).map((d) => ((v.seat + d) % 4) as Seat).filter((x) => x !== winner);
  const order = winner === null ? others : [winner, ...others];
  const kind = result.winner === null ? null : result.kind;
  const win = kind === null ? null : WINS[kind];
  const winTile = result.winner === null ? undefined : result.tile;
  const from = result.winner === null ? undefined : result.from;
  const whose = (x: Seat) => (x === v.seat ? 'your' : `${nameOf(seats, x)}’s`);
  const score = match?.score ?? null;
  const delta = match?.history[match.hand]?.delta;
  const ready = match?.ready ?? null;
  const imReady = ready?.seats.includes(v.seat) ?? false;
  const readyCount = ready ? ready.humans.filter((x) => ready.seats.includes(x)).length : 0;
  const next = match?.next ?? null;
  const points = (x: Seat) => match && delta && <>
    <b className={`${s.delta} ${delta[x]! > 0 ? s.up : ''}`} aria-label={`${nameOf(seats, x)} this hand`}>{signed(delta[x]!)}</b>
    <span className={s.stack} aria-label={`${nameOf(seats, x)} stack`}>{match.stacks[x]}</span>
  </>;

  return (
    <motion.div className={s.dim} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={PANEL}>
      <motion.section className={`${s.panel} ${phone ? s.phone : ''}`} role="dialog" aria-label="End of hand" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={PANEL}>
        <header className={s.head}>
          <span className={s.big}>{winner === null ? '流局' : '胡'}</span>
          <h2>{winner === null ? 'Draw game' : `${nameOf(seats, winner)} wins!`}</h2>
          <span className={s.gold}>
            {match && `Hand ${match.hand + 1} · `}Gold <span className={s.hz}>金</span> <Tile id={v.goldIndicator} gold />
          </span>
        </header>
        <div className={s.body}>
        <p className={s.sub}>
          {win ? (
            <>
              <span title={win.explain}>{win.en} <span className={s.hz}>{win.hz}</span></span>
              {from !== undefined && <span>· {kind === 'qiangGang' ? `robbing ${whose(from)} Kong` : `on ${whose(from)} discard`}</span>}
              {winTile !== undefined && <span className={s.winTile}>· winning tile <Tile id={winTile} /></span>}
            </>
          ) : (
            'The wall ran down to 16 tiles with no winner. Nobody pays.'
          )}
        </p>
        {score && (
          // The rules.md formula, written out: (base + 水) × multiplier = what each of the other three pays.
          <div className={s.tally} aria-label="Score">
            <span className={s.label}>Each pays</span>
            <span className={s.op}>(</span>
            <span className={s.chip}><b>{score.base}</b><span>{score.winner === v.banker ? 'banker base' : 'base'}</span></span>
            {score.reasons.map((r, i) => <span key={i} className={s.plus}><span className={s.op}>+</span><Item r={r} /></span>)}
            <span className={s.op}>) × {score.multiplier}</span>
            <span className={s.label}>{WINS[score.kind].en.toLowerCase()}</span>
            <span className={s.total}>= {score.pay}</span>
          </div>
        )}
        {match && (phone
          ? <div className={s.points}>
              {order.map((x) => <div key={x}><SeatPlate seat={x} view={v} seats={seats} active={x === winner} />{points(x)}</div>)}
            </div>
          : <div className={`${s.row} ${s.cols}`} aria-hidden>
              <span /><span /><span>This hand</span><span>Stack</span>
            </div>)}
        {order.map((x, i) => (
          <motion.div
            key={x}
            className={`${s.row} ${match && !phone ? '' : s.noScore} ${x === winner ? s.winner : ''}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...PANEL, delay: 0.1 + i * ROW_STAGGER }}
          >
            <SeatPlate seat={x} view={v} seats={seats} active={x === winner} />
            <div className={s.tiles}>
              <span className={s.hand} aria-label={`${nameOf(seats, x)}'s hand`}>
                {sortTiles(v, hands[x]!).map((id) => (
                  <Tile key={id} id={id} gold={isGoldTile(v, id)} selected={x === winner && id === winTile} />
                ))}
              </span>
              <Melds melds={v.players[x]!.melds} />
              <Flowers ids={v.players[x]!.flowers} />
            </div>
            {!phone && points(x)}
          </motion.div>
        ))}
        </div>
        <footer className={s.foot}>
          {controls ?? (!match ? null : match.over ? (
            <>
              <span className={s.note} role="status">{error ?? 'That was the last hand: someone has run out of 水.'}</span>
              {/* autoFocus: Enter opens the standings */}
              <button className={s.cta} autoFocus onClick={onStandings}>See standings</button>
            </>
          ) : (
            <>
              <span className={s.note} role="status">
                {error ?? (next && `Next hand: ${next.banker === v.seat ? 'you bank' : `${nameOf(seats, next.banker)} banks`}, base ${next.base}.`)}
              </span>
              {ready && <span className={s.ready}>{readyCount} / {ready.humans.length} ready</span>}
              {timeLeftMs !== null && <Countdown key={`${joins}-${timeLeftMs}`} ms={timeLeftMs} />}
              {/* autoFocus: Enter is ready */}
              <button className={s.cta} autoFocus disabled={imReady} onClick={onReady}>{imReady ? 'Waiting for others…' : 'Next hand'}</button>
            </>
          ))}
        </footer>
      </motion.section>
    </motion.div>
  );
};
