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
  the user's `user_branch` rows. The session and context are memoised per request
  (`requireStaff()` with React `cache()`), built on the server, never from client input. Each
  Server Component data load opens its own `withTenant`; each mutation uses exactly one
  (`0007`).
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
  `roles.md`) live in tables whose every row is restricted. Every restricted table is
  branch-scoped (`branch_id NOT NULL`, per-branch rows for pay and commission) and has
  restrictive policies per command: `FOR SELECT` with `app_can_read_tuition|pay|commission()`,
  `FOR INSERT`/`UPDATE` with `app_can_write_tuition|pay|commission()`; every helper also
  checks the branch (`0006` §2). The owning slice's read functions shape the DTOs per role on
  top. The UI hiding a figure is never the only control.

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
| **Platform** (architect + platform-engineer) | `tenant` (v1), `tenant_domain` (v1), `branch` (v1), `app_user` (v1), `user_branch` (v1), `tenant_setting` (v1), `audit_log` (v1), `user_credential`, `session`, `one_time_code` (auth, `0004`, `0008`), `login_attempt` (#5), message queue and send log (integrations) | `getTenantSettings`, `listBranches`, `getAllowedBranchIds`, `writeAudit` |
| **A – Records & money** | `student`, `family`/`guardian`, `student_guardian`, `consent_record`, `import_job`, `import_mapping`, `course`, `course_fee` (list prices; see `defaults.md` #36), `enrolment`, `enrolment_price` (restricted), `enrolment_discount` (restricted), `payment_schedule`, `payment`, `receipt`, `refund` (restricted), `transfer`, `pause` | `getStudent`, `listActiveEnrolments` (no prices; usable by teachers and HR), `getTuitionStatus` (restricted), `recordPayment` |
| **B – Student care & portal** | `syllabus`, `syllabus_lesson`, `attendance`, `absence_report`, `lesson_report`, `exercise`, `homework_submission`, `assessment`, `makeup_credit`, `renewal`, `portal_account`, `portal_account_student` | `getAttendanceForSessions`, `getSessionsTaught`, `listMakeupCredits` |
| **C – Schedule & teachers** | `room`, `room_booking`, `holiday`, `class`, `class_pattern`, `class_enrolment`, `class_session`, `waiting_list_entry`, `teacher`, `teacher_branch`, `teacher_availability`, `leave_request`, `leave_request_part`, `substitution`, `teacher_busy_slot` (projection), `payroll_period`, `pay_rate`, `pay_statement` and `pay_statement_line` (restricted, per branch) | `listSessions`, `checkClashes` (center-wide), `getTeacherTimetable`, `getPayStatement` (restricted) |
| **D – Growth & owner** | `lead`, `lead_stage_event`, `lead_source`, `referral`, `promotion`, `voucher`, `discount_request` (see `defaults.md` #36), `commission_rule` (see `defaults.md` #36), `sales_target`, `commission_statement` and `commission_line` (restricted, per branch) | `quotePrice`, `applyPromotions`, `getCommission` (restricted); the owner dashboard reads only through other slices' functions |

Notes on the hub:
- A **lead is a `student` row in an early status** (owned by A). Slice D owns the lead
  pipeline data (`lead`, stage events, source) keyed by `student_id`, so history is kept
  when the lead enrols.
- **Enrolment stores its own agreed price and applied discounts** (A), in the restricted
  side tables `enrolment_price` and `enrolment_discount`, so `enrolment` itself stays
  readable by teachers and HR. `enrolment_price` is append-only: one row per price decision
  (`revision` 1, 2, ...), the highest revision is the current price, so a correction never
  edits an amount (`0005`). D computes prices and discounts through
  `quotePrice`/`applyPromotions`; A persists the result. Fee changes never rewrite existing
  enrolments. Confirmed by the architect with issue #25.
- **Class sessions** (C, table `class_session`, so it does not clash with the auth `session` table in `0004`) are generated from a class's weekly pattern and linked to `syllabus_lesson`
  (B) by id; B reads sessions through C's functions.

### Migrated: records, portal identity and auth sessions (issues #25 and #49, `drizzle/0002_schema_v2_records.sql`)

| Table | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|
| `student`, `import_job`, `import_mapping`, `import_row` | branch | `app_can_see_student_records()` | S I U D |
| `guardian`, `student_guardian` | tenant | `app_can_see_student_records()` | S I U D |
| `consent_record` | tenant, append-only | `app_can_see_student_records()` | S I |
| `course` | tenant | none (all staff see the catalogue) | S I U D |
| `course_branch` | tenant read | writes need `app_branch_allowed(branch_id)` | S I U D |
| `course_fee` (one row per course and branch) | branch | read `app_can_read_tuition(branch_id)`; write `app_can_write_tuition(branch_id)` and owner only | S I U D |
| `enrolment` (no money) | branch | none for reads (teachers and HR list it); writes `app_can_see_student_records()` | S I D, U on `status`, `start_date`, `version`, `updated_at` |
| `enrolment_price` (restricted, append-only) | branch | read `app_can_read_tuition(branch_id)`; insert `app_can_write_tuition(branch_id)`; revision > 1 owner only | S I |
| `portal_account`, `portal_account_student` | tenant | no staff role (sign-in) or `app_can_see_student_records()` | S I U D |
| `one_time_code`, `session` | tenant | none (`0004`) | S I U D |
| `user_credential` (`0008`) | tenant | no user in context (sign-in) or own row only | S I U D |

- Tuition helpers follow `0006` §2: `app_can_read_tuition(branch_id)` and
  `app_can_write_tuition(branch_id)` are true for `owner`, `branch_manager`, `accountant` and
  `sales` **in the given branch** only. `app_can_see_student_records()` (same roles, no branch
  argument; branch limits come from the table's branch policy) guards personal records; it is
  separate because teachers will need student names on their rosters, never prices.
- `course_fee` is branch-scoped because every restricted table is (`0006` §2). While there is
  one fee per course (`defaults.md` #30), setting a fee writes the same amount to every branch
  where the course is offered; a fee row cannot exist where the course is not offered (FK to
  `course_branch`, cascade).
- An agreed price is changed by inserting the next `enrolment_price` revision; trigger
  `enrolment_price_revision_guard` allows revision > 1 only for the owner (`defaults.md` #21)
  and only consecutively. The reason goes to `audit_log`. Price rows are removed only with
  their enrolment (cascade), e.g. when an import is undone.
- Every table with `updated_at` has the trigger `<table>_touch_updated_at` calling the shared
  `app_touch_updated_at()` (`0005`); new tables add it in their migration and the DB suite
  fails if one is missing. Form-edited tables carry `version` (v1: `tenant`, `branch`,
  `app_user`, `tenant_setting`; v2: `student`, `guardian`, `course`, `course_fee`,
  `enrolment`, `portal_account`); the application bumps it (`0005`, `0007`).
- The DB suite also fails if a foreign key has no index whose leading columns are among the
  foreign-key columns (`0005` Indexes).
- Phones are stored in the form returned by `normalizeVnPhone()` (`src/lib/phone.ts`), checked
  by `CHECK (phone ~ '^0[0-9]{9}$')`; `guardian.phone` and `portal_account.phone` are unique
  per tenant.
- Slice A read functions for restricted money: `listCourses(tx, branchId)`,
  `listStudentEnrolments` (price is `null` where the role may not see it) and
  `contextCanSeeTuition(tx, branchId)` in `src/modules/records`.
- Not yet designed: a portal request context (parents reading their children's rows,
  consent given in the portal) and teacher access to student names for rosters. Both need
  their own policy changes; see issues #43 and #26.

## 5. Open items

- **`tenant_domain` enumeration** (issue #4, subdomain routing): the app role currently has
  table-level `SELECT` on `tenant_domain`, so it can list every center's subdomain. Replace it
  with a `SECURITY DEFINER` function `resolve_tenant(subdomain)` that returns one tenant id,
  and revoke the table grant.
- **v1 schema gaps** (`0005`, issue #49): closed in `0002_schema_v2_records` (updated_at
  trigger, `version`, `tenant_setting.created_at` and its `updated_by` index).
- **`system` actor in `RequestContext`** (architect, before the first pg-boss job merges;
  `0006` §4): jobs currently reuse the pre-sign-in shape (`userId: null, role: null`). Add an
  actor type (`user`/`system`/`platform`/`anonymous`), `app.actor_type` and its helper, and
  the `system` grants in the write helpers (commission accrual). The same change narrows the
  "no user in context" clauses of `user_credential` and `portal_account` to the `anonymous`
  actor (`0008`).
- **Portal context** (with the portal story, slice B; `0006` §2): parents and students are not
  staff. They need a context with `portal_account_id` and allowed student ids, and portal
  variants of the tuition read helper ("own children only"; students "own, unless the center
  hides it" as a tenant setting). No portal code reads restricted tables until this lands.
- **Own statements from former branches** (`0006` §2): teachers and sales see their own pay or
  commission rows only for branches currently in their list. Decide with the first pay story
  whether to add an own-rows clause to the select policy.
- **Roles as a tenant setting** (`defaults.md` #32): roles are a fixed `CHECK` list today. If
  centers need their own roles, roles become rows with permission keys and the RLS helpers
  check keys instead of role names.
