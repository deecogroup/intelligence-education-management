# Architecture: tenancy, request context and module boundaries

Owner: `architect`. Changes to this file, `src/db/schema.ts` and `drizzle/` go through the architect.
Decision record: `docs/decisions/0003-tenancy-and-database-access.md`.

## 1. Tenancy model

- **One shared PostgreSQL database**, one schema (`public`). One center = one tenant = one subdomain.
- **Every tenant-owned table has `tenant_id uuid NOT NULL`** referencing `tenant(id)`, and
  row-level security (RLS) **enabled and forced**. Branch-scoped tables also carry `branch_id`.
- **The `tenant` table itself has RLS**: a tenant context sees only its own row, so the app
  can never list other centers.
- **`tenant_domain` is the single exception**: a platform directory (`subdomain → tenant_id`)
  read before anyone signs in. It holds only public DNS labels and has no RLS, but the app
  role has **no privilege on it**: the app resolves one subdomain at a time through
  `resolve_tenant()` (see §2, Subdomain resolution), so it cannot list other centers. Any
  other table without RLS needs a decision record, and the DB suite fails if the app role has
  any privilege on a table without RLS.
- **Cross-tenant integrity**: parents expose `UNIQUE (tenant_id, id)` and children use composite
  foreign keys `(tenant_id, x_id) → parent(tenant_id, id)`, so a row can never point at
  another center's row even if application code passes a wrong id. New tables must follow this.
  Optional references use `ON DELETE SET NULL (<ref column>)` (column list, PostgreSQL 15+),
  never a bare `SET NULL`, which would also try to null `tenant_id`. The only reference
  without a foreign key is `audit_log.actor_user_id` (see Audit log).
- Ids are `uuid` (`gen_random_uuid()`), except append-only logs (`bigint` identity).
- Money is `bigint` VND (no floats, no `numeric` with decimals). Times are `timestamptz` (UTC).
- Enumerations are `text` with a `CHECK` constraint (not Postgres enums) so values can be
  added or retired in a normal reversible migration.

### Database roles

| Role | Used by | Rights |
|---|---|---|
| `iem_owner` | `pnpm db:migrate`, `db:rollback`, `db:seed`, platform provisioning | Owns the schema and all objects. **Not** superuser, **no** `BYPASSRLS`. Because RLS is *forced*, it also sees no tenant rows without context. |
| `iem_app` | The web app, workers, `pnpm test:db` | Only the DML grants listed in each migration. No DDL, no `BYPASSRLS`, cannot `SET ROLE iem_owner`. |

On `tenant` the app has `SELECT` and a column-level `UPDATE` on the center's profile and
branding only (`name`, `time_zone`, `locale`, `logo_url`, `primary_color`, `updated_at`).
`id`, `status` and `created_at` are platform-controlled.

Roles and the database are created once by an administrator with `scripts/db/bootstrap.sql`
(roles are cluster-level, so they are not created by migrations). Migrations refer to the
role name `iem_app` in their `GRANT` statements.

Grants are explicit per table in each migration (no `ALTER DEFAULT PRIVILEGES`), so a new
table is unreachable by the app until its migration grants access on purpose.

## 2. Request context

Every query from application code runs inside `withTenant(ctx, fn)` (`src/db/tenant.ts`,
exported from `@/db`). It opens a transaction and sets, with `set_config(name, value, true)`
(transaction-local), the settings read by the RLS helper functions:

| Setting | SQL helper | Value |
|---|---|---|
| `app.tenant_id` | `app_current_tenant_id()` | Tenant uuid, from the subdomain. Required. |
| `app.user_id` | `app_current_user_id()` | Signed-in staff user, `''` before sign-in. |
| `app.role` | `app_current_role()` | Staff role, `''` before sign-in. |
| `app.branch_ids` | `app_current_branch_ids()`, `app_branch_allowed(uuid)` | Comma-separated uuids of branches the user may access. |

```ts
import { withTenant, type RequestContext } from "@/db";

const ctx: RequestContext = { tenantId, userId, role, branchIds };
const branches = await withTenant(ctx, (tx) => tx.select().from(branch));
```

- The context is validated with zod (`requestContextSchema`): uuids only, known roles, and
  `userId`/`role` both set or both null. Malformed values never reach SQL.
- Settings are transaction-local, so when the transaction ends the pooled connection carries
  no context. A query outside `withTenant` sees **zero rows** and every write fails the
  policy's `WITH CHECK`.
- **Building the context** (issue #5, platform): subdomain → `resolveTenantBySubdomain()` →
  `tenantId` (only if `isActive`);
  session → `userId`, `role`; `branchIds` = all branches of the tenant for `owner`, otherwise
  the user's `user_branch` rows. The context is built on the server from the `Host` header and
  the session cookie (see "Where it is called" below), never from other client input.
- **Guard rail**: ESLint forbids importing `@/db/client`, `@/db/tenant`, `postgres` or
  `drizzle-orm/postgres-js` anywhere in `src/` outside `src/db/`. Application code imports
  `@/db` only.
- Platform/provisioning code that runs as `iem_owner` also uses `withTenant` (see
  `scripts/db/seed-lib.mts`); there is no "see everything" path.

### Subdomain resolution (issue #4)

Before sign-in there is no tenant context, and the app role can read neither `tenant` (RLS)
nor `tenant_domain` (no grant). It calls one function instead:

```sql
resolve_tenant(p_subdomain text)
  RETURNS TABLE (tenant_id uuid, is_active boolean, name text, logo_url text, primary_color text)
  -- plpgsql, STABLE, SECURITY DEFINER, owned by iem_owner, SET search_path = pg_catalog, public
  -- EXECUTE revoked from PUBLIC, granted to iem_app only (drizzle/0002_resolve_tenant.sql)
```

```ts
import { resolveTenantBySubdomain, type ResolvedTenant } from "@/db";

const t = await resolveTenantBySubdomain(label); // ResolvedTenant | null
// { tenantId, isActive, name, logoUrl, primaryColor }
```

| Input | Result |
|---|---|
| Subdomain of an **active** center (after trimming whitespace and lowercasing) | One row, `is_active = true` |
| Subdomain of a **suspended** center | One row, `is_active = false`: show a branded "temporarily unavailable" page; do not build a request context or allow sign-in |
| **Closed** center, **unknown** label, **reserved** name (`www`, `app`, `admin`, `api`), anything that is not a single DNS label (`[a-z0-9]`, inner `-`, at most 63 characters), `NULL` | No row (`null`). All of these look the same to a visitor; respond as "not found" |

- It returns only what the center's public login page already shows (name, logo, primary
  color). Time zone, locale, settings and anything else are read after the context is built.
- `iem_owner` has no `BYPASSRLS`, so the function reads the `tenant` row inside that tenant's
  own context (`set_config('app.tenant_id', ..., true)`, as provisioning does) and restores
  the caller's `app.tenant_id` before returning. Calling it inside `withTenant` does not
  change the caller's context.
- Reserved names are also rejected by the `tenant_domain` CHECK constraint; the function
  checks them again so the list is enforced at the read path too. Adding a reserved name
  means changing both, in one migration.
- The root domain is stripped by the caller (platform, issue #4/#5); the function takes the
  single label only.
- **Where it is called** (issue #4): `src/proxy.ts` resolves the host on every request to
  fix the status code (404 / 503) before anything streams, and server components resolve it
  again with `getCurrentSite()` (`src/lib/tenancy/current.ts`, memoised per render with React
  `cache()`). That is two cheap lookups per page request, never cached across requests, so a
  suspended or closed center stops resolving on its next request. The proxy does not pass the
  tenant to pages in a request header; if that is ever added, the proxy must first delete any
  client-supplied copy of the header, or a visitor could choose their own tenant.

### Branch scoping

- **Tenant-level tables in v1** (`branch`, `app_user`, `user_branch`, `tenant_setting`,
  `audit_log`): RLS checks the tenant only. Staff need to see the names of all branches
  (transfers, clash checks across branches), and user administration is a role decision made
  in the application layer.
- **Branch-scoped module tables** (students, enrolments, payments, classes, rooms, sessions,
  leads, ...): the policy checks tenant **and** branch:

  ```sql
  CREATE POLICY tenant_branch_isolation ON <table>
    USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
    WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
  ```

  Owners get every branch id in `app.branch_ids`, so one policy serves all roles. Data that
  must be visible across branches (e.g. teacher clash checks over the whole center) is read
  through a documented function owned by the slice, not by widening the policy.
- **Restricted columns and figures** (tuition and payments, teacher pay, commission; see
  `roles.md`) are enforced in queries: the owning slice exposes functions that filter by
  `app_current_role()` / `app_current_user_id()`, and, where needed, an extra RLS policy on
  the restricted table. The UI hiding a figure is never the only control.

### Audit log

`audit_log` is append-only for the app: `iem_app` has `SELECT, INSERT` only, and RLS has only
`SELECT` and `INSERT` policies, so even an accidental future grant would match no rows.
`actor_user_id` has no foreign key so entries outlive accounts; `branch_id` has a composite
foreign key to `branch` and is set to NULL if the branch is deleted (branches are normally
closed, not deleted). `actor_type` distinguishes
`user`, `system` and `platform` (support staff acting inside a center). Deleting audit rows
(retention, offboarding) is an owner-role operation.

## 3. Migrations

- Drizzle ORM schema in `src/db/schema.ts`; SQL migrations in `drizzle/`. Table DDL is
  generated (`pnpm db:generate --name <name>`); RLS, grants and functions are hand-written
  custom migrations (`pnpm db:generate --custom --name <name>`). Do not declare RLS in the
  Drizzle schema.
- Every migration has a rollback in `drizzle/down/<tag>.sql`, applied by `pnpm db:rollback`
  (last one) or `pnpm db:rollback --all`. CI rolls everything back and re-applies it.
- Every new tenant-owned table, in the same PR: `tenant_id NOT NULL` + composite FKs, an index
  led by `tenant_id` for each lookup path, `ENABLE` + `FORCE ROW LEVEL SECURITY`, a policy,
  explicit grants to `iem_app`, and a down script. `tests/db/tenancy.test.ts` discovers
  tables by their `tenant_id` column and fails if any of this is missing. It also fails if any
  ordinary table in `public` lacks enabled and forced RLS, except the allowlist (`tenant_domain`),
  and fails if the app role has any table or column privilege on an allowlisted table.

## 4. Table ownership map

A slice owns its tables: only its code writes them. Other slices read through the owning
slice's documented functions (exported from `src/modules/<slice>/index.ts`), never by querying
the table directly. Tables are created per story when the architect publishes the contract;
names below are the plan, not yet migrated, unless marked (v1).

| Owner | Tables | Cross-slice read functions (planned) |
|---|---|---|
| **Platform** (architect + platform-engineer) | `tenant` (v1), `tenant_domain` (v1), `branch` (v1), `app_user` (v1), `user_branch` (v1), `tenant_setting` (v1), `audit_log` (v1), sessions/auth tables (#5), message queue and send log (integrations) | `getTenantSettings`, `listBranches`, `getAllowedBranchIds`, `writeAudit` |
| **A – Records & money** | `student`, `family`/`guardian`, `student_guardian`, `consent_record`, `import_job`, `import_mapping`, `course`, `course_fee`, `enrolment`, `enrolment_discount`, `payment_schedule`, `payment`, `receipt`, `refund`, `transfer`, `pause` | `getStudent`, `listActiveEnrolments`, `getTuitionStatus` (restricted), `recordPayment` |
| **B – Student care & portal** | `syllabus`, `syllabus_lesson`, `attendance`, `absence_report`, `lesson_report`, `exercise`, `homework_submission`, `assessment`, `makeup_credit`, `renewal`, `portal_account`, `portal_account_student` | `getAttendanceForSessions`, `getSessionsTaught`, `listMakeupCredits` |
| **C – Schedule & teachers** | `room`, `room_booking`, `holiday`, `class`, `class_pattern`, `class_enrolment`, `session`, `waiting_list_entry`, `teacher`, `teacher_branch`, `teacher_availability`, `leave_request`, `leave_request_part`, `substitution`, `pay_rate`, `payroll_period`, `pay_statement` | `listSessions`, `checkClashes` (center-wide), `getTeacherTimetable`, `getPayStatement` (restricted) |
| **D – Growth & owner** | `lead`, `lead_stage_event`, `lead_source`, `referral`, `promotion`, `voucher`, `discount_request`, `sales_target`, `commission_rule`, `commission_statement` | `quotePrice`, `applyPromotions`, `getCommission` (restricted); the owner dashboard reads only through other slices' functions |

Notes on the hub:
- A **lead is a `student` row in an early status** (owned by A). Slice D owns the lead
  pipeline data (`lead`, stage events, source) keyed by `student_id`, so history is kept
  when the lead enrols.
- **Enrolment stores its own agreed price and applied discounts** (A). D computes prices and
  discounts through `quotePrice`/`applyPromotions`; A persists the result. Fee changes never
  rewrite existing enrolments.
- **Sessions** (C) are generated from a class's weekly pattern and linked to `syllabus_lesson`
  (B) by id; B reads sessions through C's functions.

## 5. Open items

None. (Closed: `tenant_domain` enumeration, issue #4: the app's table grant was revoked and
replaced by `resolve_tenant()` in `drizzle/0002_resolve_tenant.sql`.)
