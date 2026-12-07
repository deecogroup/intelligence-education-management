# Intelligence Education Management

Multi-tenant web app for running language centers: students and families, leads, courses and tuition, classes and schedules, teachers, student care with Zalo messaging, a parent and student portal, sales and an owner dashboard.

Status: week 1 – foundations. See `CLAUDE.md` for project rules and the agent team, and `docs/` for specs and decisions.

## Run it locally

Requires Node.js 22+ and pnpm (`corepack enable`).

```bash
pnpm install
cp .env.example .env.local
pnpm dev                # http://localhost:3000
```

With Docker (app + Postgres):

```bash
docker compose up --build
```

## Checks

```bash
pnpm lint
pnpm typecheck
pnpm test               # Vitest unit tests
pnpm build
pnpm test:e2e           # Playwright at 375 px and 1280 px (needs a build first)
```

The same checks run in GitHub Actions on every pull request (`.github/workflows/ci.yml`).

## Layout

- `src/app/` – Next.js App Router pages and route handlers
- `src/i18n/`, `messages/vi.json` – Vietnamese UI text (next-intl); no hard-coded strings in components
- `src/lib/` – shared server code (`env.ts` reads all configuration from environment variables)
- `tests/e2e/` – Playwright tests
- `docs/` – specs, decisions, content, runbooks
