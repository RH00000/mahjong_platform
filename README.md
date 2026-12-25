# Xiamen Mahjong (厦门麻将)

A real-time, 4-player Xiamen mahjong table in the browser. The server runs the rules and decides every move; the browser only draws what the server sends. Play with friends using a room code, or fill the empty seats with bots.

**[Play it here](https://rh00000.github.io/mahjong_platform/)**, on a computer or a phone. It's free and there's no account to make. Playing alone? Create a room and fill the seats with bots.

![A hand in progress: the Gold indicator in the middle, the claim bar offering a Pong with an 8-second countdown](docs/screenshots/table-claim.png)

## Why Xiamen rules

Most mahjong apps play Riichi, Hong Kong or Chinese Official rules. Xiamen mahjong is what my family plays, and it has things those don't:

- **Gold (金).** After the deal one tile is flipped face up, and the other 3 copies of it become wild.
- **游金 (Youjin).** With a gold waiting as half of your pair, any draw wins, but you can only win on your own draw.
- **抢金, 三金倒, 天胡.** Special wins right at the start of a hand: taking the face-up gold, holding all 3 golds, or a banker's opening hand that's already complete.
- **17-tile hands** (5 sets + a pair) and 8 flowers.

New to it? Start with the [player guide](docs/how-to-play.md). The exact rules the engine follows are in [docs/rules.md](docs/rules.md).

## Screenshots

| Home | End of a hand | Replay |
|---|---|---|
| <img src="docs/screenshots/home.png" alt="Home: name, create a room, join by code, recent games" width="300"> | <img src="docs/screenshots/end-of-hand.png" alt="End of hand: the winner, how they won, every hand face up" width="300"> | <img src="docs/screenshots/replay.png" alt="Replay of a finished game at move 41 of 66, watched from any seat" width="300"> |

## What's in it

- Create a room, send the invite link or the 5-letter code, and play. Empty seats can be filled with bots.
- Turn and claim timers with a countdown. Win, Kong, Pong and Chow buttons appear only when the server says the move is legal.
- Drop your connection and a bot plays your seat until you come back. Your session token gets the seat back.
- Restart the server mid-game and the game resumes where it was.
- Every finished game is saved and can be replayed move by move, from any seat.

## How it's built

**The server is the only source of truth.** The engine runs on the server. Each player gets a view built for their seat: their own hand, everyone's discards and melds, hand sizes, and the moves they're allowed to make. Other hands, the wall order and concealed Kongs never leave the server. A property test checks this by scrambling everything a seat isn't allowed to know over 200 seeded games and confirming that seat's view doesn't change.

**The engine is pure and seeded.** `packages/engine` has no I/O, no clock and no `Math.random`; all randomness comes from a seeded RNG. The same seed and the same list of moves always give the same game, so a game is stored as just its seed and its moves. The replay page rebuilds it in the browser by running the engine again.

**Gold makes hand checking harder.** A gold can be any tile, so a hand with 4 golds has tens of thousands of possible readings. The win check and shanten (how many tiles from winning) handle golds directly instead of trying each combination. They're checked against a brute-force version on 102,000 seeded hands (`pnpm test:gold`), and the no-gold shanten is checked against the Python [`mahjong`](https://github.com/MahjongRepository/mahjong) library (`pnpm oracle`). `pnpm bench` compares the fast and brute-force versions.

**The bot plays from its own view.** It discards to stay as close to winning as possible and breaks ties by how many tiles would improve the hand. It sees exactly what a player in that seat would see, so it can't cheat.

**Moves are saved before anyone sees them.** Each room handles one message at a time through a promise queue. An accepted move is appended to that game's log in Redis before the new state is sent out, so a restart can never forget a move a player saw. On startup, the server rebuilds every live game by replaying its log. Finished games go to Postgres, one row each.

**Load test.** A [k6](https://k6.io) script plays real games over WebSockets: one virtual user runs a table of 4 sockets, and each player makes a random legal move after 0.5–1.5 s. Move latency is measured inside the server, from the moment a move is queued until all 4 views are sent. In the [saved run](loadtest/results/2026-12-18T07-20-0a4b523-dirty/summary.md), 800 tables (3,200 players, 788.8 moves/s) held a server p99 of 7.4 ms with 0 errors, on one laptop running both the server and k6. No breaking point was reached. The first run failed at 200 tables: the server refused connections when 600 players tried to join at once ([before](loadtest/results/2026-12-18T07-04-0a4b523-dirty/summary.md)). Reconnects now back off with random jitter, in the web client and the load test. On the live server, a free cloud VM with 1 GB of memory, [the same test](loadtest/results/2026-12-24T21-09-cd020db-remote/summary.md) held 400 players at a server p99 of 10.0 ms with 0 errors. At 800 players p99 was 106.5 ms, just past the 100 ms bar, still with 0 errors.

```
 Browser (React)                    Node server                          Storage
┌──────────────┐   WebSocket   ┌──────────────────────────────┐
│ draws the    │ ◄───────────► │ RoomManager                  │ ──► Redis: each live game's
│ table, sends │   JSON msgs   │   └─ Room (one per game)     │      seed + move log
│ "discard X"  │               │        ├─ engine state       │
└──────────────┘               │        ├─ bots + timers      │ ──► Postgres: finished games
   x4 players                  │        └─ message queue      │      (seed + moves + result)
                               └──────────────────────────────┘
```

One move, start to finish:
1. You click a tile. The browser sends `{ type: "act", seq, action: { type: "discard", tile } }`.
2. The room puts it in its queue.
3. The engine checks it: is it your turn, do you hold that tile, is `seq` current? If not, only you get an error.
4. The move is appended to the game's log in Redis.
5. The server builds 4 views, one per seat, and sends each player theirs.
6. Players who can claim the tile get buttons and a countdown. The highest-priority answer wins (Win > Pong/Kong > Chow), or the timer runs out and play moves on.

## Running it locally

You need Node (tested on 24), pnpm 9.15 and Docker.

```sh
pnpm install
docker compose up -d                 # Postgres + Redis
cd apps/server && pnpm start         # game server on ws://localhost:3000
cd apps/web && pnpm dev              # in another terminal; open the URL it prints
```

There's also a terminal client: `cd apps/server && pnpm client new <name>`.

## Tests and tools

| Command (from the root) | What it does |
|---|---|
| `pnpm test` | Engine, server and web unit tests. Server tests use the Docker databases |
| `pnpm typecheck` | TypeScript across all packages |
| `pnpm test:e2e` | Playwright: full games in a real browser, 4 friends joining one room, replays |
| `pnpm loadtest` | The k6 load test, in steps up to 800 tables (needs k6) |
| `pnpm bench` | Shanten and gold benchmarks |
| `pnpm oracle` | Shanten against the Python `mahjong` library (needs Python 3) |

In `packages/engine`, `pnpm test:gold` runs the gold oracle and `pnpm sim` plays 10,000 bot games. Both are slow, so they're kept out of `pnpm test`.

## Project structure

```
packages/engine/   rules, wall and deal, gold-aware win check and shanten, per-seat views, bot
apps/server/       WebSocket server, rooms, timers, Redis + Postgres storage, HTTP for finished games
apps/web/          React client: lobby, table, claim bar, end panel, replay page
loadtest/          k6 script, profile summary, saved results
tools/oracle/      Python scripts for the shanten parity check
docs/              rules spec, player guide, screenshots
```

## Credits

- Tile art: [FluffyStuff's riichi mahjong tiles](https://github.com/FluffyStuff/riichi-mahjong-tiles), public domain (CC0).
- Flower tile lettering: [LXGW WenKai](https://github.com/lxgw/LxgwWenKai), SIL Open Font License.
- UI fonts: Alfa Slab One, Rubik and ZCOOL QingKe HuangYou, via [Fontsource](https://fontsource.org).
- Rules: my family's table, with gaps filled from the Xiamen and Minnan sources listed at the end of [docs/rules.md](docs/rules.md).

## License

The code is under the [MIT License](LICENSE). The tile art and fonts keep their own licenses, listed above.
