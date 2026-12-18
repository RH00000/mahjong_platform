import { FIRST_FLOWER } from '@mahjong/engine';
import { Tile } from './tiles/Tile';
import { tileName } from './tiles/faces';
import s from './TileSheet.module.css';

/** Dev page (?sheet): every tile face and state, for checking the art against DESIGN.md. */
const range = (from: number, n: number, step = 1) => Array.from({ length: n }, (_, i) => from + i * step);
const rows: [string, number[]][] = [
  ['Characters 万', range(0, 9, 4)],
  ['Dots 筒', range(36, 9, 4)],
  ['Bamboo 条', range(72, 9, 4)],
  ['Winds and dragons', range(108, 7, 4)],
  ['Seasons and flowers', range(FIRST_FLOWER, 8)],
];

const Cell = ({ id, label, selected, gold }: { id: number | null; label: string; selected?: boolean; gold?: boolean }) => (
  <div className={s.cell}>
    <Tile id={id} selected={selected ?? false} gold={gold ?? false} />
    <span>{label}</span>
  </div>
);

export const TileSheet = () => (
  <main className={s.sheet}>
    <h1>Tile sheet</h1>
    {rows.map(([title, ids]) => (
      <section key={title}>
        <h2>{title}</h2>
        <div className={s.row}>{ids.map((id) => <Cell key={id} id={id} label={tileName(id)} />)}</div>
      </section>
    ))}
    <section>
      <h2>States</h2>
      <div className={s.row}>
        <Cell id={null} label="Face down" />
        <Cell id={16} label="Selected" selected />
        <Cell id={60} label="Gold" gold />
        <div className={`${s.row}`}>
          {[56, 44, 34].map((w) => (
            <span key={w} style={{ ['--tile-w' as string]: `${w}px` }} className={s.cell}>
              <Tile id={128} />
              <span>{w}px</span>
            </span>
          ))}
        </div>
      </div>
    </section>
  </main>
);
