/**
 * Phase 2d: play one hand in the terminal against 3 random bots. You are seat 0.
 *   pnpm play [seed]
 * Everything on screen comes from viewFor(state, 0), never from the raw state,
 * so this also shows what the server will send a player.
 */
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  applyAction, createRng, FIRST_FLOWER, isFlower, legalActions, setup, startGame, tileType, viewFor,
  type Action, type GameState, type MeldView, type PlayerView, type Seat, type TileId,
} from '../src/index.js';

const ME: Seat = 0;
const seed = process.argv[2] ?? String(Math.floor(Math.random() * 1e9));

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
const W = () => L.words;

const legend = (): void => {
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

const name = (id: TileId, v: PlayerView): string => {
  if (isFlower(id)) return L.flowers[id - FIRST_FLOWER]!;
  const t = tileType(id);
  return `${(t % 9) + 1}${'mpsz'[Math.floor(t / 9)]}${t === v.gold ? '*' : ''}`;
};
const names = (ids: TileId[], v: PlayerView): string => ids.map((id) => name(id, v)).join(' ') || '-';
const meld = (m: MeldView, v: PlayerView): string => `[${W()[m.kind]} ${m.tiles ? names(m.tiles, v) : '????'}]`;
const who = (s: Seat): string => (s === ME ? 'you' : `seat ${s}`);

const render = (v: PlayerView): void => {
  console.log(`\n──── seed ${seed} · wall ${v.wallCount} · gold ${name(v.goldIndicator, v)} · banker ${who(v.banker)} · dice ${v.dice.join('+')}`);
  v.players.forEach((p, s) => {
    const head = s === ME ? 'you (seat 0)' : `seat ${s} (bot) ${p.handCount} tiles`;
    console.log(`${head.padEnd(22)} flowers ${names(p.flowers, v)}   ${p.melds.map((m) => meld(m, v)).join(' ')}`);
    console.log(`${''.padEnd(22)} discards ${names(p.discards, v)}`);
  });
  const ph = v.phase;
  const drew = ph.kind === 'turn' && ph.seat === ME && ph.drew;
  const rest = (drew ? v.hand.slice(0, -1) : v.hand.slice()).sort((a, b) => a - b);
  console.log(`\nyour hand: ${names(rest, v)}${drew ? `  [${name(v.hand[v.hand.length - 1]!, v)}]` : ''}`);
  if (v.youJin) console.log(`(you are in ${W().youJin}: you can only win on your own draw)`);
  if (ph.kind === 'opening') console.log('Opening: you may declare a win right after the gold flip.');
  if (ph.kind === 'claim') console.log(`${who(ph.from)} ${ph.robKong ? `adds a ${W().jiaGang} with` : 'discarded'} ${name(ph.tile, v)}`);
};

const label = (a: Action, v: PlayerView): string => {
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

const rl = createInterface({ input: stdin, output: stdout });
rl.on('close', () => process.exit(0)); // Ctrl+D / end of piped input

/** Your legal actions as a numbered menu. Copies of the same tile are one entry. */
const ask = async (v: PlayerView): Promise<Action> => {
  const order = (a: Action) => (a.type === 'discard' ? a.tile : 1000);
  const opts = new Map<string, Action>();
  for (const a of [...v.legal].sort((x, y) => order(x) - order(y))) if (!opts.has(label(a, v))) opts.set(label(a, v), a);
  const list = [...opts];
  const cells = list.map(([l], i) => `${String(i + 1).padStart(2)}) ${l}`.padEnd(22));
  for (let i = 0; i < cells.length; i += 4) console.log(cells.slice(i, i + 4).join(''));
  for (;;) {
    const ans = (await rl.question('> ')).trim().toLowerCase();
    if (ans === '?') legend();
    else if (ans === 'q') process.exit(0);
    else {
      const n = Number(ans);
      if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1]![1];
      console.log(`type 1-${list.length}, ? for the legend, q to quit`);
    }
  }
};

const botRng = createRng(`bots-${seed}`);
/** Random bot: always takes a win, otherwise any legal action. */
const botPick = (legal: Action[]): Action => {
  const hus = legal.filter((a) => a.type === 'hu');
  const from = hus.length ? hus : legal;
  return from[botRng.nextInt(from.length)]!;
};

const step = (st: GameState, a: Action): GameState => {
  const r = applyAction(st, a);
  if (!r.ok) throw new Error(r.reason); // can't happen: every action comes from legalActions
  return r.state;
};

L = (await rl.question('Can you read these: 中 发 白 ? [y/n] ')).trim().toLowerCase().startsWith('n') ? PINYIN : HANZI;
legend();
let st = startGame(setup(createRng(seed), createRng(`banker-${seed}`).nextInt(4) as Seat));
while (st.phase.kind !== 'over') {
  const v = viewFor(st, ME);
  if (v.legal.length) {
    render(v);
    st = step(st, await ask(v));
  } else st = step(st, botPick(legalActions(st))); // nothing for you to decide, so every listed action is a bot's
}

const v = viewFor(st, ME);
render(v);
if (v.phase.kind === 'over') {
  const r = v.phase.result;
  console.log(r.winner === null ? '\nDraw game: 16 tiles left.' : `\n${who(r.winner)} won: ${W()[r.kind]}${r.tile !== undefined ? ` on ${name(r.tile, v)}` : ''}${r.from !== undefined ? ` from ${who(r.from)}` : ''}`);
  v.phase.hands.forEach((h, s) => console.log(`${who(s as Seat).padEnd(8)} ${names([...h].sort((a, b) => a - b), v)}`));
}
console.log(`\nReplay this deal: pnpm play ${seed}`);
rl.close();
