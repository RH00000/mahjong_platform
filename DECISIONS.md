# Audit decisions

What was decided without asking, so it can be pushed back on.

**Server**
- **Rematch seeds are random**, not `${seed}#n` as `docs/decisions.md` (2026-12-18) and `docs/phase-10.md` say. Those two lines are now out of date.
- **A malformed HTTP target is a 404**, using a plain split instead of a URL parser.
- **A stored match that doesn't replay is skipped, logged and left in Redis**, not deleted.
- **Moves are saved by position** (trim to n, then push), so sending one twice changes nothing.
- **A failed save is tried again every 3 s:** a bot's move, and a finished match until its room closes.
- **No rematch until the finished match is in Postgres.** Otherwise the rematch overwrites its only copy. During a Postgres outage the page says it's saving, and the room still closes after 60 s, even if everyone voted. Keeping the room open longer is an option if Richard prefers it. The match is saved at the next server start.
- **A failed start goes back to the lobby**, or to the standings, with "couldn't start the match, try again".
- **Bad characters in a name are removed**, not refused.
- **A closed room answers** `unknown token` to a resume and `this room has closed` to anything else. During a shutdown it says nothing, because the match comes back.

**Page**
- **Enter goes to the focused button** if it's outside the hand. Otherwise it discards, as before.
- **The Kong and Chow choices follow DESIGN.md:** ← → pick, Enter confirms, Esc backs out. The numbers still work.
- **"Connection lost, reconnecting…" shows after 1 s**, in the places that already hold messages, so nothing new covers the table. A phone held upright doesn't show it.
- **Rematch ignores presses for its first half second.** It appears where See standings was.
- **Once a room has closed, its Rematch button goes away** and the standings say "This room has closed".
- **Refusals of a press that crossed a new state aren't shown.** The table already shows what happened.
- **With storage blocked, the visitor counter counts every page load**, since the browser can't remember being counted.

**Process**
- **Tests for unfixed bugs stay out of the repo**, so the suite is green on every commit.
- **The quick-reconnect fix waited for Richard**, who approved it on 2026-12-26: a player back before the bot has moved goes on with the time they had left.
- **Room clocks use `performance.now()`, not the date**, so setting the server's date during a turn can't give or take time.
- **Skipped as harmless:** the score panel after a restart right after a deal.

# Decisions made while building the rules simulator

Routine calls made without asking. Push back on any of them. The project's own design decisions are in `docs/decisions.md`.

- **A "game" is one hand,** dealt and played to its end, then scored and paid out through the match layer with random stacks and a random banker streak. A match is only a chain of those.
- **The checks are a second model of the game** (`packages/engine/sim/referee.ts`), written from `RULES.md` and importing only types from the engine. The real engine runs every game; the referee only predicts what the state should be. That is on purpose separate logic: a check that asked the engine what is right could never disagree with it.
- **The win checker was written by a separate agent** that read `RULES.md` and never the engine's win code.
- **About 60% of games are normal deals, 40% are rigged.** A rig picks which tile sits where in the wall and nudges some seats. The engine's own `setup` still deals it.
- **白-as-gold flag:** on in 10% of games. It's off at our table, but the engine supports it, so it gets checked too.
- **4 workers at below-normal priority by default,** so the machine stays usable (16 logical cores).
- **A failing game is saved as wall + dice + moves,** so it replays even after the bots or rigs change. The seed alone also replays it on the same code.
- **"Shortest failing case"** means the shortest failing game out of each group, then a hand-built position in `test/sim-regressions.test.ts` with only the moves that matter.
- **An empty wall during a replacement ends the hand as a draw game.** The rules don't cover it and the engine crashed there, so something had to happen (Q2 in `RULES.md`).
- **游金 ends when its shape breaks.** I took "you have 5 complete sets plus 1 gold left" as the definition. Richard confirmed it (Y5 in `RULES.md`).
- **`packages/engine/tsconfig.test.json` now covers `sim/`,** so `pnpm typecheck` checks the simulator.
