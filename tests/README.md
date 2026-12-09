# Tests

| Command | What | Needs |
|---|---|---|
| `pnpm test` | Unit tests (`src/**/*.test.ts`), including the static entry-point check `src/app/entry-points.test.ts` | nothing |
| `pnpm test:db` | Database suite (`tests/db`): migrates and re-seeds the fake centers, then runs as the app role with row-level security | `DATABASE_URL`, `DATABASE_OWNER_URL` |
| `pnpm test:e2e --trace off` | Playwright (`tests/e2e`) at 375 px and 1280 px against a production build | `pnpm build`, `pnpm db:migrate && pnpm db:seed` |

All data is generated and obviously fake (`scripts/db/seed-data.mts`): centers `mau-a` and `mau-b`, staff `<role>@mau-<x>.example`, password `MatKhauMau#2026`. In center A the branch manager works at branch 1 only and sales at branch 2 only.

End-to-end fixtures clean up after themselves where foreign keys allow. The portal family fixture (`insertPortalFamilyFixture` in `tests/e2e/db.ts`) removes its classes, sessions, enrolments, parent-student links and unused portal accounts, but leaves its students (marked as left), its parents, and any portal account that recorded a consent or an absence report, because consent records are kept by design. Re-seed (`pnpm db:seed`) for a clean database.

## Writing DB tests that stay order-independent (issue #248)

`pnpm test:db` runs its files one after another against one database, which the previous run, other files and Playwright runs may have written to. A DB test must not depend on what ran before it:

- Prefer rolled-back transactions. Files that commit rows (for example `portal-links`, `portal-link-route` and `message-worker` commit `portal.link_sign_in` audit rows; sign-in tests commit `auth.*` and `permission.denied`) must clean up in `afterAll`, and no test may rely on the audit log, or any table, being empty.
- Migration rollback tests (down, then up, in one rolled-back transaction) restore an older `audit_log_action_check`, which fails if the log holds an action only a later migration allows. Call `dropAuditRowsOutside(tx, downSql)` (`tests/db/audit-rollback.ts`; pass the chain of down scripts, newest first, when the test rolls back several) first: it deletes those rows inside the transaction that is rolled back. Production protections are untouched.
- Never depend on physical row order (no unordered `limit`, no "the first row updated"). Order by a key; order audit rows by `id` (identity column = insertion order).
- Do not match money words such as `fee` in raw JSON: UUIDs are hex and can contain it. Strip UUIDs first.

## Tenant-isolation and permission suite (issue #7)

Runs in CI on every pull request (`.github/workflows/ci.yml`, jobs "Migrations and tenant-isolation tests" and "Playwright end-to-end (shard 1/3 to 3/3)"; the e2e suite is split into three shards, each with its own database). To block merging, mark the migrations job and all three shard jobs as required status checks on `main` (repository settings).

Tables, routes and pages are **discovered**, not listed by hand, so new ones are covered automatically:

| Layer | File | Covers |
|---|---|---|
| Tables (tenant) | `tests/db/tenancy.test.ts` | Every table with `tenant_id` (catalog query, `tests/db/catalog.ts`) has RLS enabled and forced; in tenant A's context it returns A's seed rows and zero of B's. A probe table created in a rolled-back transaction proves that a new table without RLS fails the check. |
| Tables (branch) | `tests/db/branch-isolation.test.ts` | Every table with `branch_id` is branch-scoped or listed with a reason in `TENANT_WIDE_BRANCH_TABLES`. Branch-scoped means every permissive policy carries the tenant and branch predicate, as operands of the top-level AND, in USING and WITH CHECK (they are OR-combined); exceptions are listed with their exact shape and reason in `BRANCHLESS_PERMISSIVE_POLICIES`. Tenant-wide tables that claim branch-checked writes must have a branch-checking restrictive policy for every granted write. Seed rows exist in every branch of each table; a single-branch context reads no other branch's rows, and in every branch-scoped table cannot insert into, move a row into, update or delete in another branch (each refusal paired with an own-branch control). Probe tables prove a missing branch policy, a `tenant OR branch` policy, an extra tenant-only permissive policy and a weakened write policy fail the checks. |
| Permission map | `tests/db/permissions.test.ts` | `can()` matches the database's restricted-data helpers; a denial answers 403 and writes `permission.denied`. |
| API routes | `tests/e2e/isolation-routes.spec.ts` | Walks `src/app/api/**/route.ts`. For every method: 401 without a session; center A's session with center B's ids, and a branch-1 user against branch 2, answer exactly 404 `{ error: { code: "not_found" } }` with no `permission.denied` entry (ADR 0007: hidden rows are `not_found`), except requests that name the branch themselves, which answer 403 `auth.forbidden` with exactly one audit entry; never any B data. A's cookie replayed on B's subdomain answers 401. Each run has a positive control with the caller's own ids (no refusal, no 5xx). Audit entries are matched by a per-request user agent, compared before and after the call. |
| Staff and teacher pages | `tests/e2e/isolation-pages.spec.ts` | Walks `src/app/staff` and `src/app/teacher` (`/<shell>/[section]` from the nav config; any other dynamic segment fails discovery). A's session on B's subdomain lands on B's login; every role in `STAFF_ROLES` sees each staff page or the refusal exactly as `can()` says, with exactly one audit entry (matched by the test's own user agent) per refused visit, by document load and by client-side navigation, and none for allowed pages; a branch cookie pointing at another branch or center never shows it. |

When you add:

- **a table** with `tenant_id`: give it forced RLS and seed rows for both centers (the tenant test requires rows). With `branch_id`: use the branch policy or add it to `TENANT_WIDE_BRANCH_TABLES` with a reason.
- **a route** with a new dynamic segment: add a resolver to `PARAMS`; if it needs a body to get past validation, add it to `BODIES`.
- **a static staff page**: add its permission (or `null`) to `PAGE_PERMISSIONS`.
