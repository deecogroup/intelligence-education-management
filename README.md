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

### Database (PostgreSQL 16)

The app connects as `iem_app` (row-level security always applies); migrations and the seed run
as `iem_owner`. Create both roles and the `iem` database once, as a Postgres superuser:

```bash
sudo -u postgres psql -v owner_password=dev_owner_pw -v app_password=dev_app_pw \
  -v db_name=iem -f scripts/db/bootstrap.sql
pnpm db:migrate         # apply migrations (DATABASE_OWNER_URL)
pnpm seed               # two fake centers (mau-a, mau-b), 2 branches each, one user per role
                        # (same as db:seed; --seed=<value> or IEM_SEED=<value> picks other fake names)
pnpm db:rollback        # undo the last migration (--all to undo everything)
pnpm db:generate --name <change>   # architect only: generate SQL from src/db/schema.ts
```

### Fake data

All sample data is generated and obviously fake (public repository): centers and branches are
named "Mẫu", people get random Vietnamese-style names marked "(Mẫu)", emails end in `.example`,
and phone numbers are in the fake range `0100 xxx xxx`, which no Vietnamese number uses today
(mobiles start 03/05/07/08/09, landlines 02). Vietnam has no official fiction range, so code
that sends SMS or Zalo messages must send only to `isVnMobile()` numbers and refuse
`isFakePhone()` ones (`src/lib/phone.ts`). Same seed value, same data.

`pnpm seed:fixtures` regenerates the messy import spreadsheets in `tests/fixtures/import/`
(see the README there). A unit test fails if the committed files are out of date.

The passwords above are local-only and match `.env.example`. See `docs/specs/architecture.md`
for the tenancy model and `withTenant()`.

With Docker (app + Postgres):

```bash
docker compose up --build
```

The compose database creates the same roles on first start. If you have a volume from before
the roles existed, reset it with `docker compose down -v`.

## Checks

```bash
pnpm lint
pnpm typecheck
pnpm test               # Vitest unit tests (no database needed)
pnpm test:db            # Migrations + tenant-isolation and RLS tests against Postgres
pnpm build
pnpm test:e2e           # Playwright at 375 px and 1280 px (needs a build first)
```

The same checks run in GitHub Actions on every pull request (`.github/workflows/ci.yml`).

## Layout

- `src/app/` – Next.js App Router pages and route handlers
- `src/i18n/`, `messages/vi.json` – Vietnamese UI text (next-intl); no hard-coded strings in components
- `src/lib/` – shared server code (`env.ts` reads all configuration from environment variables)
- `src/db/` – Drizzle schema and `withTenant()`; application code imports `@/db` only
- `drizzle/` – SQL migrations (architect only); `drizzle/down/` holds their rollbacks
- `scripts/db/` – role bootstrap, migrate, rollback and seed scripts
- `src/lib/fake/` – seeded fake-data generators (names, phones, students, .xlsx fixtures)
- `tests/db/` – database integration tests (`pnpm test:db`)
- `tests/fixtures/` – generated fake files for tests (never real customer files)
- `tests/e2e/` – Playwright tests
- `docs/` – specs, decisions, content, runbooks
