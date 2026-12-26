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
