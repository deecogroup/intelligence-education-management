# Intelligence Education Management

Multi-tenant web app for running language centers: students and families, leads, courses and tuition, classes and schedules, teachers, student care with Zalo messaging, a parent and student portal, sales and an owner dashboard.

What the app looks like: try the [clickable demo](https://deecogroup.github.io/intelligence-education-management/) (sample data; goes live once GitHub Pages is enabled for this repository) or see the [visual guide](docs/design/README.md) (screenshots of the main screens, and how to build the demo locally).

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
as `iem_owner`. Create the roles and the `iem` database once, as a Postgres superuser:

```bash
sudo -u postgres psql -v owner_password=dev_owner_pw -v app_password=dev_app_pw \
  -v support_password=dev_support_pw -v db_name=iem -f scripts/db/bootstrap.sql
pnpm db:migrate         # apply migrations, sync message templates, install pg-boss (DATABASE_OWNER_URL)
pnpm worker             # message queue worker (DATABASE_URL); fake channel, texts on /dev/outbox
pnpm seed               # two fake centers (mau-a, mau-b), 2 branches each, one user per role
                        # (same as db:seed; --seed=<value> or IEM_SEED=<value> picks other fake names)
pnpm db:rollback        # undo the last migration (--all to undo everything)
pnpm db:generate --name <change>   # architect only: generate SQL from src/db/schema.ts
```

`iem_support` is the database role for platform support access (ADR 0027). It has no table rights
and nothing connects as it yet. `support_password` is optional: without it a new role cannot log in.
If your database was set up before this role existed, run the bootstrap command again.

### Fake data

All sample data is generated and obviously fake (public repository): centers and branches are
named "Mẫu", people get random Vietnamese-style names marked "(Mẫu)", emails end in `.example`,
and phone numbers are in the fake range `0100 xxx xxx`, which no Vietnamese number uses today
(mobiles start 03/05/07/08/09, landlines 02). Vietnam has no official fiction range, so code
that sends SMS or Zalo messages must send only to `isVnMobile()` numbers and refuse
`isFakePhone()` ones (`src/lib/phone.ts`). Same seed value, same data.

`pnpm seed:fixtures` regenerates the messy import spreadsheets in `tests/fixtures/import/`
(see the README there). A unit test fails if the committed files are out of date.

Every staff user of the two fake seed centers signs in with the password `MatKhauMau#2026`
(emails such as `owner@mau-a.example`, `teacher@mau-b.example`; see
`scripts/db/seed-data.mts`). It is a public, fake development password that only the seed sets,
and only for `mau-a` and `mau-b`; real centers never get a password from the seed.

The database passwords above are local-only and match `.env.example`. See `docs/specs/architecture.md`
for the tenancy model and `withTenant()`.

### Center subdomains

Each center is served at `<subdomain>.<APP_ROOT_DOMAIN>`. Locally `APP_ROOT_DOMAIN=localhost:3000`,
and browsers resolve `*.localhost` to your machine, so after `pnpm db:seed` open
http://mau-a.localhost:3000 and http://mau-b.localhost:3000 (no hosts-file edits). For `curl`,
send the host explicitly: `curl -H 'Host: mau-a.localhost:3000' http://127.0.0.1:3000/`.

`src/proxy.ts` decides every response before a page renders (it must: with Cache Components a
page's status is fixed at 200 once its shell is sent):

| Host | Response |
|---|---|
| `localhost:3000` (root domain), path `/` | 200, neutral product page, no center data |
| Root domain, any other path | 404 |
| Active center | Request continues; server components call `getCurrentTenant()` (`src/lib/tenancy/current.ts`) |
| Suspended center, any path | 503, branded "temporarily unavailable" page rendered by the proxy; no sign-in |
| Unknown, closed, reserved (`www`, `app`, `admin`, `api`, `mail`), invalid, multi-level (`a.b.<root>`), IP address, other domain or wrong port | 404, Vietnamese "not found" page (`src/app/not-found.tsx`), the same for every case |
| `/api/health` on any host | 200 (excluded from the proxy) |

The host is read from the `Host` header only (`X-Forwarded-Host` is not trusted), so a front
proxy or ingress must pass the original `Host` through. The center is looked up with
`resolve_tenant()` twice per page request: once in the proxy (to fix the status code) and once
more in the page through `getCurrentSite()`, memoised for the rest of that render with React
`cache()`. Both are cheap single-row lookups and neither is cached across requests. The proxy
does not hand the resolved center to pages in a request header: a client can send any header,
so a tenant header may only be introduced if the proxy first strips client-supplied copies.
The standalone server
(`pnpm start`) does not read `.env.local`; Playwright loads it for local runs.

### With Docker only (no Node or pnpm needed)

```bash
docker compose up --build      # db -> migrate (migrations + seed) -> app on http://localhost:3000 + worker
docker compose down            # stop; keeps the database volume
docker compose down -v         # reset: deletes the database volume (roles, data, seed)
docker compose run --rm migrate   # re-apply pending migrations and re-seed without restarting
```

What happens on `up`:

1. `db` (Postgres 16) creates the `iem_owner`, `iem_app` and `iem_support` roles and the `iem` database on first
   start of a fresh volume (`scripts/db/docker-init.sh`). It listens on `127.0.0.1:5432` only.
2. `migrate` is a one-shot container (Dockerfile stage `tools`) that runs as `iem_owner`: it
   applies pending migrations and replaces the two fake seed centers `mau-a` and `mau-b`, then
   exits. Re-running it is safe: applied migrations are skipped and only the seed tenants are
   replaced.
   Note: this runs on every `up`, so anything you entered in `mau-a` or `mau-b` is wiped.
   Create your own test center if you want data to survive restarts.
3. `app` starts only after `migrate` exits successfully, and connects as `iem_app`, so row-level
   security always applies.
4. `worker` (Dockerfile stage `worker`, issue #80) starts after `migrate` too, as `iem_app`: it
   delivers queued family messages through the fake channel (nothing leaves the stack); the
   delivered texts show on `/dev/outbox` of each center.

The passwords in `docker-compose.yml` are local-only and match `.env.example`, so host commands
such as `pnpm test:db` work against the compose database too. If you have a volume from before
one of the roles existed, reset it with `docker compose down -v`.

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
