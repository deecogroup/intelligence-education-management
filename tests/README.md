# Tests

| Command | What | Needs |
|---|---|---|
| `pnpm test` | Unit tests (`src/**/*.test.ts`), including the static entry-point check `src/app/entry-points.test.ts` | nothing |
| `pnpm test:db` | Database suite (`tests/db`): migrates and re-seeds the fake centers, then runs as the app role with row-level security | `DATABASE_URL`, `DATABASE_OWNER_URL` |
| `pnpm test:e2e --trace off` | Playwright (`tests/e2e`) at 375 px and 1280 px against a production build | `pnpm build`, `pnpm db:migrate && pnpm db:seed` |

All data is generated and obviously fake (`scripts/db/seed-data.mts`): centers `mau-a` and `mau-b`, staff `<role>@mau-<x>.example`, password `MatKhauMau#2026`. In center A the branch manager works at branch 1 only and sales at branch 2 only.

## Tenant-isolation and permission suite (issue #7)

Runs in CI on every pull request (`.github/workflows/ci.yml`, jobs "Migrations and tenant-isolation tests" and "Playwright end-to-end"). To block merging, mark both as required status checks on `main` (repository settings).

Tables, routes and pages are **discovered**, not listed by hand, so new ones are covered automatically:

| Layer | File | Covers |
|---|---|---|
| Tables (tenant) | `tests/db/tenancy.test.ts` | Every table with `tenant_id` (catalog query, `tests/db/catalog.ts`) has RLS enabled and forced; in tenant A's context it returns A's seed rows and zero of B's. A probe table created in a rolled-back transaction proves that a new table without RLS fails the check. |
| Tables (branch) | `tests/db/branch-isolation.test.ts` | Every table with `branch_id` is branch-scoped (`tenant_branch_isolation`) or listed with a reason in `TENANT_WIDE_BRANCH_TABLES`; a single-branch context reads no other branch's rows and cannot write into it. A probe table proves a missing branch policy fails. |
| Permission map | `tests/db/permissions.test.ts` | `can()` matches the database's restricted-data helpers; a denial answers 403 and writes `permission.denied`. |
| API routes | `tests/e2e/isolation-routes.spec.ts` | Walks `src/app/api/**/route.ts`. For every method: 401 without a session; center A's session with center B's ids answers 403/404 and no B data; A's cookie replayed on B's subdomain answers 401; a branch-1 user against branch 2 gets 403 + audit entry when the request names the branch, 404 when RLS hides an existing row (ADR 0007: hidden rows are `not_found`). Each run has a positive control with the caller's own ids. |
| Staff and teacher pages | `tests/e2e/isolation-pages.spec.ts` | Walks `src/app/staff` and `src/app/teacher` (`[section]` from the nav config). A's session on B's subdomain lands on B's login; every seeded role sees each staff page or the refusal exactly as `can()` says, with an audit entry per refusal; a branch cookie pointing at another branch or center never shows it. |

When you add:

- **a table** with `tenant_id`: give it forced RLS and seed rows for both centers (the tenant test requires rows). With `branch_id`: use the branch policy or add it to `TENANT_WIDE_BRANCH_TABLES` with a reason.
- **a route** with a new dynamic segment: add a resolver to `PARAMS`; if it needs a body to get past validation, add it to `BODIES`.
- **a static staff page**: add its permission (or `null`) to `PAGE_PERMISSIONS`.
