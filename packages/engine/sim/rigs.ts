/**
 * Rigged walls that force the rare cases. A rig only chooses which tile sits where (and the dice);
 * the engine's own `setup` deals it. Everything comes from the rng, so a seed names one wall.
 */
import type { Rng } from '../src/index.js';
import { pickOne, type Lean } from './bots.js';
import type { Start } from './referee.js';

export interface Rig {
  start: Start;
  /** By seat. */
  leans: (Lean | undefined)[];
}

/** Tiles not placed yet. */
class Pool {
  private free = Array.from({ length: 144 }, (_, id) => id);
  constructor(private rng: Rng) {}
  count = (type: number) => this.free.filter((id) => id >> 2 === type && id < 136).length;
  take(...types: number[]): number[] {
    return types.map((t) => {
      const i = this.free.findIndex((id) => id < 136 && id >> 2 === t);
      if (i < 0) throw new NoRoom();
      return this.free.splice(i, 1)[0]!;
    });
  }
  /** A random type with at least `n` tiles left. */
  pick(avoid: number[], n: number): number {
    const ok = Array.from({ length: 34 }, (_, t) => t).filter((t) => !avoid.includes(t) && this.count(t) >= n);
    if (!ok.length) throw new NoRoom();
    return pickOne(this.rng, ok);
  }
  flower(): number {
    const xs = this.free.filter((id) => id >= 136);
    if (!xs.length) throw new NoRoom();
    const id = pickOne(this.rng, xs);
    this.free.splice(this.free.indexOf(id), 1);
    return id;
  }
  /** `n` random non-flower tiles, avoiding some types. */
  junk(n: number, avoid: number[] = []): number[] {
    return Array.from({ length: n }, () => {
      const xs = this.free.filter((id) => id < 136 && !avoid.includes(id >> 2));
      const id = pickOne(this.rng, xs);
      this.free.splice(this.free.indexOf(id), 1);
      return id;
    });
  }
  /** `n` random sets, runs twice as often as triplets, avoiding some types. */
  sets(n: number, avoid: number[] = []): number[] {
    const out: number[] = [];
    for (let tries = 0; n > 0; tries++) {
      if (tries > 500) throw new NoRoom();
      const t = this.rng.nextInt(34);
      const run = this.rng.nextInt(3) > 0;
      if (run && (t >= 27 || t % 9 > 6)) continue;
      const set = run ? [t, t + 1, t + 2] : [t, t, t];
      if (set.some((x) => avoid.includes(x)) || set.some((x) => this.count(x) < set.filter((y) => y === x).length)) continue;
      out.push(...this.take(...set));
      n--;
    }
    return out;
  }
  pair(avoid: number[] = []): number[] {
    for (let tries = 0; tries < 500; tries++) {
      const t = this.rng.nextInt(34);
      if (!avoid.includes(t) && this.count(t) >= 2) return this.take(t, t);
    }
    throw new NoRoom();
  }
  putBack = (id: number) => void this.free.push(id);
  rest = () => this.free;
}
class NoRoom extends Error {}

interface Wish {
  /** By turn order from the banker: the first tiles of the deal (17 for [0], else 16). */
  hands: number[][];
  /** The next head draws after the deal. */
  heads?: number[];
  /** The first tail draws after the deal. */
  tails?: number[];
  indicator?: number;
  /** 'last': every flower sits in the last 16 tiles. Otherwise anywhere. */
  flowers?: 'last';
  /** By turn order from the banker. */
  leans?: (Lean | undefined)[];
}

type Recipe = (rng: Rng, pool: Pool, gold: number) => Wish;

/** A run waiting tile in the middle of a suit: t - 2 .. t + 2 all exist. */
const middle = (rng: Rng) => rng.nextInt(3) * 9 + 2 + rng.nextInt(5);
const quads = (rng: Rng, pool: Pool, n: number, avoid: number[]): number[] => {
  const out: number[] = [];
  while (n > 0) {
    const t = rng.nextInt(34);
    if (avoid.includes(t) || pool.count(t) < 4) continue;
    out.push(...pool.take(t, t, t, t));
    n--;
  }
  return out;
};
const PATIENT: Lean = { refuse: ['opening'] };
/** Draws and throws, and wins nothing. */
const sit = (more: Lean = {}): Lean => ({ bot: 'never', refuse: ['opening', 'discard', 'self'], ...more });

export const RIGS: Record<string, Recipe> = {
  /** Several players wait on the same tile, one more can 碰 it, and the banker throws it. */
  sameWait: (rng, pool, gold) => {
    const t = middle(rng);
    const no = [t, gold];
    const [mine] = pool.take(t);
    const pong = rng.nextInt(2) ? pool.take(t, t) : [];
    const waiter = (a: number, b: number) => [...pool.take(a, b), ...pool.sets(4, no), ...pool.pair(no)];
    const x = waiter(t - 2, t - 1);
    const y = waiter(t + 1, t + 2);
    const z = pong.length ? [...pong, ...pool.junk(14, no)] : waiter(t - 1, t + 1);
    const seats = [x, y, z];
    const by = rng.nextInt(3); // who sits closest varies
    return {
      hands: [[mine!, ...pool.junk(16, [gold])], seats[by]!, seats[(by + 1) % 3]!, seats[(by + 2) % 3]!],
      leans: [{ ...PATIENT, drop: [t] }, PATIENT, PATIENT, PATIENT],
    };
  },
  /** One player 碰s a tile and later adds the 4th; one or two others wait on it. */
  robGang: (rng, pool, gold) => {
    const t = middle(rng);
    const no = [t, gold];
    const [mine, fourth] = pool.take(t, t);
    const ponger = [...pool.take(t, t), ...pool.junk(14, no)];
    const wait = (a: number, b: number) => [...pool.take(a, b), ...pool.sets(4, no), ...pool.pair(no)];
    const x = wait(t - 2, t - 1);
    const y = rng.nextInt(2) ? wait(t + 1, t + 2) : pool.junk(16, no);
    const waits: Lean = { bot: 'shanten', refuse: ['opening', 'discard', 'self'] };
    // The 碰 player acts right after calling, then draws the 4th copy on a later turn of theirs.
    return {
      hands: [[mine!, ...pool.junk(16, no)], x, ponger, y],
      heads: [...pool.junk(1, no), ...pool.junk(2, no), fourth!],
      leans: [{ bot: 'never', drop: [t] }, waits, { bot: 'hoarder', prefer: ['peng', 'jiaGang'], refuse: ['opening'] }, waits],
    };
  },
  /** One player is dealt all 3 golds and may sit on them until the wall runs out. */
  threeGolds: (rng, pool, gold) => {
    const [indicator, ...three] = pool.take(gold, gold, gold, gold);
    const at = rng.nextInt(4);
    const hands = [0, 1, 2, 3].map((i) => pool.junk((i ? 16 : 17) - (i === at ? 3 : 0)));
    hands[at]!.push(...three);
    const leans: (Lean | undefined)[] = [undefined, undefined, undefined, undefined];
    if (rng.nextInt(3)) {
      leans.fill({ bot: 'hoarder', refuse: ['opening'] });
      leans[at] = { bot: rng.nextInt(2) ? 'hoarder' : 'never', refuse: ['opening'], prefer: ['hu'] };
    }
    return { hands, indicator: indicator!, leans };
  },
  /** Two golds each for two players, or two for one and one for another. */
  splitGolds: (rng, pool, gold) => {
    const [indicator, a, b, c] = pool.take(gold, gold, gold, gold);
    const hands = [[...pool.sets(4, [gold]), ...pool.junk(5)], pool.sets(4, [gold]), pool.junk(16), pool.junk(16)];
    hands[1]!.push(a!, b!, ...pool.junk(2));
    return { hands, indicator: indicator!, heads: [...pool.junk(3), c!], leans: [undefined, PATIENT, undefined, undefined] };
  },
  /** Flowers everywhere: in the deal, in the replacements, and sometimes under the gold flip. */
  flowers: (rng, pool, gold) => {
    const n = 3 + rng.nextInt(6);
    const hands: number[][] = [[], [], [], []];
    for (let i = 0; i < n - 1; i++) hands[rng.nextInt(rng.nextInt(2) ? 4 : 1)]!.push(pool.flower());
    hands.forEach((h, i) => h.push(...pool.junk((i ? 16 : 17) - h.length, [gold])));
    return { hands, tails: [...(rng.nextInt(2) ? [pool.flower()] : []), ...pool.junk(2)] };
  },
  /** The indicator is a flower, and so may be the tile under it. */
  flowerFlip: (rng, pool) => ({
    hands: [pool.junk(17), pool.junk(16), pool.junk(16), pool.junk(16)],
    indicator: pool.flower(),
  }),
  /** Everyone is dealt four-of-a-kinds and pairs to call. */
  gangs: (rng, pool, gold) => ({
    hands: [0, 1, 2, 3].map((i) => {
      const q = quads(rng, pool, 1 + rng.nextInt(2), [gold]);
      return [...q, ...pool.junk((i ? 16 : 17) - q.length)];
    }),
    leans: [{ prefer: ['anGang', 'mingGang', 'jiaGang'] }, undefined, { prefer: ['mingGang', 'anGang'] }, PATIENT],
  }),
  /**
   * Eleven gangs in a row after the last head draw, with all the flowers in the last 16 tiles, so replacements
   * empty the wall. With no early calls hand [2] makes the last head draw, gangs, and throws y; [3] calls it, and so on.
   */
  emptyWall: (rng, pool, gold) => {
    const y = pool.pick([gold], 4);
    const z = pool.pick([gold, y], 4);
    const no = [gold, y, z];
    const c = [...pool.take(y), ...quads(rng, pool, 3, no), ...pool.junk(3, no)];
    const d = [...pool.take(y, y, y, z), ...quads(rng, pool, 3, no)];
    const a = [...pool.take(z, z, z), ...quads(rng, pool, 3, no), ...pool.junk(2, no)];
    const h = sit({ bot: 'hoarder' });
    return {
      hands: [a, pool.junk(16, no), c, d],
      flowers: 'last',
      leans: [h, h, { ...h, saveForLast: [y] }, { ...h, saveForLast: [z] }],
    };
  },
  /** Finished or nearly finished hands right after the deal: 天胡, 抢金, and clashes between them. */
  opening: (rng, pool, gold) => {
    const [indicator] = pool.take(gold);
    const no = [gold];
    const ready = () => {
      const hand = [...pool.sets(5, no), ...pool.pair(no)];
      pool.putBack(hand.splice(rng.nextInt(17), 1)[0]!);
      return hand;
    };
    const banker = rng.nextInt(2) ? [...pool.sets(5, no), ...pool.pair(no)] : [...ready(), ...pool.junk(1, no)];
    const hands = [banker, ...[1, 2, 3].map(() => (rng.nextInt(2) ? ready() : pool.junk(16, no)))];
    return { hands, indicator: indicator! };
  },
  /** One player waits in the 游金 shape or one discard from it, sometimes with a four-of-a-kind inside it. */
  youJin: (rng, pool, gold) => {
    const [indicator, g] = pool.take(gold, gold);
    const no = [gold];
    const at = rng.nextInt(4);
    const t = middle(rng);
    // 1111 + 23 is 111 + 123: a gang there breaks the shape. Otherwise five plain sets.
    const five = t !== gold && t + 1 !== gold && t + 2 !== gold && rng.nextInt(2)
      ? [...pool.take(t, t, t, t, t + 1, t + 2), ...pool.sets(3, no)]
      : pool.sets(5, no);
    const hands = [0, 1, 2, 3].map((i) => (i === at ? [...five, g!, ...pool.junk(i ? 0 : 1, no)] : pool.junk(i ? 16 : 17, no)));
    const leans: (Lean | undefined)[] = [{ bot: 'never' }, { bot: 'never' }, { bot: 'never' }, { bot: 'never' }];
    leans[at] = { bot: 'chaser', refuse: ['opening'], ...(rng.nextInt(2) ? { prefer: ['anGang'] } : {}) };
    return { hands, indicator: indicator!, leans };
  },
  /** A player 碰s a tile they could win on, gangs in that same turn, and is thrown a winning tile right after. */
  skipThenGang: (rng, pool, gold) => {
    const q = middle(rng); // qqqq + (q+1)(q+2) is qqq + a run; after the gang (q+1)(q+2) waits on q+3
    if (q % 9 > 5 || [q, q + 1, q + 2, q + 3].includes(gold)) throw new NoRoom();
    const no = [gold, q, q + 1, q + 2, q + 3];
    const t = pool.pick(no, 3); // the banker throws it
    const no2 = [...no, t];
    const caller = [...pool.take(t, t), ...pool.take(q, q, q, q, q + 1, q + 2), ...pool.sets(2, no2), ...pool.pair(no2)];
    const [throwT] = pool.take(t);
    const [win1, win2] = pool.take(q + 3, q + 3);
    return {
      hands: [[throwT!, ...pool.junk(16, no2)], caller, [win1!, ...pool.junk(15, no2)], [win2!, ...pool.junk(15, no2)]],
      leans: [
        { drop: [t], refuse: ['opening'], bot: 'never' },
        { bot: 'shanten', prefer: ['peng', 'anGang'], refuse: ['opening', 'self'] },
        { bot: 'never', drop: [q + 3], refuse: ['opening'] },
        { bot: 'never', drop: [q + 3], refuse: ['opening'] },
      ],
    };
  },
  /** Banker throws a gold, then a tile that would complete their hand is thrown at them. */
  goldThenWin: (rng, pool, gold) => {
    const t = middle(rng), no = [t, gold];
    if (Math.abs(gold - t) < 2) throw new NoRoom();
    const w = [...pool.take(t - 1, t + 1, gold), ...pool.sets(4, no), ...pool.pair(no)];
    const t1 = pool.take(t), t2 = pool.take(t);
    return { hands: [w, [...t1, ...pool.junk(15, no)], [...t2, ...pool.junk(15, no)], pool.junk(16, no)],
      leans: [{ bot: 'shanten', drop: [gold], refuse: ['opening'] }, sit({ drop: [t] }), sit({ drop: [t] }), sit()] };
  },
  /** robGang, but the waiter turns the 抢杠 down, has just thrown the gold they drew, or is in 游金. */
  robGangRefused: (rng, pool, gold) => {
    const t = middle(rng);
    if (Math.abs(gold - t) < 3) throw new NoRoom();
    const no = [t, gold];
    const [mine, fourth] = pool.take(t, t);
    const ponger = [...pool.take(t, t), ...pool.junk(14, no)];
    const how = rng.nextInt(3); // 0 turns it down, 1 throws a gold first, 2 is in 游金
    const throwsGold = how === 1;
    const x = how === 2 ? [...pool.sets(5, no), ...pool.take(gold)] : [...pool.take(t + 1, t + 2), ...pool.sets(4, no), ...pool.pair(no)];
    return { hands: [[mine!, ...pool.junk(16, no)], x, ponger, pool.junk(16, no)],
      heads: [...pool.junk(2, no), ...(throwsGold ? pool.take(gold) : pool.junk(1, no)), fourth!],
      leans: [sit({ drop: [t] }), how === 2 ? { bot: 'chaser', refuse: ['opening', 'self'] } : throwsGold ? sit({ drop: [gold] }) : sit({ refuse: ['opening', 'discard', 'self', 'rob'] }), { bot: 'hoarder', prefer: ['peng', 'jiaGang'], refuse: ['opening'] }, sit()] };
  },
  /** Holds ttt(t+1)(t+2), turns the win on t down, 碰s it and adds the 4th in the same turn. */
  skipThenJiaGang: (rng, pool, gold) => {
    const t = middle(rng);
    if ([t, t + 1, t + 2].includes(gold)) throw new NoRoom();
    const no = [t, gold];
    const me = [...pool.take(t, t, t, t + 1, t + 2), ...pool.sets(3, no), ...pool.pair(no)];
    return { hands: [[...pool.take(t), ...pool.junk(16, no)], me, pool.junk(16, no), pool.junk(16, no)],
      leans: [sit({ drop: [t] }), { bot: 'shanten', prefer: ['peng', 'jiaGang'], refuse: ['opening', 'discard', 'self'] }, sit(), sit()] };
  },
  /** Banker enters 游金 with the first discard (half the time holding a quad), then throws the gold or gangs. */
  youJinBreak: (rng, pool, gold) => {
    const t = middle(rng);
    if ([t, t + 1, t + 2].includes(gold)) throw new NoRoom();
    const quad = rng.nextInt(2) === 1;
    const five = quad ? [...pool.take(t, t, t, t, t + 1, t + 2), ...pool.sets(3, [gold])] : pool.sets(5, [gold]);
    const g = pool.take(gold);
    const j = pool.pick([gold, ...five.map((id) => id >> 2)], 1);
    const how = quad && rng.nextInt(2) ? sit({ drop: [j], prefer: ['anGang'], refuse: ['opening', 'discard'] }) : sit({ drop: [j, gold] });
    const hands = [[...five, ...g, ...pool.take(j)], ...[1, 2, 3].map(() => pool.junk(16, [gold]))];
    return { hands, leans: [how, sit(), sit(), sit()] };
  },
  /** Clashing opening wins with all 3 golds dealt. */
  openingClash: (rng, pool, gold) => {
    const [indicator, ...three] = pool.take(gold, gold, gold, gold);
    const no = [gold];
    const at = rng.nextInt(4);
    const wins = at === 0 || rng.nextInt(2) === 1;
    const full = wins ? [...pool.sets(at ? 5 : 4, no), ...(at ? pool.pair(no) : [])] : pool.junk(17, no);
    const ready = pool.sets(5, no); // 15 + 1 junk + the indicator = 抢金
    const by = at === 1 ? 2 : 1;
    const hands = [0, 1, 2, 3].map((i) => {
      if (i === 0) return at === 0 ? [...full, ...three, ...pool.junk(2, no)] : full;
      if (i === at) return [...three, ...pool.junk(13, no)];
      return i === by ? [...ready, ...pool.junk(1, no)] : pool.junk(16, no);
    });
    return { hands, indicator: indicator! };
  },
  /** The last discard is 碰'd by a player holding 3 golds. */
  lastCall3Golds: (rng, pool, gold) => {
    const [indicator, ...three] = pool.take(gold, gold, gold, gold);
    const y = pool.pick([gold], 4);
    const no = [gold, y];
    const d = [...pool.take(y, y), ...three, ...quads(rng, pool, 2, no), ...pool.junk(3, no)];
    const c = [...pool.take(y), ...pool.junk(15, no)];
    const h = sit({ bot: 'hoarder' });
    return { hands: [pool.junk(17, no), pool.junk(16, no), c, d], indicator: indicator!, flowers: 'last',
      leans: [h, h, { ...h, saveForLast: [y] }, { ...h, saveForLast: [y], prefer: ['peng'] }] };
  },
  /** emptyWall, then the last discard goes to a player holding three of it: 碰, with the 4th in hand and no wall. */
  emptyWallCall: (rng, pool, gold) => {
    const y = pool.pick([gold], 4), z = pool.pick([gold, y], 4), w = pool.pick([gold, y, z], 4);
    const no = [gold, y, z, w];
    const c = [...pool.take(y), ...quads(rng, pool, 3, no), ...pool.junk(3, no)];
    const d = [...pool.take(y, y, y, z), ...quads(rng, pool, 3, no)];
    const a = [...pool.take(z, z, z, w), ...quads(rng, pool, 3, no), ...pool.junk(1, no)];
    const b = [...pool.take(w, w, w), ...pool.junk(13, no)];
    const h = sit({ bot: 'hoarder' });
    return { hands: [a, b, c, d], flowers: 'last',
      leans: [{ ...h, saveForLast: [w] }, { ...h, saveForLast: [], prefer: ['peng', 'jiaGang'] }, { ...h, saveForLast: [y] }, { ...h, saveForLast: [z] }] };
  },
};
export const RIG_NAMES = Object.keys(RIGS);

const lay = (rng: Rng, pool: Pool, w: Wish, gold: number, banker: number, baiban: boolean): Rig => {
  const order = new Array<number | undefined>(144).fill(undefined);
  const dice: [number, number] = [rng.nextInt(6) + 1, rng.nextInt(6) + 1];
  let at = 0;
  w.hands.forEach((h, i) => {
    if (h.length !== (i ? 16 : 17)) throw new Error(`rig: hand ${i} has ${h.length} tiles`);
    for (const id of h) order[at++] = id;
  });
  for (const id of w.heads ?? []) order[at++] = id;
  // Only right when the deal has no flowers (they eat the tail first); rigs that need it deal none.
  const flip = 2 * (72 - dice[0] - dice[1]);
  const flowersDealt = w.hands.some((h) => h.some((id) => id >= 136));
  if (w.indicator !== undefined) order[flip] = w.indicator;
  else if (!flowersDealt) order[flip] = pool.take(gold)[0]!;
  for (let k = 0, left = [...(w.tails ?? [])]; left.length; k++) {
    const place = 2 * (71 - (k >> 1)) + (k & 1);
    if (order[place] === undefined) order[place] = left.shift();
  }
  const rest = pool.rest();
  for (let i = rest.length - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  if (w.flowers === 'last') {
    const last16: number[] = [];
    for (let i = 143; last16.length < 16; i--) if (order[i] === undefined) last16.push(i);
    while (rest.some((id) => id >= 136)) {
      const place = pickOne(rng, last16.filter((i) => order[i] === undefined));
      order[place] = rest.splice(rest.findIndex((id) => id >= 136), 1)[0];
    }
  }
  for (let i = 0; i < 144; i++) if (order[i] === undefined) order[i] = rest.shift();
  const leans: (Lean | undefined)[] = [];
  for (let i = 0; i < 4; i++) leans[(banker + i) % 4] = w.leans?.[i];
  return { start: { order: order as number[], dice, banker, baiban }, leans };
};

export const rig = (name: string, rng: Rng, banker: number, baiban: boolean): Rig => {
  for (let tries = 0; tries < 200; tries++) {
    const pool = new Pool(rng);
    const gold = rng.nextInt(34);
    try {
      return lay(rng, pool, RIGS[name]!(rng, pool, gold), gold, banker, baiban);
    } catch (e) {
      if (!(e instanceof NoRoom)) throw e; // the random picks ran out of some tile: pick again
    }
  }
  throw new Error(`rig ${name}: no layout found`);
};
