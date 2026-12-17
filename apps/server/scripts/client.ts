/**
 * Phase 4: play over the network from a terminal.
 *   pnpm client new <name>        create a room (prints its code)
 *   pnpm client <code> <name>     join one
 *   pnpm client resume <token>    take your seat back after a drop
 * SERVER_URL (default ws://localhost:3000), PINYIN=1 for no hanzi.
 * Like the browser will be: it draws what the server sends and nothing else.
 */
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline';
import { WebSocket } from 'ws';
import type { Action } from '@mahjong/engine';
import { label, legend, W, menu, render, renderOver, usePinyin } from '../../../packages/engine/scripts/render.js';
import type { ClientMsg, GameEvent, ServerMsg } from '../src/protocol.js';

const [cmd, arg] = process.argv.slice(2);
if (!cmd || !arg) {
  console.log('usage: pnpm client new <name> | pnpm client <code> <name> | pnpm client resume <token>');
  process.exit(1);
}
usePinyin(process.env.PINYIN === '1');

const ws = new WebSocket(process.env.SERVER_URL ?? 'ws://localhost:3000');
const send = (m: ClientMsg) => ws.send(JSON.stringify(m));
let code = '';
let seq = 0;
let options: Action[] = [];

const eventLine = (ev: GameEvent, view: Extract<ServerMsg, { type: 'state' }>['view']): string => {
  if (ev.type === 'noClaim') return 'nobody claimed it';
  const who = ev.seat === view.seat ? 'you' : `seat ${ev.seat}`;
  if (ev.type === 'anGang' && ev.tile === null) return `${who}: ${W().anGang} (face down)`;
  return `${who}: ${label(ev as Action, view)}`;
};

ws.on('open', () => {
  if (cmd === 'new') send({ type: 'create', name: arg });
  else if (cmd === 'resume') send({ type: 'resume', token: arg });
  else send({ type: 'join', code: cmd, name: arg });
});

ws.on('message', (data) => {
  const m = JSON.parse(data.toString()) as ServerMsg;
  switch (m.type) {
    case 'joined':
      code = m.code;
      console.log(`room ${m.code}. If you drop: pnpm client resume ${m.token}`);
      break;
    case 'lobby':
      console.log(`lobby ${m.code}: ${m.seats.map((s) => `${s.name}${s.connected ? '' : ' (away)'}`).join(', ')}`);
      console.log('waiting for 4 players; type "bots" to fill the empty seats and start');
      break;
    case 'state': {
      seq = m.seq;
      if (m.event) console.log(`\n>> ${eventLine(m.event, m.view)}`);
      if (m.view.phase.kind === 'over') {
        render(m.view, `room ${code}`);
        renderOver(m.view);
        process.exit(0);
      }
      options = [];
      if (m.view.legal.length) {
        render(m.view, `room ${code} · ${m.seq}`);
        options = menu(m.view);
      }
      break;
    }
    case 'error':
      console.log(`! ${m.reason}`);
  }
});
ws.on('close', () => {
  console.log('disconnected');
  process.exit(0);
});

const rl = createInterface({ input: stdin, output: stdout });
rl.on('line', (line) => {
  const ans = line.trim().toLowerCase();
  if (ans === 'q') process.exit(0);
  if (ans === '?') return legend();
  if (ans === 'bots') return send({ type: 'fillBots' });
  const n = Number(ans);
  const a = options[n - 1];
  if (!Number.isInteger(n) || !a) return console.log(options.length ? `type 1-${options.length}` : 'nothing to decide right now');
  const { seat: _, ...action } = a;
  options = [];
  send({ type: 'act', seq, action });
});
