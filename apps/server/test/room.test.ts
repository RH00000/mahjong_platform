import { chooseAction, dealHand, legalActions, nextSeat, startMatch, viewFor, type Action, type GameState, type PhaseView, type Seat } from '@mahjong/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { log } from '../src/log.js';
import type { ClientAction, ServerMsg } from '../src/protocol.js';
import { step } from '../src/replay.js';
import { DEFAULT_TIMINGS, Room, type Conn } from '../src/room.js';
import { RoomManager } from '../src/rooms.js';
import type { Store } from '../src/store.js';
import { build, J258, J369 } from '../../../packages/engine/test/game-helpers.js';

type StateMsg = Extract<ServerMsg, { type: 'state' }>;

class FakeConn implements Conn {
  msgs: ServerMsg[] = [];
  closed = false;
  send(m: ServerMsg) {
    this.msgs.push(m);
  }
  close() {
    this.closed = true;
  }
  states(): StateMsg[] {
    return this.msgs.filter((m): m is StateMsg => m.type === 'state');
  }
  last(): StateMsg | undefined {
    return this.states().at(-1);
  }
  errors(): string[] {
    return this.msgs.flatMap((m) => (m.type === 'error' ? [m.reason] : []));
  }
  token(): string {
    const j = this.msgs.find((m) => m.type === 'joined');
    if (!j || j.type !== 'joined') throw new Error('never joined');
    return j.token;
  }
}

const T = DEFAULT_TIMINGS;
const noSeat = ({ seat: _, ...a }: Action) => a as ClientAction;
/** Seeds whose first hand has no opening window (the banker's first turn comes first). */
const plainStart = (seed: string) => dealHand(startMatch(seed)).phase.kind === 'turn';

let closed: Room[];
const makeRoom = (seed: string | GameState) => {
  closed = [];
  return new Room('TEST1', T, { onJoin: () => {}, onClose: (r) => closed.push(r), onMove: () => {}, log }, seed);
};
const settle = async (room: Room, ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  await room.idle();
};

/** Four humans. Returns their connections in seat order. */
const fullRoom = async (seed: string | GameState) => {
  const room = makeRoom(seed);
  const conns = [0, 1, 2, 3].map(() => new FakeConn());
  conns.forEach((c, i) => room.join(`p${i}`, c));
  await settle(room);
  return { room, conns };
};

/** The first human with a decision plays the bot's move for it. False if nobody has one. */
const stepHuman = async (room: Room, conns: FakeConn[]): Promise<boolean> => {
  for (const c of conns) {
    const s = c.last();
    if (s && s.view.legal.length && s.view.phase.kind !== 'over') {
      room.act(c, s.seq, noSeat(chooseAction(s.view)));
      await settle(room);
      return true;
    }
  }
  return false;
};

/** The event that closes a window must match what the next view shows. */
const expectCloseMatches = (before: PhaseView, m: StateMsg, why: string) => {
  const ev = m.event!;
  const ph = m.view.phase;
  if (ev.type === 'hu') return expect(ph.kind === 'over' && ph.result.winner, why).toBe(ev.seat);
  // A draw that leaves 16 tiles ends the hand with no winner (after noClaim, or a 明杠's replacement).
  if (ph.kind === 'over') return expect(ph.result.winner, why).toBeNull();
  if (ev.type === 'noClaim') {
    const next = before.kind === 'opening' ? m.view.banker : before.kind === 'claim' && before.robKong ? before.from : nextSeat((before as { from: Seat }).from);
    return expect(ph, why).toMatchObject({ kind: 'turn', seat: next });
  }
  expect(['peng', 'mingGang', 'chi'], why).toContain(ev.type);
  expect(ph, why).toMatchObject({ kind: 'turn', seat: (ev as Action).seat });
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('lobby', () => {
  it('starts on the 4th human, each seat seeing its own view', async () => {
    const { conns } = await fullRoom('s1');
    conns.forEach((c, i) => {
      expect(c.last()).toMatchObject({ seq: 1, event: null });
      expect(c.last()!.view.seat).toBe(i);
    });
  });

  it('fillBots starts with bots in the empty seats', async () => {
    const room = makeRoom('s1');
    const c = new FakeConn();
    room.join('me', c);
    room.fillBots(c);
    await settle(room);
    expect(c.last()!.view.seat).toBe(0);
    expect(c.last()!.view.players).toHaveLength(4);
  });

  it('rejects a 5th player and a join after the start', async () => {
    const { room } = await fullRoom('s1');
    const late = new FakeConn();
    room.join('late', late);
    await settle(room);
    expect(late.errors()).toEqual(['the match has already started']);
  });

  it('holds a dropped lobby seat for 30 s, then frees it', async () => {
    const room = makeRoom('s1');
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join('a', a);
    room.join('b', b);
    await settle(room);
    room.disconnect(b);
    await settle(room, T.lobbyHoldMs - 1);
    expect(a.msgs.at(-1)).toMatchObject({ type: 'lobby', seats: [{ name: 'a' }, { name: 'b', connected: false }] });
    await settle(room, 1);
    expect(a.msgs.at(-1)).toMatchObject({ type: 'lobby', seats: [{ name: 'a' }] });
  });

  it('each lobby message says which seat is yours, even after an earlier seat leaves', async () => {
    const room = makeRoom('s1');
    const [a, b, c] = [new FakeConn(), new FakeConn(), new FakeConn()];
    [a, b, c].forEach((x) => room.join('same name', x));
    await settle(room);
    expect([a, b, c].map((x) => x.msgs.at(-1))).toMatchObject([{ you: 0 }, { you: 1 }, { you: 2 }]);
    room.disconnect(a);
    await settle(room, T.lobbyHoldMs);
    expect([b, c].map((x) => x.msgs.at(-1))).toMatchObject([{ type: 'lobby', you: 0 }, { type: 'lobby', you: 1 }]);
  });

  it('a held seat does not start the hand: a newcomer to the full room takes it, then the hand starts', async () => {
    const room = makeRoom('s1');
    const [a, b, c, cNewTab, d] = [new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn()];
    room.join('a', a);
    room.join('b', b);
    room.join('c', c);
    await settle(room);
    room.disconnect(c); // c closes the tab; the seat is held
    room.join('c', cNewTab); // ...and joins again from a new tab, as a new player
    await settle(room);
    expect(a.states(), 'four seats, but one is away: no start').toEqual([]);
    expect(a.msgs.at(-1)).toMatchObject({ type: 'lobby', seats: [{ name: 'a' }, { name: 'b' }, { name: 'c', connected: false }, { name: 'c' }] });

    room.join('d', d); // the room is full, but a seat is away: d takes it
    await settle(room);
    for (const x of [a, b, cNewTab, d]) expect(x.last()?.seats.map((p) => [p.name, p.connected])).toEqual([['a', true], ['b', true], ['d', true], ['c', true]]);
    const gone = new FakeConn();
    room.resume(c.token(), gone);
    await settle(room);
    expect(gone.errors(), "the replaced seat's token no longer works").toEqual(['unknown token']);
  });

  it('when the away player of a full room comes back, the hand starts', async () => {
    const room = makeRoom('s1');
    const conns = [new FakeConn(), new FakeConn(), new FakeConn()];
    conns.forEach((x, i) => room.join(String(i), x));
    await settle(room);
    room.disconnect(conns[2]!);
    const d = new FakeConn();
    room.join('d', d);
    await settle(room);
    expect(d.states()).toEqual([]);
    const back = new FakeConn();
    room.resume(conns[2]!.token(), back);
    await settle(room);
    expect(back.last()?.seats.every((p) => p.connected)).toBe(true);
  });

  it('a refresh inside the hold keeps the seat', async () => {
    const room = makeRoom('s1');
    const [a, b, b2] = [new FakeConn(), new FakeConn(), new FakeConn()];
    room.join('a', a);
    room.join('b', b);
    await settle(room);
    room.disconnect(b);
    await settle(room, 1000);
    room.resume(b.token(), b2);
    await settle(room, T.lobbyHoldMs);
    expect(a.msgs.at(-1)).toMatchObject({ type: 'lobby', seats: [{ name: 'a' }, { name: 'b', connected: true }] });
  });
});

describe('seq', () => {
  it('rejects an action sent with an old seq', async () => {
    const { room, conns } = await fullRoom('s1');
    const c = conns.find((x) => x.last()!.view.legal.length)!;
    const s = c.last()!;
    room.act(c, s.seq - 1, noSeat(chooseAction(s.view)));
    await settle(room);
    expect(c.errors()[0]).toMatch(/^stale/);
    room.act(c, s.seq, noSeat(chooseAction(s.view)));
    await settle(room);
    expect(c.last()!.seq).toBe(s.seq + 1);
  });

  it('an answer inside a window keeps seq and is shown to nobody else', async () => {
    // Play seeded hands until a claim window has two humans who can answer.
    for (let i = 0; i < 50; i++) {
      const { room, conns } = await fullRoom(`w${i}`);
      for (let n = 0; n < 300; n++) {
        const deciding = conns.filter((c) => c.last()!.view.legal.length);
        if (deciding.length >= 2 && deciding[0]!.last()!.view.phase.kind === 'claim') {
          const [first, other] = deciding as [FakeConn, FakeConn];
          const seq = first.last()!.seq;
          const otherCount = other.msgs.length;
          room.act(first, seq, { type: 'pass' });
          await settle(room);
          expect(first.last()).toMatchObject({ seq, event: null });
          expect(first.last()!.view.legal).toEqual([]);
          expect(other.msgs.length).toBe(otherCount);
          return;
        }
        if (!(await stepHuman(room, conns))) break;
      }
    }
    throw new Error('no seed gave a window with two humans');
  });
});

describe('timers and bots', () => {
  it('each state says how long the player has left to decide, and a resume gets what is really left', async () => {
    let resumed = false;
    for (let i = 0; i < 5; i++) {
      const seed = `t${i}`;
      const { room, conns } = await fullRoom(seed);
      for (let n = 0; n < 300; n++) {
        for (const c of conns) {
          const s = c.last()!;
          // At the end of the hand, every human gets the ready-up's clock (nobody has pressed ready yet).
          const full = s.view.phase.kind === 'over' ? T.nextHandMs : s.view.phase.kind === 'turn' ? T.turnMs : T.windowMs;
          expect(s.timeLeftMs, `seed ${seed} seq ${s.seq}`).toBe(s.view.legal.length || s.view.phase.kind === 'over' ? full : null);
        }
        const k = conns.findIndex((x) => x.last()!.view.legal.length && x.last()!.view.phase.kind === 'turn');
        if (!resumed && k >= 0) {
          resumed = true;
          await settle(room, 5_000);
          const back = new FakeConn();
          room.resume(conns[k]!.token(), back);
          await settle(room);
          expect(back.last()!.timeLeftMs, `seed ${seed}`).toBe(T.turnMs - 5_000);
          conns[k] = back;
          room.act(back, back.last()!.seq, noSeat(chooseAction(back.last()!.view)));
          await settle(room);
          continue;
        }
        if (!(await stepHuman(room, conns))) break;
      }
    }
    expect(resumed).toBe(true);
  });

  it("the bot moves for a human who doesn't answer: 20 s on a turn, 8 s in a window", async () => {
    const seen = { turn: false, claim: false };
    for (let i = 0; i < 20 && !(seen.turn && seen.claim); i++) {
      const seed = `t${i}`;
      const { room, conns } = await fullRoom(seed);
      // Step through the hand; the first time each kind of decision comes up, let its clock run out.
      for (let n = 0; n < 300; n++) {
        const c = conns.find((x) => x.last()!.view.legal.length);
        if (!c) break;
        const s = c.last()!;
        const kind = s.view.phase.kind;
        if ((kind === 'turn' || kind === 'claim') && !seen[kind]) {
          seen[kind] = true;
          const ms = kind === 'turn' ? 20_000 : 8_000; // written out, so a changed clock has to change here too
          await settle(room, ms - 1);
          expect(c.last()!.seq, `seed ${seed}: ${kind} moved early`).toBe(s.seq);
          await settle(room, 1);
          expect(c.last()!.seq, `seed ${seed}: ${kind} timer`).toBe(s.seq + 1);
          continue;
        }
        if (!(await stepHuman(room, conns))) break;
      }
    }
    expect(seen).toEqual({ turn: true, claim: true });
  });

  it('every bot decision takes exactly botMs, window passes included', async () => {
    let botWindows = 0;
    for (let i = 0; i < 5; i++) {
      const seed = `b${i}`;
      const room = makeRoom(seed);
      const c = new FakeConn();
      room.join('me', c); // seat 0, playing at once; seats 1-3 are bots
      room.fillBots(c);
      await settle(room);
      while (c.last()!.view.phase.kind !== 'over') {
        const s = c.last()!;
        if (s.view.legal.length) {
          room.act(c, s.seq, noSeat(chooseAction(s.view)));
          await settle(room);
          continue;
        }
        if (s.view.phase.kind === 'claim') botWindows++; // only bots can answer this one
        const n = c.msgs.length;
        await settle(room, T.botMs - 1);
        expect(c.msgs.length, `seed ${seed} seq ${s.seq}: a bot moved early`).toBe(n);
        await settle(room, 1);
        expect(c.msgs.length, `seed ${seed} seq ${s.seq}: a bot didn't move`).toBeGreaterThan(n);
      }
    }
    expect(botWindows).toBeGreaterThan(0);
  });
});

/** Every seat's moves picked by the bot, to the end of the current hand. */
const playHand = async (room: Room, conns: FakeConn[]) => {
  while (await stepHuman(room, conns));
  expect(conns[0]!.last()!.view.phase.kind).toBe('over');
};
const readyAll = async (room: Room, conns: FakeConn[]) => {
  for (const c of conns) room.readyUp(c);
  await settle(room);
};
/** Plays hands, everyone ready after each, until the match is over. Returns every hand's last state, seen from seat 0. */
const playMatch = async (room: Room, conns: FakeConn[]): Promise<StateMsg[]> => {
  const ends: StateMsg[] = [];
  for (let h = 0; h < 200; h++) {
    await playHand(room, conns);
    ends.push(conns[0]!.last()!);
    if (ends.at(-1)!.match.over) return ends;
    await readyAll(room, conns);
  }
  throw new Error('no end after 200 hands');
};

describe('a match', () => {
  it('hand after hand, the stacks carry over, always total 400, and the match ends at 0', async () => {
    let hands = 0;
    for (let i = 0; i < 4; i++) {
      const seed = `m${i}`;
      const { room, conns } = await fullRoom(seed);
      const ends = await playMatch(room, conns);
      let stacks = [100, 100, 100, 100];
      let streak = 1; // hands the current banker has banked in a row (rules.md "Banker rotation")
      for (const [h, m] of ends.entries()) {
        const where = `seed ${seed}, hand ${h}`;
        expect(m.match.hand, where).toBe(h);
        expect(m.match.history, where).toHaveLength(h + 1);
        const { delta, winner } = m.match.history[h]!;
        const ph = m.view.phase;
        expect(ph.kind === 'over' && ph.result.winner, where).toBe(winner);
        // Each loser pays min(pay, their stack); the winner gets the sum (rules.md "Can't pay in full").
        const score = m.match.score;
        if (score) {
          for (let x = 0; x < 4; x++) if (x !== winner) expect(delta[x], where).toBe(-Math.min(score.pay, stacks[x]!));
        } else expect(delta, where).toEqual([0, 0, 0, 0]);
        stacks = stacks.map((n, x) => n + delta[x]!);
        expect(m.match.stacks, where).toEqual(stacks);
        expect(stacks.reduce((a, b) => a + b, 0), where).toBe(400);
        expect(m.match.over, where).toBe(stacks.includes(0));
        // The banker stays on a banker win or a draw, and the base doubles; anyone else wins, the next seat banks at 16.
        const stays = winner === null || winner === m.view.banker;
        streak = stays ? streak + 1 : 1;
        if (!m.match.over) {
          expect(m.match.next, where).toEqual({ banker: stays ? m.view.banker : (m.view.banker + 1) % 4, base: 16 * 2 ** (streak - 1) });
          expect(conns[0]!.states().find((x) => x.match.hand === h + 1)!.view.banker, where).toBe(m.match.next!.banker);
        } else expect(m.match.next, where).toBeNull();
      }
      hands += ends.length;
    }
    expect(hands, 'at least one match went past its first hand').toBeGreaterThan(4);
  });

  it('the next hand deals once every human is ready, and shows who is ready until then', async () => {
    const { room, conns } = await fullRoom('m0');
    await playHand(room, conns);
    const end = conns[0]!.last()!;
    for (const c of conns.slice(0, 3)) room.readyUp(c);
    await settle(room);
    expect(conns[3]!.last()!.seq, 'dealt before the 4th was ready').toBe(end.seq);
    expect(conns[3]!.last()!.match.ready).toEqual({ seats: [0, 1, 2], humans: [0, 1, 2, 3] });
    expect(conns[0]!.last()!.timeLeftMs, 'a ready player has no clock').toBeNull();
    room.readyUp(conns[3]!);
    await settle(room);
    const next = conns[3]!.last()!;
    expect(next.seq).toBe(end.seq + 1);
    expect(next.view.phase.kind).not.toBe('over');
    expect(next.match).toMatchObject({ hand: 1, score: null, next: null, ready: null, stacks: end.match.stacks });
  });

  it('without everyone ready, the next hand deals after 20 s', async () => {
    const { room, conns } = await fullRoom('m0');
    await playHand(room, conns);
    const end = conns[0]!.last()!;
    room.readyUp(conns[0]!);
    await settle(room, T.nextHandMs - 1);
    expect(conns[1]!.last()!.seq).toBe(end.seq);
    await settle(room, 1);
    expect(conns[1]!.last()!.seq).toBe(end.seq + 1);
    expect(conns[1]!.last()!.match.hand).toBe(1);
  });

  it('a human who drops between hands does not hold up the others, and is played by the bot', async () => {
    const { room, conns } = await fullRoom('m0');
    await playHand(room, conns);
    const end = conns[0]!.last()!;
    for (const c of conns.slice(0, 3)) room.readyUp(c);
    await settle(room);
    room.disconnect(conns[3]!);
    await settle(room);
    expect(conns[0]!.last()!.seq).toBe(end.seq + 1);
    expect(conns[0]!.last()!.seats[3]).toMatchObject({ connected: false });
  });

  it('a resume between hands gets the score, the ready count and the clock that is really left', async () => {
    const { room, conns } = await fullRoom('m0');
    await playHand(room, conns);
    const end = conns[2]!.last()!;
    room.readyUp(conns[0]!);
    await settle(room, 5_000);
    const back = new FakeConn();
    room.resume(conns[2]!.token(), back);
    await settle(room);
    expect(back.last()!.match).toEqual({ ...end.match, ready: { seats: [0], humans: [0, 1, 2, 3] } });
    expect(back.last()!.timeLeftMs).toBe(T.nextHandMs - 5_000);
  });

  it('ready outside a ready-up is an error, and changes nothing', async () => {
    const { room, conns } = await fullRoom('m0');
    const before = conns[1]!.msgs.length;
    room.readyUp(conns[0]!);
    await settle(room);
    expect(conns[0]!.errors()).toEqual(['nothing to be ready for']);
    expect(conns[1]!.msgs.length).toBe(before);
  });

  it('a rematch starts when every connected human is ready: new seed, stacks back to 100', async () => {
    const { room, conns } = await fullRoom('m1');
    const ends = await playMatch(room, conns);
    const last = ends.at(-1)!;
    expect(last.match.next).toBeNull();
    expect(last.timeLeftMs, 'a rematch has no clock').toBeNull();
    room.disconnect(conns[3]!); // left: the bot takes the seat, and nobody waits for them
    for (const c of conns.slice(0, 2)) room.readyUp(c);
    await settle(room, T.overGraceMs - 1);
    expect(conns[0]!.last()!.match.over, 'started before everyone connected was ready').toBe(true);
    room.readyUp(conns[2]!);
    await settle(room);
    const m = conns[0]!.last()!;
    expect(m.seq).toBe(1);
    expect(m.match).toMatchObject({ hand: 0, stacks: [100, 100, 100, 100], history: [], over: false });
    // A new seed: hand 0 of the rematch is not hand 0 of the first match.
    expect(m.view.hand).not.toEqual(conns[0]!.states()[0]!.view.hand);
    expect(closed).toEqual([]);
  });
});

describe('closing a finished room', () => {
  it('closes 60 s after the match ends, even with everyone still connected', async () => {
    const { room, conns } = await fullRoom('m1');
    await playMatch(room, conns);
    await settle(room, T.overGraceMs - 1);
    expect(closed.length).toBe(0);
    await settle(room, 1);
    expect(closed).toEqual([room]);
  });

  it('closes at once when the last human leaves after the match', async () => {
    const { room, conns } = await fullRoom('m1');
    await playMatch(room, conns);
    for (const c of conns.slice(0, 3)) room.disconnect(c);
    await settle(room);
    expect(closed).toEqual([]);
    room.disconnect(conns[3]!);
    await settle(room);
    expect(closed).toEqual([room]);
  });
});

describe('disconnect and resume', () => {
  it('each state names every seat, marks the bots, and shows who dropped and came back', async () => {
    const room = makeRoom('s1');
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join('Ann', a);
    room.join('Bo', b);
    await settle(room);
    room.fillBots(a);
    await settle(room);
    const bot = { name: 'bot', connected: false, bot: true };
    expect(a.last()!.seats).toEqual([{ name: 'Ann', connected: true, bot: false }, { name: 'Bo', connected: true, bot: false }, bot, bot]);

    room.disconnect(b);
    await settle(room, T.turnMs + T.windowMs); // timers move the game on, so new states go out
    expect(a.last()!.seats[1]).toEqual({ name: 'Bo', connected: false, bot: false });

    const back = new FakeConn();
    room.resume(b.token(), back);
    await settle(room);
    expect(back.last()!.seats[1]).toEqual({ name: 'Bo', connected: true, bot: false });
  });

  it('the bot plays a dropped seat right away, and resume gives the full view back', async () => {
    const { room, conns } = await fullRoom('s1');
    const c = conns.find((x) => x.last()!.view.legal.length)!;
    const s = c.last()!;
    room.disconnect(c);
    await settle(room, T.botMs);
    const after = conns.find((x) => x !== c)!.last()!;
    expect(after.seq).toBe(s.seq + 1); // the bot moved for the dropped seat

    const back = new FakeConn();
    room.resume(c.token(), back);
    await settle(room);
    expect(back.msgs[0]).toMatchObject({ type: 'joined', code: 'TEST1' });
    expect(back.last()).toMatchObject({ seq: after.seq, event: null });
    expect(back.last()!.view.seat).toBe(s.view.seat);
  });

  it('the newest connection for a token wins, and the old tab closing changes nothing', async () => {
    const { room, conns } = await fullRoom('s1');
    const old = conns.find((x) => x.last()!.view.legal.length)!;
    const s = old.last()!;
    const tab2 = new FakeConn();
    room.resume(old.token(), tab2);
    await settle(room);
    expect(old.closed).toBe(true);
    room.disconnect(old); // the old tab's close event arrives after the new tab took over
    await settle(room, T.botMs);
    expect(tab2.last()!.seq, 'the bot took the seat from tab 2').toBe(s.seq);
    room.act(old, s.seq, noSeat(chooseAction(s.view)));
    await settle(room);
    expect(old.errors()).toEqual(['not in this room']);
    room.act(tab2, s.seq, noSeat(chooseAction(tab2.last()!.view)));
    await settle(room);
    expect(tab2.errors()).toEqual([]);
    expect(tab2.last()!.seq).toBe(s.seq + 1);
  });

  it('the replaced connection is told so before it is closed, and the new one is not', async () => {
    const { room, conns } = await fullRoom('s1');
    const old = conns[0]!;
    const tab2 = new FakeConn();
    room.resume(old.token(), tab2);
    await settle(room);
    expect(old.closed).toBe(true);
    expect(old.msgs.at(-1)).toEqual({ type: 'replaced' });
    expect(tab2.msgs.some((m) => m.type === 'replaced')).toBe(false);
  });

  it('rejects an unknown token', async () => {
    const { room } = await fullRoom('s1');
    const c = new FakeConn();
    room.resume('nope', c);
    await settle(room);
    expect(c.errors()).toEqual(['unknown token']);
  });
});

describe('nobody connected', () => {
  /** Me in seat 0 and 3 bots. */
  const solo = async (seed: string) => {
    const room = makeRoom(seed);
    const c = new FakeConn();
    room.join('me', c);
    room.fillBots(c);
    await settle(room);
    return { room, c };
  };
  const back = async (room: Room, c: FakeConn) => {
    const again = new FakeConn();
    room.resume(c.token(), again);
    await settle(room);
    return again;
  };

  it('mid-hand, nothing moves until I am back within 60 s, and I get a full clock', async () => {
    const seen = { mine: 0, bots: 0 };
    for (let i = 0; i < 40; i++) {
      const why = `seed solo${i}`;
      const { room, c } = await solo(`solo${i}`);
      // i moves in: some drops land on my decision, some while a bot is thinking.
      for (let k = 0; k < i; k++) if (!(await stepHuman(room, [c]))) await settle(room, T.botMs);
      const s = c.last()!;
      if (s.view.phase.kind === 'over') continue;
      room.disconnect(c);
      if (i % 2) vi.advanceTimersByTime(T.botMs); // a bot's clock runs out before the room gets to the drop
      await settle(room, T.overGraceMs - 1);

      const again = await back(room, c);
      expect(again.last(), why).toMatchObject({ seq: s.seq, event: null });
      expect(again.last()!.view, why).toEqual(s.view);
      if (s.view.legal.length) {
        seen.mine++;
        expect(again.last()!.timeLeftMs, why).toBe(s.view.phase.kind === 'turn' ? T.turnMs : T.windowMs);
        expect(await stepHuman(room, [again]), why).toBe(true);
        expect(again.errors(), why).toEqual([]);
      } else {
        seen.bots++;
        await settle(room, T.botMs);
        expect(again.last()!.seq, `${why}: the bots never went on`).toBeGreaterThan(s.seq);
      }
      await room.stop();
    }
    expect(seen.mine).toBeGreaterThan(5);
    expect(seen.bots).toBeGreaterThan(5);
  });

  it('between hands, the next hand waits for me, with a fresh 20 s', async () => {
    const { room, c } = await solo('m1');
    for (let i = 0; i < 1000 && !c.last()!.match.ready; i++) if (!(await stepHuman(room, [c]))) await settle(room, T.botMs);
    const s = c.last()!;
    expect(s.match).toMatchObject({ over: false, ready: { seats: [], humans: [0] } });
    room.disconnect(c);
    vi.advanceTimersByTime(T.nextHandMs); // the deal's clock runs out before the room gets to the drop
    await settle(room, T.overGraceMs - 1);

    const again = await back(room, c);
    expect(again.last()).toMatchObject({ seq: s.seq, timeLeftMs: T.nextHandMs, match: { ready: { seats: [], humans: [0] } } });
    room.readyUp(again);
    await settle(room);
    expect(again.last()!.seq).toBe(s.seq + 1);
    expect(again.last()!.view.phase.kind).not.toBe('over');
    await room.stop();
  });

  it('after 60 s away, the bots finish the whole match at once and the room closes', async () => {
    const { room, c } = await solo('s1');
    room.disconnect(c);
    await settle(room, T.overGraceMs - 1);
    expect(closed.length).toBe(0);
    // Hundreds of decisions at 700 ms, plus 20 s ready-ups, would be minutes; a few ms of fake time must be enough.
    for (let i = 0; i < 2000 && closed.length === 0; i++) await settle(room, 1);
    expect(closed).toEqual([room]);
  });

  it('with friends, only the last one leaving stops the table, and the first one back restarts it', async () => {
    const { room, conns } = await fullRoom('s1');
    const c = conns.find((x) => x.last()!.view.legal.length)!;
    const other = conns.find((x) => x !== c)!;
    for (const x of conns) if (x !== other) room.disconnect(x);
    await settle(room, T.botMs);
    const seq = other.last()!.seq;
    expect(seq).toBeGreaterThan(c.last()!.seq); // one player left: the bot covers the dropped seats
    room.disconnect(other);
    await settle(room, T.overGraceMs - 1);
    const again = await back(room, other);
    expect(again.last()!.seq).toBe(seq);
    await settle(room, T.turnMs + T.windowMs);
    expect(again.last()!.seq).toBeGreaterThan(seq);
    await room.stop();
  });
});

describe('after a restart', () => {
  /** A room of 4 humans rebuilt `n` moves into its first hand, nobody back yet. Null if the hand ended before that. */
  const restored = (seed: string, n: number) => {
    let state = dealHand(startMatch(seed));
    const actions: Action[] = [];
    for (; n > 0 && state.phase.kind !== 'over'; n--) {
      const a = chooseAction(viewFor(state, legalActions(state)[0]!.seat));
      const s = step(state, a);
      if (!s.ok) throw new Error(s.reason);
      state = s.state;
      actions.push(a);
    }
    if (state.phase.kind === 'over') return null;
    const store = { append: async () => {}, finish: async () => {} } as unknown as Store;
    const room = new Room('TEST1', T, { onJoin: () => {}, onClose: () => {}, onMove: () => {}, log }, seed, store);
    room.restore({ code: 'TEST1', id: 'id', seed, seats: [0, 1, 2, 3].map((i) => ({ name: `p${i}`, token: `t${i}` })), actions });
    const deciding = [...new Set(legalActions(state).map((a) => a.seat))];
    return { room, deciding, turn: state.phase.kind === 'turn', full: state.phase.kind === 'turn' ? 20_000 : 8_000 };
  };
  const back = async (room: Room, seat: Seat) => {
    const c = new FakeConn();
    room.resume(`t${seat}`, c);
    await settle(room);
    return c;
  };

  it('a player not back yet keeps the full clock (20 s turn, 8 s window); the bot steps in only when it runs out, and only waits once', async () => {
    const seen = { turn: 0, window: 0, once: 0 };
    for (let i = 0; i < 60; i++) {
      const why = `seed gr${i}`;
      const r = restored(`gr${i}`, i);
      const first = r && ([0, 1, 2, 3] as Seat[]).find((s) => !r.deciding.includes(s));
      if (!r || first == null) continue;
      const { room, deciding, turn, full } = r;
      const f = await back(room, first);
      const seq = f.last()!.seq;
      await settle(room, full - 1);
      expect(f.last()!.seq, `${why}: played before the clock ran out`).toBe(seq);
      seen[turn ? 'turn' : 'window']++;

      if (i % 2) {
        // Back with 1 ms to spare: still theirs to play.
        const d = await back(room, deciding[0]!);
        expect(d.last(), why).toMatchObject({ seq, timeLeftMs: 1 });
        room.act(d, seq, noSeat(chooseAction(d.last()!.view)));
        await settle(room);
        expect(d.errors(), why).toEqual([]);
      } else {
        await settle(room, 1);
        expect(f.last()!.seq, `${why}: the bot didn't step in`).toBeGreaterThan(seq);
        // Later in the hand, a seat that ran out once is an ordinary dropped seat: the bot's own pace.
        for (let k = 0; k < 40; k++) {
          const s = f.last()!;
          const ph = s.view.phase;
          if (ph.kind === 'over') break;
          if (ph.kind === 'turn' && deciding.includes(ph.seat)) {
            await settle(room, T.botMs);
            expect(f.last()!.seq, `${why}: waited for the same seat again`).toBeGreaterThan(s.seq);
            seen.once++;
            break;
          }
          if (s.view.legal.length) room.act(f, s.seq, noSeat(chooseAction(s.view)));
          await settle(room, s.view.legal.length ? 0 : 20_000);
        }
      }
      await room.stop();
    }
    expect(seen.turn).toBeGreaterThan(5);
    expect(seen.window).toBeGreaterThan(0);
    expect(seen.once).toBeGreaterThan(5);
  });

  it('a player who came back and then drops goes to the bot right away, as in any match', async () => {
    const { room, deciding } = restored(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].find(plainStart)!, 0)!;
    const d = deciding[0]!;
    const other = await back(room, ((d + 1) % 4) as Seat);
    const c = await back(room, d);
    room.disconnect(c);
    await settle(room, T.botMs);
    expect(other.last()!.seq).toBe(c.last()!.seq + 1);
    await room.stop();
  });
});

describe('events', () => {
  it('seeded hands of 4 humans: events leak nothing, and seq steps by one', async () => {
    const counts = { anGang: 0, claim: 0, noClaim: 0 };
    for (let i = 0; i < 40; i++) {
      const seed = `e${i}`;
      const { room, conns } = await fullRoom(seed);
      while (await stepHuman(room, conns));
      for (const c of conns) {
        const ss = c.states();
        const me = c.last()!.view.seat;
        expect(ss.at(-1)!.view.phase.kind, `seed ${seed}`).toBe('over');
        for (const [j, m] of ss.entries()) {
          const prev = ss[j - 1];
          if (prev) expect(m.seq - prev.seq, `seed ${seed}`).toBeOneOf([0, 1]);
          const ev = m.event;
          if (!ev) continue;
          expect(ev.type, `seed ${seed}: a pass was broadcast`).not.toBe('pass');
          if (ev.type === 'anGang') {
            counts.anGang++;
            if (ev.seat === me) expect(ev.tile, `seed ${seed}`).not.toBeNull();
            else expect(ev.tile, `seed ${seed}: another seat's 暗杠 tile leaked`).toBeNull();
          }
          // The event after a window is the winning claim, or noClaim, and matches the next view.
          if (prev?.view.phase.kind === 'claim' && m.seq > prev.seq) {
            if (ev.type === 'noClaim') counts.noClaim++;
            else counts.claim++;
            expectCloseMatches(prev.view.phase, m, `seed ${seed} seq ${m.seq}`);
          }
        }
      }
    }
    // Otherwise the checks above could pass without ever running.
    expect(counts.anGang).toBeGreaterThan(0);
    expect(counts.claim).toBeGreaterThan(0);
    expect(counts.noClaim).toBeGreaterThan(0);
  });

  it('opening windows: the event when one closes is the 胡, or noClaim, and matches the next view', async () => {
    // Seeds whose deal opens with a window (about 0.7% of deals). Even ones pass, odd ones win.
    const seeds: string[] = [];
    for (let i = 0; seeds.length < 6; i++) if (!plainStart(`o${i}`)) seeds.push(`o${i}`);
    const counts = { hu: 0, noClaim: 0 };
    for (const [k, seed] of seeds.entries()) {
      const { room, conns } = await fullRoom(seed);
      const c = conns.find((x) => x.last()!.view.legal.length)!;
      const s = c.last()!;
      expect(s.view.phase.kind, `seed ${seed}`).toBe('opening');
      const a = k % 2 ? s.view.legal.find((x) => x.type === 'hu')! : s.view.legal.find((x) => x.type === 'pass')!;
      room.act(c, s.seq, noSeat(a));
      await settle(room);
      for (const x of conns) {
        const m = x.last()!;
        expect(m.seq, `seed ${seed}`).toBe(s.seq + 1);
        expect(m.event?.type, `seed ${seed}`).toBe(k % 2 ? 'hu' : 'noClaim');
        expectCloseMatches(s.view.phase, m, `seed ${seed}`);
      }
      counts[k % 2 ? 'hu' : 'noClaim']++;
    }
    expect(counts).toEqual({ hu: 3, noClaim: 3 });
  });
});

describe('rigged deals', () => {
  it('an opening window with two seats: the first answer keeps seq and is shown to nobody else', async () => {
    // Never seen in 600k seeded deals. Banker (seat 0) has 天胡, seat 1 has 抢金 (the engine's own opening fixture).
    const st = build({ hands: ['123m456m789m123p456p99s', '123456789s345678p4z', J258, J369] });
    const { room, conns } = await fullRoom(st);
    const [c0, c1, c2] = conns as [FakeConn, FakeConn, FakeConn];
    const s = c1.last()!;
    expect(s.view.phase.kind).toBe('opening');
    expect(c0.last()!.view.legal.length).toBeGreaterThan(0);
    const before = [c0.msgs.length, c2.msgs.length];
    // 抢金 answers first; 天胡 could still beat it, so the window stays open.
    room.act(c1, s.seq, { type: 'hu' });
    await settle(room);
    expect(c1.last()).toMatchObject({ seq: s.seq, event: null });
    expect(c1.last()!.view.legal).toEqual([]);
    expect([c0.msgs.length, c2.msgs.length]).toEqual(before);
    // The banker's 天胡 closes it: one event, the winning claim.
    room.act(c0, s.seq, { type: 'hu' });
    await settle(room);
    for (const c of conns) {
      expect(c.last()).toMatchObject({ seq: s.seq + 1, event: { seat: 0, type: 'hu' } });
      expectCloseMatches(s.view.phase, c.last()!, 'rigged opening');
    }
  });
});

describe('room codes', () => {
  it('are 5 characters with no 0/O/1/I, and unique among open rooms', () => {
    const rooms = new RoomManager();
    const codes = Array.from({ length: 500 }, () => rooms.create().code);
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{5}$/);
    expect(new Set(codes).size).toBe(500);
  });
});
