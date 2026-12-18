/** A test player over a real socket (shared by the network tests). */
import { chooseAction, type Action } from '@mahjong/engine';
import { WebSocket } from 'ws';
import type { ClientMsg, ServerMsg } from '../src/protocol.js';

export type StateMsg = Extract<ServerMsg, { type: 'state' }>;

/** A test player. With `auto` on, it answers every decision with the bot's move, at once. */
export class Client {
  msgs: ServerMsg[] = [];
  auto = false;
  private waiters: { pred: (m: ServerMsg) => boolean; done: (m: ServerMsg) => void }[] = [];
  readonly ws: WebSocket;
  readonly closed: Promise<number>;

  /** `autoPong: false` makes a client that never answers the server's pings. */
  constructor(port: number, opts: { autoPong?: boolean } = {}) {
    this.ws = new WebSocket(`ws://localhost:${port}`, opts);
    this.closed = new Promise((res) => this.ws.on('close', (code) => res(code)));
    this.ws.on('message', (data) => {
      const m = JSON.parse(data.toString()) as ServerMsg;
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => !(w.pred(m) && (w.done(m), true)));
      if (this.auto && m.type === 'state' && m.view.legal.length) this.act(m);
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


export const isOver = (m: ServerMsg) => m.type === 'state' && m.view.phase.kind === 'over';
export const errorMsg = (m: ServerMsg) => m.type === 'error';
