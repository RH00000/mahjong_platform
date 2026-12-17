/**
 * Phase 2d: play one hand in the terminal against 3 random bots. You are seat 0.
 *   pnpm play [seed]
 * Everything on screen comes from viewFor(state, 0), never from the raw state,
 * so this also shows what the server will send a player.
 */
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  applyAction, createRng, legalActions, setup, startGame, viewFor,
  type Action, type GameState, type PlayerView, type Seat,
} from '../src/index.js';
import { legend, menu, render, renderOver, usePinyin } from './render.js';

const ME: Seat = 0;
const seed = process.argv[2] ?? String(Math.floor(Math.random() * 1e9));

const rl = createInterface({ input: stdin, output: stdout });
rl.on('close', () => process.exit(0)); // Ctrl+D / end of piped input

const ask = async (v: PlayerView): Promise<Action> => {
  const list = menu(v);
  for (;;) {
    const ans = (await rl.question('> ')).trim().toLowerCase();
    if (ans === '?') legend();
    else if (ans === 'q') process.exit(0);
    else {
      const n = Number(ans);
      if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1]!;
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

usePinyin((await rl.question('Can you read these: 中 发 白 ? [y/n] ')).trim().toLowerCase().startsWith('n'));
legend();
let st = startGame(setup(createRng(seed), createRng(`banker-${seed}`).nextInt(4) as Seat));
while (st.phase.kind !== 'over') {
  const v = viewFor(st, ME);
  if (v.legal.length) {
    render(v, `seed ${seed}`);
    st = step(st, await ask(v));
  } else st = step(st, botPick(legalActions(st))); // nothing for you to decide, so every listed action is a bot's
}

const v = viewFor(st, ME);
render(v, `seed ${seed}`);
renderOver(v);
console.log(`\nReplay this deal: pnpm play ${seed}`);
rl.close();
