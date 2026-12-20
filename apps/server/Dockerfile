# Phase 12: the game server's image. Build from the repo root: docker build -f apps/server/Dockerfile .
FROM node:24-slim
# Links the image on GHCR to this repo.
LABEL org.opencontainers.image.source=https://github.com/RH00000/mahjong_platform
WORKDIR /app
RUN corepack enable

# Every workspace package.json, so the lockfile matches; only the server and the engine get installed.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/engine/package.json packages/engine/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --prod --filter "@mahjong/server..."

COPY packages/engine/src packages/engine/src
COPY apps/server/src apps/server/src

WORKDIR /app/apps/server
ENV NODE_ENV=production
USER node
EXPOSE 3000
# Node itself is PID 1 (tsx loads as a hook, not a wrapper process), so the host's SIGTERM reaches shutdown().
CMD ["node", "--import", "tsx", "src/main.ts"]
