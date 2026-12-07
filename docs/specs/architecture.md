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

Migration `0004_auth_sessions` (design in `0004-auth`):

- `app_user` gains `password_changed_at` and `disabled_at`. `password_hash` (argon2id PHC
  string, nullable until a password is set) and the per-tenant unique, lowercase `email`
  exist since v1. CHECK `app_user_disabled_at_check`: `disabled_at` is set if and only if
  `status = 'disabled'`, so deactivation sets both in one update.
- `session`: `token_hash bytea` PK (`sha256(token)`, 32 bytes; the token itself is never
  stored), `tenant_id`, `user_id` (composite FK to `app_user`, `ON DELETE CASCADE`),
  `created_at`, `last_seen_at`, `idle_expires_at`, `expires_at` (CHECK `idle_expires_at <=
  expires_at`), `ip inet`, `user_agent` (at most 256 characters), `auth_method` (CHECK, only
  `'password'` for now; the portal adds `'one_time_code'` and `'portal_link'` from
  `SIGN_IN_METHODS` with a migration). Indexes: `(tenant_id, user_id)` for "end all sessions
  of a user", `(tenant_id, idle_expires_at)` for cleanup.
- `login_attempt`: `bigint` identity id, `tenant_id`, `email_hmac bytea` (HMAC-SHA256 of the
  normalised email, 32 bytes; no plain email), `ip inet`, `success`, `reason` (null on success,
  otherwise one of `SIGN_IN_FAILURE_REASONS` in `src/lib/audit/actions.ts`; adding a reason
  needs a migration), `created_at`. Indexes: `(tenant_id, ip, created_at)`,
  `(tenant_id, email_hmac, created_at)` for the 15-minute counts, `(tenant_id, created_at)`
  for the 30-day cleanup.
- **RLS is tenant-only on both** and forced. Sign-in and the per-request session lookup run
  in `withTenant` with the tenant from the host and no user (`userId: null`). Any context of
  the center, including this pre-sign-in one, can therefore read every session row of that
  center. That is intended: finding a session needs the cookie token, which is not stored, and
  a `token_hash` cannot be turned back into a cookie. Sessions are not limited to their own
  user because an owner must end another user's sessions on deactivation. Application code
  reads sessions only through `src/lib/auth/` and never returns `token_hash` to a client.
- **Grants for `iem_app`:** `session` `SELECT, INSERT, DELETE` plus `UPDATE (last_seen_at,
  idle_expires_at)` only, so a session's user, expiry and method cannot change after
  insert; `login_attempt` `SELECT, INSERT, DELETE` (cleanup), no `UPDATE` and no `UPDATE`
  policy.
- Exceptions to `0005`, on purpose: `session` has no `updated_at`/`version` (it is never
  edited through a form; `last_seen_at` is its update time), and its primary key is the
  global `token_hash` rather than a per-tenant key (a random 32-byte digest; lookups still
  pass through the tenant policy).
- **Not yet:** `session.portal_account_id` (exactly one of `user_id` / `portal_account_id`).
  It is added with the portal story, once `portal_account` exists; `user_id` becomes nullable
  then with a CHECK. Until then every session belongs to a staff user.
- Seed: every staff user of the two fake seed centers has the password `MatKhauMau#2026`
  (`SEED_PASSWORD` in `scripts/db/seed-data.mts`), plus one unusable session and one failed
  attempt per center so the isolation suite has rows in both tables. Because that password is
  public, `pnpm db:seed` and the `pnpm test:db` setup refuse any database host but
  `localhost`, `127.0.0.1`, `::1`, the compose service `db` or a Unix socket, unless
  `ALLOW_FAKE_SEED=1` (`scripts/db/seed-guard.mts`).
- **How attempts are counted** (`src/lib/auth/sign-in.ts`): one transaction takes
  `pg_advisory_xact_lock` on the (center, email digest) and (center, IP bucket) keys in
  ascending order, counts recent failures and, when under the limit, inserts the attempt as a
  provisional `wrong_password` failure before the password is checked; parallel requests
  therefore cannot all get a password check. After the check, the provisional row is deleted and
  the final row (real reason, or success) inserted in one transaction (no `UPDATE` needed). IP
  bucket: the IPv4 address, or the IPv6 `/64` (IPv4-mapped addresses on their own). A success
  clears earlier failures for its email (only failures after the last success count), never for
  its IP bucket.

#### Known limits (sign-in, accepted for the pilot)

- **Anyone can keep an account rate-limited** by sending wrong passwords for its email (5 per
  15 minutes per email). There is no permanent lockout by design, so the cost is a delay, and
  the owner can see the attempts in the audit log. Revisit with per-account CAPTCHA or a
  trusted-device exception if it is abused.
- **Refused attempts write rows** (`login_attempt` and `audit_log`), so a flood of refused
  requests grows both tables until the 30-day cleanup. Consider sampling or aggregating refused
  attempts later, together with an edge rate limit at the front proxy.
- **The app role can read every session's IP and user agent in its center** (tenant-only RLS on
  `session`, see above). Application code never exposes them; tighter options for later are
  column grants or a `SECURITY DEFINER` lookup by token hash.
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
| **Platform** (architect + platform-engineer) | `tenant` (v1), `tenant_domain` (v1), `branch` (v1), `app_user` (v1), `user_branch` (v1), `tenant_setting` (v1), `audit_log` (v1), `session` and `login_attempt` (#5, written only by `src/lib/auth/`), message queue and send log (integrations) | `getTenantSettings`, `listBranches`, `getAllowedBranchIds`, `writeAudit` |
| **A – Records & money** | `student`, `family`/`guardian`, `student_guardian`, `consent_record`, `import_job`, `import_mapping`, `course`, `course_fee` (list prices; see `defaults.md` #36), `enrolment`, `enrolment_price` (restricted), `enrolment_discount` (restricted), `payment_schedule`, `payment`, `receipt`, `refund` (restricted), `transfer`, `pause` | `getStudent`, `listActiveEnrolments` (no prices; usable by teachers and HR), `getTuitionStatus` (restricted), `recordPayment` |
| **B – Student care & portal** | `syllabus`, `syllabus_lesson`, `attendance`, `absence_report`, `lesson_report`, `exercise`, `homework_submission`, `assessment`, `makeup_credit`, `renewal`, `portal_account`, `portal_account_student` | `getAttendanceForSessions`, `getSessionsTaught`, `listMakeupCredits` |
| **C – Schedule & teachers** | `room`, `room_booking`, `holiday`, `class`, `class_pattern`, `class_enrolment`, `class_session`, `waiting_list_entry`, `teacher`, `teacher_branch`, `teacher_availability`, `leave_request`, `leave_request_part`, `substitution`, `teacher_busy_slot` (projection), `payroll_period`, `pay_rate`, `pay_statement` and `pay_statement_line` (restricted, per branch) | `listSessions`, `checkClashes` (center-wide), `getTeacherTimetable`, `getPayStatement` (restricted) |
| **D – Growth & owner** | `lead`, `lead_stage_event`, `lead_source`, `referral`, `promotion`, `voucher`, `discount_request` (see `defaults.md` #36), `commission_rule` (see `defaults.md` #36), `sales_target`, `commission_statement` and `commission_line` (restricted, per branch) | `quotePrice`, `applyPromotions`, `getCommission` (restricted); the owner dashboard reads only through other slices' functions |

Notes on the hub:
- A **lead is a `student` row in an early status** (owned by A). Slice D owns the lead
  pipeline data (`lead`, stage events, source) keyed by `student_id`, so history is kept
  when the lead enrols.
- **Enrolment stores its own agreed price and applied discounts** (A), in the restricted
  side tables `enrolment_price` (1:1) and `enrolment_discount`, so `enrolment` itself stays
  readable by teachers and HR. D computes prices and discounts through
  `quotePrice`/`applyPromotions`; A persists the result. Fee changes never rewrite existing
  enrolments. The architect confirms this split when migrating slice A's first enrolment story.
- **Class sessions** (C, table `class_session`, so it does not clash with the auth `session` table in `0004`) are generated from a class's weekly pattern and linked to `syllabus_lesson`
  (B) by id; B reads sessions through C's functions.

## 5. Open items

- **v1 schema gaps** (follow-up migration, architect, before the first slice edit screen
  merges; `0005`): shared `BEFORE UPDATE` trigger for `updated_at` (nothing sets it on update
  today), `version integer` on form-edited tables for optimistic locking,
  `tenant_setting.created_at`, and an index on `tenant_setting (tenant_id, updated_by)`.
- **`system` actor in `RequestContext`** (architect, before the first pg-boss job merges;
  `0006` §4): jobs currently reuse the pre-sign-in shape (`userId: null, role: null`). Add an
  actor type (`user`/`system`/`platform`/`anonymous`), `app.actor_type` and its helper, and
  the `system` grants in the write helpers (commission accrual).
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
