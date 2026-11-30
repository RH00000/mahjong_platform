# mahjong-platform

Real-time multiplayer Xiamen mahjong (厦门麻将), with the server deciding every move.

**Status:** work in progress. Only the game engine exists so far: tiles, shanten, and the deal/flower/gold setup.

## Tech stack

- TypeScript, pnpm workspaces (pnpm 9.15.0)
- Vitest + fast-check for tests
- Python with the `mahjong` library (2.0.0), only for the shanten parity oracle

## Getting started

Requires Node (TODO: minimum version) and pnpm 9.15.0. No env vars are needed yet.

```sh
pnpm install
pnpm test         # engine tests
pnpm typecheck
pnpm bench        # shanten benchmark
pnpm oracle       # needs Python 3; creates its own venv and checks shanten against the Python library
```

There's nothing to "run" yet: no server or client exists.

## Project structure

- `packages/engine/`: pure game logic (tiles, seeded RNG, shanten, wall, setup)
- `tools/oracle/`: Python scripts that generate hands and check our shanten against the `mahjong` library
- `docs/`: the Xiamen rules spec (`rules.md`) and phase write-ups

## Roadmap (planned)

- Planned: gold-aware win check and shanten
- Planned: game state machine (turns, calls, claim priority, gangs, 游金) and per-player views
- Planned: shanten-based bot
- Planned: WebSocket server with rooms, and a React web client
- Planned: Postgres for finished games and replays, Redis snapshots, k6 load test
