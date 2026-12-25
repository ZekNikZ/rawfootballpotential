# syntax=docker/dockerfile:1
# One multi-target Dockerfile for the whole monorepo. Targets: migrate, api, ingest, backup, web.
# (The ESPN scraper is not containerized; it runs headed on a desktop. See docs §5.)
# Build context = repo root.
#
# Each deployable image is its production node_modules (stage deps) plus its built files (stage build).

ARG NODE_VERSION=24

# ---------- build ----------
FROM node:${NODE_VERSION}-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

# Production dependencies of each deployable, from the lockfile and manifests only. They get their own image layer, so a
# deploy that changes no dependency downloads just the new dist/ (the server's pull is the slowest part of a deploy).
# The layer must come out byte-identical when the build cache is cold: drop pnpm's timestamped state files, fix mtimes.
# A new workspace package needs its package.json added here.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch --prod
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/ingest/package.json apps/ingest/
COPY apps/scraper/package.json apps/scraper/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm deploy --legacy --filter=@rfp/db     --prod /out/db \
 && pnpm deploy --legacy --filter=@rfp/api    --prod /out/api \
 && pnpm deploy --legacy --filter=@rfp/ingest --prod /out/ingest \
 && find /out \( -name .modules.yaml -o -name '.pnpm-workspace-state*.json' \) -delete \
 && find /out -exec touch -h -d '2000-01-01 00:00:00' {} +

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --offline
RUN pnpm turbo run build

# ---------- node runtime ----------
FROM node:${NODE_VERSION}-alpine AS runtime
RUN apk add --no-cache tini
ENV NODE_ENV=production
WORKDIR /app
USER node
ENTRYPOINT ["/sbin/tini", "--"]

FROM runtime AS migrate
COPY --from=deps --chown=node:node /out/db .
COPY --from=build --chown=node:node /repo/packages/db/dist ./dist
COPY --from=build --chown=node:node /repo/packages/db/migrations ./migrations
# Applies committed SQL migrations via drizzle-orm's migrator (no drizzle-kit at runtime).
CMD ["node", "dist/migrate.js"]

FROM runtime AS api
COPY --from=deps --chown=node:node /out/api .
COPY --from=build --chown=node:node /repo/apps/api/dist ./dist
EXPOSE 8000
CMD ["node", "dist/server.js"]

FROM runtime AS ingest
COPY --from=deps --chown=node:node /out/ingest .
COPY --from=build --chown=node:node /repo/apps/ingest/dist ./dist
CMD ["node", "dist/worker.js"]

# ---------- backup (pg_dump + optional S3 upload) ----------
FROM postgres:18-alpine AS backup
RUN apk add --no-cache aws-cli
COPY infra/backup.sh /usr/local/bin/backup.sh
RUN chmod +x /usr/local/bin/backup.sh
ENTRYPOINT ["/usr/local/bin/backup.sh"]

# ---------- web (static SPA + reverse proxy) ----------
FROM caddy:2-alpine AS web
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
