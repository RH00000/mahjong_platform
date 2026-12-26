/**
 * The referee: a second, separate model of the game written from RULES.md. It never runs the game.
 * It gets the same wall and the same moves as the engine and says what the state must look like;
 * `check` throws a Violation (with the rule's number) at the first difference.
 * It imports only types from the engine, so an engine bug can't hide in here.
 */
import type { Action, GameState, HandScore, Meld, Result, WinKind } from '../src/index.js';
import { bestPungShui, canMakeSets, canWin } from './win-checker.js';

export class Violation extends Error {
  /** `move`: the illegal move the engine accepted, if that's what went wrong. */
  constructor(readonly rule: string, message: string, readonly move?: unknown) {
    super(`${rule}: ${message}`);
  }
}
const must = (ok: boolean, rule: string, message: () => string): void => {
  if (!ok) throw new Violation(rule, message());
};

const isFlower = (id: number) => id >= 136;
const BAI = 31;
const nextOf = (s: number) => (s + 1) % 4;
const byId = (a: number, b: number) => a - b;
const sorted = (xs: readonly number[]) => [...xs].sort(byId);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One spelling per action, so lists of actions can be compared. */
export const keyOf = (a: Action): string =>
  `${a.seat} ${a.type}${'tile' in a && a.tile !== undefined ? ` ${a.tile}` : ''}${'tiles' in a ? ` ${a.tiles.join('+')}` : ''}`;

/** The shuffled wall, dice and banker: everything a hand starts from. */
export interface Start {
  order: number[];
  dice: [number, number];
  banker: number;
  baiban: boolean;
}

interface RefPlayer {
  hand: number[];
  sets: Meld[];
  flowers: number[];
  pond: number[];
  skip: boolean;
  goldOut: boolean;
  youJin: boolean;
}

type Stage =
  | { at: 'opening'; can: Map<number, WinKind>; said: Map<number, boolean> }
  | { at: 'turn'; seat: number; drew: boolean; first: boolean }
  | { at: 'window'; tile: number; from: number; rob: boolean; offers: Map<number, Action[]>; said: Map<number, Action>; declined: Set<number> }
  | { at: 'over'; result: Result };

const CALL_RANK: Record<string, number> = { hu: 3, peng: 2, mingGang: 2, chi: 1 };
const OPENING_RANK: Record<string, number> = { tianHu: 3, sanJinDao: 2, qiangJin: 1 };

export class Referee {
  readonly players: RefPlayer[] = [0, 1, 2, 3].map(() => ({
    hand: [], sets: [], flowers: [], pond: [], skip: false, goldOut: false, youJin: false,
  }));
  /** Which places of `order` are still in the wall. Stack k is places 2k (top) and 2k + 1 (bottom). */
  private left: boolean[] = new Array<boolean>(144).fill(true);
  stage: Stage;
  readonly indicator: number;
  readonly gold: number;
  /** Rare things that happened in this hand, for the report. */
  readonly seen = new Set<string>();
  /** Set while a turn runs that came from calling a tile the seat could have won on (for the report). */
  private keptSkip = false;

  constructor(readonly start: Start) {
    const { banker } = start;
    const seats = [0, 1, 2, 3].map((i) => (banker + i) % 4);
    for (const s of seats) for (let n = s === banker ? 17 : 16; n > 0; n--) this.players[s]!.hand.push(this.takeHead());
    for (const s of seats) {
      const p = this.players[s]!;
      const dealt = p.hand;
      p.flowers = dealt.filter(isFlower);
      p.hand = dealt.filter((id) => !isFlower(id));
      for (let owed = p.flowers.length; owed > 0; ) {
        const id = this.takeTail();
        if (isFlower(id)) p.flowers.push(id);
        else (p.hand.push(id), owed--);
      }
    }
    // D4: walk to the Nth stack that still has a tile, then flip until it isn't a flower.
    let stack = 72;
    for (let n = start.dice[0] + start.dice[1]; n > 0; n--) do stack--; while (!this.left[2 * stack] && !this.left[2 * stack + 1]);
    for (;;) {
      if (!this.left[2 * stack] && !this.left[2 * stack + 1]) stack--;
      const id = this.takePlace(this.left[2 * stack] ? 2 * stack : 2 * stack + 1);
      if (!isFlower(id)) {
        this.indicator = id;
        break;
      }
      this.seen.add('indicator was a flower');
      this.players[banker]!.flowers.push(id);
    }
    this.gold = this.indicator >> 2;

    const can = new Map<number, WinKind>();
    for (const s of seats) {
      const kind = this.openingWin(s);
      if (kind) can.set(s, kind);
    }
    if (can.size > 1) this.seen.add('several opening wins');
    if (new Set(can.values()).size > 1) this.seen.add('different opening wins clash');
    this.stage = can.size
      ? { at: 'opening', can, said: new Map() }
      : { at: 'turn', seat: banker, drew: false, first: true };
    this.note();
  }

  // ---- The wall (D1) ------------------------------------------------------------

  private takePlace(i: number): number {
    if (!this.left[i]) throw new Error(`referee: place ${i} is empty`);
    this.left[i] = false;
    return this.start.order[i]!;
  }
  private takeHead = () => this.takePlace(this.left.indexOf(true));
  private takeTail = () => {
    const last = this.left.lastIndexOf(true);
    return this.takePlace(last % 2 === 1 && this.left[last - 1] ? last - 1 : last);
  };
  wall = (): number[] => this.start.order.filter((_, i) => this.left[i]);
  private wallCount = () => this.left.filter(Boolean).length;

  // ---- Hands --------------------------------------------------------------------

  private isGold = (id: number) => id >> 2 === this.gold;
  /** The type a non-gold tile plays as (T4). */
  private as = (id: number) => (this.start.baiban && id >> 2 === BAI && this.gold !== BAI ? this.gold : id >> 2);
  private plain = (hand: readonly number[]) => hand.filter((id) => !this.isGold(id)).map(this.as);
  private golds = (hand: readonly number[]) => hand.filter(this.isGold).length;
  private held = (p: RefPlayer, type: number) => sorted(p.hand.filter((id) => !this.isGold(id) && this.as(id) === type));

  private complete(p: RefPlayer, hand: readonly number[], extra: { type?: number; gold?: boolean } = {}): boolean {
    const types = this.plain(hand);
    if (extra.type !== undefined) types.push(extra.type);
    return canWin(types, this.golds(hand) + (extra.gold ? 1 : 0), 5 - p.sets.length);
  }
  /** Y1: complete sets plus one leftover gold. */
  private youJinShape(p: RefPlayer): boolean {
    const golds = this.golds(p.hand);
    return golds > 0 && canMakeSets(this.plain(p.hand), golds - 1, 5 - p.sets.length);
  }

  private openingWin(s: number): WinKind | null {
    const p = this.players[s]!;
    const banker = s === this.start.banker;
    if (banker && this.complete(p, p.hand)) return 'tianHu';
    if (this.golds(p.hand) === 3) return 'sanJinDao';
    if (!banker && this.complete(p, p.hand, { gold: true })) return 'qiangJin';
    return null;
  }

  // ---- What may be done now -------------------------------------------------------

  /** Can seat `s` win on another player's tile (C1, K3)? */
  private canTake(s: number, tile: number): boolean {
    const p = this.players[s]!;
    return !p.skip && !p.goldOut && !p.youJin && this.complete(p, p.hand, { type: this.as(tile) });
  }

  private callsOn(s: number, tile: number, from: number, rob: boolean): Action[] {
    const seat = s as Action['seat'];
    const p = this.players[s]!;
    const out: Action[] = [];
    if (this.canTake(s, tile)) out.push({ seat, type: 'hu' });
    if (rob) return out;
    const t = this.as(tile);
    const n = this.held(p, t).length;
    if (n >= 2) out.push({ seat, type: 'peng' });
    if (n >= 3 && this.wallCount() > 0) out.push({ seat, type: 'mingGang' });
    if (s === nextOf(from) && t < 27) {
      for (const [a, b] of [[t - 2, t - 1], [t - 1, t + 1], [t + 1, t + 2]] as const) {
        if (a < 0 || b > 26 || Math.floor(a / 9) !== Math.floor(t / 9) || Math.floor(b / 9) !== Math.floor(t / 9)) continue;
        const x = this.held(p, a)[0];
        const y = this.held(p, b)[0];
        if (x !== undefined && y !== undefined) out.push({ seat, type: 'chi', tiles: [x, y] });
      }
    }
    return out;
  }

  options(): Action[] {
    const g = this.stage;
    if (g.at === 'over') return [];
    if (g.at === 'opening') {
      return [...g.can.keys()].filter((s) => !g.said.has(s)).flatMap((s): Action[] => {
        const seat = s as Action['seat'];
        return [{ seat, type: 'hu' }, { seat, type: 'pass' }];
      });
    }
    if (g.at === 'window') {
      return [...g.offers].filter(([s]) => !g.said.has(s)).flatMap(([s, xs]): Action[] => [...xs, { seat: s as Action['seat'], type: 'pass' }]);
    }
    const seat = g.seat as Action['seat'];
    const p = this.players[seat]!;
    const out: Action[] = p.hand.map((tile) => ({ seat, type: 'discard', tile }));
    if (g.drew && this.selfWin(p)) out.push({ seat, type: 'hu' });
    if (g.first) {
      for (const tile of p.hand) {
        if (this.complete(p, p.hand.filter((id) => id !== tile), { gold: true })) out.push({ seat, type: 'hu', tile });
      }
    }
    if (this.wallCount() > 0) {
      for (const t of new Set(this.plain(p.hand))) {
        const four = this.held(p, t);
        if (four.length === 4) out.push({ seat, type: 'anGang', tile: four[0]! });
        if (p.sets.some((m) => m.kind === 'peng' && this.as(m.tiles[0]!) === t)) out.push({ seat, type: 'jiaGang', tile: four[0]! });
      }
    }
    return out;
  }

  private selfWin(p: RefPlayer): WinKind | null {
    if (this.complete(p, p.hand)) return p.youJin ? 'youJin' : 'ziMo';
    return this.golds(p.hand) === 3 && this.wallCount() <= 19 ? 'sanJinDao' : null; // O4
  }

  // ---- Playing a move -------------------------------------------------------------

  /** Play a move that `options` offered. */
  play(a: Action): void {
    const g = this.stage;
    if (g.at === 'opening') this.answerOpening(g, a);
    else if (g.at === 'window') this.answerWindow(g, a);
    else if (g.at === 'turn') this.act(g, a);
    this.note();
  }

  private lose = (ids: number[], id: number) => {
    if (!ids.includes(id)) throw new Error(`referee: tile ${id} isn't there`);
    ids.splice(ids.indexOf(id), 1);
  };
  private over = (result: Result) => {
    this.stage = { at: 'over', result };
  };

  private draw(s: number, where: 'head' | 'tail'): void {
    const p = this.players[s]!;
    let id = where === 'head' ? this.takeHead() : this.takeTail();
    while (isFlower(id)) {
      p.flowers.push(id);
      if (this.wallCount() === 0) {
        this.seen.add('wall ran out on a replacement');
        return this.over({ winner: null }); // P5
      }
      id = this.takeTail();
    }
    p.hand.push(id);
    this.stage = { at: 'turn', seat: s, drew: true, first: false };
  }

  /** A new turn for `s` (S2, G4). `keep`: it came from calling a tile they could have won on. */
  private newTurn(s: number, keep = false): void {
    const p = this.players[s]!;
    if (!keep) p.skip = false;
    this.keptSkip = keep;
    p.goldOut = false;
  }
  private nextDraw(from: number): void {
    const s = nextOf(from);
    this.newTurn(s);
    if (this.wallCount() <= 16) return this.over({ winner: null }); // P4
    this.draw(s, 'head');
  }
  /** A gang's replacement: same turn (S3), and 游金 lasts only while its shape does (Y5). */
  private replace(s: number): void {
    const p = this.players[s]!;
    if (p.youJin && !this.youJinShape(p)) {
      p.youJin = false;
      this.seen.add('gang broke 游金');
    }
    if (this.keptSkip && p.skip) this.seen.add('gang in a turn that keeps its skip');
    if (this.wallCount() <= 16) this.seen.add('replacement drawn with 16 or fewer left');
    this.draw(s, 'tail');
  }

  private act(g: Extract<Stage, { at: 'turn' }>, a: Action): void {
    const s = g.seat;
    const p = this.players[s]!;
    if (a.type === 'discard') {
      this.lose(p.hand, a.tile);
      p.pond.push(a.tile);
      const was = p.youJin;
      p.youJin = this.youJinShape(p);
      if (p.youJin && !was) this.seen.add('entered 游金');
      if (!p.youJin && was) this.seen.add('discard broke 游金');
      if (this.isGold(a.tile)) {
        p.goldOut = true;
        this.seen.add('gold discarded');
        return this.nextDraw(s);
      }
      this.open(a.tile, s, false);
    } else if (a.type === 'hu' && a.tile !== undefined) {
      this.lose(p.hand, a.tile);
      p.pond.push(a.tile);
      this.over({ winner: a.seat, kind: 'qiangJin', tile: this.indicator });
    } else if (a.type === 'hu') {
      this.over({ winner: a.seat, kind: this.selfWin(p)! });
    } else if (a.type === 'anGang') {
      const tiles = this.held(p, this.as(a.tile));
      p.hand = p.hand.filter((id) => !tiles.includes(id));
      p.sets.push({ kind: 'anGang', tiles });
      if (!g.drew) this.seen.add('暗杠 without a draw');
      this.replace(s);
    } else if (a.type === 'jiaGang') {
      this.open(a.tile, s, true);
    }
  }

  private open(tile: number, from: number, rob: boolean): void {
    const offers = new Map<number, Action[]>();
    for (const s of [0, 1, 2, 3]) {
      if (s === from) continue;
      const xs = this.callsOn(s, tile, from, rob);
      if (xs.length) offers.set(s, xs);
    }
    const g: Stage = { at: 'window', tile, from, rob, offers, said: new Map(), declined: new Set() };
    this.stage = g;
    const wins = [...offers.values()].filter((xs) => xs.some((x) => x.type === 'hu')).length;
    if (rob && wins) this.seen.add('抢杠 offered');
    if (!rob && offers.size === 2) this.seen.add('2 players can call one tile');
    if (!rob && offers.size === 3) this.seen.add('3 players can call one tile');
    if (wins >= 2) this.seen.add(rob ? '2+ players can rob one gang' : '2+ players can win on one tile');
    if (!rob && this.wallCount() <= 16 && offers.size) this.seen.add('last discard can be called');
    if (offers.size === 0) this.close(g, null);
  }

  /** > 0 if `a` beats `b` (C5). */
  private beats = (from: number, a: Action, b: Action): number =>
    CALL_RANK[a.type]! - CALL_RANK[b.type]! || ((b.seat - from + 4) % 4) - ((a.seat - from + 4) % 4);

  private answerWindow(g: Extract<Stage, { at: 'window' }>, a: Action): void {
    if (a.type !== 'hu' && g.offers.get(a.seat)!.some((x) => x.type === 'hu')) {
      this.players[a.seat]!.skip = true;
      g.declined.add(a.seat);
      this.seen.add(g.rob ? '抢杠 passed' : 'win skipped');
    }
    g.said.set(a.seat, a);
    const calls = [...g.said.values()].filter((x) => x.type !== 'pass');
    const best = calls.reduce<Action | null>((b, x) => (b && this.beats(g.from, b, x) > 0 ? b : x), null);
    const open = [...g.offers].filter(([s]) => !g.said.has(s)).flatMap(([, xs]) => xs);
    if (open.length && !(best && open.every((x) => this.beats(g.from, best, x) > 0))) return; // C6
    if (calls.length > 1) this.seen.add(`${best!.type === 'hu' ? '胡' : '碰/杠'} beat another call`);
    if (calls.filter((x) => x.type === 'hu').length > 1) this.seen.add('截胡');
    this.close(g, best);
  }

  private close(g: Extract<Stage, { at: 'window' }>, a: Action | null): void {
    const giver = this.players[g.from]!;
    if (!a) {
      if (!g.rob) return this.nextDraw(g.from);
      this.lose(giver.hand, g.tile);
      const set = giver.sets.find((m) => m.kind === 'peng' && this.as(m.tiles[0]!) === this.as(g.tile))!;
      set.kind = 'jiaGang';
      set.tiles.push(g.tile);
      return this.replace(g.from);
    }
    this.lose(g.rob ? giver.hand : giver.pond, g.tile);
    const p = this.players[a.seat]!;
    const from = g.from as Action['seat'];
    if (a.type === 'hu') {
      p.hand.push(g.tile);
      return this.over({ winner: a.seat, kind: g.rob ? 'qiangGang' : 'pingHu', tile: g.tile, from });
    }
    this.newTurn(a.seat, g.declined.has(a.seat));
    if (g.declined.has(a.seat)) this.seen.add('called a tile they could win on');
    const used = a.type === 'chi' ? a.tiles : this.held(p, this.as(g.tile)).slice(0, a.type === 'peng' ? 2 : 3);
    p.hand = p.hand.filter((id) => !used.includes(id));
    const tiles = [...used, g.tile];
    if (a.type === 'chi') tiles.sort((x, y) => this.as(x) - this.as(y)); // a run is laid out in order
    p.sets.push({ kind: a.type as Meld['kind'], tiles, from });
    if (a.type === 'mingGang') return this.replace(a.seat);
    if (this.wallCount() === 0) this.seen.add('吃/碰 with an empty wall');
    if (this.wallCount() <= 19 && this.golds(p.hand) === 3) this.seen.add('3 golds on a last turn without a draw');
    p.youJin = false; // Y5: they have to discard before they can be in 游金 again
    this.stage = { at: 'turn', seat: a.seat, drew: false, first: false };
  }

  private answerOpening(g: Extract<Stage, { at: 'opening' }>, a: Action): void {
    g.said.set(a.seat, a.type === 'hu');
    const { banker } = this.start;
    const better = (x: number, y: number) =>
      OPENING_RANK[g.can.get(x)!]! - OPENING_RANK[g.can.get(y)!]! || ((y - banker + 4) % 4) - ((x - banker + 4) % 4);
    const takers = [...g.said].filter(([, yes]) => yes).map(([s]) => s).sort((x, y) => better(y, x));
    const open = [...g.can.keys()].filter((s) => !g.said.has(s));
    const best = takers[0];
    if (open.length && !(best !== undefined && open.every((s) => better(best, s) > 0))) return;
    if (best === undefined) {
      this.stage = { at: 'turn', seat: banker, drew: false, first: true };
      return;
    }
    const kind = g.can.get(best)!;
    this.over({
      winner: best as Action['seat'],
      kind,
      ...(kind === 'qiangJin' ? { tile: this.indicator } : {}),
      ...(kind === 'sanJinDao' ? { opening: true as const } : {}),
    });
  }

  private note(): void {
    for (const p of this.players) {
      const g = this.golds(p.hand);
      if (g >= 2) this.seen.add(`${g} golds in one hand`);
      if (p.flowers.length >= 5) this.seen.add('5+ flowers for one player');
      if (p.sets.filter((m) => m.kind.endsWith('Gang')).length >= 3) this.seen.add('3+ gangs for one player');
    }
    if (this.wallCount() === 0) this.seen.add('wall completely empty');
    const g = this.stage;
    if (g.at !== 'over') return;
    const r = g.result;
    if (r.winner === null) return void this.seen.add('end: draw game');
    const who = r.kind === 'qiangJin' ? (r.winner === this.start.banker ? ' (banker)' : ' (non-banker)') : '';
    this.seen.add(`end: ${r.kind}${who}${r.kind === 'sanJinDao' ? (r.opening ? ' (opening)' : ' (last turn)') : ''}`);
    if (this.golds(this.players[r.winner]!.hand) > 0 && r.kind === 'pingHu') this.seen.add('won on a discard holding gold');
    if (this.wallCount() <= 16) this.seen.add('won with 16 or fewer left');
  }

  // ---- Comparing with the engine ------------------------------------------------------

  /** Compare the whole engine state, and the moves it offers, with this model. */
  check(st: GameState, offered: Action[]): void {
    this.checkTiles(st);
    must(st.gold === this.gold && st.goldIndicator === this.indicator, 'D4', () => `indicator ${st.goldIndicator}, expected ${this.indicator}`);
    const g = this.stage;
    this.checkPhase(st);
    must(same(st.wall.flat(), this.wall()), 'D1', () => `wall is ${st.wall.flat()}, expected ${this.wall()}`);
    st.players.forEach((e, s) => {
      const p = this.players[s]!;
      must(same(sorted(e.hand), sorted(p.hand)), 'T2', () => `seat ${s} holds ${sorted(e.hand)}, expected ${sorted(p.hand)}`);
      must(same(e.flowers, p.flowers), 'P2', () => `seat ${s} flowers ${e.flowers}, expected ${p.flowers}`);
      must(same(e.discards, p.pond), 'T2', () => `seat ${s} discards ${e.discards}, expected ${p.pond}`);
      const flat = (ms: Meld[]) => ms.map((m) => [m.kind, m.kind === 'chi' ? m.tiles : sorted(m.tiles), m.from ?? null]);
      must(same(flat(e.melds), flat(p.sets)), 'C', () => `seat ${s} sets ${JSON.stringify(flat(e.melds))}, expected ${JSON.stringify(flat(p.sets))}`);
      if (g.at === 'over') return;
      must(e.skippedWin === p.skip, 'S', () => `seat ${s} skippedWin is ${e.skippedWin}`);
      must(e.goldDiscarded === p.goldOut, 'G4', () => `seat ${s} goldDiscarded is ${e.goldDiscarded}`);
      must(e.youJin === p.youJin, 'Y', () => `seat ${s} youJin is ${e.youJin}`);
    });
    const want = this.options().map(keyOf).sort();
    const got = offered.map(keyOf).sort();
    must(same(got, want), 'legal moves', () =>
      `offered but not legal: [${got.filter((k) => !want.includes(k))}], legal but not offered: [${want.filter((k) => !got.includes(k))}], duplicates: ${got.length - new Set(got).size}`);
    must(g.at === 'over' || got.length > 0, 'P6', () => `stuck in ${g.at}: nobody can move`);
  }

  /** The invariants that need no model: every tile once, no flowers in hands, hand sizes. */
  private checkTiles(st: GameState): void {
    const all = [...st.wall.flat(), st.goldIndicator];
    st.players.forEach((p, s) => {
      const inPlay = [...p.hand, ...p.melds.flatMap((m) => m.tiles)];
      must(!inPlay.some(isFlower), 'T3', () => `seat ${s} has a flower in hand or in a set`);
      all.push(...inPlay, ...p.flowers, ...p.discards);
    });
    must(same(sorted(all), Array.from({ length: 144 }, (_, i) => i)), 'T1', () => `${all.length} tiles, ${new Set(all).size} different`);
    const ph = st.phase;
    if (ph.kind === 'over') return;
    const actor = ph.kind === 'turn' ? ph.seat : ph.kind === 'opening' ? st.banker : ph.robKong ? ph.from : -1;
    st.players.forEach((p, s) => {
      const want = (s === actor ? 17 : 16) - 3 * p.melds.length;
      must(p.hand.length === want, 'H1', () => `seat ${s} holds ${p.hand.length} tiles, expected ${want} (${ph.kind})`);
    });
  }

  private checkPhase(st: GameState): void {
    const ph = st.phase;
    const g = this.stage;
    const got = ph.kind === 'over' ? ph.result : ph;
    const fail = () => `engine is at ${JSON.stringify(got)}, expected ${JSON.stringify(g, (_, v) => (v instanceof Map ? [...v] : v instanceof Set ? [...v] : v))}`;
    if (g.at === 'over') {
      if (ph.kind !== 'over') throw new Violation('phase', fail());
      const a = ph.result;
      const b = g.result;
      const flat = (r: Result) => (r.winner === null ? [null] : [r.winner, r.kind, r.tile ?? null, r.from ?? null, r.opening ?? null]);
      must(same(flat(a), flat(b)), 'result', fail);
    } else if (g.at === 'turn') {
      must(ph.kind === 'turn' && ph.seat === g.seat && ph.drew === g.drew && ph.qiangJin === g.first, 'turn order', fail);
    } else if (g.at === 'window') {
      const waiting = [...g.offers.keys()].filter((s) => !g.said.has(s));
      must(ph.kind === 'claim' && ph.tile === g.tile && ph.from === g.from && ph.robKong === g.rob && same(sorted(ph.waiting), sorted(waiting)), 'claim window', fail);
    } else {
      const waiting = [...g.can.keys()].filter((s) => !g.said.has(s));
      must(ph.kind === 'opening' && same(sorted(ph.waiting), sorted(waiting)), 'opening window', fail);
    }
  }

  /** What the finished hand must score (X1-X8), or null for a draw game. */
  expectedScore(streak: number): { base: number; multiplier: number; shui: number; pay: number } | null {
    if (this.stage.at !== 'over') throw new Error('referee: hand not over');
    const r = this.stage.result;
    if (r.winner === null) return null;
    const p = this.players[r.winner]!;
    const indicator = r.kind === 'qiangJin' ? 1 : 0;
    const golds = this.golds(p.hand) + indicator;
    let shui = golds;
    for (const first of [136, 140]) {
      const n = p.flowers.filter((id) => id >= first && id < first + 4).length;
      shui += n === 4 ? 8 : n;
    }
    const SET: Record<Meld['kind'], [number, number]> = { chi: [0, 0], peng: [0, 1], mingGang: [2, 3], jiaGang: [2, 3], anGang: [3, 4] };
    for (const m of p.sets) shui += SET[m.kind][this.as(m.tiles[0]!) >= 27 ? 1 : 0];
    if (r.kind !== 'sanJinDao') {
      const theirs = r.kind === 'pingHu' || r.kind === 'qiangGang' ? this.as(r.tile!) : null;
      const pungs = bestPungShui(this.plain(p.hand), golds, 5 - p.sets.length, theirs);
      must(pungs !== null, 'W1', () => `seat ${r.winner} won with an incomplete hand`);
      shui += pungs!;
    }
    let base = 8;
    if (r.winner === this.start.banker) {
      base = 16;
      for (let i = 1; i < streak; i++) base *= 2;
    }
    const multiplier = r.kind === 'pingHu' ? 1 : r.kind === 'ziMo' || r.kind === 'qiangGang' ? 2 : r.kind === 'sanJinDao' && !r.opening ? 3 : 4;
    return { base, multiplier, shui, pay: (base + shui) * multiplier };
  }

  checkScore(score: HandScore | null, streak: number): void {
    const want = this.expectedScore(streak);
    if (!score || !want) return must(!score && !want, 'X1', () => 'a draw game scored, or a win did not');
    const got = { base: score.base, multiplier: score.multiplier, shui: score.shui, pay: score.pay };
    must(same(got, want), 'X', () => `scored ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    const r = this.stage.at === 'over' ? this.stage.result : null;
    if (r && r.winner !== null && r.from !== undefined) {
      const t = this.as(r.tile!);
      const n = this.held(this.players[r.winner]!, t).length;
      must(n > 3 || !score.reasons.some((x) => x.what === 'anKe' && x.tile === t), 'X6', () => 'a 碰 is labelled 暗刻');
    }
    must(score.reasons.reduce((n, x) => n + x.shui, 0) === score.shui, 'X4', () => 'the reasons do not add up to the 水');
  }
}
