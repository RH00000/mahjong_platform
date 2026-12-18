import type { PlayerView, Seat, WinKind } from '@mahjong/engine';
import type { LobbySeat } from '@mahjong/server/src/protocol';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { Tile } from '../tiles/Tile';
import { PANEL, ROW_STAGGER } from './motion';
import { tileName } from '../tiles/faces';
import { isGoldTile, sortTiles } from './layout';
import { Flowers, Melds, nameOf, SeatPlate } from './parts';
import s from './EndPanel.module.css';

interface Props {
  view: PlayerView;
  seats: LobbySeat[];
  onNewGame: () => void;
  /** Replay page: its controls instead of the note and New game. */
  controls?: ReactNode;
}

/** English first, hanzi beside it. Xiamen-only wins keep pinyin + a one-line explanation (DESIGN.md Voice). */
const WINS: Record<WinKind, { en: string; hz: string; explain?: string }> = {
  pingHu: { en: 'Win on a discard', hz: '平胡' },
  ziMo: { en: 'Self-drawn', hz: '自摸' },
  qiangGang: { en: 'Robbing the Kong', hz: '抢杠' },
  youJin: { en: 'Youjin', hz: '游金', explain: "One gold left as your pair's missing half, so any draw wins. You can only win on your own draw." },
  qiangJin: { en: 'Qiangjin', hz: '抢金', explain: 'Right after the gold opens: win by taking the face-up indicator.' },
  sanJinDao: { en: 'Sanjindao', hz: '三金倒', explain: 'Hold all 3 golds and win, whatever the rest of your hand is.' },
  tianHu: { en: 'Tianhu', hz: '天胡', explain: "The banker's opening hand is already complete." },
};

export const EndPanel = ({ view: v, seats, onNewGame, controls }: Props) => {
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

  return (
    <motion.div className={s.dim} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={PANEL}>
      <motion.section className={s.panel} role="dialog" aria-label="End of hand" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={PANEL}>
        <header className={s.head}>
          <span className={s.big}>{winner === null ? '流局' : '胡'}</span>
          <h2>{winner === null ? 'Draw game' : `${nameOf(seats, winner)} wins!`}</h2>
          <span className={s.gold}>
            Gold <span className={s.hz}>金</span> <Tile id={v.goldIndicator} gold />
          </span>
        </header>
        <p className={s.sub}>
          {win ? (
            <>
              <span title={win.explain}>{win.en} <span className={s.hz}>{win.hz}</span></span>
              {from !== undefined && <span>· {kind === 'qiangGang' ? `robbing ${whose(from)} Kong` : `on ${whose(from)} discard`}</span>}
              {winTile !== undefined && <span className={s.winTile}>· winning tile <Tile id={winTile} /></span>}
            </>
          ) : (
            'The wall ran down to 16 tiles with no winner.'
          )}
        </p>
        {order.map((x, i) => (
          <motion.div
            key={x}
            className={`${s.row} ${x === winner ? s.winner : ''}`}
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
          </motion.div>
        ))}
        <footer className={s.foot}>
          {controls ?? (
            <>
              <span className={s.note}>This room closes in a minute.</span>
              {/* autoFocus: Enter starts a new game */}
              <button className={s.newGame} autoFocus onClick={onNewGame}>New game</button>
            </>
          )}
        </footer>
      </motion.section>
    </motion.div>
  );
};
