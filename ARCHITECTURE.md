# Architecture: how one move travels

One Node process holds every live room in memory. Redis keeps a log of each live match for recovery. Postgres keeps finished matches. The browser only draws what the server sends.

```
click ─ Hand / ClaimBar ─ useGame.act ──ws──▶ server.ts ─ parseClientMsg ─ room.act
                                                                              │ room queue
                                                       step() (engine) ─ Redis log ─ broadcast
click's own screen + 3 others ◀─ Table ◀─ reduce() ◀──ws── viewFor(seat) ◀────┘
```

## The path, step by step

1. **Click.** `apps/web/src/table/Hand.tsx` (discard: select, then click again or Enter) or `ClaimBar.tsx` (胡/杠/碰/吃/pass) calls `act(action)`. The buttons come from `view.legal`, so the page has no rules of its own. Nothing is drawn early: the tile moves only when the server answers.
2. **Send.** `game/useGame.ts` sends `{type:'act', seq, action}` on its one WebSocket, where `seq` is from the last `state`. If the socket isn't open, the message is dropped silently.
3. **Socket.** `apps/server/src/server.ts` checks the token bucket (burst 20, 5 a second), then `parseClientMsg` (`protocol.ts`) rebuilds the message field by field. A `seat` sent by a client never survives. The socket's own `room` variable says where it goes.
4. **Room queue.** `Room.act` (`room.ts`) goes through `enqueue`, one promise chain per room. Messages, timer expiries, bot moves, joins and drops all use it, so only one job runs at a time, even across an `await`.
5. **Checks.** Inside the queue: the connection must hold a seat, and `seq` must equal the room's (else `stale`). The seat comes from the connection.
6. **Rules.** `step()` (`replay.ts`) calls the engine's `applyAction`, which accepts only what `legalActions` lists. `event` is null if the same claim or opening window is still open.
7. **Save.** The action goes into the Redis list `room:<code>:actions` at its own position (so sending it twice changes nothing), awaited **before** the in-memory state changes or anyone sees it. If that fails, a bot's move is tried again after 3 s.
8. **New decision point.** `seq` goes up, old timers are cleared, and each seat that can act gets a clock: 20 s for a turn, 8 s for a window, 0.7 s for a bot or a dropped seat (which keeps its own deadline in case the player returns).
9. **Broadcast.** Each seat gets its own `viewFor(state, seat)`: full view, last event, time left, match score. Others' 暗杠 tiles are blanked. An answer inside a window that stays open is sent only to the player who gave it.
10. **Draw.** `game/state.ts` `reduce` replaces the view, and `Table` redraws. `ClaimBar` remounts on `joins + seq`, `Hand` on `seq`.

If nobody acts, the seat's timer queues `botMove`, which takes the same path from step 6. It's dropped if the game has moved on (`seq`), or if the player came back first.

## End of a hand and of a match

- The hand's end opens a ready-up: the next hand deals when every connected human is ready, or after 20 s. A deal isn't logged: hand n's wall comes from `${seed}/${n}`.
- The match ends when someone hits 0. `store.finish` inserts one `matches` row (`ON CONFLICT DO NOTHING`), then deletes the Redis keys; it's tried again every 3 s if Postgres refuses. After that the ready-up is a rematch vote (each rematch has its own random seed), and the room closes 60 s after the end.
- `GET /games/:id` serves a finished match, **seed included**, so the replay page can rebuild it.

## Connections

| Event | What happens |
|---|---|
| Join | A random session token, kept in the tab's `sessionStorage` |
| Drop in the lobby | The seat is held 30 s; in a full room a newcomer can take it |
| Drop mid-match, others connected | The bot moves after 0.7 s. Back before that, you go on with the time you had left: a decision's deadline is set once, and dropping never moves it |
| Last human drops mid-match | The table freezes for 60 s, then the bots finish it at 0 ms |
| Resume | The newest connection wins; the old tab gets `replaced` and stops reconnecting |
| Dead connection | Pinged every 10 s, cut after one missed pong |
| Server restart | Live matches are rebuilt from Redis by replaying the log, frozen until a player returns or 60 s pass. Lobbies are lost |

## Who holds what

| Data | Memory (`Room`) | Redis | Postgres |
|---|---|---|---|
| Lobby | yes | no | no |
| Live match | state, seats, tokens, timers | id, seed, seats + tokens, action log | no |
| Finished match | until the room closes | deleted | `matches` row |
| Visitors | no | no | `visits` |

## Trust boundary

Everything from a socket or HTTP request is untrusted. Identity is the session token. Limits: 4 KB a message, 16 sockets and 4 open rooms per IP, 800 rooms in all, all by env var. Browsers from other origins are refused when `ALLOWED_ORIGINS` is set.
