/**
 * Does the simulator catch bugs? Plants them one at a time in throwaway copies of the engine and runs it on each.
 *   pnpm simulate:plant [games=2000] [--seed plant] [--only name,name]
 * Exits 1 if one is missed, or if the unpatched copy isn't clean. 2 copies at a time, 2 workers each.
 * A bug is [name, what a human got wrong, [file, search, replace]...]; each search string must be in the file exactly once.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ENGINE = fileURLToPath(new URL('..', import.meta.url));
const TSX = import.meta.resolve('tsx');
const { values, positionals } = parseArgs({ allowPositionals: true, options: { seed: { type: 'string', default: 'plant' }, only: { type: 'string' } } });
const GAMES = positionals[0] ?? '2000';

const G = 'game.ts', L = 'legal.ts', S = 'setup.ts', W = 'wall.ts', O = 'gold.ts', X = 'score.ts', M = 'match.ts', V = 'view.ts', T = 'tiles.ts';
const BUGS = [
  ['wall-tail-bottom-first', 'tail draw takes the bottom of the last stack first', [W, 'take(wall, wall.length - 1);', '{ const s = wall[wall.length - 1]!; const t = s.pop()!; if (!s.length) wall.pop(); return t; };']],
  ['flip-off-by-one', 'gold flipped from stack N+1', [W, 'take(wall, wall.length - n)', 'take(wall, wall.length - n - 1)']],
  ['deal-17-to-seat-0', '17 tiles go to seat 0, not the banker', [S, 's === banker ? 17 : 16', 's === 0 ? 17 : 16']],
  ['flowers-from-seat-0', 'flower replacement starts at seat 0', [S, 'for (const s of order) {', 'for (const s of [0, 1, 2, 3] as Seat[]) {']],
  ['flip-if-not-while', 'only one flower indicator is handled', [S, 'while (isFlower(goldIndicator))', 'if (isFlower(goldIndicator))']],
  ['flip-flower-replaced', 'a flower indicator goes to the seat after the banker', [S, 'flowers[banker]!.push(goldIndicator);', 'flowers[order[1]!]!.push(goldIndicator);']],
  ['draw-game-15', 'draw game at 15 left, not 16', [G, 'tilesLeft(st.wall) <= 16', 'tilesLeft(st.wall) < 16']],
  ['last-discard-dead', 'the last discard cannot be called', [G, 'if (!ph.waiting.length) resolve(st);', 'if (!robKong && tilesLeft(st.wall) <= 16) ph.waiting = [];\n  if (!ph.waiting.length) resolve(st);']],
  ['no-empty-wall-check', 'no check for an empty wall on a flower replacement', [G, '    if (tilesLeft(st.wall) === 0) return end(st, { winner: null }); // no replacement left\n', '']],
  ['chi-wrong-seat', '吃 offered to the seat before the discarder', [L, 's === nextSeat(ph.from)', 'ph.from === nextSeat(s)']],
  ['chi-across-suits', '8-9-1 of the next suit is a run', [L, 'lo + 2 > 8', 'lo + 2 > 9']],
  ['chi-with-gold', 'golds usable as their own type in a call', [L, '!isGold(st, id) && countsAsType(st, id) === t)', 'countsAsType(st, id) === t)']],
  ['peng-with-gold', '碰 offered with one tile plus a gold', [L, 'if (same.length >= 2) out', 'if (same.length >= 2 || (same.length === 1 && splitHand(st, p.hand).golds > 0)) out']],
  ['minggang-empty-wall', '明杠 offered with an empty wall', [L, 'same.length >= 3 && tilesLeft(st.wall) > 0', 'same.length >= 3']],
  ['jiagang-empty-wall', '加杠 offered with an empty wall (暗杠 still guarded)', [L, 'if (tilesLeft(st.wall) > 0) {', '{'], [L, 'if (counts[t] === 4) out.push', 'if (counts[t] === 4 && tilesLeft(st.wall) > 0) out.push']],
  ['jiagang-needs-draw', '加杠 not offered right after 吃/碰', [L, "if (m.kind !== 'peng') continue;", "if (m.kind !== 'peng' || !drew) continue;"]],
  ['jiehu-from-banker', '截胡 closeness counted from the banker', [L, '4 - dist(ph.from, a.seat)', '4 - dist(st.banker, a.seat)']],
  ['close-on-first-hu', 'window closes on any 胡, even if a closer seat can still 胡', [G, 'if (ph.waiting.every(', "if (a.type === 'hu' || ph.waiting.every("]],
  ['close-rank-only', '碰 closes the window although someone can still 胡', [G, 'if (ph.waiting.every(', "if (a.type === 'peng' || ph.waiting.every("]],
  ['opening-dist-seat0', 'two 抢金: closeness counted from seat 0', [L, '4 - dist(st.banker, a.seat)', '4 - dist(0, a.seat)']],
  ['rob-skip-forgotten', 'passing a 抢杠 is not a skipped win', [G, "ph.kind === 'claim' && a.type !== 'hu'", "ph.kind === 'claim' && !ph.robKong && a.type !== 'hu'"]],
  ['chi-clears-skip', '吃 of the tile you could win on clears the skip', [G, "beginTurn(st, a.seat, 'none', ph.skipped.includes(a.seat));", "beginTurn(st, a.seat, 'none');"]],
  ['peng-clears-skip', '碰/明杠 of the tile you could win on clears the skip', [G, "'none' : 'tail', ph.skipped.includes(a.seat));", "'none' : 'tail');"]],
  ['angang-clears-skip', 'the replacement after 暗杠 clears a kept skip', [G, "return beginTurn(st, s, 'tail', true);", "return beginTurn(st, s, 'tail');"]],
  ['jiagang-clears-skip', 'the replacement after 加杠 clears a kept skip', [G, "m.tiles.push(tile);\n  beginTurn(st, s, 'tail', true);", "m.tiles.push(tile);\n  beginTurn(st, s, 'tail');"]],
  ['gold-discard-free', 'gold discard does not restrict wins', [L, ' && !p.goldDiscarded', '']],
  ['gold-discard-rob', 'gold discard does not restrict 抢杠', [L, '!p.goldDiscarded', '(!p.goldDiscarded || ph.robKong)']],
  ['youjin-sticky', 'a discard never ends 游金', [G, 'p.discards.push(a.tile);\n      p.youJin = isYouJinShape(st, p);', 'p.discards.push(a.tile);\n      p.youJin ||= isYouJinShape(st, p);']],
  ['youjin-call-keeps', 'a call or gang never ends 游金', [G, 'if (p.youJin) p.youJin = isYouJinShape(st, p); // a call', '// a call']],
  ['youjin-without-discard', 'a gang can enter 游金', [G, 'if (p.youJin) p.youJin = isYouJinShape(st, p); // a call', 'p.youJin = isYouJinShape(st, p); // a call']],
  ['youjin-quad', 'holding 4 of a kind rules out 游金', [L, "if (counts[t] === 4) continue; // can't draw a 5th copy", 'if (counts[t] === 4) return false;']],
  ['youjin-can-rob', '游金 player may 抢杠', [L, '!p.youJin && ', '(!p.youJin || ph.robKong) && ']],
  ['zimo-after-peng', '自摸 offered on a turn without a draw', [L, 'if (drew && turnWinKind', 'if (turnWinKind']],
  ['rob-next-seat-only', 'only the next seat may 抢杠', [G, 's !== from && claimOptions', 's !== from && (!robKong || s === nextSeat(from)) && claimOptions']],
  ['robbed-set-becomes-gang', 'the robbed 碰 is marked 加杠', [G, "if (ph.robKong) remove(st.players[from]!.hand, tile);", "if (ph.robKong) {\n    remove(st.players[from]!.hand, tile);\n    st.players[from]!.melds.find((m) => m.kind === 'peng' && countsAsType(st, m.tiles[0]!) === countsAsType(st, tile))!.kind = 'jiaGang';\n  }"]],
  ['sanjin-18', 'last-turn 三金倒 from 18 left, not 19', [L, 'tilesLeft(st.wall) <= 19', 'tilesLeft(st.wall) < 19']],
  ['sanjin-without-draw', 'last-turn 三金倒 offered after 吃/碰', [L, 'if (drew && turnWinKind(st, p))', 'if (turnWinKind(st, p) && (drew || (!completes(st, p) && sanJinLastTurn(st, p))))']],
  ['sanjin-over-tianhu', '三金倒 ranks above 天胡', [L, '{ tianHu: 3, sanJinDao: 2, qiangJin: 1 }', '{ tianHu: 2, sanJinDao: 3, qiangJin: 1 }']],
  ['qiangjin-over-sanjin', '抢金 ranks above 三金倒', [L, '{ tianHu: 3, sanJinDao: 2, qiangJin: 1 }', '{ tianHu: 3, sanJinDao: 1, qiangJin: 2 }']],
  ['tianhu-needs-real', 'banker holding 3 golds is offered 三金倒 before 天胡', [L, "if (s === st.banker && completes(st, p)) return 'tianHu';", "if (s === st.banker && splitHand(st, p.hand).golds < 3 && completes(st, p)) return 'tianHu';"]],
  ['banker-qiangjin-lost', 'banker 抢金 lost once the opening window was passed', [G, 'seat: st.banker, drew: false, qiangJin: true };\n      return;', 'seat: st.banker, drew: false, qiangJin: false };\n      return;']],
  ['banker-qiangjin-after-gang', 'banker 抢金 survives a gang', [G, 'qiangJin: false };', "qiangJin: draw === 'tail' && st.phase.kind === 'turn' && st.phase.qiangJin };"]],
  ['win-no-789', 'runs stop at 6-7-8', [O, 'Math.min(i, 6)', 'Math.min(i, 5)']],
  ['win-pair-one-gold', 'a gold cannot finish a pair', [O, 'for (let u = 1; u <= Math.min(c, 2); u++)', 'for (let u = 2; u <= Math.min(c, 2); u++)']],
  ['win-shared-memo', 'honors and suits share one memo (module state: answers depend on call order)', [O, 'const memo = runs ? suitMemo : honorMemo;', 'const memo = suitMemo;']],
  ['score-no-flower-set', 'a full flower set scores 4', [X, 'if (n === 4)', 'if (n > 4)']],
  ['score-theirs-always-peng', 'a won tile makes its triplet a 碰 even with 3 already in hand', [X, 't === theirs && counts[t]! - 1 < 3', 't === theirs']],
  ['score-first-split', 'takes the first split, not the best', [X, 'if (total > bestShui)', 'if (bestShui < 0)']],
  ['score-sanjin-x4', 'last-turn 三金倒 pays x4', [X, "r.kind === 'sanJinDao' && !r.opening ? 3 : MULTIPLIER[r.kind]", 'MULTIPLIER[r.kind]']],
  ['score-qiangjin-gold', 'the indicator is not counted as a gold in 抢金', [X, 'count: golds, shui: golds', 'count: held, shui: held']],
  ['score-bai-honor', '白 碰/杠 under the flag scored as an honor', [X, 'const t = countsAsType(st, m.tiles[0]!);', 'const t = m.tiles[0]! >> 2;']],
  ['score-streak-base', 'banker base doubles from the first hand', [X, '2 ** (streak - 1)', '2 ** streak']],
  ['score-streak-cap', 'banker base stops doubling after 6 hands', [X, '2 ** (streak - 1)', '2 ** Math.min(streak - 1, 5)']],
  ['score-label', '碰 by the winning tile is labelled 暗刻 in the reasons (same 水)', [X, 'picked.push({ what, tile: t,', "picked.push({ what: 'anKe', tile: t,"]],
  ['match-no-cap', 'loser pays more than they have', [M, 'Math.min(score.pay, m.stacks[s]!)', 'score.pay']],
  ['match-winner-banks', 'the winner becomes banker', [M, 'nextSeat(m.banker)', 'score!.winner']],
  ['match-draw-streak', 'a draw game does not grow the streak', [M, 'stays ? m.bankerStreak + 1 : 1', 'stays ? m.bankerStreak + (score ? 1 : 0) : 1']],
  ['match-same-wall', 'every hand of a match deals the same wall', [M, '`${m.seed}/${m.hands}`', '`${m.seed}/0`']],
  ['match-banker-seat0', 'first banker is always seat 0', [M, 'createRng(`banker-${seed}`).nextInt(4) as Seat', '0']],
  ['mutates-discards', 'clone shares the discard arrays', [G, 'discards: p.discards.slice(),\n  })),', 'discards: p.discards,\n  })),']],
  ['mutates-melds', 'clone shares the meld objects', [G, 'melds: p.melds.map((m) => ({ ...m, tiles: m.tiles.slice() })),', 'melds: p.melds.slice(),']],
  ['skipped-module-state', 'skipped seats kept in a module variable, not in the state', [G, 'const SEATS: Seat[]', 'const skippedSeats = new Set<Seat>();\nconst SEATS: Seat[]'], [G, '  st.phase = ph;\n', '  st.phase = ph;\n  skippedSeats.clear();\n'], [G, 'ph.skipped = [...ph.skipped, a.seat];', 'skippedSeats.add(a.seat);'], [G, "'none' : 'tail', ph.skipped.includes(a.seat));", "'none' : 'tail', skippedSeats.has(a.seat));"], [G, "beginTurn(st, a.seat, 'none', ph.skipped.includes(a.seat));", "beginTurn(st, a.seat, 'none', skippedSeats.has(a.seat));"]],
  ['view-angang', "others' 暗杠 tiles are sent", [V, 'meldView(m, s !== seat && !over)', 'meldView(m, false)']],
  ['view-waiting-leak', 'the claim phase tells everyone who can call', [V, 'robKong: ph.robKong };', 'robKong: ph.robKong, waiting: ph.waiting.slice() } as PhaseView;']],
  ['view-skip-leak', "others' skippedWin / 游金 are sent", [V, 'goldDiscarded: p.goldDiscarded,', 'goldDiscarded: p.goldDiscarded, skippedWin: p.skippedWin, youJin: p.youJin,']],
  ['view-wall-leak', 'the whole wall is sent', [V, 'wallCount: tilesLeft(st.wall),', 'wallCount: tilesLeft(st.wall), wall: st.wall,']],
  ['view-wallcount', 'wallCount is stacks, not tiles', [V, 'wallCount: tilesLeft(st.wall),', 'wallCount: st.wall.length,']],
  ['view-legal-all', "everyone's legal moves are sent", [V, 'legalActions(st).filter((a) => a.seat === seat)', 'legalActions(st)']],
  ['hand-sorted', 'hand sorted after a draw, so the last tile is not the drawn one', [G, "  st.phase = { kind: 'turn', seat: s, drew: draw !== 'none', qiangJin: false };", "  p.hand.sort((a, b) => a - b);\n  st.phase = { kind: 'turn', seat: s, drew: draw !== 'none', qiangJin: false };"]],
  ['bai-flag-ignored', 'the 白 flag is always on', [S, 'd.config.baibanSubstitutesGold && t === BAI', 't === BAI']],
  ['chi-order-by-id', '吃 tiles laid out by id (wrong only when 白 stands in)', [G, 'countsAsType(st, x) - countsAsType(st, y)', 'x - y']],
  ['action-key-no-seat', 'legality check ignores the seat', [G, '[a.seat, a.type,', '[a.type,']],
  ['shuffle-off-by-one', 'shuffle never leaves a tile in place (i, not i + 1)', [T, 'rng.nextInt(i + 1)', 'rng.nextInt(i)']],
  ['seed-16-bit', 'seed hash cut to 16 bits: only 65536 different deals', [T, 'return h >>> 0;', 'return h & 0xffff;']],
];
// Tried and dropped, because no hand can tell them from the real code: closing a window on `<=` (two seats never tie),
// resetting goldDiscarded only with the skip, no "holds a gold" check in the 游金 shape, base 5 instead of 9 in gold.ts,
// 抢杠 tiles not "theirs" when counting 暗刻 (the other 3 are in the robbed set), and no "gold is 白" check for the 白 flag.

const only = values.only?.split(',');
const list = BUGS.filter(([name]) => !only || only.includes(name));
const root = mkdtempSync(join(tmpdir(), 'mahjong-plant-'));

const plant = ([name, , ...edits]) => {
  const dir = join(root, name);
  for (const d of ['src', 'sim', 'test', 'package.json']) cpSync(join(ENGINE, d), join(dir, d), { recursive: true });
  for (const [file, search, replace] of edits) {
    const path = join(dir, 'src', file);
    const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    const n = text.split(search).length - 1;
    if (n !== 1) throw new Error(`${name}: found ${n} times in ${file}: ${search}`);
    writeFileSync(path, text.replace(search, () => replace));
  }
  return dir;
};

const run = (bug) => new Promise((done) => {
  const child = spawn(process.execPath, ['--import', TSX, 'sim/main.ts', GAMES, '--seed', values.seed, '--workers', '2'], { cwd: plant(bug) });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => {
    const clean = code === 0 && /^CLEAN$/m.test(out);
    const line = (re) => out.match(re)?.[1];
    const how = [
      line(/^(\d+) FAILED games/m) && `${line(/^(\d+) FAILED games/m)} games`,
      line(/, ([1-9]\d*) disagreements/) && `${line(/, ([1-9]\d*) disagreements/)} hands`,
      line(/^shuffle and first banker: (?!even)(.*)$/m),
    ].filter(Boolean).join(', ');
    const first = line(/^ +\d+ x  \S+, \d+ moves: (.{0,70})/m) ?? '';
    // A crash without a report is not a catch.
    done({ clean, caught: !clean && how !== '', text: `${bug[0].padEnd(28)} ${how.padEnd(24)} ${first || (clean || how ? '' : out.trim().slice(-300))}` });
  });
});

const base = await run(['unpatched', '']);
if (!base.clean) throw new Error(`the unpatched copy is not clean: ${base.text}`);
let caught = 0;
const queue = list.slice();
await Promise.all([0, 1].map(async () => {
  for (let bug; (bug = queue.shift()); ) {
    const r = await run(bug);
    if (r.caught) caught++;
    console.log(`${r.caught ? 'caught' : r.clean ? 'MISSED' : 'BROKE '}  ${r.text}`);
  }
}));
rmSync(root, { recursive: true, force: true });
console.log(`\n${caught} of ${list.length} planted bugs caught at ${GAMES} games (seed ${values.seed})`);
process.exitCode = caught === list.length ? 0 : 1;
