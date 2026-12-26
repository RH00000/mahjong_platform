# Rules simulator report

**Result:** the simulator found 3 bugs in the rules engine, all fixed. The final run, 20,000 new games on the final code (commit `711906f`), is clean.

One game is one hand, dealt, played out, scored and paid. Rule numbers (S3, Y5, ...) are in `RULES.md`.

```
pnpm simulate 10000 --seed myrun      # run games (seeds myrun-0, myrun-1, ...)
pnpm simulate --replay myrun-17       # replay one seed, or a file from packages/engine/sim/failures/
pnpm --filter @mahjong/engine simulate:plant   # plant 74 bugs one by one, check each is caught (about 8 min)
```

## Final run (`pnpm simulate 20000 --seed final-b`)

| | |
|---|---|
| Games | 20,000 (10,070 normal deals, 9,930 rigged) |
| Moves checked | 1,137,693 |
| Illegal moves sent, all refused | 2,973,000 |
| Random hands, engine vs brute-force win checker | 400,000, no disagreement |
| Failures | 0 |

A run on other seeds just before it (`final-a`, 20,000 games) was clean too. After every move a second model of the game, written from `RULES.md`, says what the hands, wall, flags, legal moves and result must be.

Tests: 186 engine, 108 server, 23 web, all pass, and typecheck is clean. They ran one commit earlier; after that only a rigged deal in `sim/rigs.ts` changed, and typecheck was rerun. The Playwright, `test:oracle` and `test:gold` suites were not run (the shanten and gold code didn't change).

**Bots, by seats played:** never claims 19,100 · hoards gangs for the end 17,364 · the product's shanten bot 10,727 · chases 游金 and turns down wins 8,826 · cheater 8,024 · claims everything 8,008 · random 7,951. The first two are high because rigged deals use them to stay out of the way.

**Rare cases, in games:**

| Case | Games | Case | Games |
|---|---|---|---|
| 3 players can call one tile | 861 | wall completely empty | 1,131 |
| 2+ can win on one tile | 834 | wall ran out on a replacement | 542 |
| 截胡 | 208 | last discard can be called | 3,552 |
| 抢杠 offered / won / passed | 499 / 394 / 105 | 5+ flowers for one player | 1,595 |
| 2+ can rob one gang | 166 | indicator was a flower | 1,119 |
| 2 / 3 golds in one hand | 5,524 / 2,037 | 天胡 | 299 |
| gold discarded | 11,042 | 抢金, banker / others | 142 / 318 |
| entered / won by 游金 | 1,276 / 220 | 三金倒, opening / last turn | 297 / 257 |
| gang in a turn that keeps its skip | 1,125 | draw games | 9,512 |

A run of 5,000+ games fails if any rare case on its list never happens.

## Bugs fixed

Each one has a test in `packages/engine/test/sim-regressions.test.ts` that failed before the fix. A separate agent reviewed all three. The seeds replay on commit `615ac52`, before the fixes.

| Bug | Rule | Seeds (moves) |
|---|---|---|
| Call a tile you could have won on, then gang in the same turn: the skipped win was forgotten, so you could win on a discard too early | S3 | `base-503`, `smoke-52` (4) |
| 游金 stayed on after a call or gang broke its shape, so a normal 自摸 was paid ×4 instead of ×2 | Y5 | `base-63`, `smoke-22` (8) |
| The engine crashed if the last tile of the wall was a flower drawn as a replacement. Now a draw game | P5 | `base-511` (76), `smoke-35` (80) |

## Planted bugs: 74 of 74 caught

- **First try:** 50 of 80 caught at 1,000 games. The misses were real blind spots, so I added rigged deals and checks for them. 6 of the 80 turned out to change nothing a game can show and were dropped.
- **After that:** 73 of 74 at 2,000 games. The last one (a 游金 player robbing a gang) needed one more rigged deal, and is caught now. That rerun covered it and the two bugs that share its deal, not all 74.

## Before deploying

- **Old games replay on the new rules.** A stored match that hit one of the first two bugs can show an error or a different score. The reviewer replayed 50,840 old-engine hands and found no difference; it takes a player who declines a win and then gangs.
- **A live match with such a move could stop the server from starting,** because recovery doesn't catch a move the engine refuses. Read in the code, not tried. The audit session has a note. Safest: deploy when no match is live.

## Also found, not changed

**A cheater could work out the wall (fixed 2026-12-26: new matches have an `s2:` seed and deal with SHA-256).** At the time of this report, every hand was dealt from only 32 bits of seed, so a player could try all 4 billion walls against their own hand and learn everyone's tiles. Because of how the seed is hashed, one cracked hand gives away the rest of the match. Nobody has built this attack. Fixing it changes how seeds deal, so old games would need the old path kept.

## Limits

- I had read the engine before writing the referee, so a shared misreading of the rules is possible. The win checker was written without seeing the engine.
- 白-as-gold (off at your table) was on in about 10% of games.

## Open questions

Nine, in `RULES.md`. (Q8 is settled: 游金 ends when its shape breaks, as the second fix does.) The ones that change what a hand pays or who can win:
- **Q6:** 3 golds and a complete hand on a last turn counts as 自摸 ×2, not 三金倒 ×3.
- **Q4:** a player with both 三金倒 and 抢金 is only offered 三金倒, which pays less.
- **Q5:** the banker loses 抢金 by declaring a gang first.
- **Q2:** an empty wall is a draw game. The third fix assumes yes.
