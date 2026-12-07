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

### With Docker only (no Node or pnpm needed)

```bash
docker compose up --build      # db -> migrate (migrations + seed) -> app on http://localhost:3000
docker compose down            # stop; keeps the database volume
docker compose down -v         # reset: deletes the database volume (roles, data, seed)
docker compose run --rm migrate   # re-apply pending migrations and re-seed without restarting
```

What happens on `up`:

1. `db` (Postgres 16) creates the `iem_owner` and `iem_app` roles and the `iem` database on first
   start of a fresh volume (`scripts/db/docker-init.sh`). It listens on `127.0.0.1:5432` only.
2. `migrate` is a one-shot container (Dockerfile stage `tools`) that runs as `iem_owner`: it
   applies pending migrations and replaces the two fake seed centers `mau-a` and `mau-b`, then
   exits. Re-running it is safe: applied migrations are skipped and only the seed tenants are
   replaced.
   Note: this runs on every `up`, so anything you entered in `mau-a` or `mau-b` is wiped.
   Create your own test center if you want data to survive restarts.
3. `app` starts only after `migrate` exits successfully, and connects as `iem_app`, so row-level
   security always applies.

The passwords in `docker-compose.yml` are local-only and match `.env.example`, so host commands
such as `pnpm test:db` work against the compose database too. If you have a volume from before
the roles existed, reset it with `docker compose down -v`.

Center subdomains: browsers resolve `*.localhost` to your machine, so the seed centers are at
`http://mau-a.localhost:3000` and `http://mau-b.localhost:3000` without editing `/etc/hosts`
(for `curl`, add `--resolve mau-a.localhost:3000:127.0.0.1`). Tenant resolution from the
subdomain is built in issue #4; until then every subdomain shows the same app.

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
