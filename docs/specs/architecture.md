# Architecture: tenancy, request context and module boundaries

Owner: `architect`. Changes to this file, `src/db/schema.ts` and `drizzle/` go through the architect.
Decision records:
- `docs/decisions/0003-tenancy-and-database-access.md` – tenancy enforcement, roles, `withTenant`, driver, migrations
- `docs/decisions/0004-auth.md` – sessions and authentication
- `docs/decisions/0005-schema-conventions.md` – ids, naming, time, money, enumerations, archival, indexes, custom fields
- `docs/decisions/0006-rls-policies-restricted-data-and-jobs.md` – policy templates, restricted figures, cross-branch projections, jobs, platform access, isolation-test obligations
- `docs/decisions/0007-api-conventions.md` – Server Actions vs Route Handlers, errors, pagination, wire formats, idempotency

## 1. Tenancy model

- **One shared PostgreSQL database**, one schema (`public`). One center = one tenant = one subdomain.
- **Every tenant-owned table has `tenant_id uuid NOT NULL`** referencing `tenant(id)`, and
  row-level security (RLS) **enabled and forced**. Branch-scoped tables also carry `branch_id`.
- **The `tenant` table itself has RLS**: a tenant context sees only its own row, so the app
  can never list other centers.
- **`tenant_domain` is the single exception**: a platform directory (`subdomain → tenant_id`)
  read before anyone signs in. It holds only public DNS labels, has no RLS, and is read-only
  for the app role. Any other table without RLS needs a decision record.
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
- **Building the context** (issue #5, platform): subdomain → `tenant_domain` → `tenantId`;
  session → `userId`, `role`; `branchIds` = all branches of the tenant for `owner`, otherwise
  the user's `user_branch` rows. The context is built once per request on the server, never
  from client input.
- **Guard rail**: ESLint forbids importing `@/db/client`, `@/db/tenant`, `postgres` or
  `drizzle-orm/postgres-js` anywhere in `src/` outside `src/db/`. Application code imports
  `@/db` only.
- Platform/provisioning code that runs as `iem_owner` also uses `withTenant` (see
  `scripts/db/seed-lib.mts`); there is no "see everything" path.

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
  must be visible across branches (e.g. teacher clash checks over the whole center) comes from
  a narrow tenant-level projection table kept by the owning slice and read through its
  documented function, not by widening the policy. A `SECURITY DEFINER` function does not
  help: RLS is forced and `iem_owner` has no `BYPASSRLS` (`0006` §3).
- **Restricted columns and figures** (tuition and payments, teacher pay, commission; see
  `roles.md`) live in tables whose every row is restricted, with a restrictive RLS policy
  using `app_can_see_tuition()`, `app_can_see_pay()` or `app_can_see_commission()` (`0006` §2).
  The owning slice's read functions shape the DTOs per role on top. The UI hiding a figure is
  never the only control.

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
  ordinary table in `public` lacks enabled and forced RLS, except the allowlist (`tenant_domain`).
- The SQL block for each kind of table and the tests each new table must add are in `0006`
  §1 and §6; table shape rules are in `0005`.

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

- **`tenant_domain` enumeration** (issue #4, subdomain routing): the app role currently has
  table-level `SELECT` on `tenant_domain`, so it can list every center's subdomain. Replace it
  with a `SECURITY DEFINER` function `resolve_tenant(subdomain)` that returns one tenant id,
  and revoke the table grant.
