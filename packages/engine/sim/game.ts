/** Plays one seeded hand on the real engine with the referee watching every move, or replays a saved one. */
import {
  SEED_PREFIX, applyAction, createRng, dealHand, finishHand, handRng, legalActions, scoreHand, setup, shuffledWall, startGame, viewFor,
  type Action, type GameState, type Match, type Rng, type Seat,
} from '../src/index.js';
import { setupScript, scriptedRng } from '../test/setup-helpers.js';
import { BOTS, BOT_NAMES, lean, pickOne, type Bot, type BotName, type Lean } from './bots.js';
import { Referee, Violation, keyOf, type Start } from './referee.js';
import { RIG_NAMES, rig } from './rigs.js';

const STEP_CAP = 1000;

export interface Failure {
  seed: string;
  rule: string;
  message: string;
  rig: string;
  bots: BotName[];
  start: Start;
  match: Match;
  /** The illegal move the engine accepted after `moves`, if that was the failure. */
  illegal?: unknown;
  /** Everything played up to the failure; the last one may be the move that failed. */
  moves: Action[];
}

export interface Played {
  seed: string;
  rig: string;
  bots: BotName[];
  moves: number;
  refused: number;
  seen: string[];
  /** Fingerprint of the final state and score, to compare runs. */
  print: number;
  failure: Failure | null;
}

const freeze = <T>(o: T): T => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) freeze(v);
  }
  return o;
};

const fnv = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

/** Moves nobody should be able to make: wrong seat, tiles not held, claims out of nowhere, broken objects. */
const illegalTries = (rng: Rng, st: GameState, n: number): unknown[] =>
  Array.from({ length: n }, () => {
    const seat = rng.nextInt(4);
    const anyHand = st.players[rng.nextInt(4)]!.hand;
    const tile = rng.nextInt(2) && anyHand.length ? pickOne(rng, anyHand) : rng.nextInt(144);
    const golds = [0, 1, 2, 3].map((i) => st.gold * 4 + i);
    const two = [pickOne(rng, st.players[seat]!.hand.length ? st.players[seat]!.hand : [0]), rng.nextInt(2) ? pickOne(rng, golds) : tile];
    return pickOne<unknown>(rng, [
      { seat, type: 'discard', tile },
      { seat, type: 'anGang', tile },
      { seat, type: 'jiaGang', tile },
      { seat, type: 'chi', tiles: two },
      { seat, type: 'chi', tiles: [tile, tile + 4] },
      { seat, type: 'peng' },
      { seat, type: 'mingGang' },
      { seat, type: 'hu' },
      { seat, type: 'hu', tile },
      { seat, type: 'pass' },
      { seat: 4, type: 'pass' },
      { seat, type: 'discard', tile: -1 },
      { seat, type: 'discard', tile: String(tile) },
      { seat, type: 'draw' },
      { seat, type: 'chi', tiles: [] },
      { seat },
      null,
      'hu',
      [],
    ]);
  });

const keyOrJunk = (a: unknown): string => {
  try {
    return keyOf(a as Action);
  } catch {
    return 'junk';
  }
};

/** The engine's own deal, from a full wall order. */
const dealFrom = (s: Start): GameState =>
  startGame(setup(scriptedRng(setupScript(s.order, s.dice)), s.banker as Seat, { baibanSubstitutesGold: s.baiban }));

/** A match in the middle, so the hand's score is paid out of uneven stacks. */
const matchFor = (rng: Rng, seed: string, banker: number): Match => {
  const stacks = [1, 1, 1, 1];
  for (let left = 396; left > 0; ) {
    const n = Math.min(left, 1 + rng.nextInt(120));
    stacks[rng.nextInt(4)]! += n;
    left -= n;
  }
  return { seed, hands: rng.nextInt(10), banker: banker as Seat, bankerStreak: 1 + rng.nextInt(12), stacks, over: false };
};

const checkMatch = (m: Match, st: GameState, ref: Referee): string => {
  const fail = (why: string) => {
    throw new Violation('X9', why);
  };
  const out = finishHand(m, st);
  const want = ref.expectedScore(m.bankerStreak);
  const winner = st.phase.kind === 'over' ? st.phase.result.winner : null;
  const stacks = m.stacks.slice();
  if (want && winner !== null) {
    m.stacks.forEach((has, s) => {
      if (s === winner) return;
      const pays = want.pay > has ? has : want.pay;
      stacks[s]! -= pays;
      stacks[winner]! += pays;
    });
  }
  if (JSON.stringify(out.match.stacks) !== JSON.stringify(stacks)) fail(`stacks ${out.match.stacks}, expected ${stacks} from ${m.stacks}`);
  if (stacks.reduce((a, b) => a + b, 0) !== 400 || stacks.some((n) => n < 0)) fail(`stacks ${stacks} are not 400 in total`);
  if (JSON.stringify(out.delta) !== JSON.stringify(stacks.map((n, s) => n - m.stacks[s]!))) fail(`delta ${out.delta}`);
  if (out.match.over !== stacks.includes(0)) fail(`match over is ${out.match.over} with stacks ${stacks}`);
  const stays = winner === null || winner === m.banker;
  const banker = stays ? m.banker : (m.banker + 1) % 4;
  const streak = stays ? m.bankerStreak + 1 : 1;
  if (out.match.banker !== banker || out.match.bankerStreak !== streak) {
    throw new Violation('X10', `next banker ${out.match.banker} streak ${out.match.bankerStreak}, expected ${banker} streak ${streak}`);
  }
  return JSON.stringify(out);
};

const VIEW = 'banker config dice gold goldIndicator hand legal phase players seat skippedWin wallCount youJin';
const VIEW_PLAYER = 'discards flowers goldDiscarded handCount melds';
const VIEW_PHASE = { opening: 'kind', turn: 'drew kind seat', claim: 'from kind robKong tile', over: 'hands kind result' };
const fields = (o: object) => Object.keys(o).sort().join(' ');

/** What each seat is shown: its own hand and moves, and nothing the others shouldn't know. */
const checkViews = (st: GameState, ref: Referee): void => {
  const moves = ref.options().map(keyOf);
  for (const seat of [0, 1, 2, 3] as Seat[]) {
    const v = viewFor(st, seat);
    const mine = moves.filter((k) => k.startsWith(`${seat} `)).sort();
    if (JSON.stringify(v.legal.map(keyOf).sort()) !== JSON.stringify(mine)) throw new Violation('view', `seat ${seat} is offered ${v.legal.map(keyOf)}`);
    if (JSON.stringify(v.hand) !== JSON.stringify(st.players[seat]!.hand)) throw new Violation('view', `seat ${seat} sees the wrong hand`);
    // Exact field lists: anything new in a view has to be allowed here on purpose.
    for (const [got, want] of [[v, VIEW], [v.phase, VIEW_PHASE[v.phase.kind]], ...v.players.map((p) => [p, VIEW_PLAYER] as const)] as const) {
      if (fields(got) !== want) throw new Violation('view', `seat ${seat} is shown "${fields(got)}", expected "${want}"`);
    }
    if (v.wallCount !== ref.wall().length) throw new Violation('view', `wallCount ${v.wallCount}, expected ${ref.wall().length}`);
    const g = ref.stage;
    if (g.at === 'turn' && g.drew && g.seat === seat && v.hand.at(-1) !== ref.players[seat]!.hand.at(-1)) {
      throw new Violation('view', 'the last tile in hand is not the drawn one');
    }
    if (st.phase.kind === 'over') continue;
    v.players.forEach((p, s) => {
      if (s !== seat && p.melds.some((m) => m.kind === 'anGang' && m.tiles !== null)) throw new Violation('K1', `seat ${seat} sees seat ${s}'s 暗杠`);
    });
  }
};

/** Runs `next` until the hand is over, checking everything after every move. Shared by play and replay. */
const run = (
  start: Start, first: GameState, rng: Rng, match: Match, log: Action[],
  next: (st: GameState, step: number) => Action | null, thorough: boolean, cheats: (st: GameState) => number,
) => {
  const ref = new Referee(start);
  let st = freeze(first);
  let refused = 0;
  ref.check(st, legalActions(st));
  for (let step = 0; st.phase.kind !== 'over'; step++) {
    if (step >= STEP_CAP) throw new Violation('P6', `still going after ${STEP_CAP} moves`);
    // `check` proved the engine offers exactly the referee's moves, so anything else must be refused (R2).
    // The state is frozen, so a refused move that changed it would throw.
    const legal = new Set(ref.options().map(keyOf));
    for (const bad of illegalTries(rng, st, cheats(st))) {
      if (legal.has(keyOrJunk(bad))) continue;
      const r = applyAction(st, bad as Action);
      if (r.ok) throw new Violation('R2', `accepted an illegal move: ${JSON.stringify(bad)}`, bad);
      refused++;
    }
    if (thorough) {
      checkViews(st, ref);
      for (const a of legalActions(st)) {
        const r = applyAction(st, a);
        if (!r.ok) throw new Violation('legal moves', `refused its own offer ${keyOf(a)}: ${r.reason}`);
      }
    }
    const a = next(st, step);
    if (!a) return { ref, st, refused, ended: false, print: '' };
    log.push(a);
    const r = applyAction(st, a);
    if (!r.ok) throw new Violation('legal moves', `refused ${keyOf(a)}: ${r.reason}`);
    ref.play(a);
    st = freeze(r.state);
    ref.check(st, legalActions(st));
  }
  if (thorough) checkViews(st, ref);
  ref.checkScore(scoreHand(st, match.bankerStreak), match.bankerStreak);
  const paid = checkMatch(match, st, ref);
  return { ref, st, refused, ended: true, print: JSON.stringify(st) + paid };
};

/**
 * R1: the same start and moves again must end the same way (`print`). Two copies are played in turns, one `lag`
 * moves behind, because a server runs many hands in one process: state kept outside GameState would mix them up.
 */
const playAgain = (first: () => GameState, moves: Action[], match: Match, print: string, lag: number): void => {
  const states = [first(), first()];
  const step = (k: 0 | 1, i: number) => {
    if (i < 0 || i >= moves.length) return;
    const r = applyAction(states[k]!, moves[i]!);
    if (!r.ok) throw new Violation('R1', `replay refused ${keyOf(moves[i]!)}`);
    states[k] = r.state;
  };
  for (let i = 0; i < moves.length + lag; i++) {
    step(0, i);
    step(1, i - lag);
  }
  for (const st of states) {
    if (JSON.stringify(st) + JSON.stringify(finishHand(match, st)) !== print) throw new Violation('R1', 'replay ended in a different state');
  }
};

const asFailure = (e: unknown): { rule: string; message: string; illegal?: unknown } =>
  e instanceof Violation
    ? { rule: e.rule, message: e.message, ...(e.move === undefined ? {} : { illegal: e.move }) }
    : { rule: 'crash', message: e instanceof Error ? (e.stack ?? e.message).split('\n').slice(0, 4).join(' | ') : String(e) };

export const playSeed = (seed: string): Played => {
  const rng = createRng(`sim-${seed}`);
  const kind = rng.nextInt(100) < 50 ? 'normal' : pickOne(rng, RIG_NAMES);
  const baiban = rng.nextInt(10) === 0;
  let banker = rng.nextInt(4);
  let bots = [0, 1, 2, 3].map(() => pickOne(rng, BOT_NAMES));
  let leans: (Lean | undefined)[] = [];
  let start: Start;
  const match = matchFor(rng, SEED_PREFIX + seed, banker); // dealt the way the server's matches are
  let first: () => GameState;
  if (kind === 'normal') {
    // The match layer's own deal: rebuild its wall from the same seed so the referee can check it.
    const wallRng = handRng(match);
    const order = Array.from(shuffledWall(wallRng));
    start = { order, dice: [wallRng.nextInt(6) + 1, wallRng.nextInt(6) + 1], banker, baiban };
    first = () => dealHand(match, { baibanSubstitutesGold: baiban });
  } else {
    ({ start, leans } = rig(kind, rng, banker, baiban));
    first = () => dealFrom(start);
  }
  bots = bots.map((b, s) => leans[s]?.bot ?? b);
  const players: Bot[] = bots.map((b, s) => (leans[s] ? lean(BOTS[b], leans[s]!) : BOTS[b]));

  const moves: Action[] = [];
  const out: Played = { seed, rig: kind, bots, moves: 0, refused: 0, seen: [], print: 0, failure: null };
  try {
    const next = (st: GameState): Action => {
      const ph = st.phase;
      if (ph.kind === 'over') throw new Error('no one to act');
      // Players in a window answer in any order.
      const seat = ph.kind === 'turn' ? ph.seat : pickOne(rng, ph.waiting);
      return players[seat]!(viewFor(st, seat), rng);
    };
    const cheats = () => (bots.includes('cheater') ? 6 : 1);
    const done = run(start, first(), rng, match, moves, next, rng.nextInt(10) === 0, cheats);
    out.refused = done.refused;
    out.seen = [...done.ref.seen];
    out.print = fnv(done.print);
    playAgain(first, moves, match, done.print, 1 + rng.nextInt(3));
  } catch (e) {
    out.failure = { seed, ...asFailure(e), rig: kind, bots, start, match, moves };
  }
  out.moves = moves.length;
  return out;
};

/** Replays a saved failure move by move. Needs neither the bots nor the rig that made it. */
export const replay = (f: Failure, onMove: (st: GameState, a: Action) => void = () => {}) => {
  const moves: Action[] = [];
  const first = () => dealFrom(f.start);
  try {
    const next = (st: GameState, step: number): Action | null => {
      const a = f.moves[step];
      if (a) onMove(st, a);
      else if (f.illegal !== undefined && applyAction(st, f.illegal as Action).ok) {
        throw new Violation('R2', `accepted an illegal move: ${JSON.stringify(f.illegal)}`);
      }
      return a ?? null;
    };
    const done = run(f.start, first(), createRng(f.seed), f.match, moves, next, true, () => 0);
    if (done.ended) for (const lag of [1, 2, 3]) playAgain(first, moves, f.match, done.print, lag);
    return { moves: moves.length, failure: null };
  } catch (e) {
    return { moves: moves.length, failure: asFailure(e) };
  }
};
