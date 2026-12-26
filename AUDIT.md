# Audit

**Status: unfinished.** Five hunters and four skeptics have reported. 2 confirmed bugs are fixed; the rest below are confirmed but **not fixed**. The fixes have had no fresh-agent review, and Playwright has not been run since they went in (baseline 56/56).

"Red" = the test fails on the unfixed code, at least 3/3 for the hunter and again for a skeptic. The tests for unfixed bugs are not in the repo, because the suite must stay green. They are in the sessions' shared notes folder, `audit/` ("notes" below). `lay.mjs` there writes them into `apps/server/test` by bug id, and `land.sh` runs everything and commits; both contain scratchpad paths to update first.

## Fixed

| Bug | Severity | Reproduce | Test (`apps/server/test/`) | Commit |
|---|---|---|---|---|
| One malformed HTTP request ends the server process, and every match stops until it restarts | Critical | `GET //` over raw TCP | audit-security: `gets an answer and the server stays up` (5 targets) | a0833b6 |
| A rematch could be computed in advance: its seed was the published one plus `#1` | High | Finish a match, read `GET /games/:id`, deal from `seed#1` | audit-security: `a rematch cannot be computed…` | 348b7d8 |

## Confirmed, not fixed: server

| id | Bug | Severity | Test (notes) | Planned fix |
|---|---|---|---|---|
| restore | One stored match that no longer replays (rules changed by a deploy, doubled log entry) stops the server from starting | High, rare | audit-connection: `one stored match whose log…` (2) | Replay before registering; per room, log and skip, keep the Redis key |
| append | A lost Redis reply makes ioredis resend the RPUSH: the move is logged twice, which then triggers `restore` | High, very rare | audit-data: `Redis takes a move but its reply is lost…` | Write by position in one Lua script (trim to n, then push). `LTRIM 0 -1` keeps everything, so n = 0 needs DEL |
| freeze | One rejected save of a bot or timeout move freezes the table; an abandoned room never closes. Needs about 73 s without Redis, or an error reply | High when it happens | audit-data: `on a move…` (2), `while the bots finish…` | Re-arm that seat's timer after a few seconds. Only after `append` |
| reconnect | Refresh on your own turn with friends connected, back within 0.7 s: the bot still plays your move. Repeated drops also restart the bot's clock (stalls the table, modified client) | Medium, probably the most common | audit-connection: `back 300 ms after a drop…`; audit-concurrency: `a refresh on my own turn…` | **Waiting for Richard:** give back the time that was left |
| names | A NUL or half an emoji in a name: Postgres refuses the whole table's match | Medium, modified client | audit-security: `does not stop the match from being saved` | Refuse them in `parseName` |
| finish | Postgres down as a match ends, then a rematch: the result is lost for good | Medium, rare | audit-data: `Postgres is down when a match ends…` | Retry the save; no rematch until it's saved |
| ghost | A second message before create/join/resume is answered orphans the socket; its room never closes and holds a slot | Medium, modified client | audit-security: `once it is gone, its rooms close…`; audit-concurrency: `two resumes on one socket…` | `err()` writes straight to the socket |
| closed | After the 60 s close, Rematch does nothing and says nothing; a resume queued behind the close is never answered | Medium, easy to hit | audit-concurrency: `players still on the standings…`, `a refresh while the finished…` | Answer on a closed room (`unknown token` for a resume, silent at shutdown), and show it in Standings |
| start | `store.start` fails: room never closes, 4th player told nothing, rematch shows a replay id never saved | Low | audit-data: `at the start…` (2), `at a rematch…` | Undo the start, tell the lobby, set the new id only after the save |
| stale | A save slower than 60 s: the old close timer kills the new rematch | Low, very rare | audit-concurrency: `a rematch everyone voted for at once…` | `if (this.overTimer) this.close()` |
| logs | Seat tokens and the seed reach the server log when Redis refuses a write (operator-only, not Sentry) | Low-medium | audit-security: `a Redis that refuses writes…` | Drop command args in the logger's error serializer |

## Confirmed, not fixed: web

All in `audit-client.e2e.ts` (notes; run with `playwright.audit.config.ts`).

| Bug | Severity |
|---|---|
| Enter discards a tile while Stay, the Rules ✕, Win or the Kong picker should get it | Medium |
| Being refused for "too many connections" during a resume wipes the seat token: the seat is lost | Medium, rare |
| Blocked browser storage gives a blank page | Medium |
| No sign of a lost connection on the table, end panel or lobby (DESIGN.md names the text) | Medium |
| Rematch is dead after the room closes (web half of `closed`) | Medium |
| After a rematch, the second match's last hand skips its score panel | Medium-low, every rematch |
| A slow double click or double tap on See standings also votes for a rematch | Low |
| Holding Enter on Next hand throws a tile from the new hand | Low |
| An unanswered resume leaves Home with dead buttons and no text | Low |
| Reconnect backoff never grows when the server accepts, then closes | Low |
| "stale: you acted on…" covers the next hint; a double click on Start shows "already started" | Low |
| The gold flips only for the first hand | Low |
| A replay link with a bad `hand` is a blank page; Home says "unknown token" when a room is gone | Low |

## Disproved or not a bug

- An error answer leaving the call buttons dead: the mechanism is real, but no player route to it was found.
- A restart right after a deal showing the last score panel: happens, but nothing is lost (same tiles, one more click).
- A slow `store.start` letting the 60 s close kill a rematch; `leave()` removing the wrong seat; a seat able to decide with no clock: all refuted.

## Unproven

- **The hard-kill test hung.** `at 12 points of one table` (audit-connection, notes) ran past its 180 s limit in one full run, and probably in an earlier one that took 198 s. It then passed 8 of 8 alone with extra logging. Test or server, not known. It's out of the suite until that's settled.
- Create room pressed right after Leave is lost: the gap is about one round trip, too short to matter.
- `POST /visits` has no rate limit: it can inflate the private counter. No failing test.
- Postgres hanging rather than refusing: no timeouts are set, so that room's queue waits.

## For sim (rules engine)

**The deal comes from a 32-bit hash of the seed.** A player's opening view identifies it by brute force (a skeptic measured about 12.5 minutes on one core), and FNV-1a runs backwards, so one cracked hand gives every later hand of the match. The random rematch seed does not fix this. Failing test: `one player's opening view does not give away the next hand` (audit-security, notes). Changing the hash changes every deal, so stored replays need a rules version.

## Not tested

Real phones, Safari and Firefox; the live site; Caddy with WebSockets; a real Redis disk-full; kills in an opening window or exactly at match end. No committed secrets were found in the repo or its history.
