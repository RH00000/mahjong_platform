# Audit

**Status:** every confirmed bug outside the rules engine is fixed. A fresh agent reviewed every fix for new races: it proved one new problem and one incomplete fix, both fixed since (188f856, 04fd923). The refresh fix, approved later, got its own review: no race, and one new problem (setting the server's date mid-turn moved the clock), fixed before it was committed (58e72c6). The full suite (engine 120, server 173, web 23) and Playwright (92/92) pass on the final code.

Each fixed bug has a test that failed on the old code (at least 3 runs out of 3, checked again by a second agent) and passes now. Tests are in `apps/server/test/audit-*.test.ts` and `apps/web/e2e/audit.e2e.ts`.

## Fixed: server

| Bug | Severity | Reproduce | Test | Commit |
|---|---|---|---|---|
| One malformed HTTP request ends the server process and stops every match | Critical | `GET //` over raw TCP | security: `gets an answer and the server stays up` (5) | a0833b6 |
| A rematch could be computed in advance from the finished match | High | Read the seed at `GET /games/:id`, deal from `seed#1` | security: `a rematch cannot be computed…` | 348b7d8 |
| One stored match that doesn't replay stops the server from starting | High, rare | Put a damaged action log in Redis, start | connection: `one stored match whose log…` (2) | f2f98d4 |
| A lost Redis reply logs a move twice, which then breaks the replay | High, very rare | Cut the link after the write, before its reply | data: `Redis takes a move but its reply is lost…` | 2125df0 |
| One failed save of a bot's or timed-out move freezes the table for good | High when it happens | Reject one `append` | data: `on a move…` (2), `while the bots finish…` | 4908b2c |
| After the room closes, Rematch does nothing and a queued resume is never answered | Medium, easy to hit | Stay on the standings for 60 s, press Rematch | concurrency: `players still on the standings…`, `a refresh while the finished…`; connection: `a resume that arrives while a restarted…`; e2e: `Rematch after the room has closed…` | f3fd959, 43927df |
| Postgres down as a match ends, then a rematch: the result is lost for good | Medium, rare | Cut Postgres at the last move, press Rematch | data: `Postgres is down when a match ends…`, `at the end of the match, for a minute…` | f0573a0, 188f856 |
| A NUL or half an emoji in a name keeps the whole table's match from being saved | Medium, modified client | Join as `A\0`, finish | security: `does not stop the match from being saved` (2) | a941dc7 |
| A message sent before a join is answered leaves a seat nobody can free | Medium, modified client | `create` + junk in one packet, then close | security: `once it is gone, its rooms close…` (2); concurrency: `two resumes on one socket…` | bf0e1e4 |
| A match whose start can't be saved: the room never closes and players are told nothing | Low | Reject one `store.start` | data: `at the start…` (2), `at a rematch…` | 0d2dfd6 |
| Seat tokens and the seed reach the server log when Redis refuses a write | Low-medium, operator only | Redis answers OOM | security: `a Redis that refuses writes…` | 6f0e0a0 |
| A save slower than 60 s: the old close timer kills the new rematch | Low, very rare | Hold `finish` for 60 s with all votes in | concurrency: `a rematch everyone voted for at once…` | fa3d649 |
| Back within 0.7 s of dropping on your own decision, with friends connected: the bot plays it anyway. Repeated drops restart the bot's delay, so a modified client can stall the table | Medium, probably the one players meet most | Refresh on your turn at a table with a friend | concurrency: `back before the bot has moved` (19); connection: `back 300 ms after a drop…`; e2e: `a refresh on my turn, with a friend connected…` | 58e72c6 |

**Where the refresh fix stops.** A drop with someone else still connected keeps the time that was left. When the last person drops, the table freezes for up to 60 s and the first one back gets a fresh clock (Richard's decision of 2026-12-24, unchanged). That also holds when you drop on your decision and your friends drop too before the bot has moved, whoever comes back first (6 of the tests above).

## Fixed: web

| Bug | Severity | Test (`audit.e2e.ts`) | Commit |
|---|---|---|---|
| Enter throws a tile while Stay, the Rules ✕, Win or the Kong choices has the focus; so does Enter still held from Next hand | Medium | `on my turn, Enter on…` (3), `while I pick between two Kongs…`, `holding Enter on Next hand…` | 7f1e2e8 |
| Refused for "too many connections" on a resume: the seat is thrown away. A room that's gone said "unknown token" | Medium, rare | `a resume refused for now…`, `coming back to a room that is gone…` | 4f39e03 |
| Blocked, full or damaged browser storage: blank page | Medium | `Home still shows when…` (4), `Create room works when…`, `the end of a match shows when…` | eca7838, 04fd923 |
| Nothing says the connection is lost | Medium | `the server is gone…` (3) | ebe6518 |
| After a rematch, the last hand skips its score | Medium-low | `after a rematch, the last hand…` | b452b91 |
| A double click, or Enter still held, on See standings votes for a rematch | Low | `a double click on "See standings"…` (2), `holding Enter on "See standings"…` | a395ff8, 7407980 |
| A press that arrives just too late puts "stale…" or "already started" on the table | Low | `a late answer refused as stale…`, `Next hand pressed just as…`, `a double click on "Start"…` | 16e2bb7 |
| An old socket that closes late counts as the new one closing: a second connection, and a false "Connection lost" | Low | `Play here pressed while the old socket…` | e20a9d6 |
| A server that accepts and closes at once is retried without a growing wait | Low | `a server that accepts and closes at once…` | 32f97d0 |
| Home's buttons are off with no reason while a resume isn't answered | Low | `a resume that is never answered…` | 5372e77 |
| A replay link with a damaged `hand` is a blank page | Low | `a replay link with &hand=…` (2) | b2fcac8 |
| The gold flips only for the first hand | Low | `the gold flips at the start of every hand…` | 39691c9 |

## Disproved or not a bug

- An error answer leaving the call buttons dead: the mechanism is real, but no player route to it was found.
- A restart right after a deal showing the last score panel: it happens, but nothing is lost (same tiles, one more click).
- A slow `store.start` letting the 60 s close kill a rematch voted before it; `leave()` removing the wrong seat; a seat able to decide with no clock: all refuted.

## Settled: the hard-kill test that hung

It hung when a kill landed between the end of a match and its save. The restarted server saved the match, closed the room, and never answered the resume queued behind that. This is the `closed` bug. Forced on the real server process with Postgres held for a moment, the old code never answers (3/3) and the fixed code does (3/3). The original hung run wasn't captured, so that it was this exact case is an inference. The test then passed 9 of 9 under load and is back in the suite.

## Review of the fixes

- **New problem, fixed in 188f856:** the `finish` fix holds a rematch until the last match is saved. With Postgres down for a minute, everyone could vote, nothing said why nothing happened, and the room closed. Now the page gives the reason.
- **Incomplete fix, 04fd923:** recent games that were a list with damaged entries still blanked Home.
- **Random orders:** the reviewer's test plays random rooms with failed, lost and slow saves, drops, resumes, votes and restarts. 850 rooms passed on the reviewed code, and 150 on the final code. The databases in it are in-memory stand-ins. It isn't in the repo.
- **Checked by reading only:** most client fixes, and the Sentry side of the log fix.

## Unproven

- Create room pressed right after Leave is lost: the gap is about one round trip, too short to matter.
- `POST /visits` has no rate limit, so it can inflate the private counter. No failing test.
- A match already in Redis with a NUL or half an emoji in a name when the name fix is deployed: its save would keep failing, which also blocks that room's rematch. Not tried.
- Postgres hanging rather than refusing: no timeouts are set, so that room's queue waits.

## For sim (rules engine)

**Fixed after the merge (2026-12-26): the deal came from a 32-bit hash of the seed.** New matches have an `s2:` seed and deal with SHA-256; older seeds keep the old generator so their replays work (`packages/engine/test/seeds.test.ts`). What was found: a player's opening view identifies it by brute force (a skeptic measured about 12.5 minutes on one core), and FNV-1a runs backwards, so one cracked hand gives every later hand of the match. The random rematch seed doesn't fix this. Failing test: security `one player's opening view does not give away the next hand` (shared notes folder). Changing the hash changes every deal, so stored replays need a rules version. Richard's decision.

## Not tested

Real phones, Safari and Firefox; the live site; Caddy with WebSockets; a real Redis disk-full; kills in an opening window. No committed secrets were found in the repo or its history.
