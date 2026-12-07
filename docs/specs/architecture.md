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

Some scoping policies are declared `TO iem_app` (guardian and student-link scoping, §4), so
that `SECURITY DEFINER` helpers owned by `iem_owner` are not bound by them. A policy declared
`TO iem_app` does not apply to any other role. **Any future login role for application code
(a separate worker role, a read replica user) must be created `IN ROLE iem_app`** (member of
`iem_app`, inheriting), never as a standalone role with its own grants, or those policies
would silently not apply to it. `scripts/db/bootstrap.sql` is the place to add it.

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
  the session cookie (see "Where it is called" below), never from other client input. The
  session and context are memoised per request (`requireStaff()` with React `cache()`). Each
  Server Component data load opens its own `withTenant`; each mutation uses exactly one
  (`0007`).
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
  must be visible across branches (e.g. teacher clash checks over the whole center) comes from
  a narrow tenant-level projection table kept by the owning slice and read through its
  documented function, not by widening the policy. A `SECURITY DEFINER` function does not
  help: RLS is forced and `iem_owner` has no `BYPASSRLS` (`0006` §3). The one exception is a
  scoping policy declared `TO iem_app`: it does not bind the function owner, so a definer
  function can answer one narrow question past it (guardian lookup by phone, §4).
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
`user`, `anonymous` (no one signed in: failed sign-in on an unknown account, pre-sign-in
context), `system` and `platform` (support staff acting inside a center). Deleting audit rows
(retention, offboarding) is an owner-role operation.

Constraints (migration `0003_audit_log_actor_action_user_agent`):

- `audit_log_actor_user_check`: `actor_user_id` is set if and only if `actor_type = 'user'`.
  The writer stores a `user` actor without an id as `anonymous`.
- `audit_log_action_check`: `action` must be one of `AUDIT_ACTIONS`
  (`src/lib/audit/actions.ts`; `src/db/schema.ts` builds the CHECK from that list). Adding an
  action therefore needs the TS change **and** a migration (architect);
  `tests/db/audit-actions.test.ts` reads the constraint from `pg_constraint` and fails until
  both lists agree (same for `actor_type`).
- `user_agent text` (nullable, at most 256 characters; 0004-auth §5) holds the request's user
  agent as a column, not in `data`.

Data migrations on `audit_log` must lift `FORCE ROW LEVEL SECURITY` for their UPDATEs inside
the migration transaction (`NO FORCE` ... `FORCE`): the owner role is subject to RLS too, and
without a tenant context its UPDATEs silently match no rows.

### Sign-in tables (issue #5)

Staff sign-in uses tables from two migrations: `0004_schema_v2_records` (`session`,
`user_credential`, `one_time_code`; design in `0004-auth` and `0008`) and
`0005_auth_sessions` (`login_attempt`, plus two checks and a narrower grant on `session`).

- **Credentials** live in `user_credential` (`0008`): `password_hash` (argon2id PHC string)
  and `password_changed_at`; a user without a row cannot sign in with a password.
  `app_user.status` is the single account-status column (no `disabled_at`); when and by whom
  an account was disabled is an audit entry. Sign-in reads `app_user` and `user_credential`
  in the same pre-sign-in `withTenant` transaction.
- **`session`** (TypeScript `authSession`, table from `0004`): `token_hash text` PK is
  `sha256(token)` as 64 lowercase hex characters (CHECK `session_token_hash_check`, `0005`);
  the token itself is never stored. `user_agent` at most 256 characters (CHECK
  `session_user_agent_check`, `0005`), `ip text`. Exactly one of `user_id` /
  `portal_account_id`; staff sign-in writes `user_id` with `auth_method = 'password'`.
  RLS from `0004` (see the table in §4). `0005` narrows the app's `UPDATE` to
  `(last_seen_at, idle_expires_at)`, so a session's subject, expiry and method cannot change
  after insert; a new token means a new row.
- **`login_attempt`** (`0005`): `bigint` identity id, `tenant_id`, `email_hmac bytea`
  (HMAC-SHA256 of the normalised email, 32 bytes; no plain email), `ip inet`, `success`,
  `reason` (null on success, otherwise one of `SIGN_IN_FAILURE_REASONS` in
  `src/lib/audit/actions.ts`; adding a reason needs a migration), `created_at`. Indexes:
  `(tenant_id, ip, created_at)`, `(tenant_id, email_hmac, created_at)` for the 15-minute
  counts, `(tenant_id, created_at)` for the 30-day cleanup. RLS is tenant-only and forced
  (attempts are written before anyone is known). Grants: `SELECT, INSERT, DELETE`
  (cleanup), no `UPDATE` and no `UPDATE` policy.
- Exceptions to `0005` (conventions), on purpose: `session` and `login_attempt` have no
  `updated_at`/`version` (never edited through a form), and `session`'s primary key is the
  global `token_hash` rather than a per-tenant key (lookups still pass the tenant policy).
- Seed: every staff user of the two fake seed centers has the password `MatKhauMau#2026`
  (`SEED_PASSWORD` in `scripts/db/seed-data.mts`, stored in `user_credential`), plus expired
  sessions and one failed attempt per center so the isolation suite has rows in every table.
  Because that password is public, `pnpm db:seed` and the `pnpm test:db` setup refuse any
  database host but `localhost`, `127.0.0.1`, `::1`, the compose service `db` or a Unix
  socket, unless `ALLOW_FAKE_SEED=1` (`scripts/db/seed-guard.mts`).
- **How attempts are counted** (`src/lib/auth/sign-in.ts`): one transaction takes
  `pg_advisory_xact_lock` on the (center, email digest) and (center, IP bucket) keys in
  ascending order, counts recent failures and, when under the limit, inserts the attempt as a
  provisional `wrong_password` failure before the password is checked; parallel requests
  therefore cannot all get a password check. After the check, the provisional row is deleted and
  the final row (real reason, or success) inserted in one transaction (no `UPDATE` needed). IP
  bucket: the IPv4 address, or the IPv6 `/64` (IPv4-mapped addresses on their own). A success
  clears earlier failures for its email (only failures after the last success count), never for
  its IP bucket.
- **Portal sessions** (`portal_account_id`, methods `otp_sms`, `otp_zalo`, `portal_link`)
  are allowed by the table already; the audit metadata list `SIGN_IN_METHODS`
  (`one_time_code`, `portal_link`) should be aligned with `AUTH_METHODS` when the portal
  sign-in story (#42/#43) lands.

#### Known limits (sign-in, accepted for the pilot)

- **Anyone can keep an account rate-limited** by sending wrong passwords for its email (5 per
  15 minutes per email). There is no permanent lockout by design, so the cost is a delay, and
  the owner can see the attempts in the audit log. Revisit with per-account CAPTCHA or a
  trusted-device exception if it is abused.
- **Refused attempts write rows** (`login_attempt` and `audit_log`), so a flood of refused
  requests grows both tables until the 30-day cleanup. Consider sampling or aggregating refused
  attempts later, together with an edge rate limit at the front proxy.
- **The pre-sign-in context can read every session's IP and user agent in its center**
  (`session` policies, `0004`). Application code never exposes them; a tighter option for
  later is a `SECURITY DEFINER` lookup by token hash.
- **Without a trusted proxy (`TRUSTED_PROXY_HOPS=0`) the per-IP limit is off**; the server logs
  a warning on the first sign-in in production.
- **`invited` users** are recorded as `account_disabled`: the reason CHECK has no "not active
  yet" value, and adding one needs a migration (architect).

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
- The SQL block for each kind of table and the tests each new table must add are in `0006`
  §1 and §6; table shape rules are in `0005`.

## 4. Table ownership map

A slice owns its tables: only its code writes them. Other slices read through the owning
slice's documented functions (exported from `src/modules/<slice>/index.ts`), never by querying
the table directly. Tables are created per story when the architect publishes the contract;
names below are the plan, not yet migrated, unless marked (v1).

| Owner | Tables | Cross-slice read functions (planned) |
|---|---|---|
| **Platform** (architect + platform-engineer) | `tenant` (v1), `tenant_domain` (v1), `branch` (v1), `app_user` (v1), `user_branch` (v1), `tenant_setting` (v1), `audit_log` (v1), `user_credential`, `session`, `one_time_code` (auth, `0004`, `0008`), `login_attempt` (#5, `0005`; sign-in tables written only by `src/lib/auth/`), message queue and send log (integrations) | `getTenantSettings`, `listBranches`, `getAllowedBranchIds`, `writeAudit` |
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

### Migrated: records, portal identity and auth sessions (issues #25 and #49, `drizzle/0004_schema_v2_records.sql`)

| Table | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|
| `student`, `import_mapping`, `import_row` | branch | `app_can_see_student_records()` | S I U D |
| `import_job` | branch | `app_can_see_student_records()`; life cycle enforced by trigger `import_job_status_guard`; committed or undone jobs deleted by the owner only | S I U D |
| `guardian` | tenant | `app_can_see_student_records()`; only guardians linked to a student the caller can see; a guardian with no link only for the owner and the transaction that wrote it (`TO iem_app`) | S I U D |
| `student_guardian` | tenant | `app_can_see_student_records()`; only links of students the caller can see (`TO iem_app`) | S I U D |
| `consent_record` | tenant, append-only | `app_can_see_student_records()`; only students the caller can see; a named guardian must be linked to the student when the row is written | S I |
| `course` | tenant | reads: all staff; writes: `app_can_manage_course(id)` (defaults row 30) | S I U D |
| `course_branch` | tenant read | writes: `app_branch_allowed(branch_id)` and `app_can_manage_course(course_id)` | S I D |
| `course_fee` (one row per course and branch) | branch | read `app_can_read_tuition(branch_id)`; write `app_can_write_tuition(branch_id)` and owner only | S I U D |
| `enrolment` (no money) | branch | none for reads (teachers and HR list it); writes `app_can_see_student_records()`; DELETE owner only, or imported rows inside the transaction that undoes their import while the price is revision 1; must be at the student's branch, and an imported row must come from a job committed in the same transaction (triggers) | S I D, U on `status`, `start_date`, `version`, `updated_at` |
| `enrolment_price` (restricted, append-only) | branch | read `app_can_read_tuition(branch_id)`; insert `app_can_write_tuition(branch_id)`; revision > 1 owner only | S I |
| `portal_account` | tenant | no staff role: read, and UPDATE of `last_sign_in_at` only (trigger); staff: `app_can_see_student_records()` and the holder (student or guardian) visible | S I U D |
| `portal_account_student` | tenant | no staff role: read only; staff: `app_can_see_student_records()` and the student visible; new links also need the account visible | S I D |
| `one_time_code` | tenant | no signed-in user only (`app_current_user_id() IS NULL`) | S I U D |
| `session` | tenant | no signed-in user, or the user's own rows; the owner may also read and delete other staff sessions | S I D, U on `last_seen_at`, `idle_expires_at` (`0005_auth_sessions`) |
| `user_credential` (`0008`) | tenant | no user in context (sign-in) or own row only | S I U D |

- Tuition helpers follow `0006` §2: `app_can_read_tuition(branch_id)` and
  `app_can_write_tuition(branch_id)` are true for `owner`, `branch_manager`, `accountant` and
  `sales` **in the given branch** only. `app_can_see_student_records()` (same roles, no branch
  argument; branch limits come from the table's branch policy) guards personal records; it is
  separate because teachers will need student names on their rosters, never prices.
- `course_fee` is branch-scoped because every restricted table is (`0006` §2). While there is
  one fee per course (`defaults.md` #30), setting a fee writes the same amount to every branch
  where the course is offered; a fee row cannot exist where the course is not offered (FK to
  `course_branch`).
- **No cascades across a permission boundary.** A cascaded delete runs without RLS, so the
  keys `course -> course_branch -> course_fee` and `guardian -> student_guardian` are
  `NO ACTION`: removing an offer needs the owner to delete its fee first, and deleting a
  guardian needs every link gone, including links the caller cannot see. New foreign keys
  cascade only into rows the same caller could delete directly.
- **Course writes** (`defaults.md` #30): `app_can_manage_course(course_id)` is true for the
  owner, and for a branch manager when the course is offered at one or more branches, all of
  them theirs. A course with no offer belongs to the owner, except inside the transaction
  that wrote it: a branch manager creates a course and offers it at their branch **in one
  transaction**; a course whose last offer is removed cannot be claimed by any branch
  manager. To delete their own course a branch manager, in one transaction, bumps its
  `version` (the optimistic-lock update, which makes the row written by this transaction),
  removes the offer and deletes the course; otherwise the owner does it. Everyone else is
  denied. Fees stay owner-only.
- **"Written by this transaction"** is `app_xact_wrote(xmin)`: true when a stored row's
  `xmin` is the current top-level transaction id. It grants short-lived rights (a guardian
  before its first link, a course before its first offer, an import job while it is being
  committed or undone). It fails closed: rows written inside a savepoint carry the
  subtransaction's id, so **these flows must not be wrapped in a nested `tx.transaction()`**
  inside `withTenant`. It is evaluated on stored rows only; the new row of an `INSERT` or
  `UPDATE` has no `xmin` when policies check it, so helpers look up the stored row instead.
- An agreed price is changed by inserting the next `enrolment_price` revision; trigger
  `enrolment_price_revision_guard` allows revision > 1 only for the owner (`defaults.md` #21)
  and only consecutively. The reason goes to `audit_log`. Price rows are removed only with
  their enrolment (cascade).
- **Deleting an enrolment** is allowed to the owner. Other student-records roles may delete
  an imported row (`source = 'import'`) only while undoing its import (`defaults.md` #18,
  issue #31): its job, at the same branch, was set to `undone` **by the current
  transaction**, and its highest price revision is 1 (a price changed by hand is a used
  record; the check reads `NULL`, i.e. refuses, for a caller who cannot read prices).
  Otherwise deleting and re-entering an enrolment would reset its agreed price to a fresh
  revision 1 and bypass #21, or erase the owner's revision.
- **Import job life cycle** (trigger `import_job_status_guard`). Slice A's commit sets the job
  to `committed` first and then writes its students, guardians and enrolments in the same
  transaction; the database stamps `committed_at`/`committed_by`. An enrolment with
  `source = 'import'` is accepted only from a job at the same branch committed by the current
  transaction (trigger `enrolment_import_job_guard`), so no one can label a hand-entered row
  as imported. Afterwards a committed job is frozen except for the move to `undone`, which
  only the owner, a branch manager or sales may make (issue #31; accountant, HR and teachers
  cannot), changes nothing else and is stamped `undone_at`/`undone_by`. Undo runs in one
  transaction: set `undone`, then delete the job's rows. `undone` is final. A committed or
  undone job stays in the history; only the owner deletes it.
- **Revision 1 is not checked against the fee** (N4 of the #51 review). The database cannot
  tell a promotion (slice D, `applyPromotions`) or an imported price from a free-typed one, so
  slice A must default revision 1 to the course fee at the branch (`listCourses`) and accept
  another amount only from `quotePrice`/`applyPromotions`, an import row, or the owner. Until
  discount approval exists, a non-owner entering a price other than the fee is an
  application-level rule, tested in slice A. **This rule is mandatory, not a nicety:** a
  records role may cancel an enrolment (status) and enrol the student again, and undo an
  import and enter its rows again, so revision 1 of the new enrolment is the only place where
  a non-owner could set an arbitrary price. Slice A must enforce "revision 1 = course fee
  unless a promotion, an import row or the owner says otherwise" in its server action and
  cover cancel-and-re-enrol and undo-and-re-enter with tests.
- **An enrolment is made at the student's own branch** (`00-overview`: each student belongs
  to one branch; moving branch is a transfer). Trigger `enrolment_student_branch_guard`
  checks it on insert, under the caller's policies, so a branch-1 user cannot enrol a branch-2
  student either. It is not a composite foreign key on `(tenant_id, student_id, branch_id)`:
  a transfer moves the student, and past enrolments keep the branch where they were sold and
  paid, so finance per branch does not change after the fact (`defaults.md` #39).
- **Import rows** carry their job's branch: `import_row_job_fk` is on
  `(tenant_id, import_job_id, branch_id)`.
- **Guardians are scoped through students** (`defaults.md` #38). A guardian row is
  tenant-level (siblings in different branches share one), but staff see, edit and delete a
  guardian only while it is linked to a student they can see. A guardian with no link at all
  is reached only by the owner and by the transaction that wrote it
  (`app_can_see_unlinked_guardian(id)`), so a guardian created just before its first link is
  visible to `INSERT ... RETURNING`, but one left without a student by an unlink or a student
  deletion is not visible to every branch's staff.
  `student_guardian` and `consent_record` follow the student's branch. Three
  `SECURITY DEFINER` helpers answer what the invoker cannot: `app_guardian_is_unlinked(id)`,
  `app_can_see_unlinked_guardian(id)` and `app_find_guardian_by_phone(phone)`, the last an exact match on a normalised phone for the
  student-records roles that returns `(id, full_name)` of at most one guardian. Slice A uses
  it for duplicate matching (`defaults.md` #16) and before creating a guardian, then links the
  existing guardian to its own student (the foreign key check needs no visibility), after
  which the guardian is visible. Slice A **must** write an `audit_log` entry for every call
  of `app_find_guardian_by_phone` that returns a guardian (who looked up which phone, and
  whether the guardian was already visible to them), and **should** rate-limit it per user
  (it confirms whether a phone belongs to a parent of the center). The scoping policies are declared `TO iem_app`
  so the definer functions (owned by `iem_owner`) are not bound by them; the tenant and
  student-records policies still apply inside them. Unlinking a guardian's last student
  should delete the guardian in the same transaction unless consent or a portal account
  refers to it; such a guardian is then visible to the owner only (it can still be found by
  exact phone and linked again).
- **Consent rows name a linked guardian.** Checked when the row is written, not with a foreign
  key to `student_guardian`, so unlinking a parent later does not need the consent history to
  be deleted or rewritten.
- **Sign-in tables** (`0004`). `one_time_code` is reachable only without a signed-in user, so
  no staff role reads parents' phones or code hashes there. `code_hash` must be a keyed hash,
  HMAC-SHA256 with a server secret from the environment over tenant id, phone and code: a
  plain hash of a 6-digit code is reversed by trying a million values (requirement for #42 and
  #43). `session` rows are reachable without a user (the cookie lookup at sign-in and on each
  request) or by their own user; the owner may also read and delete other staff sessions
  (ending them when an account is disabled, `0004` §1) but never insert or update one, so no
  signed-in user can mint a session for someone else. Portal accounts and their student links
  are read before sign-in, and the only write allowed then is `last_sign_in_at` (trigger
  `portal_account_pre_sign_in_guard`); creating or linking accounts is staff work, limited to
  accounts whose student or guardian the staff member can see.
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

- **v1 schema gaps** (`0005`, issue #49): closed in `0004_schema_v2_records` (updated_at
  trigger, `version`, `tenant_setting.created_at` and its `updated_by` index).
- **`system` actor in `RequestContext`** (architect, before the first pg-boss job merges;
  `0006` §4; issue #50): jobs currently reuse the pre-sign-in shape (`userId: null, role: null`). Add an
  actor type (`user`/`system`/`platform`/`anonymous`), `app.actor_type` and its helper, and
  the `system` grants in the write helpers (commission accrual). The same change narrows the
  "no user in context" clauses of `user_credential`, `session`, `one_time_code`,
  `portal_account` and `portal_account_student` to the `anonymous` actor (`0008`).
- **Portal code must not reuse the `userId = null` shape.** That shape is the sign-in context:
  it reads every credential, session, one-time code and portal account of the center. A
  signed-in parent or student running with it would see other families' rows. Until
  `app.actor_type` and the portal context exist (#50, #43), portal pages after sign-in wait
  for that context instead of running with `userId: null`; the sign-in flow itself is the only
  portal code that uses the pre-sign-in context.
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

Closed: `tenant_domain` enumeration (issue #4): the app's table grant was revoked and replaced
by `resolve_tenant()` in `drizzle/0002_resolve_tenant.sql`.
