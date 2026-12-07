# 0003 – Tenancy enforcement and database access

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical decisions. One shared database with forced RLS remains listed as "proposed" in `00-overview.md` until the owner confirms it for go-live.

## Context

The product is multi-tenant on one shared PostgreSQL database (`00-overview.md`). A bug in one
query must not expose another center's data, and restricted figures (tuition, teacher pay,
commission) must be enforced in queries. `0002-stack.md` chose Drizzle ORM with plain SQL
migrations and requires portability (plain Postgres, no provider-specific features).

## Options

1. Tenant filter in application code only (`where tenant_id = ?` everywhere).
2. Schema or database per tenant.
3. Shared tables with `tenant_id`, PostgreSQL row-level security driven by transaction-local
   settings, plus an application helper that sets them.

## Decision

Option 3, with these specifics:

- RLS **enabled and forced** on every tenant-owned table, including `tenant` itself. One
  documented exception: `tenant_domain` (subdomain directory, public labels only), which the
  app role cannot read directly; it resolves one subdomain at a time through the
  `SECURITY DEFINER` function `resolve_tenant()` (added in migration 0002, issue #4).
- Two database roles: `iem_owner` (owns objects, runs migrations; no `BYPASSRLS`) and
  `iem_app` (runtime; DML grants only). Neither needs superuser, so this works on managed
  Postgres where `BYPASSRLS` cannot be granted.
- Request context `app.tenant_id`, `app.user_id`, `app.role`, `app.branch_ids` set with
  `set_config(..., true)` by `withTenant(ctx, fn)`; empty means no rows.
- Branch is checked in RLS for branch-scoped module tables via `app_branch_allowed(branch_id)`;
  the v1 platform tables check tenant only.
- Composite foreign keys `(tenant_id, id)` between tenant-owned tables.
- Driver: `postgres` (postgres.js) 3.x with `drizzle-orm/postgres-js`. Chosen over `pg` for a
  smaller API and built-in pooling; the 4.x line was released weeks ago, so we stay on 3.x
  until it has settled.
- Migrations: drizzle-kit generates table DDL; RLS/grants/functions are hand-written custom
  migrations; every migration has `drizzle/down/<tag>.sql` applied by `pnpm db:rollback`
  (drizzle-kit has no down migrations).
- Enumerations as `text` + `CHECK` rather than Postgres enums (reversible changes).

## Consequences

- Every query must run inside `withTenant`; ESLint blocks importing the raw client in app
  code, and the DB test suite fails if a table with `tenant_id` lacks forced RLS, a
  `tenant_id`-led index, or isolation.
- Each request opens a transaction (one extra round trip for `set_config`). Acceptable at our
  scale; long-running reports should still use one transaction per request.
- Platform jobs that touch several tenants (billing counts, exports) loop over tenants and
  run each inside that tenant's context; there is no global read path.
- Moving a large tenant to its own database later remains possible: the schema is identical.
- Role names are fixed (`iem_owner`, `iem_app`); hosting must create them with
  `scripts/db/bootstrap.sql` before the first migration.
