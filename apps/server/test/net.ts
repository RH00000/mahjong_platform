/** A test player over a real socket (shared by the network tests). */
import { chooseAction, type Action } from '@mahjong/engine';
import { WebSocket } from 'ws';
import type { ClientMsg, ServerMsg } from '../src/protocol.js';

export type StateMsg = Extract<ServerMsg, { type: 'state' }>;

/** A test player. With `auto` on, it answers every decision with the bot's move, at once, and is ready for every next hand (not a rematch). */
export class Client {
  msgs: ServerMsg[] = [];
  auto = false;
  /** With `auto`: also say ready after each hand. */
  autoReady = true;
  /** The last hand it said ready after, so it says it once. */
  private readied = -1;
  private waiters: { pred: (m: ServerMsg) => boolean; done: (m: ServerMsg) => void }[] = [];
  readonly ws: WebSocket;
  readonly closed: Promise<number>;

  /** `autoPong: false` makes a client that never answers the server's pings. `headers`: e.g. X-Forwarded-For, to look like another IP. */
  constructor(port: number, opts: { autoPong?: boolean; headers?: Record<string, string> } = {}) {
    this.ws = new WebSocket(`ws://localhost:${port}`, opts);
    this.closed = new Promise((res) => this.ws.on('close', (code) => res(code)));
    this.ws.on('message', (data) => {
      const m = JSON.parse(data.toString()) as ServerMsg;
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => !(w.pred(m) && (w.done(m), true)));
      if (!this.auto || m.type !== 'state') return;
      if (m.view.legal.length) this.act(m);
      else if (this.autoReady && m.match.ready && !m.match.over && this.readied !== m.match.hand) {
        this.readied = m.match.hand;
        this.send({ type: 'ready' });
      }
    });
  }

  open(): Promise<void> {
    return new Promise((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', rej);
    });
  }

  send(m: ClientMsg | Record<string, unknown> | string): void {
    this.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }

  act(s: StateMsg, a: Action = chooseAction(s.view)): void {
    const { seat: _, ...action } = a;
    this.send({ type: 'act', seq: s.seq, action });
  }

  /** The first message (already received or still to come) that matches. */
  waitFor(pred: (m: ServerMsg) => boolean): Promise<ServerMsg> {
    const seen = this.msgs.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((done) => this.waiters.push({ pred, done }));
  }

  states(): StateMsg[] {
    return this.msgs.filter((m): m is StateMsg => m.type === 'state');
  }
}


/** A hand is over. */
export const isOver = (m: ServerMsg) => m.type === 'state' && m.view.phase.kind === 'over';
/** The match is over. */
export const isMatchOver = (m: ServerMsg) => m.type === 'state' && m.match.over;
export const errorMsg = (m: ServerMsg) => m.type === 'error';
