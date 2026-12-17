/**
 * Terminal drawing for one PlayerView, shared by `pnpm play` (local) and the
 * Phase 4 network client (apps/server/scripts/client.ts).
 */
import { FIRST_FLOWER, isFlower, tileType, type Action, type MeldView, type PlayerView, type Seat, type TileId } from '../src/index.js';

// Hanzi if the terminal can show them, else plain pinyin (no tone marks).
const HANZI = {
  suits: 'm = 万 wan   p = 筒 dots   s = 条 bamboo        e.g. 5m = 五万',
  honors: '1z 东  2z 南  3z 西  4z 北  5z 白  6z 发  7z 中',
  flowers: ['春', '夏', '秋', '冬', '梅', '兰', '竹', '菊'],
  words: {
    chi: '吃', peng: '碰', mingGang: '明杠', anGang: '暗杠', jiaGang: '加杠', hu: '胡', pass: '过',
    pingHu: '平胡', ziMo: '自摸', qiangGang: '抢杠', youJin: '游金', tianHu: '天胡', sanJinDao: '三金倒', qiangJin: '抢金',
    gold: '金',
  },
};
const PINYIN: typeof HANZI = {
  suits: 'm = wan (characters)   p = tong (dots)   s = tiao (bamboo)',
  honors: '1z dong  2z nan  3z xi  4z bei  5z bai  6z fa  7z zhong',
  flowers: ['chun', 'xia', 'qiu', 'dong', 'mei', 'lan', 'zhu', 'ju'],
  words: {
    chi: 'chi', peng: 'peng', mingGang: 'ming gang', anGang: 'an gang', jiaGang: 'jia gang', hu: 'hu', pass: 'pass',
    pingHu: 'ping hu', ziMo: 'zi mo', qiangGang: 'qiang gang', youJin: 'you jin', tianHu: 'tian hu',
    sanJinDao: 'san jin dao', qiangJin: 'qiang jin', gold: 'jin',
  },
};
let L = HANZI;
export const W = () => L.words;
export const usePinyin = (yes: boolean): void => {
  L = yes ? PINYIN : HANZI;
};

export const legend = (): void => {
  const w = W();
  console.log(`
  Suits:   ${L.suits}
  Honors:  ${L.honors}
  Flowers: ${L.flowers.join('  ')}
  Calls:   ${w.chi} = run   ${w.peng} = triplet   ${w.mingGang} = open kong   ${w.anGang} = concealed kong   ${w.jiaGang} = add-on kong   ${w.pass} = pass
  Wins:    ${w.hu} = win   ${w.pingHu} = on a discard   ${w.ziMo} = self-draw   ${w.qiangGang} = rob a kong   ${w.qiangJin} = rob the gold
           ${w.sanJinDao} = three golds   ${w.tianHu} = banker's dealt hand wins   ${w.youJin} = gold-pair wait, wins on any draw
  *  = gold (${w.gold})     [5m] = the tile you just drew     ? = this legend     q = quit
`);
};

export const name = (id: TileId, v: PlayerView): string => {
  if (isFlower(id)) return L.flowers[id - FIRST_FLOWER]!;
  const t = tileType(id);
  return `${(t % 9) + 1}${'mpsz'[Math.floor(t / 9)]}${t === v.gold ? '*' : ''}`;
};
export const names = (ids: TileId[], v: PlayerView): string => ids.map((id) => name(id, v)).join(' ') || '-';
const meld = (m: MeldView, v: PlayerView): string => `[${W()[m.kind]} ${m.tiles ? names(m.tiles, v) : '????'}]`;
export const who = (s: Seat, v: PlayerView): string => (s === v.seat ? 'you' : `seat ${s}`);

/** `title` starts the header line (e.g. the seed or the room code). */
export const render = (v: PlayerView, title: string): void => {
  console.log(`\n──── ${title} · wall ${v.wallCount} · gold ${name(v.goldIndicator, v)} · banker ${who(v.banker, v)} · dice ${v.dice.join('+')}`);
  v.players.forEach((p, s) => {
    const head = s === v.seat ? `you (seat ${s})` : `seat ${s} ${p.handCount} tiles`;
    console.log(`${head.padEnd(22)} flowers ${names(p.flowers, v)}   ${p.melds.map((m) => meld(m, v)).join(' ')}`);
    console.log(`${''.padEnd(22)} discards ${names(p.discards, v)}`);
  });
  const ph = v.phase;
  const drew = ph.kind === 'turn' && ph.seat === v.seat && ph.drew;
  const rest = (drew ? v.hand.slice(0, -1) : v.hand.slice()).sort((a, b) => a - b);
  console.log(`\nyour hand: ${names(rest, v)}${drew ? `  [${name(v.hand[v.hand.length - 1]!, v)}]` : ''}`);
  if (v.youJin) console.log(`(you are in ${W().youJin}: you can only win on your own draw)`);
  if (ph.kind === 'opening') console.log('Opening: you may declare a win right after the gold flip.');
  if (ph.kind === 'claim') console.log(`${who(ph.from, v)} ${ph.robKong ? `adds a ${W().jiaGang} with` : 'discarded'} ${name(ph.tile, v)}`);
};

export const label = (a: Action, v: PlayerView): string => {
  const w = W();
  switch (a.type) {
    case 'discard':
      return `discard ${name(a.tile, v)}`;
    case 'anGang':
    case 'jiaGang':
      return `${w[a.type]} ${name(a.tile, v)}`;
    case 'chi':
      return `${w.chi} ${names(a.tiles, v)} + ${v.phase.kind === 'claim' ? name(v.phase.tile, v) : '?'}`;
    case 'hu':
      return a.tile === undefined ? w.hu : `${w.hu} (${w.qiangJin}, drop ${name(a.tile, v)})`;
    default:
      return w[a.type];
  }
};

/** Your legal actions as a numbered menu (printed). Copies of the same tile are one entry. */
export const menu = (v: PlayerView): Action[] => {
  const order = (a: Action) => (a.type === 'discard' ? a.tile : 1000);
  const opts = new Map<string, Action>();
  for (const a of [...v.legal].sort((x, y) => order(x) - order(y))) if (!opts.has(label(a, v))) opts.set(label(a, v), a);
  const list = [...opts];
  const cells = list.map(([l], i) => `${String(i + 1).padStart(2)}) ${l}`.padEnd(22));
  for (let i = 0; i < cells.length; i += 4) console.log(cells.slice(i, i + 4).join(''));
  return list.map(([, a]) => a);
};

/** The end of a hand: who won, and every hand face up. */
export const renderOver = (v: PlayerView): void => {
  if (v.phase.kind !== 'over') return;
  const r = v.phase.result;
  console.log(r.winner === null ? '\nDraw game: 16 tiles left.' : `\n${who(r.winner, v)} won: ${W()[r.kind]}${r.tile !== undefined ? ` on ${name(r.tile, v)}` : ''}${r.from !== undefined ? ` from ${who(r.from, v)}` : ''}`);
  v.phase.hands.forEach((h, s) => console.log(`${who(s as Seat, v).padEnd(8)} ${names([...h].sort((a, b) => a - b), v)}`));
};
