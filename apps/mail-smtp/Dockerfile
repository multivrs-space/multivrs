# syntax=docker/dockerfile:1.7-labs
# Built from the repo root so the workspace packages resolve:
#   docker build -f apps/mail-smtp/Dockerfile .
# The bundle is the same for every kind of processor.
FROM --platform=$BUILDPLATFORM oven/bun:1.3.5-slim AS build

WORKDIR /app

# Every workspace manifest so Bun can read the lockfile; only this app's
# dependencies are installed.
COPY package.json bun.lock ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN bun install --filter mail-smtp --production

COPY apps/mail-smtp/src apps/mail-smtp/src
RUN cd apps/mail-smtp && bun build src/index.ts --target=node --outfile=/out/smtp.mjs

# Runs on Node: this Bun can't take over a connection for STARTTLS.
FROM node:24-slim

COPY --from=build /out/smtp.mjs /app/smtp.mjs

ENV NODE_ENV=production
CMD ["node", "--max-old-space-size=320", "/app/smtp.mjs"]
