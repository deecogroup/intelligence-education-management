# syntax=docker/dockerfile:1
# Portable image: runs on any container host (see docs/decisions/0001-hosting.md).

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

# One-shot database tools image (local Docker Compose and CI only; never deployed).
# Applies migrations and loads the fake seed tenants as the migration owner role.
# Runs the TypeScript scripts with tsx directly, so no pnpm download is needed at runtime.
FROM base AS tools
ENV NODE_ENV=development \
    PATH=/app/node_modules/.bin:$PATH
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY scripts/db ./scripts/db
COPY drizzle ./drizzle
USER node
CMD ["sh", "-c", "tsx scripts/db/migrate.mts && tsx scripts/db/seed.mts"]

# Message queue worker (issue #80): `docker build --target worker`. Runs the TypeScript entry
# with tsx as the app role (DATABASE_URL); the migrate step must have installed the pg-boss
# schema first. Delivers through the fake channel until the Zalo and SMS stories (MESSAGE_CHANNEL).
FROM base AS worker
ENV NODE_ENV=production \
    PATH=/app/node_modules/.bin:$PATH
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY messages ./messages
COPY scripts/worker.mts ./scripts/worker.mts
USER node
CMD ["tsx", "scripts/worker.mts"]

# Default (last) stage: the small production image.
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S app && adduser -S app -G app \
  && mkdir -p /var/lib/iem/files && chown app:app /var/lib/iem/files && chmod 700 /var/lib/iem/files
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
