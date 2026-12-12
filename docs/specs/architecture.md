# Architecture: tenancy, request context and module boundaries

Owner: `architect`. Changes to this file, `src/db/schema.ts` and `drizzle/` go through the architect.
Decision records:
- `docs/decisions/0003-tenancy-and-database-access.md` – tenancy enforcement, roles, `withTenant`, driver, migrations
- `docs/decisions/0004-auth.md` – sessions and authentication
- `docs/decisions/0005-schema-conventions.md` – ids, naming, time, money, enumerations, archival, indexes, custom fields
- `docs/decisions/0006-rls-policies-restricted-data-and-jobs.md` – policy templates, restricted figures, cross-branch projections, jobs, platform access, isolation-test obligations
- `docs/decisions/0007-api-conventions.md` – Server Actions vs Route Handlers, errors, pagination, wire formats, idempotency
- `docs/decisions/0009-message-channels-and-deploy-env.md` – `DEPLOY_ENV`, `OTP_CHANNEL`, one-time code channel adapter, fake outbox, message send log
- `docs/decisions/0010-portal-sign-in.md` – portal sign-in: eligibility, accounts created at sign-in, one-time code rules, portal sessions
- `docs/decisions/0011-message-queue-and-templates.md` – pg-boss queue, message, templates and settings, enqueue by staff, signed portal links, `message_send_log` for one-time codes only; amended for #80: the worker's render read path, fan-out of student requests to guardians (`forwarded`), the worker shares `iem_app` and the pg-boss grants plan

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

Some scoping policies are declared `TO iem_app` (guardian and student-link scoping, the
student-records restrictions on `student`, `guardian`, `student_guardian` and
`consent_record`, the staff-only writes on portal accounts and links, and the teacher
restriction on rosters, §4), so that `SECURITY DEFINER` helpers owned by `iem_owner` are not
bound by them. Where the owner role needs its own limits, they are separate policies declared
`TO iem_owner` (portal sign-in, `0009`, ADR `0010`). A policy declared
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
| `app.actor_type` | `app_current_actor_type()` | `user`, `anonymous`, `system` or `platform` (`0006` §4, issue #50). The helper returns NULL when the value is missing or does not fit `app.user_id`/`app.role` (a `user` has both, every other actor neither) or, for `anonymous`, when `app.branch_ids` is not empty. |
| `app.user_id` | `app_current_user_id()` | Signed-in staff user, `''` before sign-in. |
| `app.role` | `app_current_role()` | Staff role, `''` before sign-in. |
| `app.branch_ids` | `app_current_branch_ids()`, `app_branch_allowed(uuid)` | Comma-separated uuids of branches the user may access. Since `0008`, `app_branch_allowed` is also false when `app_current_actor_type()` is NULL, so an inconsistent context reads no branch-scoped row. |

```ts
import { withTenant, type RequestContext } from "@/db";

const ctx: RequestContext = { tenantId, userId, role, branchIds }; // actorType "user" by default
const branches = await withTenant(ctx, (tx) => tx.select().from(branch));
```

**Actor types** (`RequestContext` in `src/db/context.ts`, a union on `actorType`):

| `actorType` | `userId` / `role` | `branchIds` | Built by | Reaches |
|---|---|---|---|---|
| `user` (may be omitted) | both set | the user's branches (all for owners) | auth layer (`requireStaff()`) | what the role allows |
| `anonymous` | null | `[]` (enforced) | `anonymousContext(tenantId)`: login page, sign-in lookup, invite and reset flows, portal sign-in and the portal session check | sign-in tables (`user_credential`, `session`, `one_time_code`, `portal_account`, `portal_account_student`, `login_attempt`, `code_check_failure`, §4; `portal_link_token` only through `app_portal_link_redeem` and the cleanup delete since `0040`; `password_reset_token` and `password_reset_request` only through the `app_password_reset_*` definers of `0114`, `tenant_id` readable for counts) and tenant-level rows except `teacher` and `course` (none) and `tenant_setting` (the portal's keys only, `app_setting_portal_readable()`, `0129`; the portal's definers run as the owner role and still read them); a queued `password_reset` `staff_message` only through `app_password_reset_request` (`0114`); no branch-scoped rows and no student, guardian, link or consent rows; the portal sign-in functions (`app_portal_*`, below) |
| `system` | null | every branch of the tenant | `withSystemActor(tenantId, fn)`: background jobs | tenant- and branch-level rows; **no** sign-in tables (portal links only through `app_portal_link_create`, `0040`), no student records, tuition or schedule writes (no role); reads, inserts (fan-out to guardians, ADR `0011` §3a) and updates `message` (the queue worker) and calls `app_message_recipient` (`0030`), `app_message_render_values` and `app_message_family_guardians` (`0033`), `app_portal_link_create` and `app_tenant_subdomain` (`0040`); reads, inserts and updates `staff_message` and calls `app_staff_message_recipient` (`0112`, the staff email worker) and `app_password_reset_mint` (`0114`, the reset link minter); reads, updates or deletes no `portal_link_token` row itself (only `app_portal_link_create`, as the owner role, ends a message's earlier links); commission and other helpers that name `system` (§5) |
| `platform` | null | – | not yet: `withTenant` throws (placeholder, `0006` §5) | – |

- A context with `userId: null` **must** say `anonymous` or `system`; there is no implicit
  "no user" shape, so a job can never run as a sign-in lookup.
- `withSystemActor(tenantId, (tx, ctx) => ...)` opens one transaction as `system`, checks the
  tenant is `active` (else `TenantNotActiveError`) and loads every branch of the tenant into
  the context. Jobs requested by a user (`requestedBy`) instead load that user's current role
  and branches and use `withTenant` with a `user` context (`0006` §4). Audit entries written
  in a system transaction default to `actor_type = 'system'`.
- **Tenant fan-out**: the scheduler gets the ids of active centers with
  `listActiveTenantIds()` from `@/db/platform` (importable only from `src/jobs/`, eslint). It
  calls `app_active_tenant_ids()` (`SECURITY DEFINER`, pinned `search_path`, `EXECUTE` to
  `iem_app`), which works only for the `system` actor **with no tenant context** (refused
  inside `withTenant` and for every other actor), returns ids only, and reads each tenant's
  status in that tenant's own context, like `resolve_tenant()`. The app still has no
  privilege on `tenant_domain`. A tenant without a subdomain row is not served and not listed.
- The context is validated with zod (`requestContextSchema`): uuids only, known roles, and
  the user/role/actor combination above. Malformed values never reach SQL.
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
  `@/db` only. ESLint also forbids, in `src/` outside `src/db/` and in `scripts/`, any string
  that calls `set_config`/`current_setting` or names a context setting (`app.role`,
  `app.<name>_id`, `_ids`, `_type`): only `src/db` sets the context (`0006` Consequences).
  `src/db/lint-guard.test.ts` fails if the rule is removed. DB tests may set them on purpose.
- Platform/provisioning code that runs as `iem_owner` also uses `withTenant` (see
  `scripts/db/seed-lib.mts`); there is no "see everything" path.
- **Portal sign-in** (issue #43, ADR `0010`, `drizzle/0009_portal_sign_in.sql`): parents and
  students sign in in `anonymousContext(tenantId)`, which gained no direct access. It calls
  three `SECURITY DEFINER` functions (pinned `search_path`, `EXECUTE` to `iem_app` only,
  refused unless the actor is `anonymous` with a tenant):

  ```sql
  app_portal_sign_in_eligible(p_phone text) RETURNS boolean
  app_portal_open_account(p_one_time_code_id uuid)
    RETURNS TABLE (outcome text, portal_account_id uuid, kind text, student_ids uuid[],
                   phone_moved boolean, previous_phone_masked text, detached_account_id uuid)
    -- outcome: 'signed_in' | 'not_eligible' | 'account_disabled' | 'phone_conflict'
    -- last three (0010): for the portal.phone_moved / portal.account_detached audit entries
  app_portal_account_student_ids(p_portal_account_id uuid) RETURNS uuid[]
  ```

  `app_portal_open_account` only accepts a `portal_sign_in` code created by an earlier
  transaction (`created_at < now()`), with a guess counted (`attempts >= 1`) and consumed by
  the calling transaction (`consumed_at = now()`); the trigger `one_time_code_guard` keeps code
  rows from being written in that state directly. It takes the phone from that row, creates
  or reuses the holder's account (moving it to the holder's current phone when staff changed
  that phone, which ends the account's sessions), stamps `last_sign_in_at` and syncs the
  account's student links. Since `0010_portal_sign_in_hardening` (issue #64) it reports such a
  move (`phone_moved`, `previous_phone_masked`) and, when the phone is held by another
  holder's stale account (that holder no longer has the phone on record), detaches that
  account (phone NULL, sessions deleted; `detached_account_id`) instead of answering
  `phone_conflict`. The app audits both (ADR `0010`).
  `app_portal_account_student_ids` is called on every portal request; an empty array ends the
  session. A signed-in parent or student is **not** a request context yet (§5): portal pages
  use these results only, never the anonymous context for family data.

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
  (transfers, clash checks across branches). Reads are tenant-wide; since `0118` (#77) the
  writes of `app_user` and `user_branch` are restricted (owner only; the teacher-profile sync of
  HR and branch managers for `user_branch`), see "Migrated: staff invitations and user
  administration" below.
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
  function can answer one narrow question past it (guardian lookup by phone, names on a
  teacher's session roster, §4).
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

Restricted entries (migration `0034_audit_restricted_read`, issue #227): entries whose metadata
carries a tuition, pay or commission figure are read only by that family's readers (`0006` §2).
`app_audit_action_category(action)` is the one SQL list (today: `course.fee_changed`,
`enrolment.created`, `payment.recorded`, `payment.voided`, all `tuition`), mirrored by
`AUDIT_RESTRICTED_ACTIONS` in `src/lib/audit/actions.ts`; the RESTRICTIVE policy
`audit_log_restricted_read` hides them from teacher, HR, portal, anonymous and system contexts.
A new action whose metadata has a money key (`...Vnd`) or a figure-like key must be classified
(unit test `src/lib/audit/actions.test.ts`) and needs a migration. Details in §4. Since `0079`
there is a fourth family, `promotion` (owner only; `promotion.*` entries carry a promotion's value
and have no branch).

Data migrations on `audit_log` must lift `FORCE ROW LEVEL SECURITY` for their UPDATEs inside
the migration transaction (`NO FORCE` ... `FORCE`): the owner role is subject to RLS too, and
without a tenant context its UPDATEs silently match no rows.

### Sign-in tables (issue #5)

Staff sign-in uses tables from two migrations: `0004_schema_v2_records` (`session`,
`user_credential`, `one_time_code`; design in `0004-auth` and `0008`) and
`0006_auth_sessions` (`login_attempt`, plus two checks and a narrower grant on `session`).

- **Credentials** live in `user_credential` (`0008`): `password_hash` (argon2id PHC string)
  and `password_changed_at`; a user without a row cannot sign in with a password.
  `app_user.status` is the single account-status column (no `disabled_at`); when and by whom
  an account was disabled is an audit entry. Sign-in reads `app_user` and `user_credential`
  in the same pre-sign-in `withTenant(anonymousContext(tenantId))` transaction.
- **`session`** (TypeScript `authSession`, table from `0004`): `token_hash text` PK is
  `sha256(token)` as 64 lowercase hex characters (CHECK `session_token_hash_check`, `0006`);
  the token itself is never stored. `user_agent` at most 256 characters (CHECK
  `session_user_agent_check`, `0006`), `ip text`. Exactly one of `user_id` /
  `portal_account_id`; staff sign-in writes `user_id` with `auth_method = 'password'`.
  RLS from `0004` (see the table in §4). `0006` narrows the app's `UPDATE` to
  `(last_seen_at, idle_expires_at)`, so a session's subject, expiry and method cannot change
  after insert; a new token means a new row.
- **`login_attempt`** (`0006`): `bigint` identity id, `tenant_id`, `email_hmac bytea`
  (HMAC-SHA256 of the normalised email, 32 bytes; no plain email), `ip inet`, `success`,
  `reason` (null on success, otherwise one of `SIGN_IN_FAILURE_REASONS` in
  `src/lib/audit/actions.ts`; adding a reason needs a migration), `created_at`. Indexes:
  `(tenant_id, ip, created_at)`, `(tenant_id, email_hmac, created_at)` for the 15-minute
  counts, `(tenant_id, created_at)` for the 30-day cleanup. RLS is forced: tenant policies
  from `0006`, plus a restrictive policy from `0008` limiting the table to the `anonymous`
  actor (attempts are written before anyone is known; no staff member or job reads them). Grants: `SELECT, INSERT, DELETE`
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
  use the same table with their own cookie (ADR `0010`). Since `0009` the audit metadata list
  `SIGN_IN_METHODS` equals `AUTH_METHODS` (`schema.ts` re-exports it), and portal sign-in is
  audited as `portal.sign_in`, `portal.sign_in_failed` and `portal.sign_out` (entity
  `portal_account`, masked recipient only). Portal sign-in does not write `login_attempt`; its
  send limits count `one_time_code` rows and its per-IP check limit counts `code_check_failure`
  rows (`0010`: `bigint` identity id, `tenant_id`, `ip inet NOT NULL` holding the IP bucket
  itself, CHECK `code_check_failure_ip_bucket_check`, `created_at`; indexes
  `(tenant_id, ip, created_at)` and `(tenant_id, created_at)`; anonymous actor only, `SELECT,
  INSERT, DELETE`; deleted after 24 hours by the anonymous cleanup), ADR `0010`.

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
- **`invited` users** are recorded as `account_not_active` (issue #54, `0042`), `disabled`
  users as `account_disabled`. The person signing in gets the same generic answer for both.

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
| **Platform** (architect + platform-engineer) | `tenant` (v1), `tenant_domain` (v1), `branch` (v1), `app_user` (v1), `user_branch` (v1), `tenant_setting` (v1), `audit_log` (v1), `user_credential`, `session`, `one_time_code` (auth, `0004`, `0008`), `login_attempt` (#5, `0006`), `code_check_failure` (#64, `0010`; sign-in tables written only by `src/lib/auth/`), `message_send_log` (#42, `0007`, ADR `0009`; one-time codes only, ADR `0011`), `message`, `message_template`, `message_template_default` (platform data), `message_setting`, `inbound_message`, `notification` (in-app notices to one staff login, ids only, no text; #104, `0106`; rows written only by `SECURITY DEFINER` functions and triggers of the slice whose event it is, read and marked read only by the recipient), `absence_conversation` (#115, `0063`; written by the inbound webhook and the AI worker as the `system` actor, resolved by staff; slice B reads them for absences), `portal_link_token` (#74, `0030`, ADR `0011`; written by the message queue and portal-link code of integrations, settings and overrides by the owner's settings screens), `staff_message` (#178, `0112`, ADR `0011` §9; emails to staff logins, written by the staff email worker of integrations as `system`, invitation requests by the owner (#77); the address is read at send time with `app_staff_message_recipient`), `password_reset_token`, `password_reset_request` (#179, `0114`, ADR `0004` §9; written only by the `app_password_reset_*` definers, called from `src/lib/auth/`), `staff_invitation_token` (#77, `0118`, ADR `0004` §10; written only by the `app_staff_invitation_*` definers and the resend and deactivation triggers), `active_student_count` (#182, `0121`; active students per branch and month for billing, written only by `app_usage_recalculate_month()` as the `system` actor; read by the owner and `system`), `signed_out_ip_hit` (#361, `0124`, ADR `0017`; platform-wide, no `tenant_id`: signed-out requests per client IP key across all centers, written only by `app_signed_out_ip_hit()` (anonymous actor of a center) and cleaned only by `app_signed_out_ip_cleanup()` (system, no tenant); called only from `src/lib/auth/`) | `getTenantSettings` (`src/lib/settings`, ADR `0013`), `listBranches`, `getAllowedBranchIds`, `writeAudit`, `enqueueMessage` (#80; slices queue messages only through it), `listMyNotifications` / `countUnreadNotifications` / `markNotificationsRead` (`src/features/notifications`, #104; in-app notices are written only by database definers, never by slice code), `getUsageSummary` / `listPlatformUsage` (`src/features/usage`, #182) |
| **A – Records & money** | `student`, `student_code_counter` (written by `app_next_student_codes()` only, `0012`), `family`/`guardian`, `student_guardian`, `consent_record`, `import_job`, `import_mapping`, `course`, `course_fee` (list prices; see `defaults.md` #36), `enrolment`, `enrolment_price` (restricted), `enrolment_discount` (restricted), `payment_schedule`, `payment`, `receipt`, `receipt_counter` (restricted, migrated `0032`, #72; payments, receipts and counters written only by `app_record_payment()` / `app_void_payment()` / `app_correct_payment()` (#86, `0041`)), `enrolment_overdue_state` (restricted; the oldest unpaid due date per enrolment, written only by the money-table triggers and the overdue job, `0073`, #257), `student_former_branch` (code and name at a branch the student left, finance roles of that branch only; written only by the `student_former_branch_track` trigger, `0060`, #167 QA), `student_leaving` (when, where and why a student left; student-records roles of the branch; written only by the `student_leaving_track` triggers, `0077`, #169; the students report also reads B's `renewal` (status and `renewed_enrolment_id` only) under row security), `refund`, `transfer_amount` (restricted), `transfer`, `pause`, `follow_up_task` (migrated `0050`, #114; refunds and transfers written only by `app_request_refund()` / `app_decide_refund()` / `app_transfer_enrolment()`, overdue tasks created and closed by `app_follow_up_overdue_sync()` (daily, full reconciler) and `app_follow_up_overdue_sync_enrolments()` (the enrolments a payment command changed; `0073`, #257); renewal tasks name a `renewal` (B) and are created by `app_renewal_sync()` and closed by `app_renewal_close_tasks()`, `0063`, #115) | `getStudent`, `listActiveEnrolments` (no prices; usable by teachers and HR), `getTuitionStatus` (`app_tuition_status`, restricted), `recordPayment`, `voidPayment` (#72, `0032`), `correctPayment`, `listEnrolmentPayments` (`app_enrolment_payments`, restricted; #86, `0041`), `getReceipt` (`app_receipt_detail`, restricted), `recordReceiptDownload` (#85, `0039`), `listTuitionLedger`, `tuitionLedgerTotals`, `exportTuitionLedger`, `recordLedgerExport` (`app_tuition_ledger`, `app_tuition_ledger_totals`, restricted; #89, `0044`), `getTuitionBreakdown` (`app_tuition_breakdown`), `listOverdue` (`app_tuition_overdue_page`, `0073`; figures `app_tuition_overdue`), `isPausedOn` (`app_enrolment_paused_on`, no money; for C's rosters and #124) (restricted unless noted; `0050`), `getPausePeriods` (`app_enrolment_pause_periods`, dates without the reason, any signed-in staff role; the only way other slices learn that an enrolment is paused; #123, `0054`), `listPauseReturns` (`app_pause_returns`, owner, branch manager, accountant; #123, `0054`), `getEarnedTuition` (`app_earned_tuition_inputs`, finance roles only: owner, branch manager, accountant; #124, `0052`; the dashboard and finance reports read earned and received-not-earned tuition only through it), `getEarnedTuitionMonths` (`app_earned_tuition_inputs_months`, same roles, several month ends in one query; #323, `0103`; any trend over month ends uses it, never a loop of `getEarnedTuition`), `getCashMonths` (`src/features/finance-reports/cash-service.ts`, the cash report's own aggregate per month and branch; #156) and `getDiscountMonths` (`src/modules/records/discounts.ts`, promotion discount lines per month and branch, defaults row 282; #156, reused by #166) (finance roles only) |
| **B – Student care & portal** | `syllabus`, `syllabus_lesson`, `attendance`, `absence_report`, `lesson_report`, `exercise` (migrated `0022`, #73), `homework_submission`, `makeup_credit`, `makeup_credit_withheld` (`0082`, #125; written only by `app_makeup_credit_sync_marks`; make-up scheduling `0132`, #126: B's `src/features/makeup-credits/scheduling.ts` books credits through C's `src/features/classes/makeup-places.ts` and `src/features/room-bookings/` functions, never by writing `class_enrolment` or `room_booking` itself), `renewal_rule`, `renewal`, `assessment` (migrated `0063`, #115), `class_assessment` (class test sheets, `0116`, #173; its results are `assessment` rows that copy it by composite key) (`0063`: renewals created only by `app_renewal_sync()` and, for students confirmed for a next-level class, `app_renewal_open_next_level()` (#146, `0125`), marked renewed by the `enrolment_renewal_match` trigger), `portal_account`, `portal_account_student` | `getAttendanceForSessions`, `getSessionsTaught`, `listMakeupCredits` (#125, `src/features/makeup-credits`; credits, withheld decisions and held counts under row security; the attendance save calls `app_makeup_credit_sync_marks`), `getSessionAbsences` (`app_session_absences`, #73), `getNextSessionDay` (`app_next_session_day`, #93), `getSessionsLeft` (`app_enrolment_sessions_left`, student-records roles; #115, `0063`; the renewal list and reminders read sessions left only through it), `listRenewals` (#127, `src/features/renewals`; renewals with their task, under row security); portal definers `app_portal_student_lessons`, `app_portal_student_lesson`, `app_portal_student_syllabus_progress` (#95, `0031`), `app_portal_absence_sessions`, `app_portal_record_absence` (#97, `0037`; the latter also writes the report's `absence_confirmation` messages), `app_portal_student_attendance`, `app_portal_student_makeup_credits` (#133, `0085`), `app_portal_student_assessments` (#174, `0116`); portal tuition, owned by A, read by B's portal page: `app_portal_student_tuition`, `app_portal_student_instalments`, `app_portal_student_payments` (#114, `0050`, extended `0119`), `app_portal_receipt_detail`, `app_portal_tuition_visible` (#132, `0119`); `app_class_assessment_sheet` (the score sheet, #173, `0116`) |
| **C – Schedule & teachers** | `room`, `room_booking`, `holiday`, `class`, `class_pattern`, `class_enrolment`, `class_session`, `waiting_list_entry` (student records, per branch; migrated `0087`, #116; offer and minimum alert `0122`, #145), `teacher`, `teacher_branch`, `teacher_availability`, `leave_request`, `leave_request_part`, `substitution` (log written only by the `class_session` trigger), `schedule_change` (append-only log of one-off moves, cancellations and added sessions, written by C's session-change service; #101, `0104`), `teacher_busy_slot` (projection; `teacher_availability`, `leave_request`, `leave_request_part`, `substitution`, `room_booking` migrated `0086`, #76; leave written only by `app_leave_request_submit()`), `payroll_period` (tenant-level, no figures), `pay_rate`, `pay_statement` and `pay_statement_line` (pay family, restricted, per branch; migrated `0087`, #116) | `listSessions`, `checkClashes` (center-wide; `src/features/clashes`, #100, `0092`), `moveSession` / `cancelSession` / `addSession` (#101, `0104`), `getNextLevelProposal` / `listNextLevelDue` / `confirmNextLevel` (#146, `0125`: the next-level proposal is computed on read; a confirmed one is a planned class with `class.preceding_class_id`, the only writer of that column, and its waiting list), `moveStudentToClass` / `previewStudentMove` / `listMoveTargets` (#144, `0120`: a student's place moves to another class of the same course; `class_enrolment.moved_from_id` links the two places; the only writer of that column), `listScheduleChanges` (the change log by branch and time; #139's parent messages read changes only through it); #139 (`0133`) gathers the log into `schedule_notice` / `schedule_notice_change` (Platform-written by the definer `app_schedule_notice_collect` for the `schedule.notices` job, branch-scoped) and marks the portal timetable through `app_portal_session_changes`, `getTeacherTimetable`, `getPayStatement` (restricted), `getMyPay` (`app_my_pay_statements`, `app_my_pay_statement_lines`: the signed-in teacher's own approved pay at every branch; #143, `0087`); `app_pay_rate_pick` (which rate applies to a session, invoker; #141 preview and #142 build, `0089`); `getLeaveParts` (`app_leave_request_parts`, #76: the whole request for the teacher, the owner and HR of the home branch); `previewLeaveSessions` (`app_leave_request_sessions`, #104, `0106`: the sessions a leave would cover, by branch), `leaveOverallStatus` (pure, `src/features/leave/rules.ts`; #105 reuses it); `listNeedsSubstitute` (`app_leave_needs_substitute`, #105, `0113`: sessions whose teacher is on approved leave and that have no substitute yet, derived; #106 and the owner dashboard read cover needs only through it) and `app_leave_part_sessions` (one leave part's sessions with the needs-substitute flag); `getAvailability`, `getAvailabilityGrid` (`src/features/availability`, #103; a teacher's ranges at other branches only through `app_teacher_availability_elsewhere`, `0105`); #170's finance report reads approved pay per month and branch from `pay_statement_line` under row security (pay family readers only), `app_pay_report_months` (teacher pay per month per branch, approved and draft; owner, branch manager, accountant, HR; the only way A's finance reports read pay, #170, `0099`) |
| **D – Growth & owner** | `lead`, `lead_stage_event`, `lead_source`, `lead_assignment_pointer` (written only by `app_lead_assign_round_robin()`), `promotion`, `promotion_branch`, `promotion_course` (promotion family; migrated `0051`, #75), `referral`, `voucher`, `enrolment_gift`, `discount_request` (see `defaults.md` #36), `commission_rule` (see `defaults.md` #36), `sales_target`, `commission_statement` and `commission_line` (commission family, per branch; migrated `0055`, #117; lines written only by `app_commission_accrue_pending()`), `commission_accrual_job` (outbox, `0032`, #72: written only by slice A's payment functions, completed by D's `system` job, `0055`) | `quotePrice` and `priceDecision` (#111, `0084`; slice A's `createEnrolment` writes the lines), `applyPromotions`, `listApplicablePromotions` (`app_promotions_applicable`, the only way other slices and #111 list today's offers; #110, `0079`), `getCommissionSummary`, `listCommissionLines` (restricted; #152), `listUnassignedPayments` (owner, branch manager, accountant; #152, `0064`), `getSalesLeaderboard` (`app_sales_leaderboard`, ranks without amounts for sales; #164, `0055`); `listSalesTargets` (restricted like commission; #150, `0075`, `src/features/sales-targets`); lead history through `app_lead_move` / `app_lead_assign` (#75); slice A writes `enrolment_discount` lines (A's table) from D's quote; the owner dashboard reads only through other slices' functions (money section #156: `getEarnedTuitionMonths`, `getCashMonths`, `getDiscountMonths`, `listOverdueFigures`; §4 "Planned: owner money overview"), `app_commission_report_months` (commission per month per branch, approved, draft and not yet filed; owner, branch manager, accountant; the only way A's finance reports read commission, #170, `0099`) |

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
- **Class sessions** (C) are stored in `class_session`. Decided by the architect with issue
  #26: the name avoids the auth `session` table (`0004`); in TypeScript the tables are
  `classSession` and `authSession`, and the `class` table is `schoolClass` (`class` is a
  reserved word in TypeScript, not in PostgreSQL). Sessions are generated from a class's
  weekly pattern and linked to `syllabus_lesson` (B) by id; B reads sessions through C's
  functions.

### Contract: Calendar (#140, no migration)

Slice C's staff weekly calendar of one branch and week, read only (`src/features/schedule/`).
No table, policy or function is added: it reads `class_session`, `class`, `room`, `teacher`,
`teacher_branch`, `room_booking`, `holiday` and `teacher_busy_slot` under the caller's row security.

```ts
getWeeklyCalendar(tx, ctx, { branchId, weekStart /* any local date; its Monday is used */, view: "room" | "teacher" | "class" }): Promise<Result<WeeklyCalendar>>
// WeeklyCalendar = { branchId, view, weekStart, timeZone, closedDays: string[], canPlan: boolean, rows: CalendarRow[] }
// CalendarRow = { id, label, sublabel, items: (session | booking | busy)[] }   // items carry local date and HH:mm
```

- **Who:** permission resource `schedule_calendar` (read only): owner, branch manager, sales,
  accountant and HR for the branches they hold; a teacher is refused (403, audited; their week is
  the teacher timetable). `canPlan` is `can(write, classes, branch)` (owner, branch manager, sales):
  the page then opens the #101 session editor from a session; everyone else gets a read-only detail.
  The editor's own service and the database check the write again.
- **Rows by view:** room: the branch's rooms (an inactive one only when used) with the sessions in
  them, a line for sessions without a room, and booked room bookings (#107). Teacher: the active
  teachers of the branch with the sessions they run (the substitute when there is one, otherwise the
  class teacher), the bookings they lead, and their time at other branches as `busy`. Class: the
  classes with a session in the week. Cancelled sessions stay, with their status.
- **Other branches (defaults row 35):** `busy` items come from `teacher_busy_slot` rows of the
  branch's teachers at a different branch (a session, a booking or an approved leave there), read
  as teacher, start and end only (the app has no grant on `source_type`/`source_id`). One slot can
  span days (a leave): the service splits it per local day (`daySegments`, `24:00` for a piece that
  continues). The class, room, branch name or reason are never selected. Same-branch busy slots are
  not read: the sessions and bookings are shown with their details.
- **Cost:** a fixed number of statements per view, whatever the number of sessions (no N+1):
  branch check, time zone, sessions (one join with class, room, teacher, substitute and an
  attendance `exists`), closed days, plus rooms and bookings (room view) or teachers, bookings and
  busy slots (teacher view). Grouping and layout helpers are pure (`calendar-rules.ts`).
- **Screen:** `/staff/schedule` (menu "Lịch học"), behind `FEATURE_WEEKLY_CALENDAR` (off: the section
  placeholder). A successful session change (#101) revalidates it.

### Migrated: records, portal identity and auth sessions (issues #25 and #49, `drizzle/0004_schema_v2_records.sql`)

| Table | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|
| `student`, `import_mapping`, `import_row` | branch | `app_can_see_student_records()`; on `student`, writes also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`); `student.branch_id` changes only inside `app_transfer_enrolment()` (trigger `student_branch_transfer_only`, `0067`) | S I U D |
| `import_job` | branch | `app_can_see_student_records()`; life cycle enforced by trigger `import_job_status_guard`; committed or undone jobs deleted by the owner only | S I U D |
| `guardian` | tenant | `app_can_see_student_records()`; only guardians linked to a student the caller can see; a guardian with no link only for the owner, the transaction that wrote it, and the undo of the import that created it (`0019`) (all `TO iem_app` since `0009`; the owner role: reads with a records role or as the anonymous actor, writes with a records role). Writes (INSERT, UPDATE, DELETE) also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`). | S I U D |
| `student_guardian` | tenant | `app_can_see_student_records()`; only links of students the caller can see (`TO iem_app`; the owner role as for `guardian`, `0009`). Writes (INSERT, UPDATE, DELETE) also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`). | S I D, U on `relationship`, `is_primary` (`0019`: a link moves only by delete and insert) |
| `consent_record` | tenant, append-only | `app_can_see_student_records()` (`TO iem_app` since `0009`; the owner role reads with a records role or as the anonymous actor, inserts with a records role); only students the caller can see; a named guardian must be linked to the student when the row is written. Inserts also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`) | S I |
| `guardian` | tenant | `app_can_see_student_records()`; only guardians linked to a student the caller can see; a guardian with no link only for the owner and the transaction that wrote it (all `TO iem_app` since `0009`; the owner role: reads with a records role or as the anonymous actor, writes with a records role). Writes (INSERT, UPDATE, DELETE) also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`). | S I U D |
| `student_guardian` | tenant | `app_can_see_student_records()`; only links of students the caller can see (`TO iem_app`; the owner role as for `guardian`, `0009`). Writes (INSERT, UPDATE, DELETE) also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`). | S I U D |
| `consent_record` | tenant, append-only | `app_can_see_student_records()` (`TO iem_app` since `0009`; the owner role reads with a records role or as the anonymous actor, inserts with a role that writes student records, or as the anonymous actor a `portal` row of an active guardian account for its own guardian, `0020`); only students the caller can see; a named guardian must be linked to the student when the row is written. Inserts also need `app_can_write_student_records()` (restrictive, `TO iem_app`, `0018`) | S I |
| `course` | tenant | reads: all staff, `system`; not the anonymous actor (restrictive `course_not_anonymous`, `TO iem_app`, `0129`; portal definers read it as the owner role); writes: `app_can_manage_course(id)` (defaults row 30) | S I U D |
| `course_branch` | tenant read | writes: `app_branch_allowed(branch_id)` and `app_can_manage_course(course_id)` | S I D |
| `course_fee` (one row per course and branch) | branch | read `app_can_read_tuition(branch_id)`; write `app_can_write_tuition(branch_id)` and owner only | S I U D |
| `student_former_branch` | branch (the branch left) | `app_can_read_finance(branch_id)` (owner, branch manager, accountant of that branch; restrictive SELECT `TO iem_app`, `0060`). Written only by the trigger `student_former_branch_track` on `student.branch_id` (SECURITY DEFINER, in the mover's context) | S |
| `enrolment` (no money) | branch | none for reads (teachers and HR list it); writes `app_can_see_student_records()`, inserts also `app_can_write_student_records()` (restrictive, `TO iem_app`, `0021`: not the accountant); DELETE owner only, or imported rows inside the transaction that undoes their import while the price is revision 1 and the row is unedited (`0019`); must be at the student's branch, and an imported row must come from a job committed in the same transaction (triggers); set to `finished` or `cancelled` only with its roster places closed (deferred constraint trigger `enrolment_roster_closed`, 23514 `enrolment_roster_open`, `0129`, #196, defaults row 320: no `class_enrolment` row of it with `left_on` NULL or after its end date at commit; `app_enrolment_end` closes them in the same transaction; fired by a status update only, so changing only `end_date` of an already finished or cancelled enrolment is not re-checked: no code does that today, the app role cannot write `end_date` and `app_enrolment_end` sets both in one statement, so a future writer of `end_date` on ended enrolments must set the status in the same statement or extend the trigger, #417) | S I D, U on `status`, `start_date`, `version`, `updated_at` |
| `enrolment_price` (restricted, append-only) | branch | read `app_can_read_tuition(branch_id)`; insert `app_can_write_tuition(branch_id)`; revision > 1 owner only; revision 1 of a manual enrolment: list price = current fee, agreed price = fee unless owner (`0021`) | S I |
| `portal_account` | tenant | `anonymous` actor: read, and UPDATE of `last_sign_in_at` only (trigger); staff: `app_can_see_student_records()` and the holder (student or guardian) visible; `system` none. Inserts by the app need a staff role (`TO iem_app`, `0009`); accounts are created at sign-in by `app_portal_open_account` (owner role), which may also move an account to its holder's current phone or detach (phone NULL, `0010`) an account whose holder no longer has its phone | S I U D |
| `portal_account_student` | tenant | `anonymous` actor: read only; staff: `app_can_see_student_records()` and the student visible; new links also need the account visible and the student in its family; `system` none (all `TO iem_app` since `0009`). Owner role (`portal_account_student_owner`): anonymous or a records role that sees the student, new links in the family only; the sign-in syncs links | S I D |
| `one_time_code` | tenant | the `anonymous` actor only (`0008` migration; was "no user in context") | S I U D |
| `session` | tenant | the `anonymous` actor, or the user's own rows; the owner may also read and delete other staff sessions | S I D, U on `last_seen_at`, `idle_expires_at` (`0006_auth_sessions`) |
| `user_credential` (`0008`) | tenant | the `anonymous` actor (sign-in, invite, reset) or own row only | S I U D |
| `app_user` (`0118`) | tenant read | writes (restrictive, `TO iem_app`): INSERT and DELETE the owner (`user` actor, role owner); UPDATE the owner, or the anonymous actor for `last_login_at` only (trigger `app_user_guard`, which also keeps `id`, `tenant_id`, `created_at`). Trigger `app_user_last_owner_guard` (every role): never zero active owners (23514, constraint `app_user_last_active_owner`, advisory lock per center). Trigger `app_user_status_effects` (definer): leaving `active` deletes the login's sessions; `disabled` or an email change ends its live invitation link | S I U D |
| `user_branch` (`0118`, `0130`) | tenant read | INSERT, DELETE (restrictive, `TO iem_app`): `app_user_branch_write_allowed(user_id, branch_id)` = the owner, or HR / a branch manager for a login with role `teacher` **linked to a teacher profile** (since `0130`, #370) at a branch they hold (teacher-profile sync, #36, #106); no UPDATE grant. Every other role and the `anonymous`, `system` and `platform` actors are refused (#196 AC1, tested in `tests/db/db-rule-hardening.test.ts`; a platform grant waits for the platform-admin issue, ADR `0006` §5) | S I D |
| `login_attempt` (`0006_auth_sessions`) | tenant | the `anonymous` actor only (restrictive policy `login_attempt_anonymous_only`, `0008` migration): no signed-in user and no `system` job reads or writes it | S I D |
| `code_check_failure` (`0010_portal_sign_in_hardening`) | tenant | the `anonymous` actor only (restrictive `code_check_failure_anonymous_only`), like `login_attempt`; IP buckets only (CHECK) | S I D |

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
- **"Written by this transaction"** is `app_xact_wrote(last_write_xact)` (changed in `0005`
  after the #51 review; `0004` compared the 32-bit `xmin`, which wraps around).
  `guardian`, `course` and `import_job` carry `last_write_xact xid8`, set on every INSERT and
  UPDATE by the trigger `<table>_stamp_write_xact` to `pg_current_xact_id()`, whatever the
  statement says; the function is true when a stored row's stamp equals
  `pg_current_xact_id_if_assigned()`. It grants short-lived rights (a guardian before its
  first link, a course before its first offer, an import job while it is being committed or
  undone). It fails closed: false for rows of other transactions, for rows not written since
  `0005` (no stamp), and when the transaction has written nothing yet. **Savepoints:** both
  sides use the top-level transaction id, so a row written inside a released nested
  `tx.transaction()` counts as written by the transaction (tested); a rolled-back savepoint
  takes its row versions with it. Still keep these flows in one `withTenant` transaction,
  since rights end with it. It is evaluated on stored rows only (USING, `OLD`, queries); the
  new row of an `INSERT` or `UPDATE` is checked before its stamp is stored, so helpers look
  up the stored row instead. A new table that needs this right adds the column and the
  stamping trigger.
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
- **Revision 1 of a manual enrolment is checked against the fee** (`0021`, issue #34, defaults
  row 21; replaces the application-only rule of N4 of the #51 review). Trigger
  `enrolment_price_fee_guard`: `list_price_vnd` must be the course's current `course_fee` at the
  enrolment's branch (NULL when there is none); a non-owner must insert `agreed_price_vnd` = that
  fee and cannot price a course without a fee; the owner sets any agreed price. Imported
  enrolments (`source = 'import'`) are not checked: their revision 1 comes from the file, or is
  added later by a tuition writer when the file had none (still an application-level rule).
  Since a non-owner can neither delete a manual enrolment nor choose its first price,
  cancel-and-re-enrol no longer lets them set a price. When slice D adds promotions and discount
  approval, this trigger must learn to accept their prices (a later migration).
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
- **Sign-in tables** (`0004`, narrowed by `0008_job_context_and_schedule_hardening`, #50).
  "Without a signed-in user" below means the `anonymous` actor: a `system` job has no user
  either but reaches none of these tables. `one_time_code` is reachable only without a
  signed-in user, so no staff role reads parents' phones or code hashes there. `code_hash` must be a keyed hash,
  HMAC-SHA256 with a server secret from the environment over tenant id, phone and code: a
  plain hash of a 6-digit code is reversed by trying a million values (requirement for #42 and
  #43). `session` rows are reachable without a user (the cookie lookup at sign-in and on each
  request) or by their own user; the owner may also read and delete other staff sessions
  (ending them when an account is disabled, `0004` §1) but never insert or update one, so no
  signed-in user can mint a session for someone else. Portal accounts and their student links
  are read before sign-in, and the only write the app may make then is `last_sign_in_at`
  (trigger `portal_account_pre_sign_in_guard`); creating or linking accounts directly is staff
  work, limited to accounts whose student or guardian the staff member can see. Since `0009`
  the portal sign-in also creates accounts and syncs their links, through
  `app_portal_open_account` only (ADR `0010`). A link
  (`portal_account_student`) also needs the student to be the account's family: the account's
  own student, or a student linked to the account's guardian in `student_guardian` (`0005`,
  #51 review), so staff cannot give a parent's account another family's child.
- Every table with `updated_at` has the trigger `<table>_touch_updated_at` calling the shared
  `app_touch_updated_at()` (`0005`); new tables add it in their migration and the DB suite
  fails if one is missing. Form-edited tables carry `version` (v1: `tenant`, `branch`,
  `app_user`, `tenant_setting`; v2: `student`, `guardian`, `course`, `course_fee`,
  `enrolment`, `portal_account`, `room`, `holiday`, `teacher`, `class`, `class_session`,
  `class_enrolment`, `attendance`); the application bumps it (`0005`, `0007`).
  `class_pattern` rows are edited through the class form and guarded by `class.version`.
- The DB suite also fails if a foreign key has no index whose leading columns are among the
  foreign-key columns (`0005` Indexes).
- Phones are stored in the form returned by `normalizeVnPhone()` (`src/lib/phone.ts`), checked
  by `CHECK (phone ~ '^0[0-9]{9}$')`; `guardian.phone` and `portal_account.phone` are unique
  per tenant.
- Slice A read functions for restricted money: `listCourses(tx, branchId)`,
  `listStudentEnrolments` (price is `null` where the role may not see it) and
  `contextCanSeeTuition(tx, branchId)` in `src/modules/records`.
- **Portal sign-in** (`0009`, ADR `0010`): the anonymous context still cannot read family rows
  or create accounts and links; `app_portal_sign_in_eligible`, `app_portal_open_account` and
  `app_portal_account_student_ids` (§2) do it as the owner role, bound by the `TO iem_owner`
  policies: `student_portal_sign_in` (permissive SELECT on `student` for the anonymous actor),
  `guardian_owner_*`, `student_guardian_owner_*`, `consent_record_owner_*` and
  `portal_account_student_owner`. Eligibility (lead or enrolled students; guardian: latest
  portal consent not withdrawn; student: portal access, own phone, adult or consent granted by
  a linked guardian) is in the internal helper `app_portal_eligible_students` and the phone
  resolution in `app_portal_resolve_phone`; neither is executable by the app.
- Not yet designed: a portal request context (parents reading their children's rows).
  Consent given in the portal goes through definer functions (`0020`, below). Teacher access to rosters is designed below.

### Migrated: schedule, rosters and attendance (issue #26, `drizzle/0005_schema_v2_schedule.sql`)

| Table | Owner | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|---|
| `room` | C | branch | writes: owner, branch manager | S I U D |
| `holiday` (`branch_id` NULL = whole center) | C | tenant read (all staff see every closure) | writes `app_can_write_holiday(branch_id)`: center-wide rows owner only; branch rows owner or branch manager of that branch (defaults row 20) | S I U D |
| `teacher` (profile; optional `app_user_id` with role `teacher`, unique per tenant) | C | tenant read (not the anonymous actor: restrictive `teacher_not_anonymous`, `TO iem_app`, `0129`) | writes `app_can_manage_teacher(home_branch_id)`: owner, HR, branch manager, of the home branch | S I U D |
| `teacher_branch` | C | tenant read | writes `app_can_manage_teacher(branch_id)` and `app_can_manage_teacher(<teacher's home branch>)` (owner, HR or home-branch manager, for their own branches; `0015`) | S I D |
| `class` | C | branch | teacher reads only classes they teach or have a session in; writes `app_can_plan_schedule()` (owner, branch manager, sales) | S I U D |
| `class_pattern` | C | branch | reads follow the class; writes `app_can_plan_schedule()` | S I U D |
| `class_session` | C | branch | teacher reads only sessions where they are teacher or substitute; writes `app_can_plan_schedule()`; the effective teacher may only mark it taught; to/from `taught`, any change to a taught session and deleting one: owner and branch manager only (#56) | S I U D |
| `class_enrolment` (roster) | C | branch | teachers read none (`TO iem_app`); writes `app_can_plan_schedule()`; since `0086` also one-day `makeup` and `trial` places (trial without an enrolment) | S I D, U on `joined_on`, `left_on`, `tag`, `version`, `updated_at` |
| `teacher_busy_slot` (projection) | C | tenant read | no app writes: only the `SECURITY DEFINER` sync triggers write it (#56; room bookings and leave parts since `0086`); since `0086` the app reads every column but `source_type`/`source_id` (defaults row 35) | S (column-level since `0086`) |
| `attendance` | B | branch | reads: student-records roles, HR (`0015`), teacher for own sessions (teacher or substitute); writes: effective teacher inside the attendance window (`0015`), owner, branch manager; delete: owner, branch manager; insert refused when the guard cannot see the session (#56) | S I D, U on `status`, `note`, `version`, `updated_at` |

**Teacher access (criterion 10, defaults row 23).** A teacher's context is the `teacher` role
plus the branches they teach at. `app_current_teacher_id()` maps the signed-in login to its
active `teacher` profile (NULL for any other role), and the policies compare it with
`class_session.teacher_id` / `substitute_teacher_id`:

- **Sessions:** a teacher reads only sessions where they are the teacher or the substitute
  (both see it; a substitute covering one session sees that session only). Classes and
  patterns follow: a teacher sees a class they are the class teacher of, or have a visible
  session in. Every other session of the center is visible only as busy time through
  `teacher_busy_slot` (teacher, branch, start, end; no class, room, student or leave data).
- **Rosters:** teachers read neither `class_enrolment` nor `student` (still
  `app_can_see_student_records()`). They get the roster of a session they may see from
  `app_session_roster(class_session_id)`, which returns only `class_enrolment_id`,
  `student_id`, `student_code`, `full_name`, `tag` (no phones, guardians, birth dates or
  prices). It is `SECURITY DEFINER`; to let it read names, the student-records restriction on
  `student` and the teacher restriction on `class_enrolment` are declared `TO iem_app`, like
  the guardian scoping policies. The definer is still bound by the tenant and branch policies
  and by the `class_session` teacher policy (declared for every role), so it returns nothing
  for sessions the caller cannot see and only students of the caller's branches. HR gets the
  names too since `0015` (#41 AC7); `app_class_roster` (below) serves a class's roster tab.
- **Attendance:** a teacher reads attendance of sessions they teach or substitute, and
  inserts or updates it only as the **effective teacher** (substitute if set, else teacher).
  The class teacher of a covered session reads it but cannot take its attendance. Owners and
  branch managers write any attendance of their branches (late corrections, defaults row 22);
  sales, accountant and HR do not write it (front desk is an open question in row 22).
- **Marking taught** (defaults rows 8 and 41, hardened by #56): the effective teacher may
  update their session's `status` from `scheduled`/`moved` to `taught` and nothing else
  (trigger `class_session_guard`); `taught_at` is stamped by the database. Otherwise only the
  **owner or a branch manager** may insert a taught session, move a session to or from
  `taught`, or change anything on a taught session (it is a pay record); sales plan only
  sessions that are not taught. Deleting a taught session is owner or branch manager only:
  the restrictive policy `class_session_taught_delete` hides taught rows from other deleters,
  and trigger `class_session_delete_guard` refuses deletes cascaded from `class` (cascades
  bypass RLS); deletes made through the owner login role (offboarding, seed) pass.
  **Tenant offboarding must connect as `iem_owner`, not as a Postgres superuser:** the
  trigger checks `pg_has_role(session_user, 'iem_app', 'MEMBER')`, which is true for every
  superuser, so a superuser without an owner or branch-manager context is refused on taught
  sessions like the app (fails closed; run it as `iem_owner` instead of weakening the check).
  `taught_at >= starts_at` (CHECK `class_session_taught_at_check`), so **a session cannot be
  marked taught before it starts**: slice B's `saveAttendance` may record attendance in the
  window before the start (defaults row 22) but marks the session taught only once
  `starts_at` has passed (the guard raises `check_violation` otherwise).
- **Context requirement (platform):** a teacher's `branchIds` must include every branch in
  their `teacher_branch` rows, or their sessions there stay invisible (branch policy). Until
  the user administration story syncs them, slice C adds the `user_branch` row in the same
  transaction as a `teacher_branch` row for a linked teacher (open item in §5).

**Integrity rules in the database.**

- Composite keys keep everything in one branch: a class's room (`class_room_fk`), a session's
  class and room, a pattern's class, a roster row's class **and** enrolment (`(tenant_id,
  enrolment_id, branch_id, student_id)` → `enrolment`, new key
  `enrolment_tenant_id_id_branch_id_student_id_key`), and attendance's session
  (`(tenant_id, class_session_id, class_id, branch_id)`) and roster row
  (`(tenant_id, class_enrolment_id, class_id, student_id)`).
- Triggers: `class_guard` (course offered at the branch, teacher teaches there),
  `class_session_guard` (teacher and substitute teach at the branch; teacher-only "taught"
  change; `taught_at` stamping), `class_enrolment_course_guard` (the enrolment's course is
  the class's course), `attendance_guard` (stamps `recorded_by`/`recorded_at` on insert and
  `updated_by` on every write; on insert the session is not cancelled and the roster row
  covers the session's local date), `teacher_app_user_guard` and
  `app_user_teacher_role_guard` (a linked login keeps the role `teacher`),
  `class_pattern_time_zone_guard` (zone defaults to the tenant's, must be valid),
  `class_session_busy_sync` (projection; `SECURITY DEFINER`, `search_path` pinned to
  `pg_catalog, public, pg_temp`, #56), `class_session_delete_guard` (taught sessions, #56).
  `attendance_guard` fails closed: an insert whose session it cannot find is refused.
- **Busy slots are written only by their trigger** (#56). The app has `SELECT` only on
  `teacher_busy_slot`; the sync function, owned by `iem_owner`, derives every value from the
  `class_session` row the caller was allowed to write, and is bound by the tenant-only
  policies `busy_slot_sync_insert`/`busy_slot_sync_delete` (no UPDATE: it deletes and
  re-inserts). Leave and substitution stories add their source types to the same pattern:
  a `SECURITY DEFINER` sync trigger on the source table, never an app grant.
- Deletes: patterns and sessions are removed with their class (same writers, same branch);
  attendance never cascades, so a class or roster row with attendance cannot be deleted (set
  the class `cancelled`, set `left_on`). Teacher links do not cascade from `teacher`.
  An enrolment placed in a class cannot be deleted (the roster key does not cascade), which
  is also what defaults row 18 means by "used" for import undo.
- `class_session.syllabus_lesson_id` is a foreign key to `syllabus_lesson` since `0022`
  (issue #73; see "Migrated: student care").

**Session generation (slice C, #38).** `class_pattern` stores ISO `weekday` (1 = Monday),
local `start_time` and `end_time`, and `time_zone` (filled from `tenant.time_zone` on insert).
The generator walks local calendar dates from `class.start_date`, skips closed days
(`holiday` rows with `branch_id` NULL or the class's branch, inclusive date range), and for
each pattern day computes `starts_at = (date + start_time) AT TIME ZONE time_zone` (and
likewise `ends_at`), so the stored `timestamptz` is UTC and correct across any daylight-saving
rule. Sequence numbers count generated sessions; a closed day pushes the remaining sessions
to the end (defaults rows 20 and 28), so `planned_end_date` moves. Session-based courses get
`course.session_count` sessions; month-based ones run to the end of the months sold. The seed
(`generateSeedSessions` in `scripts/db/seed-data.mts`) is a simplified version with a fixed
UTC+7 offset.

**Slice functions (SQL contracts; TypeScript wrappers belong to the slices).**

```sql
app_session_roster(p_class_session_id uuid)
  RETURNS TABLE (class_enrolment_id uuid, student_id uuid, student_code text, full_name text, tag text)
  -- SECURITY DEFINER; student-records roles and teachers; ordered by name
app_teacher_timetable(p_teacher_id uuid, p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (kind text, starts_at timestamptz, ends_at timestamptz, branch_id uuid,
                 class_session_id uuid, class_id uuid, room_id uuid, status text)
  -- SECURITY INVOKER until 0086, then SECURITY DEFINER for the `user` actor only (§4 "Migrated:
  -- availability, ..."); kind: 'teacher' | 'substitute' | 'replaced' (details, sessions the
  -- caller may see) or 'busy' (branch and times only, from teacher_busy_slot)
```

```ts
// src/modules/schedule (slice C, #38)
listSessions(tx, { branchId, from, to }): Promise<SessionDto[]>
getTeacherTimetable(tx, teacherId, from, to): Promise<TimetableEntry[]>  // app_teacher_timetable
checkClashes(tx, ctx, draft): Promise<ClashReport>  // #100: src/features/clashes; teacher time via app_teacher_timetable (center-wide), rooms and rosters per branch; contract in "Migrated: clash checks"
getSessionRoster(tx, classSessionId): Promise<RosterEntry[]>  // app_session_roster
// src/modules/care (slice B)
getAttendanceForSessions(tx, sessionIds): Promise<AttendanceDto[]>
saveAttendance(tx, sessionId, marks, expectedVersions)  // one withTenant; marks the session taught (defaults row 8)
```

### Migrated: schedule chain (issues #35-#41, #44, `drizzle/0015_schedule_chain.sql`)

One migration so the slice C, B and portal builders of the week-2 chain do not wait for schema.
Rollback refuses while `audit_log` holds any of its actions; teacher display names are lost.

- **Audit actions** (`src/lib/audit/actions.ts`, metadata allowlists in `metadata.ts`; ids,
  dates, counts and enums only): `room.created|updated|deleted`, `holiday.created|updated|deleted`,
  `teacher.created|updated`, `class.created|updated`, `class.sessions_generated`,
  `class.student_added|student_updated|student_removed` (entity `class_enrolment`),
  `attendance.recorded` (entity `class_session`, status counts) and `attendance.corrected`
  (entity `attendance`, previous and new status, `afterWindow`, `reasonCode`). Reasons for
  overrides (defaults rows 22 and 24) are `OVERRIDE_REASON_CODES`, never free text. Metadata
  keys avoid the sanitiser's person words (`maxSize`, not `maxStudents`) and `session`.
- **Schema:** `teacher.display_name` (optional, the only teacher name the portal shows; since
  `0035` NULL when unset, never `full_name`: see "Migrated: portal teacher names");
  `class_session_tenant_class_starts_key` (one session
  per class and start: a repeated or concurrent generation fails with `23505`);
  `class_enrolment_tenant_enrolment_open_key` (an enrolment has at most one roster row without
  `left_on`).
- **Guards:** `class_guard` and `class_session_guard` refuse a retired course (classes), an
  inactive teacher, substitute or room when it is set or changed (existing classes and
  sessions keep them, #36 AC4); `class_enrolment_course_guard` (insert and updates of
  `joined_on`/`left_on`) requires an `active` enrolment to place a student or to reopen or
  extend a closed row, and refuses overlapping roster rows of one enrolment across classes
  (`23P01`; dates inclusive, so a transfer leaves on X and joins on X+1). The overlap check is
  in the trigger under a transaction advisory lock per enrolment, not an exclusion
  constraint (needs `btree_gist`, ADR 0005), so roster writes must run at READ COMMITTED;
  `teacher_branch` writes need the caller to manage both the link's branch and the teacher's
  home branch (#36 AC3).
- **Tenant settings:** `tenant_setting` is written by the app role only as the owner (a
  signed-in user with role `owner`) or a system or platform actor (restrictive
  `tenant_setting_owner_insert|update|delete`); every staff, `system` and `platform` actor of the tenant reads it, the anonymous actor (portal, sign-in pages) only the keys of `app_setting_portal_readable()` (`PORTAL_READABLE_SETTING_KEYS`, `0129`, #196); outside production (`DEPLOY_ENV`), `readStoredSettings` / `getTenantSetting(s)` throw `SettingNotReadableError` when that context asks for any other key instead of silently returning its default (#417; production keeps the default).
- **Attendance window** (defaults row 22), enforced for teachers in the database: tenant
  settings `attendance.opens_minutes_before` (default 30) and
  `attendance.teacher_edit_days_after` (default 1), JSON integers, constants in
  `src/db/schema.ts`; a malformed value raises `22023`. The effective teacher inserts and
  updates attendance, and marks the session taught, only inside the window; owners and branch
  managers at any time. HR reads attendance and session rosters (#41 AC7).
- **Functions** (all `STABLE`; definers owned by `iem_owner` with `search_path` pinned to
  `pg_catalog, public, pg_temp`, `EXECUTE` for `iem_app` only):

```sql
app_setting_int(p_key text, p_default integer, p_min integer, p_max integer) RETURNS integer
app_attendance_window(p_starts_at timestamptz) RETURNS TABLE (opens_at timestamptz, closes_at timestamptz)
  -- closes_at exclusive; slice B shows "opens at" from it (#41 AC6)
app_attendance_teacher_may_write(p_class_session_id uuid) RETURNS boolean
app_class_roster(p_class_id uuid, p_on date)  -- SECURITY DEFINER; p_on NULL = not left by today
  RETURNS TABLE (class_enrolment_id uuid, student_id uuid, student_code text, full_name text,
                 joined_on date, left_on date, tag text)
  -- student-records roles; a teacher for a class they are class teacher of or teach a session in
-- Portal (anonymous actor of the tenant, like ADR 0010; empty for an unlinked student, 404):
app_portal_children(p_portal_account_id uuid) RETURNS TABLE (student_id uuid, full_name text)
app_portal_student_classes(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (class_id uuid, class_name text, course_name text, branch_name text, room_name text,
                 teacher_display_name text, class_status text, joined_on date, left_on date)
app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)  -- 1-50
  -- planned or open classes only, roster row not left before today, like the classes function
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, status text, branch_name text, room_name text,
                 teacher_display_name text)
```

  The portal definers read `class`, `class_session`, `class_enrolment` and `room` through
  `TO iem_owner` SELECT policies for the anonymous actor (`*_portal_read`), like
  `student_portal_sign_in`; the app role gains nothing.
- **Left to slice code:** session generation (walk local dates, skip `holiday` rows of the
  center or the branch, `(date + time) AT TIME ZONE time_zone`, delete future untaught sessions
  and insert, update `planned_end_date`, one transaction, lock the class row first with
  `SELECT ... FOR UPDATE`); overlapping slots of one class; capacity (lock the class row, count
  the roster, sales never past the maximum, nobody past the room capacity); 404 for HR or a
  manager without any of a teacher's branches (teachers are tenant-level rows); keeping
  `user_branch` in step with `teacher_branch` for a linked teacher (§5).

### Migrated: import check functions (issue #27, `drizzle/0011_import_check_functions.sql`)

The import check compares each file row with **every** student of the tenant (duplicates,
`defaults.md` #16; siblings via an existing guardian; student code clash, #19), while
`student` is branch-scoped. Two `SECURITY DEFINER` functions answer exactly these questions:

```sql
app_import_match_students(p_phones text[])
  RETURNS TABLE (guardian_id uuid, guardian_phone text, student_id uuid,
                 student_branch_id uuid, student_full_name text, student_code text)
  -- one row per (guardian, linked student) for guardians whose phone is in p_phones (exact
  -- match on the normalised phone, src/lib/phone.ts); a guardian with no linked student
  -- gives one row with the student columns NULL. Ordered by phone, student code.
app_student_codes_taken(p_codes text[]) RETURNS SETOF text
  -- the given codes already used by a student of the tenant (exact, as the unique key;
  -- trim first), each once
```

- **Roles:** owner, branch_manager and sales only (issue #27). Accountant, HR, teacher and
  contexts without a role get SQLSTATE `42501`, so a missing `can()` check fails loudly. No
  tenant context: zero rows. NULL input: zero rows. More than **1000** elements: `54000`
  (`program_limit_exceeded`); slice A batches.
- **Mechanism.** A definer function owned by `iem_owner` is still bound by forced RLS
  (`0006` §3). Like `resolve_tenant()` (`0002`), each function saves `app.branch_ids`, sets it
  to every branch of the current tenant for its one fixed query, and restores the caller's
  value before returning; `app.tenant_id` is never touched, so tenant isolation is unchanged.
  This is a deliberate, narrow exception to "branch policies are never widened" (`0006` §3):
  no projection table, because a projection would have to copy names and phones, which `0006`
  forbids. Call the functions in their own statement (`select * from fn(...)`), never joined
  with branch-scoped tables.
- **Privacy.** Other-branch student **names** are returned because AC4 needs a name
  comparison ("likely" vs "possible" duplicate, accent- and case-insensitive and by
  similarity), which is done in TypeScript; the caller already holds the parent phone and the
  child names from its own file. Nothing else is returned (no date of birth, status, school,
  guardian name or contact fields), only exact phone matches are possible, and students' own
  phones are not matched. The UI shows an other-branch match as a link-free "likely duplicate
  at branch X (code)", with skip as the only action: the record itself stays invisible to the
  user, so "update empty fields" (AC6) is offered for students in the user's branches only.
  Slice A **must** write `import.checked` per run with `crossBranchMatches`. Other-branch
  student ids are stored with the check but stripped per viewer on every read (the user who
  looks at a check later may have fewer branches than the one who ran it), and a job holds at
  most 10,000 data rows, which bounds one request's lookups.
- **Audit actions** (same migration): `import.uploaded` (`totalRows`), `import.checked`
  (`ready`, `warning`, `error`, `duplicate`, `crossBranchMatches`, `lookups`: distinct phones looked up) and
  `import.error_file_downloaded` (`rows`), entity `import_job`; counts only
  (`src/lib/audit/metadata.ts`). The rollback refuses to run while such entries exist.

### Migrated: import commit (issue #28, `drizzle/0012_import_commit.sql`)

Slice A saves a checked job in **one** `withTenant` transaction (AC5, all-or-nothing). The
existing policies already allow every write of the commit for the owner, a branch manager and
sales at the job's branch (tested as branch-2 sales in `tests/db/import-commit.test.ts`);
0012 adds code generation, two audit actions and two guards.

```sql
app_next_student_codes(p_count integer) RETURNS text[]
  -- p_count codes '<prefix><number>' unused in the tenant, ascending; number zero-padded to
  -- 6 digits (wider past 999999). SECURITY DEFINER, pinned search_path, EXECUTE to iem_app.
```

- **Prefix:** tenant setting `students.code_prefix` (`STUDENT_CODE_PREFIX_SETTING` in
  `src/db/schema.ts`), a JSON string of 1-10 `[A-Za-z0-9._-]` starting with a letter or digit;
  default `HV`. A malformed value raises `22023`, never a silent fallback.
- **Numbers** come from `student_code_counter` (one row per tenant; the app may read it, only
  the function writes it). The row is locked until the caller's transaction ends: concurrent
  callers in a tenant get distinct numbers and wait for each other; a rolled-back caller gives
  its numbers back. Numbers whose code a student of the tenant already uses, at any branch, are
  skipped (same branch widening as `0011`, context restored before returning). A code inserted
  by another, uncommitted transaction is not seen; the later insert then fails on
  `student_tenant_code_key` (`23505`) and the commit rolls back (rare; retry).
- **Roles:** owner, branch_manager, sales (`user` actor). Accountant, HR, teacher, anonymous,
  system: `42501`. No tenant context, NULL or `p_count < 1`: empty array. `p_count > 10000`:
  `54000`.
- **`student.import_job_id`** (trigger `student_import_job_guard`): set on INSERT only to a
  job at the student's branch committed by the current transaction (like
  `enrolment_import_job_guard`); never changed to another job later (clearing it is allowed).
  A filled ("update existing") student keeps its own value.
- **Undo trail** (trigger `import_row_result_guard`):
  - result fields (`status = 'imported'`, `guardian_id`, `enrolment_id`, `undo_data`) are
    written only while the row's job is `committed` by the current transaction; row status
    `undone` only while the job is `undone` by the current transaction. `student_id` stays
    writable before the commit (the check stores the "update existing" target there);
  - rows of a committed or undone job are frozen (INSERT, UPDATE, DELETE) outside the
    transaction that set that status, for every role including the owner. Only foreign-key
    actions pass, recognised by `pg_trigger_depth() > 1`: an UPDATE that only clears
    `student_id`, `guardian_id` or `enrolment_id` (`ON DELETE SET NULL` when that record is
    deleted) and a DELETE cascading from the job (owner only once committed) or the tenant. The
    same statements sent directly are refused (`23514`), so the undo links cannot be wiped by
    hand;
  - a row never moves to another job.
- **Commit order** in the transaction: (1) `select ... from import_job ... for update`, check
  it is `validated`; (2) set `status = 'committed'` (the database stamps
  `committed_at`/`committed_by`); (3) `app_import_match_students` again for the parent phones
  (fresh guardian ids; counts as `lookups`); (4) insert students that keep their file code,
  then call `app_next_student_codes(n)` once for the rest and insert them, each with
  `import_job_id`; (5) insert new guardians (`INSERT ... RETURNING id, phone`; visible to the
  transaction that wrote them before their first link) and the `student_guardian` links
  (`is_primary = true`, `relationship = 'other'`: the file does not say who the parent is;
  staff correct it later). A new student is linked to an existing guardian of another branch
  by id alone; afterwards the guardian is visible to the caller through that student; (6) fill
  empty fields of existing students (`version = version + 1`, only where still empty) and write
  one `import.student_filled` each; (7) write the `import_row` results; (8) update the job's
  `summary` (allowed while committed in the same transaction) and write `import.committed`.
  Steps 3-7 may be reordered, but all come after step 2.
- **Audit actions:** `import.committed` (entity `import_job`; `created`, `filled`, `skipped`,
  `familiesCreated`, `familiesReused`, `lookups`, counts only; "guardians…" keys would be
  dropped by the sanitiser, which allows person words only in ids) and
  `import.student_filled` (entity `student`, the existing student; `importJobId` uuid,
  `fields`: names from `IMPORT_FILLABLE_FIELDS` in `src/lib/audit/actions.ts`, each once,
  never values). The rollback refuses while such entries exist.

### Migrated: course catalogue (issue #29, `drizzle/0013_course_catalogue.sql`)

The catalogue tables and policies exist since `0004`/`0005` (rows `course`, `course_branch`,
`course_fee` above; "Course writes"). 0013 only adds three audit actions; the issue's flows
are tested as `iem_app` in `tests/db/course-catalogue.test.ts`.

- **Create (owner):** in one transaction insert `course`, one `course_branch` per branch and
  one `course_fee` per offer, all with the same amount (defaults row 30). **Create (branch
  manager):** `course` and its `course_branch` rows at their branches in the **same**
  transaction; a course left without an offer becomes the owner's (`42501` on a later offer).
  A branch manager cannot write `course_fee` (`42501`), so a course they create has no fee
  until the owner sets one; the form must say so.
- **Edit:** `UPDATE course ... SET version = version + 1 WHERE id = $1 AND version = $2`.
  A refused edit (branch manager on a course offered at another branch, or any other role)
  is **zero rows, not an error**: the action returns 403 when the course is visible and 404
  when it is not (another tenant). Inserts refused by a policy raise `42501`.
- **Fee change (owner):** update every `course_fee` row of the course (`version + 1`,
  `updated_by`), one `course.fee_changed`. No trigger reaches `enrolment_price`: existing
  enrolments keep their agreed price.
- **Offers:** a new offer of a course that has a fee gets its fee row in the same transaction
  (owner). Removing an offer needs its fee deleted first (`23503`,
  `course_fee_course_branch_fk`), so only the owner removes an offer that has a fee.
- **Deactivate** = `status = 'retired'` (`COURSE_STATUSES`), same rights as an edit. Hiding
  retired courses from new enrolments and classes is application logic (no trigger). A course
  with offers, classes or enrolments cannot be deleted (`23503`: `course_branch_course_fk`,
  `class_course_fk`, `enrolment_course_fk`).
- **Fee visibility:** `course_fee` rows are returned only for `app_can_read_tuition(branch)`
  (owner, branch manager, accountant, sales) **at the caller's branches**; HR and teachers get
  none. List responses for them must omit the fee field, not send `null` as "free".
- **Audit actions** (entity `course`): `course.created` `{ branchCount }`; `course.updated`
  `{ fields }`, names from `COURSE_AUDIT_FIELDS` (`src/lib/audit/actions.ts`), each once,
  never values; `course.fee_changed` `{ oldFeeVnd: int | null, newFeeVnd: int }`. The
  rollback refuses while such entries exist.

### Migrated: enrolment import (issue #30, `drizzle/0016_enrolment_import.sql`)

Enrolments are imported through the same job and row tables as students (#28). Tested as
`iem_app` in `tests/db/enrolment-import.test.ts`.

- **Kind:** `import_job.kind` and `import_mapping.kind`, `'students' | 'enrolments'`
  (`IMPORT_KINDS`, `ImportKind` in `src/db/schema.ts`), default `'students'`. The kind is set
  when the job is inserted; the app cannot update it. A saved mapping is keyed by
  `(tenant_id, branch_id, kind, header_signature)`, so the upsert's conflict target includes
  `kind`.
- **import_job UPDATE grant** is now column-level: everything except `kind` and the columns
  `import_job_status_guard` stamps (`committed_at`, `committed_by`, `committed_xact`,
  `undone_at`, `undone_by`, `last_write_xact`; `undone_xact` from 0019). A column added later needs its own grant. On
  INSERT the guard clears the stamped columns, whatever the app sends (a column-level INSERT
  grant would refuse Drizzle, which sends `DEFAULT` for every column not given).
- **Commit transaction stamp:** `import_job.committed_xact` (`xid8`) is the transaction that
  set the job `committed`; it does not change on undo. `enrolment_price.created_at` and
  `enrolment_price.last_write_xact` are overwritten on INSERT by the `enrolment_price_stamp`
  trigger (`now()`, `pg_current_xact_id()`; `search_path` pinned to `pg_catalog, pg_temp`), so
  app values for them are ignored.
- **Who saves an import:** entering `committed` (INSERT or UPDATE) needs a `user` actor with
  role owner, branch_manager or sales (`42501` otherwise, including the accountant, who keeps
  read access to records). This covers student imports too.
- **`enrolment.end_date`** `date NULL`, `CHECK (end_date IS NULL OR end_date >= start_date)`,
  updatable like `start_date`.
- **Unknown price:** an enrolment imported without an agreed price has **no**
  `enrolment_price` row (never 0). A first price added later is revision 1 (any tuition
  writer); revision 2+ stays owner-only (`enrolment_price_revision_guard`, unchanged). Reads
  must treat "no row" as unknown and show it as such, not as free.
- **Student status:** a current imported enrolment sets the matched student (at the job's
  branch, `enrolment_student_branch_guard`) to `enrolled` under the existing student grants
  and policies. A student who had `left` must have `leaving_reason` (and `leaving_note`) cleared
  in the same UPDATE (`student_leaving_reason_check`). Keep the previous status, reason and
  note in `import_row.undo_data` for the undo. One `import.student_enrolled` audit entry per
  changed student (entity `student`; `importJobId`, `previousStatus` `lead | left`).
- **Commit order:** as for students: lock the job, set `committed`, then insert enrolments
  (`source = 'import'`, `import_job_id`), revision-1 prices where known, student status
  changes, `import_row` results (`status = 'imported'`, `enrolment_id`, `undo_data`), the
  summary and `import.committed`.
- **Undo exception** of the enrolment DELETE policy (non-owners, in the transaction that sets
  the job `undone`): the caller can read the branch's tuition, and every price row of the
  enrolment is revision 1 with `last_write_xact = committed_xact` of the job, i.e. written by
  the commit transaction itself (a price entered by hand in any other transaction is a hand
  edit, defaults row 18). Timestamps are not used: a writer whose transaction began before
  the commit gets an earlier `now()`. Jobs or price rows from before 0016 have no stamp and
  block the exception (owner only). So price-less and commit-priced
  enrolments are undone; hand-priced ones are not. As before, a refused row is silently not
  deleted (RLS filters it): the undo must compare the deleted count with the job's enrolments.
- **Rollback** refuses while `import.student_enrolled` entries, enrolment jobs or mappings, or
  end dates exist.
- **Renumbering a migration** (0016 moved from journal idx 14 to 15 when 0015 merged first,
  then to 16 when 0014 merged after 0015): also raise its `_journal.json` `when` above the
  previous entry's, keep its audit action list equal to the previous migration's plus its own
  (and its down equal to the previous one's), and regenerate its snapshot so `prevId` chains
  to the previous snapshot's `id`; drizzle silently skips a migration whose `when` is older
  than the last one applied. drizzle-kit picks the previous snapshot by sorting file names, not
  by journal order, and names the new files by journal length: when file numbers and journal
  order differ, move the later-numbered snapshots aside (and drop the migration's own journal
  entry) while regenerating, then restore them byte-identical and check that
  `drizzle-kit generate` reports no schema changes.

### Migrated: import undo (issue #31, `drizzle/0019_import_undo.sql`)

Undo removes a committed job as a whole (defaults row 18), in **one** `withTenant` transaction,
by the owner, a branch manager or sales at the job's branch. Tested as `iem_app` in
`tests/db/import-undo.test.ts`.

- **Stamps:** `student`, `student_guardian` and `enrolment` gain `last_write_xact` (`xid8`,
  trigger `<table>_stamp_write_xact`, like `guardian`), so "edited by hand after the commit" is
  provable: a stamp other than the job's `committed_xact`. Rows written before 0019 have NULL,
  read as edited (an older job is undone by the owner, by hand). **Writes of other, undone
  jobs are not edits:** `import_job.undone_xact` (`xid8`) is the undo transaction, stamped by
  `import_job_status_guard` at the move to `undone` (cleared on INSERT, kept on every other
  UPDATE, no app UPDATE grant). Because `last_write_xact` keeps only the latest write, the
  student also keeps `previous_write_xact` (the stamp before the current transaction's first
  write; trigger `student_stamp_write_xact`), and an import's commit and undo copy it onto their
  `import_row` (`commit_previous_student_xact`, `undo_previous_student_xact`; trigger
  `import_row_stamp_student_previous`, only in the transaction that set the job `committed` or
  `undone`, never writable by the app; the service writes import rows after the student).
  A student is **not** "edited" for job A when its stamp chains back to A's commit
  (`app_import_student_stamp_excused`): the stamp is A's `committed_xact`, or the
  `committed_xact` / `undone_xact` of another job that is now `undone`, has an `import_row` for
  the student, and recorded there a previous stamp that itself chains back. E.g. students job A,
  enrolments job E enrols the student, E undone (`restoreStudentStatus`): A can still be undone;
  same for a later students job that filled empty fields and was undone (`clearStudentFields`).
  A hand edit **anywhere** since A's commit breaks the chain and counts, including one made
  before such a later job (review B2: A, hand edit, E, undo E: A is refused with `edited`), a
  hand correction of a filled field, and unlinking a parent. A previous stamp of NULL (not
  recorded, or from before 0019) is never excused. Family links, guardians and enrolments keep
  the strict rule (no import writes another job's links, guardians or enrolments, and the
  DELETE exceptions require the job's own stamp). Limit: stamps are per transaction, so a hand
  edit inside a job's own commit or undo transaction cannot be told apart; the service makes
  none. A **deleted** family link
  leaves no row to carry a stamp, so the AFTER DELETE trigger `student_guardian_stamp_student`
  (SECURITY INVOKER) stamps its student instead: unlinking a parent on the edit screen (#33,
  `removeGuardian`) makes the student "edited". A link is never moved by UPDATE (`student_id`,
  `guardian_id` have no app grant), so a link always leaves through that DELETE trigger. Every other write of the #33 edit screens
  (`updateStudent`, including `lead_source`; `addGuardian`, `updateGuardianLink`,
  `updateGuardian`; `recordConsent`) already writes a stamped or checked row. One stamp system:
  0018 adds no stamps or triggers of its own. A future table or column that records a hand
  change to a student or guardian (e.g. new contact or consent tables) must be added to
  `app_import_used_records` in the same migration.
- **0018 write rule:** the restrictive `student_records_*` policies
  (`app_can_write_student_records()`: owner, branch manager, sales) admit exactly the roles
  that may undo, so every undo step below still runs for them (branch manager tested at their
  branch); the accountant, who reads records, still cannot undo (`42501`).
- **`guardian.import_job_id`** (FK to `import_job`, `ON DELETE SET NULL (import_job_id)`): the
  students job whose commit created the guardian. The commit **must** set it on every guardian
  it inserts. Trigger `guardian_import_job_guard`: set on INSERT only, to a `students` job
  committed by the current transaction; never set or moved on an existing guardian (`23514`);
  clearing is allowed.
- **Rights in the undo transaction** (after the job is set `undone`): deleting students,
  their links (cascade) and clearing or restoring student fields need no exception (any
  student-records role at the branch). New: an **unlinked** guardian labelled with a students
  job that this transaction set `undone`, at one of the caller's branches, and not written
  since the commit, is reachable by branch managers and sales (`app_can_see_unlinked_guardian`).
  A pre-existing guardian (no label), another job's guardian, an edited guardian, or one any
  other student still links to (any branch) is never reached. The enrolment exception (0016) now
  also requires `enrolment.last_write_xact = committed_xact`. Refused rows are silently not
  deleted (RLS): the service compares counts.
- **Used check:** `app_import_used_records(p_job_id uuid) RETURNS TABLE (record_kind text,
  record_id uuid, student_id uuid, reason text)`; `record_kind` `student | guardian | enrolment`,
  `reason` `class | attendance | consent | portal_account | enrolment | price_changed | edited`
  (`lead` since `0051`: a created student that now has a pipeline row, #75).
  `SECURITY DEFINER`; owner, branch manager, sales (`user` actor) only, else `42501`; a job the
  caller cannot see raises `P0002`. Reads every branch of the tenant (the 0011 widening, context
  restored) and returns the job's own record ids and codes only. It **locks** the job's students,
  guardians and enrolments `FOR UPDATE` until the transaction ends. Payments are not checked
  yet: the payments migration adds them.
- **Undo order:** (1) `select ... from import_job where id = $1 for update` (404 if not visible,
  409 unless `committed`); (2) `select * from app_import_used_records($1)`: any row, refuse with
  the list; (3) `update import_job set status = 'undone' where id = $1 and status = 'committed'`
  (the guard stamps `undone_at`/`undone_by`/`undone_xact`); (4) enrolments job: `delete from enrolment where
  import_job_id = $1` (price rows cascade), then restore each `undo_data.previousStudentStatus`
  (`status`, `leaving_reason`, `leaving_note` in one UPDATE, `where status = 'enrolled'`);
  students job: `delete from student where import_job_id = $1` (links cascade, import_row
  references cleared), then `delete from guardian g where g.import_job_id = $1 and not exists
  (select 1 from student_guardian sg where sg.tenant_id = g.tenant_id and sg.guardian_id =
  g.id)` (the filter is required: a guardian still linked to a visible student would fail on
  the foreign key, `23503`), then set each `undo_data.filled` field back to NULL (field names
  mapped through `IMPORT_FILLABLE_FIELDS`, never interpolated); (5) `update import_row set
  status = 'undone' where import_job_id = $1 and status = 'imported'`; (6) optionally the job's
  `summary`; (7) `import.undone`. Compare every count with what the job wrote; a mismatch throws
  and rolls back.
- **Audit:** `import.undone` (entity `import_job`; `kind`, `recordsRemoved`, `familiesRemoved`,
  `enrolmentsRemoved`, `fieldsCleared`, `statusesRestored`, `rows`, counts only). The rollback
  refuses while such entries exist.

### Migrated: message send log (issue #42, `drizzle/0007_message_send_log.sql`, `0009`; policies narrowed in `drizzle/0008_job_context_and_schedule_hardening.sql`)

| Table | Owner | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|---|
| `message_send_log` (append-only) | Platform (integrations) | tenant | INSERT by the `anonymous` actor (portal sign-in) and the `system` actor (message queue jobs) only, never a signed-in staff member or a platform context (`0008`); SELECT by an owner `user` only; recipient stored masked (`maskPhone()`, CHECK `^[*]{7}[0-9]{3}$`), never the code or text | S I |

- Written only by `sendOneTimeCode()` (`src/lib/messaging/`, in `anonymousContext(tenantId)`)
  and later the message queue (under `withSystemActor`); no `INSERT ... RETURNING` (the
  owner-only SELECT policy would refuse it).

### Migrated: message queue, templates and portal links (issue #74, `drizzle/0030_message_queue.sql`, ADR `0011`)

Journal idx 28, tag `0030_message_queue` (snapshot chained to 0029's; number 0028 is unused). Rollback
`drizzle/down/0030_message_queue.sql` is exact (drops the five tables with their rows and
restores the three `0009` owner-role policies, then drops the functions those tables' policies
and triggers use). No audit actions. Tested as `iem_app` in
`tests/db/message-queue.test.ts`.

| Table | Owner | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|---|
| `message_template_default` | Platform (integrations, content from ux-content #82) | none: platform data, no `tenant_id`, RLS forced | read by any app context with a tenant; written only by the owner role with no tenant context (`message_template_default_sync`, the template sync); trigger `message_template_default_guard`: a stored revision only switches `active` | S |
| `message_template` | Platform | tenant | INSERT, UPDATE by the owner (`user` actor), INSERT stamped `created_by` = self; no DELETE (restrictive `USING (false)`); trigger `message_template_guard` (every role, incl. `iem_owner`): a stored revision only switches `active` | S I, U on `active`, `updated_at` |
| `message_setting` | Platform | tenant | INSERT, UPDATE, DELETE by the owner only, stamped `updated_by` = self | S I D, U on `sending_mode`, `enabled`, `version`, `updated_by`, `updated_at` |
| `message` | Platform | branch | SELECT: `system`, or owner and branch managers; INSERT: `system`, or owner, branch manager, accountant, sales, teacher, each only for the types of its role (`app_message_type_allowed`, `MESSAGE_TYPES_BY_ROLE`, ADR `0011` §3: no tuition messages from teachers), with `requested_by` = self and only a queued request (`params = '{}'`, `occasion = ''`; no text, status, channel, template, cost, provider id, error, attempt); for every actor the recipient belongs to the branch (`app_message_recipient_in_branch`: student's home branch or an enrolment there; a guardian linked to the student, and only for owner, branch manager, accountant, sales or `system`, so a teacher enqueues student recipients only); for staff the related record exists, is in the branch and belongs to the student (`app_message_related_belongs`); `related_type` in `MESSAGE_RELATED_TYPES`, the related type the message type's own (`message_type_related_check`, `MESSAGE_RELATED_TYPE_OF`) and a consent request only to a guardian (CHECKs, every actor); UPDATE: `system` only (since `0096` also the owner's or a branch manager's one retry of a `failed` row, see "Migrated: message log"); DELETE: nobody (restrictive `USING (false)`); trigger `message_guard` (final statuses frozen, only delivery columns change, attempts never down, provider id and cost never replaced) | S I, U on the delivery columns |
| `portal_link_token` | Platform (sign-in table) | tenant | SELECT, UPDATE: `anonymous` only (since `0040` also `system` when `current_user` is the owner role, i.e. inside `app_portal_link_create`); DELETE: `anonymous`, used or expired links only (cleanup); INSERT: `system` only (plain INSERT, no `RETURNING`); since `0040` these policies bind only the definers `app_portal_link_create`/`app_portal_link_redeem` (the app role keeps DELETE and SELECT of `tenant_id` and `expires_at`, see "Migrated: signed portal links"); `expires_at` at most 30 days after `created_at` (CHECK); trigger `portal_link_token_guard` (new link unused, created now; then only `used_at` NULL to now() once and `expires_at` earlier) | D, S on `tenant_id`, `expires_at` (since `0040`; was S I D, U on `used_at`, `expires_at`) |
| `staff_message` | Platform (integrations) | tenant | SELECT: `system`, or the owner; INSERT: `system` (any type), or the owner filing a `staff_invitation` request (`queued`, no delivery facts, `requested_by` = self), or the anonymous actor inside a definer (`current_user = 'iem_owner'`, i.e. `app_password_reset_request`, `0114`) filing a queued `password_reset` with no requester; UPDATE: `system` only, delivery columns only (column grant); DELETE: nobody (restrictive `USING (false)`); policies have no `TO`, so they bind definers too; trigger `staff_message_guard` (final statuses frozen except the late outcome of `send_unknown`, attempts never down, provider id and cost never replaced); no address, text or link on the row (`0112`, ADR `0011` §9) | S I, U on the delivery columns |
| `password_reset_token` | Platform | tenant | SELECT: the anonymous actor (app role: `tenant_id` column only), or `system` or the owner actor inside a definer; INSERT: `system` inside a definer (`app_password_reset_mint`); UPDATE: anonymous or `system` inside a definer, or the owner actor inside `app_user_status_effects` ending live links as `email_changed` on an email change (`0130`, #370), and trigger `password_reset_token_guard` (a row only ends, once); DELETE: anonymous inside a definer (cleanup). One live link per login (partial unique index). Hash only (`0114`, ADR `0004` §9) | S (`tenant_id`) |
| `staff_invitation_token` | Platform | tenant | SELECT: the anonymous actor (app role: `tenant_id` column only), or any actor inside a definer; INSERT: `system` inside a definer (`app_staff_invitation_mint`); UPDATE: any actor inside a definer (mint, redeem, the resend trigger on `staff_message`, the status/email trigger on `app_user`), and trigger `staff_invitation_token_guard` (a row only ends, once); DELETE: anonymous inside a definer (cleanup). One live link per login (partial unique index); 72 hours (CHECK). Hash only (`0118`, ADR `0004` §10) | S (`tenant_id`) |
| `password_reset_request` | Platform | tenant | SELECT: the anonymous actor (app role: `tenant_id` column only); INSERT, DELETE: anonymous inside a definer (`app_password_reset_request`, `app_password_reset_cleanup`); UPDATE: nobody. Email HMAC and IP bucket only, no user id (`0114`) | S (`tenant_id`) |

- **Idempotency** (#80 AC6): `message_idempotency_key`, `UNIQUE NULLS NOT DISTINCT (tenant_id,
  related_type, related_id, message_type, occasion, recipient_kind, student_id, guardian_id)`.
  Staff enqueue with `INSERT ... ON CONFLICT DO NOTHING` and without `RETURNING` (they cannot
  read messages). Staff rows have `occasion = ''`, so one message per related record, type and
  recipient; occasions (`d14`, `d7`) are for system reminder jobs.
- **Params:** staff rows carry no `params`; the worker derives every template value from the
  related record as `system` (ADR `0011` §3), so no staff context puts text in front of a family.
- **Functions:** `app_message_rules(p_message_type text, p_at timestamptz DEFAULT now())
  RETURNS TABLE (message_type, sending_mode, enabled, quiet_hours_start time, quiet_hours_end
  time, time_zone, quiet_until timestamptz)` (invoker, pinned `search_path`; tenant settings
  `messaging.quiet_hours_start_minute` / `_end_minute`, defaults 1260 / 420);
  `app_message_recipient(p_message_id uuid) RETURNS TABLE (recipient_kind, phone, linked,
  in_branch, message_recipient, recipient_allowed, student_status, messages_consent)` (definer,
  `system` actor only; `phone` is NULL unless linked, in the branch and allowed by the student's
  `message_recipient`; the consent request always goes to a guardian);
  `app_message_recipient_in_branch(p_student_id, p_guardian_id, p_branch_id) RETURNS boolean`
  (definer, boolean only, used by `message_insert`);
  `app_message_related_belongs(p_related_type, p_related_id, p_student_id, p_branch_id) RETURNS
  boolean` (definer, boolean only, under the caller's request context; bypasses only the
  `iem_app`-only `class_enrolment_not_teacher` for the roster check, repeats
  `absence_report_select`, and needs the tuition read right for an enrolment; used by
  `message_insert` for staff; the worker re-checks every message before rendering and records
  `related_mismatch`, ADR `0011` §3); `app_message_type_allowed(p_message_type) RETURNS
  boolean` (invoker, the role × type table). For the definers the
  owner-role policies `guardian_owner_select`, `student_guardian_owner_select`,
  `consent_record_owner_select` admit `system` as well as `anonymous`; `iem_app` policies are
  unchanged.
- **Cascades:** `message` goes with its student or guardian (import undo deletes rows created by
  mistake) and its tenant; `portal_link_token` with its portal account or message.
- **TypeScript lists** (`schema.ts`): `MESSAGE_TYPES`, `CONSENT_EXEMPT_MESSAGE_TYPES`,
  `MESSAGE_SENDING_MODES`, `MESSAGE_RECIPIENT_KINDS`, `MESSAGE_TEMPLATE_CHANNELS`,
  `MESSAGE_RELATED_TYPES`, `MESSAGE_RELATED_TYPE_OF`, `MESSAGE_TYPES_BY_ROLE`, `MESSAGE_STATUSES`, `MESSAGE_FINAL_STATUSES`, `MESSAGE_ERRORS`,
  `MESSAGE_QUIET_HOURS_*_SETTING`, `MESSAGE_QUIET_HOURS_DEFAULTS`.

### Migrated: student list and profile (issue #32, `drizzle/0014_student_list_and_profile.sql`)

- `app_fold_text(text)`: the shared database helper for accent- and case-insensitive search
  (NFC, ASCII lower-case, Vietnamese marks removed, đ to d). Other slices (leads in D,
  teachers in C) reuse it rather than writing their own. It folds letters only: unlike
  `normalizeName()` in `src/features/import/check.ts` it keeps spacing and punctuation.
  Its IMMUTABLE label relies on the Unicode tables of the Postgres major version, which
  matters only once it backs an index (rebuild such indexes after a major upgrade).
- Student list keyset: `(lower(full_name), id)` on `student_tenant_name_idx`
  (`tenant_id, lower(full_name), id`). Byte order for accented letters; the Vietnamese sort
  order is an owner question (defaults row 82).
- Audit: `student.list_viewed` (one per list load, counts and whether a search term was
  given) and `student.viewed` (one per profile open, `tuitionShown` when agreed prices were
  in the response).

### Migrated: student form, parents and consent (issue #33, `drizzle/0018_student_form_and_consent.sql`)

- Journal order: 0018 runs after 0016_enrolment_import (idx 17; snapshot `prevId` = 0016's); its
  down restores the 0016 action list. 0017 is claimed by the #70 follow-ups: if it merges after
  this, it re-stamps `when` above 0018's, chains its snapshot to 0018's, unions the audit action
  list and restores the 0018 list in its down script.
- `app_can_write_student_records()`: owner, branch_manager and sales (roles.md). No branch
  argument, like the read helper: the branch limit comes from each table's branch or
  visible-student policy. The accountant keeps reading student records but never writes them.
- Ten restrictive `TO iem_app` policies `student_records_insert/update/delete` on `student`,
  `guardian` and `student_guardian`, and `student_records_insert` on `consent_record`. Restrictive
  policies are ANDed with the existing permissive ones, so they only narrow access. SECURITY
  DEFINER functions (owner role) are not affected.
- The owner-role policies from `0009` (`guardian_owner_*`, `student_guardian_owner_*`,
  `consent_record_owner_insert`) still use `app_can_see_student_records()`. Any future definer
  function that writes these tables must check `app_can_write_student_records()` itself, or a
  later migration narrows those policies. Portal consent (#45) needs such a definer path, because
  a portal (anonymous) context has no staff role.
- `student.lead_source`: free text, owned by slice A until slice D's lead pipeline replaces it.
- Audit: `student.created`, `student.parent_looked_up` (counts only), `student.updated` (field
  names, masked phones, old and new status and message recipient), `student.guardian_linked`,
  `student.guardian_unlinked`, `student.guardian_changed`, `guardian.updated`, `consent.recorded`;
  entity type `guardian`. The rollback refuses while entries with these actions exist.
- Application-only rule (not enforced by the database): only the owner edits a parent who also has
  children at a branch outside the user's branches (defaults row 83). At database level, a branch
  manager who sees one child can still update that parent's row.

### Migrated: portal consent (issue #45, `drizzle/0020_portal_consent.sql`)

Hand-written; no change to `src/db/schema.ts` or `AUDIT_ACTIONS`. Rollback
`drizzle/down/0020_portal_consent.sql` is reversible and keeps consent rows written through the
portal (valid under the older schema, and history).

- Journal order: 0020 runs after 0019_import_undo (idx 19; snapshot `prevId` = 0019's, a copy of
  it since the schema did not change). 0020 adds no audit actions, so 0019's action list stands.
- Functions (same pattern as the 0015 portal timetable: SECURITY DEFINER owned by `iem_owner`,
  `search_path` pinned, EXECUTE for `iem_app` only, anonymous actor of the tenant with the
  signed-in `portal_account_id`, `42501` for any other context):

```
app_portal_consent_status(p_portal_account_id uuid)
  RETURNS TABLE (student_id uuid, full_name text, messages_decision text, portal_decision text,
                 data_use_decision text)            -- 'granted' | 'withdrawn' | NULL (none)
app_portal_record_consent(p_portal_account_id uuid, p_student_ids uuid[], p_scopes text[],
                          p_decisions text[], p_wording_version text)
  RETURNS TABLE (consent_record_id bigint, student_id uuid, scope text, decision text,
                 guardian_id uuid, occurred_at timestamptz)
```

  `app_portal_consent_status`: the guardian account's current students
  (`app_portal_account_student_ids`) with the latest decision per scope (by `occurred_at`, then
  `id`). The consent screen shows when any row has `portal_decision` not `'granted'` (#45 AC1,
  AC6); a child whose portal consent was withdrawn is no longer eligible and is not listed.
  Empty for a student account (students never consent for a minor, defaults row 27; an adult
  student consenting for themselves is out of scope) and for unknown, disabled, stale or other
  tenants' accounts.
- `app_portal_record_consent`: element `i` of the three arrays is one decision. All or nothing.
  Rows: `source = 'portal'`, `guardian_id` = the account's guardian,
  `recorded_by_portal_account_id` = the account, `recorded_by_user_id` NULL, `occurred_at =
  now()` (shared by the call; ids follow array order), `wording_version` = the placeholder
  wording label. Errors the app maps:
  - `P0002` (`no_data_found`) -> 404: not an active guardian account of this tenant (student
    account, disabled, stale phone, unknown, other tenant), or a student not among its current
    students (not linked, left, portal consent withdrawn, other tenant) (#45 AC7);
  - `22023` (`invalid_parameter_value`) -> 400: arrays of different lengths, empty or over 100,
    a NULL, an unknown scope or decision, the same (student, scope) twice, a wording label over
    64 characters;
  - `42501`: not the anonymous actor of a tenant (a bug in the caller, not a user error).
- Declining the portal scope (AC4) is a `'withdrawn'` portal row: the child drops out of
  `app_portal_account_student_ids` at once; when no child is left the app deletes the session
  and audits `portal.sign_out` (the holder's own choice), then shows the sign-in page with a
  notice. With other children left, the parent stays signed in. Declining messages only (AC5) leaves portal access as it is.
- Policy: `consent_record_owner_insert` (`TO iem_owner`, restrictive) now allows
  `app_can_write_student_records()` (narrowed from `app_can_see_student_records()`, as the 0018
  note asked: a definer called by the accountant cannot write consent) or the anonymous actor
  writing a `portal` row with no staff user, a named guardian, and an active guardian
  `portal_account` of that guardian as `recorded_by_portal_account_id`.
  `consent_record_visible_student` (every role) still requires the guardian to be linked to the
  student. The app role is unchanged: its anonymous context can neither read nor insert consent
  rows directly.
- Audit: the app writes one `consent.recorded` per returned row (entity `student`, metadata
  `scope`, `decision`, `source: 'portal'`, `guardianId`) in the same transaction, as the
  anonymous actor; `audit_log_insert` is tenant-only, so no policy change was needed and no
  action was added.

### Migrated: manual enrolment (issue #34, `drizzle/0021_manual_enrolment.sql`)

- Journal order: 0021 runs after 0020_portal_consent (idx 20; snapshot `prevId` = 0020's).
  0020 added no audit action, so 0021's `audit_log_action_check` is 0020's list plus
  `enrolment.created`, and its down script restores 0020's list. The two migrations touch
  different tables (0020: `consent_record` policy and two portal definers; 0021: `enrolment`,
  `enrolment_price`) and 0021 adds no SECURITY DEFINER function.
- Restrictive `enrolment_records_insert` (`TO iem_app`): only `app_can_write_student_records()`
  (owner, branch manager, sales) insert enrolments; the accountant keeps reading them with prices
  and keeps the status/start-date UPDATE. HR and teachers were already refused.
- Trigger `enrolment_price_fee_guard` (BEFORE INSERT on `enrolment_price`, SECURITY INVOKER): see
  "Revision 1 of a manual enrolment" above. A caller without `app_can_write_tuition(branch_id)`
  is left to the row policy. Errors, with `constraint_name` set so the app can tell them apart:
  `23514` `enrolment_price_list_price_fee` (list price is not the current fee), `42501`
  `enrolment_price_fee_required` (non-owner, no fee) and `42501`
  `enrolment_price_owner_override` (non-owner, agreed price other than the fee; since `0084`:
  above the fee at the insert, below it without discount lines at commit). The fee is read
  without a lock, so the price is the fee as the inserting statement saw it.
- Audit: `enrolment.created` (entity type `enrolment`), metadata ids, start date,
  `purchasedCount` (not `sessionsPurchased`: the sanitiser drops keys containing `session`),
  list and agreed price, `priceOverridden`, `reasonCode` (`PRICE_OVERRIDE_REASON_CODES`, a code
  only), `previousStatus`, `duplicateOverridden`. The rollback refuses while such entries exist.
- Tested as `iem_app` in `tests/db/manual-enrolment.test.ts`.
### Migrated: student care (issue #73, `drizzle/0022_student_care.sql`)

Schema v3 part 2 for slice B (#90-#97). Generated DDL plus hand-written policies, guards and
two definer functions. No audit actions (the slice stories add theirs with their own
migration: `syllabus.changed` #90, lesson report and absence actions #92/#96). Rollback
`drizzle/down/0022_student_care.sql` is reversible; the five tables' rows and the
session-to-lesson links are lost (the links are cleared first so 0022 can be re-applied).
Journal: idx 21, tag `0022_student_care`, after `0021_manual_enrolment` (snapshot chained to 0021's).

| Table | Owner | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|---|
| `syllabus` (one per course) | B | tenant (every actor of the tenant reads, like `course`) | writes `app_can_manage_course(course_id)`: owner; branch manager for a course offered only at their branches (defaults row 30, #90) | S I D, U on `version`, `updated_at` |
| `syllabus_lesson` | B | tenant | as `syllabus` (the lesson carries its syllabus's `course_id`, composite key); removed with its syllabus; a lesson referenced by a session or a lesson report cannot be deleted (`23503`) | S I D, U on `sequence_no`, `title`, `vocabulary`, `grammar`, `skills`, `materials`, `planned_exercises`, `extra_content`, `version`, `updated_at` |
| `lesson_report` (one per session) | B | branch | reads `app_can_read_lesson_report(class_session_id)`: student-records roles, teacher or substitute of the session; **not HR** (defaults row 42, #73 AC5). Inserts and updates `app_can_write_lesson_report(class_session_id)`: owner, branch manager at any time; the effective teacher inside the attendance window (`app_attendance_teacher_may_write`, defaults rows 22, 40). Delete: owner, branch manager | S I D, U on `syllabus_lesson_id`, `coverage`, `topic`, `covered_content`, `carry_over`, `materials`, `teacher_note`, `version`, `updated_at` |
| `exercise` | B | branch | same read and write helpers as the report (it carries the report's session and branch); delete also by the effective teacher inside the window (#93 "untick"); removed with its report | S I D, U on `sort_order`, `title`, `instructions`, `link`, `due_date`, `version`, `updated_at` |
| `absence_report` | B | branch | `TO iem_app`: reads `app_can_see_student_records()`; writes `app_can_write_student_records()` (owner, branch manager, sales; the accountant reads only; HR and teachers nothing, #96 AC6) | S I D, U on `from_date`, `to_date`, `class_session_id`, `reason`, `status`, `version`, `updated_at` |

- **Content fields are generic** while owner questions defaults rows 49 (syllabus format) and
  50 (lesson report contents) are open: `syllabus_lesson` has text `vocabulary`, `grammar`,
  `skills`, JSON arrays `materials` and `planned_exercises`, and a JSON object `extra_content`
  for further columns of a center's file; `lesson_report` has `topic`, `coverage`
  (`full`/`partial`), JSON objects `covered_content` and `carry_over` (only when partial),
  `materials` (array) and `teacher_note`. The database checks only the JSON type; slice B owns
  the element shapes (zod) and must render links as http(s) only (`exercise.link` is checked
  `^https?://`, links inside JSON are not).
- **Lesson numbers** are unique per syllabus and the key is not deferrable (Drizzle cannot
  declare it): reorder in two statements (move the affected rows above the highest number,
  then to their final numbers).
- **Session links** (#73 AC2): `class_session_syllabus_lesson_fk` (`(tenant_id,
  syllabus_lesson_id)`, no cascade) plus trigger `class_session_syllabus_guard` (AFTER INSERT
  OR UPDATE OF `syllabus_lesson_id`): the lesson must belong to the syllabus of the class's
  course. Teachers still cannot change the link (`class_session_guard`). Deleting a lesson
  that a session points at fails, so the syllabus editor (#90 AC3) first clears or re-links
  the untaught sessions through slice C's function; a lesson of a taught session is only
  edited. Changing a class's course while its sessions are linked is slice C's to prevent.
- **Guards** (SECURITY INVOKER, revoked from PUBLIC): `lesson_report_guard` (BEFORE INSERT OR
  UPDATE) stamps `saved_by` (the signed-in user) and `saved_at` on every save, refuses a
  session the writer cannot see (`42501`) or a cancelled one, and a lesson of another course;
  `exercise_guard` (BEFORE INSERT OR UPDATE OF `due_date`) refuses a due date before the
  session's local date (#93 AC3); `absence_report_stamp` (BEFORE) stamps `recorded_by` on
  insert and keeps it; `absence_report_guard` (AFTER, so RLS refuses other branches first)
  requires the student to be visible to the writer **at the report's branch**, and a
  one-session report (`class_session_id`) to cover exactly that session's local date. If the
  session is deleted (regeneration), `class_session_id` is set NULL and the report falls back
  to its dates.
- **Excused pre-fill (#73 AC4): a database read function, not stored state.**
  `app_session_absences(p_class_session_id)` returns, per student on the session's roster that
  day, the absence report that applies (its one session, or a date range containing the
  session's local date; a `recorded` report before a `needs_review` one, newest first). Slice B's
  attendance sheet pre-marks `recorded` rows as excused with the reason and flags
  `needs_review` rows; the absent-notice job (#98) skips students with a `recorded` row.
  Nothing writes `attendance` automatically: the teacher confirms every student (spec 01),
  and a report recorded after the sheet was saved shows on the next load. Callers: student-records
  roles, the session's teacher or substitute, the `system` actor; HR and anonymous get nothing.
  It is the only way teachers see absence data (they cannot read `absence_report`).
- **Not HR** (defaults row 42, #73 AC5): HR reads no lesson report, exercise or absence report
  and gets no rows from `app_session_absences`. Note that `0015` (#41 AC7) let HR read
  `attendance` and session rosters, which row 42's default ("HR sees none") contradicts; that
  is unchanged here and is an open question for the owner (§5).
- **Functions** (STABLE; definers owned by `iem_owner`, `search_path` pinned, EXECUTE for
  `iem_app` only):

```sql
app_can_read_lesson_report(p_class_session_id uuid) RETURNS boolean   -- invoker
app_can_write_lesson_report(p_class_session_id uuid) RETURNS boolean  -- invoker; the UI's "can edit"
app_session_absences(p_class_session_id uuid)                         -- SECURITY DEFINER
  RETURNS TABLE (student_id uuid, absence_report_id uuid, status text, reason text)
-- Portal (anonymous actor of the tenant with the signed-in account, like 0015; 42501 otherwise):
app_portal_student_syllabus(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (course_id uuid, course_name text, syllabus_lesson_id uuid, sequence_no smallint,
                 title text, vocabulary text, grammar text, skills text, materials jsonb,
                 planned_exercises jsonb, extra_content jsonb)
  -- lessons of the courses of the student's current classes (as app_portal_student_classes)
```

- **Deferred (§5):** portal reads of lesson reports, exercises and syllabus progress (#95,
  landed in `0031`), the portal absence form (#97) and automatic (Zalo, email) absence reports (week 4).
- **Left to slice code:** one report per session (`lesson_report_tenant_session_key`; lock
  then insert or update, not upsert, since `0027`); the next session's pre-fill is
  `app_lesson_report_prefill` (`0027`, #92 AC3); default due
  date (next session); merging overlapping absence reports (#96 AC4: widen one, delete the
  other, one transaction); "no sessions in the range" messages; audit entries with reasons for
  late corrections.

### Migrated: syllabus import (issue #91, `drizzle/0025_syllabus_import.sql`)

A third import kind, `syllabus`, writes the lessons of **one** course's syllabus with the same
wizard, job tracking, audit and undo as #28/#31. Journal idx 24, tag `0025_syllabus_import`
(snapshot chained to 0024's). Rollback `drizzle/down/0025_syllabus_import.sql` is exact and
refuses while an import job or saved mapping of kind `syllabus` exists. Tested as `iem_app` in
`tests/db/syllabus-import-schema.test.ts`.

- **Scope:** `import_job`/`import_row` stay branch-scoped (job branch = the user's current
  branch); the syllabus is tenant-level (0022). Every student-records role of the branch still
  reads the job in the history.
- **Columns:** `import_job.course_id` (FK `import_job_course_fk` to `course`, no cascade; set on
  INSERT only, no app UPDATE grant; `import_job_course_check`: set iff `kind = 'syllabus'`),
  `import_job.syllabus_mode` (`append | replace`, `SYLLABUS_IMPORT_MODES`; NULL until the check
  step, app may change it until the commit; `import_job_syllabus_mode_committed_check`: required
  for `committed`/`undone`), `import_job.undo_data` (JSON object; job-level undo data, written
  only by the committing transaction), `import_row.syllabus_lesson_id` (FK to `syllabus_lesson`,
  `ON DELETE SET NULL (syllabus_lesson_id)`; a result like `enrolment_id`),
  `syllabus.last_write_xact` and `syllabus_lesson.last_write_xact` (stamps). New app grants:
  UPDATE (`syllabus_mode`, `undo_data`) on `import_job`; UPDATE (`last_write_xact`) on
  `syllabus` (for the stamp trigger; the stamp overwrites whatever is sent).
- **Who (#91 AC5):** trigger `import_job_syllabus_guard` (BEFORE INSERT OR UPDATE) refuses any
  write of a `syllabus` job unless `app_can_manage_course(course_id)` (owner; branch manager for
  a course offered only at their branches with no class elsewhere, 0024): `42501`, also for
  sales, whom `import_job_status_guard` admits for the other kinds. `import_row_result_guard`
  refuses client writes of a syllabus job's rows on the same rule. `app_import_used_records`
  refuses such callers with `42501`.
- **Stamps:** `<table>_stamp_write_xact` on `syllabus` and `syllabus_lesson`; trigger
  `syllabus_lesson_stamp_syllabus` (AFTER INSERT/UPDATE/DELETE, invoker) also stamps the
  lesson's syllabus, so `syllabus.last_write_xact` is the last transaction that changed the
  syllabus or any lesson (including a delete, and writers that do not bump `version`).
- **Commit** (one transaction, after `update import_job set syllabus_mode = $mode` and
  `status = 'committed'`): lock the syllabus row (`for update`), insert it if missing, else
  bump `version` (the editor's lock: an open editor gets `conflict.stale`). Append: insert the
  file's lessons numbered after the last one. Replace: refuse early (friendly error) if a lesson
  is taught or reported (`taughtLessonIds` of the editor); snapshot every existing lesson
  (`id, sequence_no, title, vocabulary, grammar, skills, materials, planned_exercises,
  extra_content, version, created_at`) into `import_job.undo_data` (`{"removedLessons": [...]}`),
  park them (`sequence_no + 10000`), insert the file's lessons 1..n, re-link the sessions not
  yet taught by number (the editor's `relinkSessions`), delete the parked lessons (the foreign
  keys from `class_session` and `lesson_report` still refuse a referenced lesson, `23503`).
  Each `import_row` gets `status = 'imported'` and `syllabus_lesson_id` (only while the job is
  committed by this transaction, only a lesson of the job's course).
- **Used check:** `app_import_used_records` for kind `syllabus` locks the syllabus row and the
  job's lessons and returns (`student_id` NULL): `syllabus` `edited` (stamp is not the job's
  `committed_xact`, or a created lesson no longer exists), `course` `edited` (no syllabus any
  more), `syllabus_lesson` `edited | taught | lesson_report`. Any later editor save or import
  blocks the undo (fail closed; also an earlier job whose lessons a later replace removed and
  whose undo restored them).
- **Undo order:** (1) lock the job, 404/409; (2) `app_import_used_records`: any row, refuse;
  (3) `status = 'undone'`; (4) lock the syllabus row, bump `version`; park the created lessons;
  re-insert `undo_data.removedLessons` with their ids and values (replace); re-link the
  sessions not yet taught by number excluding the parked lessons; delete the created lessons
  (`import_row.syllabus_lesson_id` is cleared by the foreign key); (5) rows `undone`;
  (6) `import.undone`. A session marked taught concurrently makes step 4 fail (`23503`): the
  transaction rolls back.
- **Audit:** no new actions; `import.uploaded/checked/committed/undone` with `kind: 'syllabus'`
  (counts-only metadata keys are the service's to add in `src/lib/audit/metadata.ts`).

### Migrated: lesson links follow the syllabus (issue #99, `drizzle/0026_lessons_relinked.sql`)

One SQL rule sets `class_session.syllabus_lesson_id` for every session not yet taught; every
path calls it instead of writing links itself: session generation (#38), the planners'
"re-link lessons" action (#99 AC2), the syllabus editor (#90) and the syllabus import and its
undo (#91), later the lesson report (#92) and session cancel/move. It replaces the
"lesson n = session n" `relinkSessions` of `src/features/syllabus/service.ts` (defaults rows 90
and 93). Journal idx 25, tag `0026_lessons_relinked` (snapshot chained to 0025's). Rollback
`drizzle/down/0026_lessons_relinked.sql` drops the functions, the trigger and the audit action; it refuses
while `audit_log` holds `class.lessons_relinked`; links already written stay. Tested as
`iem_app` in `tests/db/lesson-relink.test.ts`.

- **Rule, per class:** sessions in order of `starts_at`, then `sequence_no`, then `id`, with a
  pointer `next = 1`. Taught: link unchanged (AC5); with lesson L, `next = L.sequence_no + 1`, or
  `L.sequence_no` when its lesson report has `coverage = 'partial'` (AC3); without a lesson,
  `next + 1`, or unchanged when its report is partial (AC2, defaults row 94, a guess).
  Cancelled: no lesson (AC4). Scheduled or moved: the lesson numbered `next` of the course's
  syllabus, none past the last lesson or without a syllabus (AC1); `next + 1`. Moves and
  holiday pushes are handled by the date order. Parked lessons (`sequence_no + 10000`, import
  replace and undo) are never reached.
- **Who:** SECURITY INVOKER; the caller must pass `app_can_plan_schedule()` (owner, branch
  manager, sales; defaults row 41) and `app_can_see_student_records()` (it reads lesson report
  coverage): `42501` otherwise (teachers, HR, accountants), before anything is read. The class
  must be one the caller may update (`SELECT ... FOR UPDATE` under RLS): `P0002` for another
  branch's or tenant's class. `class_session_guard` and `class_session_syllabus_guard` still
  apply to each write.
- **Lock order (every path):** (syllabus row →) course row → the course's classes (id order) →
  their sessions (class id, then walk order) → lessons. The relink takes the class row
  `FOR UPDATE` (session generation already holds it), then its sessions `FOR NO KEY UPDATE`;
  its updates key-share the linked lessons. A syllabus writer (editor, import and undo) writes
  the syllabus row first (lock + version bump, before any lesson: keep it so), and the trigger
  `syllabus_lock_course_plan` (BEFORE INSERT OR UPDATE ON syllabus) then locks the course row
  `FOR UPDATE` (class and enrolment inserts key-share it, so a class created meanwhile is
  generated before or after the save, never against half-renumbered lessons) and every class
  and session of the course, before it renumbers or deletes a lesson. So no writer holds a
  lesson while waiting for a class (deadlock with a relink or regeneration, #99 review). The
  relink does not lock the syllabus row: a row lock needs the syllabus UPDATE policy
  (`app_can_manage_course`), which sales and some branch managers fail (they would read "no
  syllabus"), and generation would take it after the class. Non-editors lock nothing in the
  trigger; the syllabus policies refuse their write as before.
- **Writes:** only sessions whose link changes are updated (no `version` bump); returns the
  number changed.
- **Audit:** the functions write none. The manual action logs `class.lessons_relinked`
  (entity = the class; metadata `upcomingUpdatedCount`, the function's result). Generation,
  the editor and the import keep their own actions (`class.sessions_generated`,
  `syllabus.changed` and `import.*` with `upcomingUpdatedCount`).
- **Course variant:** every class of the course the caller may update, in id order (all
  statuses, so an untaught session of a finished class also lets go of a removed lesson); call
  it after the lessons are final and before deleting parked lessons. The syllabus editors
  (owner; branch manager with no class of the course elsewhere, 0024) reach every class.

```sql
app_relink_class_lessons(p_class_id uuid) RETURNS integer    -- invoker; 42501, P0002
app_relink_course_lessons(p_course_id uuid) RETURNS integer  -- invoker; 42501; sum over classes
```

### Migrated: lesson report save (issue #92, `drizzle/0027_lesson_report_save.sql`)

What the teacher's lesson report needs from the database: the two audit actions, a report only
for a taught session, the lesson links re-linked when a report's coverage changes, and the
pre-fill read. No table or column changes. Journal idx 26, tag `0027_lesson_report_save`
(snapshot chained to 0026's). Rollback `drizzle/down/0027_lesson_report_save.sql` drops the
triggers and functions, restores the 0022 `lesson_report_guard` and the 0026 action list; it
refuses while `audit_log` holds either new action; links already written stay. Tested as
`iem_app` in `tests/db/lesson-report-save.test.ts`. Report contents stay generic while defaults
row 50 is open (0022).

- **Taught session first (AC1):** `lesson_report_guard` now also refuses an INSERT unless the
  session's status is `taught` (`23514`, "needs the session's attendance first"). Saving
  attendance marks a started session taught (#41, defaults row 8); the 0026 walk reads coverage
  only for taught sessions, so a partial report on an untaught session would be ignored and
  never re-linked. Updates (corrections) are unchanged. The guard fires before row security,
  so a caller outside the window on an untaught session gets `23514`, not `42501`.
- **Re-link (AC3), trigger, not service:** `lesson_report_relink()` (SECURITY DEFINER, pinned
  `search_path`, not executable by PUBLIC) runs as two row triggers on `lesson_report`:
  `lesson_report_lock_plan` (BEFORE) and `lesson_report_relink` (AFTER), both on INSERT, UPDATE
  OF `coverage` and DELETE. They act only when the walk can change: an INSERT with `partial`,
  an UPDATE that changes `coverage` (either way), a DELETE of a `partial` report. Every writer is
  covered (teacher and substitute in the window, owner and branch managers at any time, their
  deletes). A teacher cannot run `app_relink_class_lessons` nor write session links, so the
  function switches context the way `app_course_has_class_outside` does (0024): it keeps the
  caller's user id, sets role `branch_manager` and `branch_ids` = the class's branch only, does
  one thing (BEFORE: lock the class row; AFTER: `app_relink_class_lessons(class)`), and restores
  the caller's settings (an error aborts the (sub)transaction, which restores them too). It
  switches only after the caller's own context shows the write is theirs: a signed-in `user`
  of the row's tenant who sees the session; on INSERT (before row security runs) also
  `app_branch_allowed` and `app_can_write_lesson_report`. Contexts without a user (the seed's
  system actor, tenant offboarding cascades) never re-link.
- **Lock order:** course → class → sessions → lessons, as in 0026. A report INSERT key-shares
  its session and lesson in the foreign-key checks (AFTER triggers that fire before
  `lesson_report_relink` by name), so the class lock is taken in the BEFORE trigger, before the
  lesson. Otherwise a syllabus writer holding the course plan and renumbering that lesson
  deadlocks with the save (`40P01`; the test reproduces it with the BEFORE trigger dropped). The
  report row is outside the order: an UPDATE or DELETE locks it before the class, while
  `INSERT ... ON CONFLICT DO UPDATE` takes the class (BEFORE INSERT) before the existing row. The
  service must therefore lock an existing report first (`select ... for update`, which also
  serves the `version` check) and then INSERT or UPDATE, never upsert. The service must also
  not write the session (mark it taught) earlier in the same transaction: that locks a session
  before the class. Mark it taught in the attendance transaction (#41) or a separate one.
- **Pre-fill (AC1, AC3, AC5):** `app_lesson_report_prefill(p_class_session_id)` (SECURITY
  DEFINER, VOLATILE, EXECUTE for `iem_app` only) returns one row: the session's syllabus lesson
  (all NULL without a lesson, AC5) and, from the nearest earlier non-cancelled session of the
  class in walk order (`starts_at`, `sequence_no`, `id`), its session id, report lesson and
  `carry_over`, only when that session is taught and its report is `partial`. The previous
  session may be another teacher's (a substitute, or the class teacher of a covered session),
  which the caller cannot read (`class_session_teacher_select`, `app_can_read_lesson_report`),
  so that one read runs in the same switched context as the trigger. Callers:
  `app_can_read_lesson_report` (student-records roles, the teacher or substitute of the
  session) for a session visible to them; no row for HR, other teachers, other branches or
  tenants, system or anonymous actors (the service answers 404, and 403 for HR from its own
  check, #92 AC6). It returns only lesson content and the structured `carry_over` object,
  never the previous report's note or other fields.
- **Audit:** the triggers write none; the service writes them (with its save, same transaction).
  `lesson_report.saved`: the teacher's or substitute's save in the window; entity = the
  `lesson_report`; metadata `classId`, `syllabusLessonId` (nullable), `coverage`, `created`,
  `fields` (LESSON_REPORT_AUDIT_FIELDS: names, never texts). `lesson_report.corrected`: an owner's
  or branch manager's create or change, inside or after the window; the same keys plus
  `previousCoverage` (null when created), `afterWindow` and `reasonCode` (OVERRIDE_REASON_CODES,
  as `attendance.corrected`; required after the window). The reason is a code, never free text
  (the allowlist and the sanitiser drop `reason`, `teacherNote` and the like).
- **Left to the service:** the "save attendance first" message before the INSERT; the window
  (`app_can_write_lesson_report` is the UI's "can edit"); topic required when there is no lesson
  (the column is NOT NULL, AC5); the reason code after the window; the shapes of
  `covered_content`, `carry_over` and `materials` (zod); picking the audit action by role; the
  parent message event (#94); the lock order above.

```sql
app_lesson_report_prefill(p_class_session_id uuid)  -- SECURITY DEFINER; no row unless the caller may read the report
  RETURNS TABLE (syllabus_lesson_id uuid, sequence_no smallint, title text, vocabulary text, grammar text,
                 skills text, materials jsonb, planned_exercises jsonb, extra_content jsonb,
                 carry_over_class_session_id uuid, carry_over_syllabus_lesson_id uuid, carry_over jsonb)
lesson_report_relink() RETURNS trigger              -- SECURITY DEFINER; triggers lesson_report_lock_plan (BEFORE), lesson_report_relink (AFTER)
```

### Migrated: exercise due date default (issue #93, `drizzle/0029_next_session_day.sql`)

The one database gap of the exercises on a lesson report (`exercise`, its RLS and
`exercise_guard` exist since 0022): AC2's default due date, the next session's date. No table,
column or audit action changes. Journal idx 27, tag `0029_next_session_day` (snapshot a copy
chained to 0027's). Rollback `drizzle/down/0029_next_session_day.sql` drops the function (exact).
Tested as `iem_app` in `tests/db/next-session-day.test.ts`.

- **`app_next_session_day(p_class_session_id)`** (SECURITY DEFINER, VOLATILE, pinned
  `search_path`, EXECUTE for `iem_app` only) returns the local date, in the tenant's
  `time_zone`, of the nearest later non-cancelled session (taught or scheduled) of the same
  class in walk order (`starts_at`, `sequence_no`, `id`): the same local day `exercise_guard`
  compares due dates with, so the default always passes the guard. NULL when there is no later
  session (the service leaves the due date empty or asks for one) and when the caller may not
  read this session's report. Only the date leaves the function: no id, teacher or status of
  the next session.
- **Why a definer:** the next session may be another teacher's (the caller substitutes this
  session, or the next one was handed to another teacher), hidden by
  `class_session_teacher_select`. Same gate and context switch as `app_lesson_report_prefill`
  (0027): a signed-in `user` of the tenant, `app_can_read_lesson_report` (student-records roles
  of the branch, the teacher or substitute of the session; not HR, not other teachers), the
  session visible under the caller's policies; then role `branch_manager` with `branch_ids` =
  the session's branch for the one read, settings restored. A separate function rather than a
  column of the pre-fill: changing the pre-fill's result type means DROP and CREATE of a
  function the service already calls, and the due date is only needed when the report has
  exercises.
- **Audit:** no new action. `lesson_report.saved` and `lesson_report.corrected` name exercise
  changes in `metadata.fields` as `"exercises"` (LESSON_REPORT_AUDIT_FIELDS, TS only): any
  exercise added, removed (unticked) or changed, due date included; never titles,
  instructions or links. The exercises are written in the same transaction as the report and
  its audit entry.
- **Left to the service:** the Vietnamese message for a due date before the session (the guard
  raises `23514`); exercises only on a saved report (they reference it); pre-ticking the
  lesson's `planned_exercises` (AC1, from `app_lesson_report_prefill`); the lock order of 0027
  (lock the report first; exercises after the report row).

```sql
app_next_session_day(p_class_session_id uuid) RETURNS date  -- SECURITY DEFINER; NULL when none or not allowed
```

### Migrated: portal lessons (issue #95, `drizzle/0031_portal_lessons.sql`)

Parents and students read lesson reports, exercises and syllabus progress in the portal. No
table, column, index or audit action changes. Journal idx 29, tag `0031_portal_lessons`
(`when` 1796706000000; snapshot a copy of 0030's, chained after `0030_message_queue`; number
0028 is unused). Rollback
`drizzle/down/0031_portal_lessons.sql` drops the functions and owner policies and restores the
three select policies exactly (tested). Tested as `iem_app` in the anonymous portal context in
`tests/db/portal-lessons.test.ts`.

- **Policies, as `0009`/`0015`** (ADR `0010`): the definer (`iem_owner`) is bound by FORCE RLS,
  and `lesson_report`, `exercise` and `attendance` had restrictive SELECT policies for every
  role. Those are now `TO iem_app` (unchanged expressions); `*_owner_select` (restrictive,
  `TO iem_owner`) keeps the staff rule OR the anonymous actor; `*_portal_read` (permissive,
  `TO iem_owner`, SELECT, current tenant and anonymous actor) has the shape of
  `class_session_portal_read` and is listed in `BRANCHLESS_PERMISSIVE_POLICIES`. The app
  role's anonymous context still reads none of these rows (tested).
- **Roster rule** (list and detail): a session counts when the student has a
  `class_enrolment` row of the session's class with `joined_on <=` the session's local date
  (tenant time zone) and `left_on` NULL or `>=` it. Classes of any status (the child's
  history). An absent student still sees the report, with their status (AC4).
- **Never returned:** `attendance.note` (defaults row 92), `recorded_by`/`updated_by`,
  `lesson_report.saved_by`, other students' attendance, staff names, money. The teacher note is
  returned: the #92 form tells teachers the class's parents read it.
- **Progress marks** (per current class, as `app_portal_student_classes`; two classes of the
  same course each get their own rows): `done` = the class has a `full` report whose
  `syllabus_lesson_id` (the report's own link) is the lesson, `done_on` the latest such local
  date; `next` = otherwise, the lesson linked (0026 walk) to the class's first session in walk
  order (`starts_at`, `sequence_no`, `id`) that is `scheduled` or `moved` and has a lesson,
  i.e. what the class teaches next (a partly covered lesson stays next; a past session without
  saved attendance is not taught yet, so its lesson stays next); none when no such session
  exists or its lesson is done; `upcoming` = every other lesson (also a lesson taught without a
  report yet or without a full one). Class-level: independent of the student's attendance.
- **Functions** (SECURITY DEFINER, STABLE, pinned `search_path`, EXECUTE for `iem_app` only;
  42501 outside the anonymous context of a tenant; no rows when the student is not one of the
  account's eligible students, so the page answers 404):

```sql
app_portal_student_lessons(p_portal_account_id uuid, p_student_id uuid,
                           p_before_starts_at timestamptz, p_before_session_id uuid, p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, topic text,
                 coverage text, exercise_count integer, attendance_status text)
  -- sessions with a report, roster rule, starts_at DESC, id DESC; keyset: pass the last row's
  -- (starts_at, class_session_id), both NULL = first page, id NULL = strictly earlier;
  -- p_limit 1-50 (NULL or < 1: none; > 50: 54000)
app_portal_student_lesson(p_portal_account_id uuid, p_student_id uuid, p_class_session_id uuid)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text, course_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, topic text, coverage text,
                 covered_content jsonb, carry_over jsonb, materials jsonb, teacher_note text,
                 syllabus_lesson_id uuid, lesson_sequence_no smallint, lesson_title text,
                 attendance_status text, saved_at timestamptz, exercises jsonb)
  -- one row or none (roster rule, report exists); exercises: [{exercise_id, sort_order, title,
  -- instructions, link, due_date "YYYY-MM-DD"}] by sort_order, id; [] when none
app_portal_student_syllabus_progress(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (class_id uuid, class_code text, class_name text, course_id uuid, course_name text,
                 syllabus_lesson_id uuid, sequence_no smallint, title text, mark text, done_on date)
  -- mark 'done' | 'next' | 'upcoming'; join app_portal_student_syllabus on syllabus_lesson_id
  -- for the lesson content; ordered by class start date, name, id, then lesson number
```

- **Left to slice B:** materials and links in JSON are not checked by the database: render
  http(s) links only, in a new tab (AC2); 404 for an empty result; the Vietnamese labels of
  attendance statuses and marks.

### Migrated: payments (issue #72, `drizzle/0032_payments.sql`)

Schema v3 part 1 for slice A (#83-#88): instalments, payments, receipts and receipt numbers,
plus the commission accrual outbox for slice D. Journal idx 30, tag `0032_payments` (`when`
1796708000000, snapshot chained after `0031_portal_lessons`). `audit_log_action_check` is 0031's
list plus `payment.recorded` and `payment.voided`. Rollback `drizzle/down/0032_payments.sql`
refuses while any payment or payment audit entry exists (money rows and audit history are
never dropped by a rollback); otherwise it drops the functions and the five tables and restores
the action list (tested). Tested as `iem_app` in `tests/db/payments.test.ts`.

| Table | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|
| `payment_schedule` (instalments) | branch | read `app_can_read_tuition`; insert and update `app_can_write_tuition`; trigger `payment_schedule_guard`: new rows `due`, `created_by`/`created_at` stamped from the context; only `due` -> `cancelled`. Since `0036` (#83): written only by `app_replace_payment_schedule()` (see "Migrated: payment schedule editing") | S (was S I, U on `status`, `version`, `updated_at` until `0036`) |
| `payment` (strictly append-only) | branch | read `app_can_read_tuition`; insert and update `app_can_write_tuition` (for the definers); restrictive DELETE `false`; trigger `payment_guard`: `created_at`/`last_write_xact` stamped, inserted unvoided, an update may only set the three void columns once | S |
| `receipt` (strictly append-only) | branch | read `app_can_read_tuition`; insert `app_can_write_tuition`; restrictive UPDATE and DELETE `false` | S |
| `receipt_counter` | branch | read `app_can_read_tuition`; insert and update `app_can_write_tuition`; restrictive DELETE `false` | S |
| `commission_accrual_job` (outbox; ids only in 0032, since `0055` also `paid_before_vnd` of a refund request, a tuition figure read like tuition: see "Migrated: referrals, vouchers, discount requests, targets and commission") | branch | read: `system` actor or `app_can_read_tuition`; insert `app_can_write_tuition` (the definers); update: `system` actor only; trigger `commission_accrual_job_guard`: new rows `pending`, only `pending` -> `done` with `processed_at` stamped | S, U on `status`, `processed_at`, `updated_at` |

- **Restricted as whole tables** (`0006` §2, AC1-AC2): every table has `branch_id NOT NULL`, the
  `tenant_branch_isolation` policy and restrictive per-command tuition policies. Teacher, HR,
  anonymous (pre-sign-in and portal) and `system` contexts read zero rows of the four tuition
  tables; the `system` actor reads only `commission_accrual_job`. Portal tuition comes with
  its own definer helper (week 4).
- **Writers** (AC4-AC5). The app role has SELECT only on `payment`, `receipt`, `receipt_counter`;
  the only writers are two SECURITY DEFINER functions (pinned `search_path`, EXECUTE for
  `iem_app`, in the definer inventory of `tests/db/portal-sign-in.test.ts`). None of the
  tables' policies is `TO iem_app`, so inside the definers the owner role is bound by the same
  policies, evaluated in the caller's context: the caller still needs tuition write rights at
  the branch. Instalments: since `0036` (#83) written only by `app_replace_payment_schedule()`,
  which enforces the plan rules (see "Migrated: payment schedule editing").

```sql
-- Replaced by 0038 (#84): no instalment argument, p_note and p_allow_overpayment added, balance
-- returned; see "Migrated: recording payments".
app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamptz,
                   p_payment_schedule_id uuid, p_idempotency_key uuid)
  RETURNS TABLE (payment_id uuid, receipt_id uuid, receipt_number text, branch_id uuid, replayed boolean)
  -- signed-in staff (actor 'user') with app_can_write_tuition at the enrolment's branch and a
  -- role in payments.record_roles; inserts payment, receipt (number from app_receipt_number)
  -- and a 'payment_recorded' commission_accrual_job row in the caller's transaction
app_void_payment(p_payment_id uuid, p_reason text)
  RETURNS TABLE (payment_id uuid, enrolment_id uuid, branch_id uuid, amount_vnd bigint,
                 voided_at timestamptz, own_same_day boolean)
  -- role in payments.void_roles, or in payments.void_own_same_day_roles for a payment the
  -- caller recorded on the same day (tenant time zone); reason 1-500 characters after trim;
  -- enqueues 'payment_voided'; the receipt stays
app_tuition_status(p_enrolment_ids uuid[])   -- SECURITY INVOKER, STABLE; at most 1000 ids
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, paid_vnd bigint,
                 balance_vnd bigint, status text)
  -- agreed price = highest enrolment_price revision; paid = payments not voided; balance =
  -- price - paid (negative when overpaid); status 'paid' | 'partly_paid' | 'unpaid' |
  -- 'no_price' (no price row, issue #30: price and balance NULL). Only enrolments where
  -- app_can_read_tuition(branch_id): teacher, HR and non-staff contexts get zero rows
```

  Errors carry the SQLSTATE and a constraint name (`PAYMENT_DB_ERRORS` in
  `src/modules/records/payments.ts`): `42501` `payment_record_role` / `payment_void_role`,
  `23503` `payment_enrolment_fk`; until `0038` also `payment_schedule_fk`, `23514`
  `payment_schedule_cancelled` and `payment_schedule_mismatch` (`0036`), gone with the instalment
  argument (#84; new codes in "Migrated: recording payments"); `23514` `payment_amount_vnd_check` (amount not 1 to 999 999 999 999; also on
  `payment_schedule`), `payment_method_check`, `payment_paid_at_check` (before 2000 or more
  than five minutes in the future), `payment_already_voided`, `payment_void_reason_check`,
  `23505` `payment_idempotency_mismatch`, `payment_tenant_idempotency_key_key` (race, below),
  `receipt_tenant_receipt_number_key` (no free receipt number after 1000 attempts), `P0002`
  `payment_not_found`, `22023` for a malformed setting. `recordPayment` throws a `RangeError`
  before calling the database when `amountVnd` is not a safe integer; `getTuitionStatus`
  drops ids that are not UUIDs (they are absent from the result, like invisible ones) and
  binds one parameter per id. Payments on finished or cancelled enrolments are not refused (no
  rule yet; slice A may warn); overpayment needs a confirmation since `0038` (#84).
- **TypeScript contract** (`@/modules/records`): `recordPayment(tx, input, request?)`,
  `voidPayment(tx, { paymentId, reason }, request?)` (both write their audit entry in the same
  transaction; a replay writes none) and `getTuitionStatus(tx, enrolmentIds)`. Slice A builds
  validation, `can()` checks, screens and error copy on top.
- **Idempotency** (ADR `0007`): stored on the row, `payment.idempotency_key` unique per tenant.
  A repeat with the same input by the same user returns the first payment (`replayed = true`);
  different input raises `payment_idempotency_mismatch`; two concurrent calls with one key:
  the second fails on `payment_tenant_idempotency_key_key` and a retry returns the first. If
  the first payment is not visible to the caller (another branch, or no longer readable), the
  retry raises the same race error again, because the lookup runs under row security: the
  client retries at most once and then reports `idempotency.mismatch` (a fresh key starts a
  new payment). A generic idempotency table for other commands is still to come (ADR `0007`,
  amended).
- **Stamps**: `payment.last_write_xact` is set on INSERT only. A void does not stamp it
  (`payment_guard` keeps it unchanged), so `app_xact_wrote(last_write_xact)` means "recorded
  in this transaction", never "voided in this transaction"; read `voided_at`/`voided_by` for
  voids.
- **Receipt numbers** (AC3, defaults row 47). `app_receipt_number(branch, issued_at)` (internal,
  no app EXECUTE) renders the tenant setting `payments.receipt_number_format` (JSON string;
  tokens `{branch}` = branch code, `{yyyy}`/`{yy}` = year of issue in the tenant's time zone,
  `{seq}`/`{seq:N}` = counter zero-padded to N digits and never truncated; default
  `{branch}-{yyyy}-{seq:5}`; literal text is the prefix) with the per-branch counter for that
  year (`payments.receipt_number_reset` `"yearly"`, default) or a single per-branch counter
  (`"never"`, stored as year 0). The format must contain `{seq}` and `{branch}` once; a year
  token when yearly and none when `"never"` (a counter that never restarts next to the year of
  issue would render this year's numbers again, so the default format is refused with
  `"never"`); and `{branch}` must start or end the format or be set off by a literal character
  that is not a letter or digit on each side (`{branch}{yy}{seq}` is refused: `CS1`+`26`+`4`
  and `CS12`+`6`+`4` both read `CS1264`). The counter row is taken with `INSERT ... ON CONFLICT DO UPDATE`, so
  concurrent payments of a branch serialise on it until commit: distinct consecutive numbers,
  and a rolled-back payment gives its number back (tested with two connections).
  `receipt_tenant_receipt_number_key` backs uniqueness per tenant whatever the format, and
  `app_record_payment()` skips a number that is already taken (a format or reset change, or a
  branch code containing the separator) and draws the next one, up to 1000 times: numbers in
  the caller's branches by a lookup, others by catching the unique key in a subtransaction
  (nothing else about the other receipt is disclosed). Skipped counter values stay used. So a
  settings change never locks a branch out of recording payments (tested).
- **Commission accrual** (AC6, `0006` §2). The payment's transaction only inserts a
  `commission_accrual_job` row (`payment_recorded` or `payment_voided`, unique per payment and
  event, ids only as of 0032). Smallest reversible option until #117: a plain outbox table, no pg-boss
  call from SQL. #117's worker runs as the `system` actor, reads pending rows per tenant
  (index `commission_accrual_job_tenant_pending_idx`), writes commission rows and marks the
  request `done`. Superseded by `0055` (#117): the job is the definer `app_commission_accrue_pending`,
  which reads the payment itself, and refund requests carry one figure, `paid_before_vnd` (the
  table is no longer "ids only"; its select policy already admits tuition readers and `system`
  only). Current rules: "Migrated: commission reversal fix (#264, #152)".
- **Who records and voids** (defaults row 45, an owner question): tenant settings
  `payments.record_roles` (default owner, branch_manager, accountant, sales),
  `payments.void_roles` (default owner, branch_manager, accountant) and
  `payments.void_own_same_day_roles` (default sales), JSON arrays of tuition roles, read by
  the definers through the internal `app_payment_roles_setting()`. A setting can narrow the
  tuition roles, never add teacher or HR (22023).
- **Rounding** (defaults row 33): nothing here rounds; amounts are entered in whole đồng.
  Splitting an agreed price into instalments uses slice A's shared rounding function.
- **Deletion**: an enrolment with payments cannot be deleted (`payment_enrolment_fk` NO
  ACTION), so an import with paid enrolments cannot be undone (defaults row 18: a payment
  "uses" the record). Instalments are lines of the enrolment and cascade with it, like
  `enrolment_price`.
- **Seed**: each seed tenant has a two-instalment plan and one paid instalment per branch,
  recorded through `app_record_payment()` (receipt `<branch code>-<year>-00001`).

### Migrated: restricted audit entries (issue #227, `drizzle/0034_audit_restricted_read.sql`)

No table change: two functions and one policy on `audit_log`. Journal idx 31, tag
`0034_audit_restricted_read` (`when` 1796712000000, snapshot `0034_snapshot.json`: no schema
change of its own; rechained after `0033_message_render` when that merged, see below). `0033` is reserved for the message queue thread; if
it lands later its journal entry goes after this one (or is rechained before it) with its own
`when`, since drizzle applies by journal order. Rollback `drizzle/down/0034_audit_restricted_read.sql`
drops the policy and both functions (no data; tested). Tested as `iem_app` in
`tests/db/audit-restricted.test.ts`.

| Object | What it does |
|---|---|
| `app_audit_action_category(p_action text) RETURNS text` | `IMMUTABLE`. The single SQL list of restricted audit actions: `'tuition'`, `'pay'`, `'commission'` or NULL. Must equal `AUDIT_RESTRICTED_ACTIONS` (`src/lib/audit/actions.ts`); the DB test compares them for every action in `AUDIT_ACTIONS`. |
| `app_can_read_audit_category(p_category text, p_branch_id uuid) RETURNS boolean` | `STABLE`. NULL category: true (unchanged access). `tuition` with a branch: `app_can_read_tuition(branch)`. Otherwise the branch must be allowed (when set) and the actor a signed-in `user` whose role reads the family: tuition owner, branch manager, accountant, sales; pay owner, branch manager, accountant, HR; commission owner, branch manager, accountant. Unknown category: false. |
| policy `audit_log_restricted_read` | `AS RESTRICTIVE FOR SELECT USING (app_can_read_audit_category(app_audit_action_category(action), branch_id))`, AND-ed with the tenant policy `audit_log_select` (0001). INSERT is unchanged: a teacher's request may write an entry it cannot read back (the writer uses no `RETURNING`). |

- **Who reads tuition entries**: owner, branch manager, accountant and sales of the entry's
  branch (`payment.*`, `enrolment.created` carry the branch). Entries without a branch
  (`course.fee_changed`, which spans the course's branches) are read by those roles in any of
  their branches. Teacher, HR, anonymous (pre-sign-in, portal) and `system` contexts read none.
  Other entries are read exactly as before.
- **Pay and commission**: no audit action carries pay or commission figures yet. When one is
  added, list it in both places with its family; its rule here is the family's role list
  without the "own only" clause of `app_can_read_pay` / `app_can_read_commission` (an entry
  has no subject column), so a teacher or salesperson reads none of them, even their own. If
  "own" entries are wanted, the migration that adds the first such action extends
  `app_can_read_audit_category` (e.g. a subject id in a column).
- **Owner audit log screen (#180)** needs nothing else: it reads `audit_log` as the owner and
  sees everything of the tenant; branch-limited viewers get restricted entries of their branches only.

### Migrated: message rendering and fan-out (issue #80, `drizzle/0033_message_render.sql`, ADR `0011` §3a, §4, §7)

What the queue worker renders and to whom a student request goes. Journal idx 32, tag
`0033_message_render` (`when` 1796714000000, so it applies after `0032` and `0034`: file numbers
are claimed, the journal sets the run order). Snapshots are chained in file order
(`0032` -> `0033` -> `0034`), because drizzle-kit takes the last snapshot by file name as the
base for the next migration: `0033_snapshot.json` is `0032`'s plus the message checks, and
`0034_snapshot.json` (no schema change of its own) is `0033`'s with its own id, so
`pnpm db:generate` reports no changes.
Generated part: `message_status_check` adds `forwarded`, `message_last_error_code_check` adds
`value_missing`, new `message_forwarded_check`. No tables, columns, indexes or audit actions.
Rollback `drizzle/down/0033_message_render.sql` is exact, and refuses while a message is
`forwarded` or carries `value_missing` (it never rewrites message history). The rollback runs as
`iem_owner` with no request context, so the check lifts `FORCE ROW LEVEL SECURITY` on `message`
for that one query, inside the rollback transaction, and restores it. Tested on that path (owner
role, no `app.*` settings) in `tests/db/message-render.test.ts`.

- **Status `forwarded`** (`MESSAGE_STATUSES`, `MESSAGE_FINAL_STATUSES`): final in
  `message_guard`; only a student-kind row with nothing rendered, sent, charged, attempted or
  failed (`message_forwarded_check`). **Error `value_missing`** (`MESSAGE_ERRORS`): a value the
  template uses is NULL in the render read.
- **Fan-out** (ADR `0011` §3a): a student-kind message is a request to the family as the
  student chose. The worker, as `system`, in one transaction: `related_ok` false → `failed` /
  `related_mismatch`; else one guardian row per `app_message_family_guardians` id
  (`ON CONFLICT DO NOTHING`; copies branch, type, related record, occasion, params,
  `send_after`, `requested_by`), then `forwarded` when ids came back and
  `message_recipient = 'parent'` (with `both` the request also goes to the student). Fan-out
  precedes the rules (enabled, approval, consent, quiet hours).
- **Policies** (owner role only; the definers run as `iem_owner` under the `system` context):
  `lesson_report_owner_select`, `exercise_owner_select`, `attendance_owner_select` admit
  `system`; `restricted_portal_identity` on `portal_account` is now `TO iem_app` (unchanged
  expression) and the owner role has `portal_account_owner_select` (same rule OR `system`),
  `_insert`, `_update`, `_delete` (same rule). The app role reads nothing more as `system`
  (tested).
- **Worker role** (ADR `0011` §7): the worker shares `iem_app`; pg-boss's schema is created and
  its queues declared by the migrate step as `iem_owner`, which then grants `iem_app` usage and
  DML on it (no `CREATE`, plus default privileges for upgrades). Implemented by #80.
- **Functions** (SECURITY DEFINER, STABLE, pinned `search_path`, `system` actor of the tenant
  only, else 42501; EXECUTE for `iem_app` only; no row for an unknown id or another tenant's):

```sql
app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text,
                 branch_name text, session_starts_at timestamptz, previous_starts_at timestamptz,
                 due_date date, absence_from date, absence_to date, course_name text,
                 amount_due_vnd bigint, payment_due_date date, sessions_left integer,
                 portal_account_id uuid, cancelled boolean, class_session_id uuid)
  -- cancelled: 0037 (app_message_obsolete); class_session_id: 0043 (lesson_report_ready,
  -- homework_reminder only; the portal lesson page's id)
  -- related_ok false: every value NULL. Else only what the type's templates use (catalog.ts):
  -- absent_notice        student, class, session start
  -- absence_confirmation student, absence_from/_to
  -- lesson_report_ready  student, class, session start (the report's session), portal account
  -- homework_reminder    student, class, due_date, portal account
  -- makeup_confirmation  student, class, branch, session start, portal account
  -- makeup_reminder      student, class, branch, session start
  -- schedule_change      student, class, session start (new), previous_starts_at (NULL until
  --                      session moves are recorded), portal account
  -- renewal_reminder     student, course, sessions_left (purchased - attendance present, late
  --                      or absent, floor 0; NULL for courses sold by months; defaults row 29)
  -- payment_reminder, overdue_reminder: nothing but center_name (instalment not identified by
  --                      the message; see open items)
  -- consent_request      student, portal account
  -- center_name for every type. portal_account_id: the recipient's own account, active, holding
  -- its holder's current phone, the student among its eligible students; else NULL.
app_message_family_guardians(p_message_id uuid) RETURNS TABLE (guardian_id uuid)
  -- student-kind, non-final, related record holds, message_recipient parent|both, student in
  -- the message's branch, guardian linked; primary contact first
  -- render_values likewise returns no row for a final message (sent, failed, skipped_*, forwarded)
```

  Both use the invoker helper `app_message_related_holds(p_message_type, p_related_type,
  p_related_id, p_student_id, p_branch_id) RETURNS boolean` (no grant to `iem_app`): the rules
  of `app_message_related_belongs` without its caller conditions, plus the type↔related pair,
  and, for `class_session`, `lesson_report` and `exercise`, the student must have been on the
  class roster **on the session's local day** (`joined_on <= day <= left_on`): a student who
  left gets no notice about later sessions.
- **Left to #80:** formatting (dates and times in the tenant's time zone, `formatVnd`), the
  plain portal address when `portal_account_id` is NULL, `value_missing` when a used value is
  NULL, pg-boss setup and grants, and refreshing `portal_account_student` at portal-link
  sign-in.

### Migrated: portal teacher names (issue #218, `drizzle/0035_portal_teacher_name.sql`)

No table change. Journal idx 34, tag `0035_portal_teacher_name` (`when` 1796717000000, runs after 0036_payment_schedule_edit),
snapshot `0035_snapshot.json` = `0034`'s with its own id
(`prevId` = `0034`'s), so `pnpm db:generate` reports no changes.

- `app_portal_student_classes` and `app_portal_student_sessions` (0015) are replaced with
  identical signatures, owner, grants and pinned `search_path`; `teacher_display_name` is now
  `teacher.display_name` (class teacher, or the session's substitute if set) instead of
  `coalesce(display_name, full_name)`. NULL means "no name to show": no teacher assigned, or a
  teacher without a display name. Families never see a teacher's legal name (minimum data).
- **Portal UI:** a NULL name is left out (no teacher row on the class card, no teacher line on
  the session), because NULL can also mean no teacher is assigned and any placeholder text
  would claim one or the other. The staff teacher form says an empty display name shows no
  name in the portal (glossary `displayName`). Requiring a display name for assigned teachers
  was rejected: it would block class and substitute assignment on a portal-only field and
  needs a backfill for existing teachers.
- **Rollback** `drizzle/down/0035_portal_teacher_name.sql` restores the 0015 bodies exactly (no
  data). Tested in `tests/db/portal-timetable.test.ts` (nameless class teacher and substitute).

### Migrated: payment schedule editing (issue #83, `drizzle/0036_payment_schedule_edit.sql`)

Journal idx 33, tag `0036_payment_schedule_edit` (`when` 1796716000000, snapshot
`0036_snapshot.json`, chained in file order after `0035_portal_teacher_name`; the only Drizzle-visible change
is `audit_log_action_check` plus `payment_schedule.changed`). Rollback
`drizzle/down/0036_payment_schedule_edit.sql` restores 0032's `app_record_payment` and
`payment_schedule_guard`, the app's INSERT and status UPDATE grants, 0034's
`app_audit_action_category` and action list, and drops the three functions; rows edited in place
stay valid 0032 rows; it refuses while `payment_schedule.changed` entries exist (tested). Tested
as `iem_app` in `tests/db/payment-schedule.test.ts` (AC2-AC6, roles, concurrency with two
connections, rollback).

**Design decisions.**

- **One writer, whole schedule.** The app role lost INSERT/UPDATE on `payment_schedule`;
  `app_replace_payment_schedule()` (SECURITY DEFINER, in the definer inventory) saves the whole
  schedule in one call. `payment_schedule_guard` now refuses any INSERT or UPDATE without the
  transaction-local marker `app.payment_schedule_replace = 'on'`, which only the definer sets
  (42501 `payment_schedule_writer`, binds the owner role too; the app could set the marker but
  has no table privilege).
- **Kept instalments are edited in place**, not cancelled and re-inserted: an element with an
  `id` keeps that row, so payments (whose `payment_schedule_id` never changes) stay attached and
  "paid per instalment" stays a plain sum. Date, amount and position may change while the row
  is `due` (`version` + 1). Left-out rows are cancelled (kept as history). The 0032 promise
  "amounts never change" is dropped for instalments (never for payments); the audit entry
  records each save.
- **AC3 in the guard** (binds every writer): a row with payments that are not voided is never
  cancelled (`payment_schedule_paid_removed`); its amount never drops below the paid sum
  (`payment_schedule_below_paid`). The rule is "not lowered below paid", so an overpaid
  instalment keeps its amount and may move. Voided payments do not count. **Since `0038`
  (#84)** "paid" is the allocation rule (oldest instalment first), the check moved from the guard
  into `app_replace_payment_schedule()` (before writing, under the enrolment lock), and it applies
  only while the payments do not cover the whole new schedule; see "Migrated: recording payments".
- **AC2**: sum of the saved instalments = current agreed price (highest `enrolment_price`
  revision), exactly; no price row = refused (`payment_schedule_no_price`). An empty array is a
  valid input and only matches a price of 0.
- **AC4**: no stored flag. `app_payment_schedule_status()` compares the `due` sum with the current
  price on every read (`mismatch`), and `app_record_payment()` refuses a payment that names an
  instalment while the enrolment's schedule does not match (`payment_schedule_mismatch`). A
  payment naming no instalment is still accepted. **Since `0038` (#84)** no payment names an
  instalment, so a mismatch no longer blocks taking money; the screen shows it and the allocation
  follows the schedule once it is adjusted.
- **Settings** (defaults row 46, owner question): `payments.max_instalments` (JSON integer
  1-99, default 6; counts all instalments of the saved schedule) and `payments.schedule_roles`
  (JSON array of tuition roles, default owner, branch_manager, accountant, sales; read with
  `app_payment_roles_setting`, so it can narrow, never add teacher or HR). Malformed: 22023.
- **Concurrency**: optimistic, on a schedule stamp = md5 of the `due` rows' `id:version`
  (`app_payment_schedule_stamp`, md5('') when empty). The definer takes a transaction advisory
  lock on the enrolment (serialises saves, also of empty schedules), then `FOR UPDATE` on the
  `due` rows, then compares the stamp (40001 `payment_schedule_stale`). `app_record_payment()`
  takes `FOR SHARE` on the named instalment, so a payment and a save of the same schedule run one
  after the other and the second sees the first (tested both ways with committed transactions).
  A concurrent price change is not locked: the schedule then shows `mismatch` and is adjusted.

```sql
app_replace_payment_schedule(p_enrolment_id uuid, p_expected_stamp text, p_instalments jsonb)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, schedule_stamp text, instalment_count integer,
                 total_vnd bigint, added integer, changed integer, removed integer)
  -- SECURITY DEFINER, VOLATILE. p_instalments: JSON array in instalment order of
  -- {"id"?: uuid|null, "dueDate": "YYYY-MM-DD", "amountVnd": integer}; sequence = position.
  -- An unchanged save writes nothing (zeros, same stamp).
app_payment_schedule_status(p_enrolment_ids uuid[])   -- SECURITY INVOKER, STABLE; at most 1000 ids
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, scheduled_vnd bigint,
                 instalment_count integer, status text, schedule_stamp text)
  -- status 'matches' | 'mismatch' | 'none' (no instalments) | 'no_price'; rows only where
  -- app_can_read_tuition(branch_id): teacher, HR and non-staff contexts get zero rows
app_payment_schedule_stamp(p_enrolment_id uuid) RETURNS text   -- SECURITY INVOKER, STABLE
```

Errors (`PAYMENT_SCHEDULE_DB_ERRORS` in `src/modules/records/payments.ts`), in check order:
`42501` `payment_schedule_role` (not a staff user, role not in `payments.schedule_roles`, or no
tuition write right: checked before the lookup, so teacher/HR get 403 not 404); `22004` null
argument; `22023` `payment_schedule_input` (not an array, unknown key, id not a UUID, date not a
calendar `YYYY-MM-DD`, amount not a JSON integer, id given twice); `23514`
`payment_schedule_max_instalments`, `payment_schedule_amount_vnd_check` (1 to 999 999 999 999),
`payment_schedule_due_date_check` (2000-2099), `payment_schedule_due_date_order` (non-decreasing);
`23503` `payment_schedule_enrolment_fk` (enrolment not visible: 404); `40001`
`payment_schedule_stale` (reload; not a retry case); `23503` `payment_schedule_fk` (kept id is
not a `due` instalment of the enrolment); `23514` `payment_schedule_no_price`,
`payment_schedule_sum_mismatch` (DETAIL `agreed_price_vnd=<n> total_vnd=<n>`),
`payment_schedule_paid_removed`, `payment_schedule_below_paid` (DETAIL `paid_vnd=<n>`).
`paymentScheduleErrorFigures(err)` parses the DETAIL figures for the AC2 message.

- **TypeScript contract** (`@/modules/records`): `getPaymentScheduleStatus(tx, enrolmentIds)`,
  `getPaymentSchedule(tx, enrolmentId)` (status plus `due` instalments with `paidVnd` and
  `paid` = `paid` | `partly_paid` | `unpaid`; null when not readable; since `0038` the figures come
  from the allocation rule and the result also carries `paidVnd`, `balanceVnd`, `tuitionStatus`) and
  `replacePaymentSchedule(tx, { enrolmentId, expectedStamp, instalments }, request?)` (writes
  `payment_schedule.changed` in the same transaction unless nothing changed; `RangeError` for an
  amount that is not a safe integer). AC1's proposal (one instalment of the full price due on the
  start date) is built by the screen when `match = 'none'`.
- **Audit** `payment_schedule.changed`: entity the `enrolment`, branch the enrolment's; metadata
  `instalmentCount`, `added`, `changed`, `removed`, `totalVnd` (never dates or per-instalment
  amounts). Restricted as `tuition` (`app_audit_action_category` and `AUDIT_RESTRICTED_ACTIONS`).
- **Seed**: the sample plans are written through `app_replace_payment_schedule()`.

### Migrated: portal absence form and cancellable absent notices (issues #97, #98, `drizzle/0037_absence_portal_notice_cancel.sql`, ADR `0011` §3b, §3c, ADR `0010` §3)

Parents (and students with portal access) report absences in the portal; an absent notice that is
no longer due is not sent. Journal idx 35, tag `0037_absence_portal_notice_cancel` (`when`
1796718000000, above `0035`/`0036` of the other threads; file numbers are claimed, the journal
sets the run order). Snapshot `0037_snapshot.json` chains after `0036`'s by file order
(0034 → 0035 → 0036 → 0037). Generated part: `message_status_check` adds
`cancelled`, new `message_cancelled_check`. No tables, columns, indexes or audit actions.
Rollback `drizzle/down/0037_absence_portal_notice_cancel.sql` is exact and refuses while a
message is `cancelled` (lifting FORCE RLS on `message` for that one check, as `0033`'s); portal
reports and their confirmations are kept. The rollback tests of `0022` and `0033` now roll `0037`
back first and re-apply it last. Tested in `tests/db/portal-absence.test.ts`.

- **Policies, `absence_report`:** `absence_report_insert` (`TO iem_app`) refuses `source =
  'portal'` (closes the open item of `0022`: staff no longer write portal rows naming any
  account). Owner role: `absence_report_portal_read` and `absence_report_portal_insert`
  (permissive, anonymous actor of the current tenant, in `BRANCHLESS_PERMISSIVE_POLICIES`, whose
  shape now also documents `WITH CHECK` parts for INSERT policies) and the restrictive
  `absence_report_owner_insert`: a staff context needs `app_can_write_student_records()` and a
  non-portal source; the anonymous actor only a `recorded` portal report with no session, no
  original message, no staff user, whose `portal_account_id` is an active account linked to the
  student (`portal_account_student`), whose holder still has the account's phone, and for which
  the student is still eligible (`app_portal_eligible_students`: the rule of
  `app_portal_account_student_ids`, inlined). No update or delete for the anonymous actor.
- **Policies, `message`:** `message_insert` is `TO iem_app` (unchanged); `message_owner_insert`
  (restrictive, `TO iem_owner`) = the same rule OR the anonymous actor inserting a queued
  `absence_confirmation` (no params, occasion, requester or delivery columns) of a portal report
  of an active linked account, addressed to that account's holder or, for a student account's
  own report while the student is a minor (no date of birth, or under 18 on the report's
  tenant-local day), to a guardian linked to the student (`app_message_portal_reply`, which also
  requires the reporting account to be `active`); `message_portal_insert` (permissive,
  anonymous). Message reads are unchanged (the anonymous actor reads none).
- **Worker changes:** `app_message_recipient` allows a portal reply (the reporter, or a linked
  guardian of a minor's own report) whatever `message_recipient`, while the reporting account is
  active (disabled since: the recipient choice applies); `app_message_family_guardians` does not fan out a portal reply and treats
  `cancelled` as final; `app_message_render_values` gains `cancelled` (re-created; last column);
  `message_guard` freezes `cancelled`. Invoker helpers without grant to the app role:
  `app_message_portal_reply(...)`, `app_message_obsolete(type, related type, related id,
  student)`, `app_absence_sessions(student, from, to)`.
- **Functions** (SECURITY DEFINER, pinned `search_path`, EXECUTE for `iem_app` only; 42501
  outside the anonymous context of a tenant):

```sql
app_portal_absence_sessions(p_portal_account_id uuid, p_student_id uuid, p_from date, p_to date)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, session_day date, status text, attendance_taken boolean,
                 started boolean)
  -- STABLE. Sessions not cancelled on tenant-local days in [from, to] of classes the student is
  -- on the roster of that day (sessionsInRange's rule), in time order; attendance_taken = the
  -- student's attendance exists, started = starts_at <= now() (the form refuses both). Empty
  -- when not eligible or a date is NULL; 22023 when p_to < p_from or more than 62 days.
app_portal_record_absence(p_portal_account_id uuid, p_student_id uuid, p_from date, p_to date, p_reason text)
  RETURNS TABLE (outcome text, absence_report_id uuid, branch_id uuid, class_session_ids uuid[],
                 message_ids uuid[])
  -- VOLATILE. outcome, checked in this order: not_found | invalid_range | already_recorded
  -- (a `recorded` report of the same account, student, dates and reason: nothing written, the
  -- earlier report's id; also after midnight or once the session began) | in_past (p_from
  -- before tenant-local today) | session_marked (class_session_ids = the marked sessions) |
  -- session_started (a covered session has starts_at <= now(); class_session_ids = those) |
  -- recorded: one absence_report (source portal, status recorded, the reason, no session,
  -- portal_account_id, recorded_by NULL, branch = the student's) and its absence_confirmation
  -- messages (queued): the account holder's first (the guardian, or the student for a student
  -- account), then for a student account of a minor one per linked guardian (primary first,
  -- whatever message_recipient; defaults row 97); message_ids = their ids ('{}' for every other
  -- outcome). 22023 for a NULL or > 500 character reason or one of only white space, control
  -- and invisible format characters (zero-width, bidi marks, BOM). Per-student advisory lock (a
  -- row lock on student needs an UPDATE policy the anonymous actor lacks).
```

- **How the app calls them (#97):** in the portal request's `withTenant(anonymousContext(tenantId))`
  transaction, after the session lookup: the form preview calls `app_portal_absence_sessions`
  (404 on an empty result for an unknown child is the app's choice: no rows also means "no
  sessions"; check the child against `app_portal_children` first). Submit: normalise the reason
  as `recordAbsenceSchema` does, call `app_portal_record_absence` in a savepoint (22023 →
  `validation.invalid`), map the outcome (`not_found` → 404; `in_past`, `session_marked`,
  `session_started` → the refusal with "contact the center"; `invalid_range` → field error); on `recorded` write
  `absence.recorded` (entity `absence_report`, `branchId`, metadata `studentId`, `fromDate`,
  `toDate`, `mergedCount: 0`, `mergedIds: []`, `lessonCount`, `source: "portal"`,
  `portalAccountId`; never the reason) as `{ type: "anonymous" }`, and send the
  `message.deliver` job for each of `message_ids` with the jobs sender on the same `tx` (else the sweeper
  delivers it within a minute). `already_recorded`: show the same success, no audit, no job.
- **How the worker and slice B use it (#98):** the teacher's attendance save enqueues, for each
  student saved `absent` without a `recorded` report (`app_session_absences`), one
  `absent_notice` student request (recipient kind `student`, related `class_session`,
  `requested_by` = the teacher, `ON CONFLICT DO NOTHING`; allowed for the session's teacher or
  substitute by `message_insert`, tested); the worker fans it out per `message_recipient`. In
  `deliverMessage`, right after `related_ok`: when `values.cancelled` is true, set the row
  `cancelled` and return (no fan-out, no rules). Nothing has to be done on a correction or a late
  report.

### Migrated: recording payments (issue #84, `drizzle/0038_payment_record.sql`)

Journal idx 36, tag `0038_payment_record` (`when` 1796720000000, runs after
`0037_absence_portal_notice_cancel`; snapshot `0038_snapshot.json` chained after
`0037_snapshot.json`, the snapshot chain tip). No object overlap with 0035 (that one only replaces
two portal readers) or 0037 (message and absence-report objects; it adds no audit action and does
not touch payments).
Drizzle-visible change: `payment.note` and its CHECK `payment_note_check`. Rollback
`drizzle/down/0038_payment_record.sql` restores 0036's six-argument `app_record_payment`,
`payment_schedule_guard` and `app_replace_payment_schedule`, 0032's `payment_guard` and
`app_void_payment`, drops the two new functions and the column; it refuses while any payment has a
note (a money record is never cut down by a rollback). Payments recorded under 0038 are valid
0036 rows (no instalment named). Tested as `iem_app` in `tests/db/payment-record.test.ts`, with
the concurrency cases in `tests/db/payment-schedule.test.ts`.

**Design decisions.**

- **AC1, allocation at read time, not stored.** A payment belongs to the enrolment.
  `app_payment_allocation(enrolment_ids)` is the one definition of "paid per instalment": total =
  payments not voided; the `due` instalments in sequence (= due date) order take it oldest first,
  `paid = least(amount, greatest(0, total - earlier amounts))`. The order of payments does not
  matter, a void takes money back from the latest instalments, no instalment shows more than its
  amount, and money beyond the schedule is the enrolment's credit (`app_tuition_status`, negative
  balance). Rejected: allocation rows per payment (a second ledger to keep in step with voids,
  schedule saves and price changes; no story needs "which payment paid which instalment").
  `payment.payment_schedule_id` stays as legacy history; legacy payments count in the total like
  any other (the pilot has none yet).
- **AC3 of #83 under the allocation.** `app_replace_payment_schedule()` checks, under the
  enrolment lock, before writing, "paid now" (`app_payment_allocation()` over the current
  schedule) against "paid after" (the same rule over the new list: paid total spread oldest first
  over the submitted instalments in their order). While paid total < new schedule total, a
  removed instalment must have paid now = 0 (`payment_schedule_paid_removed`) and a kept one must
  have paid after >= paid now (`payment_schedule_below_paid`, DETAIL `paid_vnd=<paid now>`, the
  first such instalment by current sequence). So money never moves off an instalment that shows
  it, whether by lowering it, inserting a new instalment before it or raising an earlier one
  (review B1 of PR 234). The window `least(amount, greatest(0, total - earlier))` is one internal
  SQL function, `app_payment_allocated(paid_total, earlier, amount)`, used by both, so the read
  rule and the check cannot drift. Screens mirror it: for each kept instalment i in the form,
  `paidAfter_i = min(amount_i, max(0, paidTotal - sum(amounts before i in the form)))`, refuse if
  `paidAfter_i < paidVnd_i` or a removed row has `paidVnd > 0`, unless `paidTotal >= new total`. When the
  payments cover the whole new schedule (overpaid, then a discount lowered the price) any shape
  that adds up to the price is accepted, because every instalment shows paid anyway; otherwise
  such a schedule could never be matched to the price again. The guard keeps the writer marker and
  the structural rules only. **Screen follow-up for slice A:** `form.ts` still refuses an amount
  below `paidVnd` in that fully paid case, where the database accepts it.
- **AC4 of #83.** A mismatching schedule no longer blocks a payment (money received is recorded;
  the reviewer's "allow unattached" option, which every payment now is).
  `app_payment_schedule_status()` still reports `mismatch` for the screen.
- **AC2, overpayment.** Refused unless `p_allow_overpayment` is true (`payment_overpayment`,
  DETAIL `balance_vnd=<n>`, the balance before the payment, may be 0 or negative). The check runs
  under the enrolment lock, so two payments that each fit but together overpay cannot both pass
  without confirmation (tested with two connections). No agreed price (`no_price`): not checked.
  The flag is not stored, so a replay does not need it again.
- **AC5, dates and note.** `paid_at` later than now + 5 minutes or before 2000:
  `payment_paid_at_check` (checked in the function first; the table CHECK stays). The calendar
  date of `paid_at` in the tenant's time zone more than `payments.backdate_note_days` (JSON
  integer 0-3650, default 30; 22023 when malformed) days before today: a note is required
  (`payment_note_required`, DETAIL `backdate_note_days=<n>`). The note is trimmed, blank = none,
  at most 500 characters (`payment_note_check`), part of the idempotent input, set only by
  `app_record_payment()` (the app has no INSERT/UPDATE on `payment`) and never changed
  (`payment_guard` lists it as immutable).
- **One lock per enrolment.** `app_record_payment()`, `app_void_payment()` and
  `app_replace_payment_schedule()` take the same transaction advisory lock
  (`hashtextextended('payment_schedule:<tenant>:<enrolment>', 0)`), so payments, voids and
  schedule saves of one enrolment run one after the other and every balance or allocation they
  read is current. The FOR SHARE on a named instalment (0036) is gone with the argument.
- **Audit** `payment.recorded`: metadata `enrolmentId`, `amountVnd`, `method`, `annotated`
  (a note was entered; the sanitiser drops keys containing "note") and `overpaid` (the payment
  left a credit). Never the note's text, never an instalment.

```sql
app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamptz,
                   p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)
  RETURNS TABLE (payment_id uuid, receipt_id uuid, receipt_number text, branch_id uuid,
                 replayed boolean, balance_vnd bigint)
  -- SECURITY DEFINER, VOLATILE. balance_vnd = price - paid after this payment (for a replay: now);
  -- NULL without a price. Receipt and commission accrual request as in 0032.
app_payment_allocation(p_enrolment_ids uuid[])   -- SECURITY INVOKER, STABLE; at most 1000 ids
  RETURNS TABLE (enrolment_id uuid, payment_schedule_id uuid, sequence smallint, due_date date,
                 amount_vnd bigint, paid_vnd bigint, status text)
  -- status 'paid' | 'partly_paid' | 'unpaid'; rows only where app_can_read_tuition(branch_id)
app_payment_backdate_note_days() RETURNS integer   -- internal, no app EXECUTE
app_payment_allocated(p_paid_total bigint, p_earlier bigint, p_amount bigint) RETURNS bigint
  -- IMMUTABLE arithmetic, the allocation window; EXECUTE for iem_app (app_payment_allocation
  -- runs as the invoker)
```

Errors of `app_record_payment()` in check order (`PAYMENT_DB_ERRORS`): `42501`
`payment_record_role` (not a staff user); `22004` null argument; `23514`
`payment_amount_vnd_check`, `payment_note_check`, `payment_paid_at_check`; replay, or `23505`
`payment_idempotency_mismatch`; `23503` `payment_enrolment_fk` (404); `42501`
`payment_record_role` (role or branch rights: 403); then under the lock `23514`
`payment_note_required`, `payment_overpayment`; on insert `payment_method_check`; `23505`
`payment_tenant_idempotency_key_key` (race), `receipt_tenant_receipt_number_key`; `22023` for a
malformed setting. `paymentErrorFigures(err)` parses `balanceVnd` and `backdateNoteDays` from the
DETAIL. To tell HR or a teacher (403) from another branch (404), the service calls `can()` first,
because the database looks the enrolment up before the role check.

- **TypeScript contract** (`@/modules/records`): `recordPayment(tx, { enrolmentId, amountVnd,
  method, paidAt, note?, allowOverpayment?, idempotencyKey }, request?)` returns `{ paymentId,
  receiptId, receiptNumber, replayed, balanceVnd }`; `getInstalmentAllocation(tx, enrolmentIds)`
  (map of enrolment id to instalments with `paidVnd`/`paid`); `getPaymentSchedule(tx,
  enrolmentId)` adds `paidVnd`, `balanceVnd`, `tuitionStatus`; `getTuitionStatus` unchanged.
- **Setting** `payments.backdate_note_days` (`PAYMENT_SETTINGS.backdateNoteDays`), defaults row 98.

### Migrated: receipt view and PDF (issue #85, `drizzle/0039_receipt_view.sql`, ADR `0012`)

Journal idx 37, tag `0039_receipt_view` (`when` 1796722000000, runs after `0038_payment_record`;
snapshot `0039_snapshot.json` chained after `0038_snapshot.json`). AC1
(a numbered receipt in the payment's transaction) is `0032`'s; no table or column changes here.
Drizzle-visible change: `audit_log_action_check` gains `receipt.downloaded`. Rollback
`drizzle/down/0039_receipt_view.sql` drops `app_receipt_detail`, restores `0036`'s
`app_audit_action_category` and action list, and refuses while `receipt.downloaded` entries
exist (tested by hand: rollback and re-apply). Tested as `iem_app` in
`tests/db/receipt-view.test.ts`.

**Design decisions.**

- **One read for everything a receipt shows** (AC2, AC4): `app_receipt_detail(receipt_id)`,
  SECURITY INVOKER, STABLE, SQL. Zero rows unless the receipt is in the caller's tenant and
  branches and `app_can_read_tuition(branch)`: owner, branch manager, accountant and sales of the
  branch read it; teacher, HR, portal, anonymous and `system` contexts read nothing (AC5; the
  `receipt` and `payment` policies say the same, the explicit check keeps it true if a policy is
  ever widened). The screen, the A5 print page and the PDF all render this one row.
- **Center branding** comes from the caller's own `tenant` row (name, `logo_url`,
  `primary_color`, `time_zone`); the logo is rendered only through `safeLogoUrl()`, and the PDF
  embeds only a same-origin file (ADR `0012`).
- **"Recorded by"** is `app_user.full_name` of `payment.recorded_by` (and of `voided_by`):
  `app_user` is tenant-level read for staff (§2), so no new exposure. No email or role.
- **Balance after payment: derived, as at issue, not stored.** `agreed_price_vnd` = the
  `enrolment_price` revision current when the payment was recorded (highest revision with
  `created_at <= payment.created_at`; `created_at` is stamped by the database on both tables);
  `paid_total_vnd` = the enrolment's payments with `created_at <= payment.created_at`, without
  those voided at or before that instant, this payment always included (also once voided);
  `balance_vnd` = price - paid (negative = credit, NULL without a price). A reprint shows the
  figure the family was given (equal to what `app_record_payment()` returned), whatever happens
  later: further payments, voids, backdated payments, price revisions. Rejected: ordering by
  `paid_at` (a backdated payment recorded later would change receipts already handed out) and a
  stored column (a second copy of money state for a figure the database can recompute;
  `payment` is append-only and its guard lists its columns). `created_at` and `voided_at` are
  transaction times, so payments recorded in one transaction count together; the app records
  one per request. The current balance stays `getTuitionStatus`.
- **Voided** (AC4): `voided_at`, `void_reason` (restricted text, shown to tuition readers only)
  and the voider's name; the receipt keeps its number (`receipt` is append-only).
- **Audit `receipt.downloaded`** (AC6): written by `recordReceiptDownload()` in the PDF route's
  transaction; entity `receipt`, metadata `paymentId`, `enrolmentId`, `voided` only. Restricted
  as tuition (`app_audit_action_category`, `AUDIT_RESTRICTED_ACTIONS`) although it carries no
  amount: the entry itself says that an enrolment has a payment, which HR and teachers do not
  learn. Viewing the receipt page writes `student.viewed` (metadata `tuitionShown`), like the enrolment
  page; browser printing is not audited.

```sql
app_receipt_detail(p_receipt_id uuid)   -- SECURITY INVOKER, STABLE; EXECUTE for iem_app
  RETURNS TABLE (receipt_id uuid, receipt_number text, issued_at timestamptz,
                 tenant_name text, tenant_logo_url text, tenant_primary_color text, time_zone text,
                 branch_id uuid, branch_code text, branch_name text, branch_address text,
                 payment_id uuid, amount_vnd bigint, method text, paid_at timestamptz,
                 recorded_by uuid, recorded_by_name text,
                 enrolment_id uuid, student_id uuid, student_code text, student_name text,
                 course_id uuid, course_name text, course_level text,
                 agreed_price_vnd bigint, paid_total_vnd bigint, balance_vnd bigint,
                 voided_at timestamptz, void_reason text, voided_by_name text)
```

- **TypeScript contract** (`@/modules/records`, `src/modules/records/receipts.ts`):
  `getReceipt(tx, receiptId): Promise<ReceiptView | null>` (null for teacher/HR, another branch
  or tenant, a missing id or a non-UUID; the service calls `can("tuition", "read")` first to
  answer 403, then null = 404) and `recordReceiptDownload(tx, view, request?)`. `ReceiptView`
  groups the row as `center`, `branch`, `student`, `course`, `recordedBy`, amounts as numbers
  and `voided: { at, reason, byName } | null`. `recordPayment` already returns `receiptId`, so
  the success message can link to the receipt; a payment history list per enrolment is not part
  of #85.
- **PDF and words** (ADR `0012`): PDFKit `0.21.0` with Be Vietnam Pro (OFL) in
  `assets/fonts/be-vietnam-pro/`, renderer `src/features/receipts/pdf.ts`; amount in words
  `vndInWords(amount)` in `src/lib/format/words.ts`.

### Migrated: signed portal links and the portal address (issues #79, #230 item 3, `drizzle/0040_portal_links.sql`, ADR `0010` §4, ADR `0011` §5, §8)

Journal idx 38, tag `0040_portal_links` (`when` 1796730000000, runs after `0039_receipt_view`;
snapshot `0040_snapshot.json` chained after `0039_snapshot.json`). Drizzle-visible changes: the action
`portal.link_sign_in` in `audit_log_action_check`, `portal_link_token.sent_to_phone` (NOT NULL,
phone form: the phone the link was sent to), `portal_link_token_target_path_check` narrowed to
portal pages without `%` (`PORTAL_LINK_TARGET_PATH_PATTERN`), and `message_no_link_token_check`
on `rendered_text` and `params::text` (`PORTAL_LINK_TOKEN_IN_TEXT_PATTERN`). Hand-written: the
deletion of links minted before `0040` (they have no phone; none exist outside tests), grants,
the SELECT and UPDATE policies widened to `system` as the owner role, and three definers.
Rollback `drizzle/down/0040_portal_links.sql` restores the shape (0030 grants, policies and
CHECK back, column and functions dropped; the deleted links are not restored); it refuses while
`portal.link_sign_in` audit rows exist. Tested as `iem_app` in
`tests/db/portal-links.test.ts` (and the 0030 table rules in `tests/db/message-queue.test.ts`).

| Object | Who | What |
|---|---|---|
| `portal_link_token` grants | app role | DELETE and SELECT of `tenant_id` and `expires_at` only: the anonymous cleanup `DELETE ... WHERE expires_at < now() - 30 days` (`PORTAL_LINK_RETENTION_DAYS`). No direct SELECT of hashes, accounts or paths, no INSERT, no UPDATE, in any context |
| `app_tenant_subdomain() RETURNS text` | `system` only (else 42501) | The tenant's subdomain (oldest if several; NULL if none). The worker builds `portalOrigin(subdomain, APP_ROOT_DOMAIN)` for `{lien_ket}` |
| `app_portal_link_create(p_message_id, p_token_hash, p_target_path) RETURNS TABLE (portal_account_id, expires_at)` | `system` only | Mints a link for the message recipient's own eligible account (rule of `app_message_render_values.portal_account_id`), bound to the account's current phone (`sent_to_phone`), lifetime `portal.link_valid_days` (default 7, 1..30); ends the message's earlier unused links (one live link per message); no row = no account, wrong type, final or unknown message; 22023 for a malformed hash or a non-portal path |
| `app_portal_link_redeem(p_token_hash, p_ip_bucket, p_max_failures, p_window_minutes) RETURNS TABLE (outcome, portal_account_id, kind, student_ids, target_path, phone, phone_masked)` | `anonymous` only | Single use; per-IP throttle shared with code checks (`code_check_failure`, same advisory lock key; bucket only in the exact `ipRateLimitBucket()` spelling, else 22023); refuses accounts that lost access or no longer hold `sent_to_phone`; refreshes `portal_account_student`. `phone` (used/expired only) is for the server; the page gets `phone_masked` only. Outcomes in ADR `0010` §4 |

The worker must store `redactPortalLinkTokens(text)` in `message.rendered_text` (the CHECK refuses
a token), so the owner and branch managers, who read message rows, never see a working link.
TypeScript contract: `src/lib/auth/portal/link-contract.ts`.

### Migrated: voiding and correcting payments (issue #86, `drizzle/0041_payment_correct.sql`)

Journal idx 39, tag `0041_payment_correct` (`when` 1796732000000, runs after `0040_portal_links`;
snapshot `0041_snapshot.json` chained after `0040_snapshot.json`, the snapshot chain tip).
Drizzle-visible change: `payment.corrects_payment_id uuid` with `payment_corrects_payment_fk`
(`(tenant_id, corrects_payment_id)` -> `payment (tenant_id, id)`, same tenant) and the partial
unique index `payment_tenant_corrects_payment_key` (one correction per payment; also the FK's
index). No audit action is added. Rollback `drizzle/down/0041_payment_correct.sql` drops the two
new functions, restores `0038`'s `payment_guard` and `app_void_payment`, drops the column; it
refuses while any payment corrects another (the link is part of the money record). Tested as
`iem_app` in `tests/db/payment-correct.test.ts` (ACs, receipts, replay, rollback of a failed
correction, two-connection concurrency, down and up).

**Design decisions.**

- **AC1, the void** was `0032`'s and stays: a void sets `voided_at`, `voided_by`, `void_reason`
  once (`payment_guard`: never changed afterwards, not even by the owner role; no DELETE for
  anyone), the amount leaves every balance (`voided_at IS NULL` in `app_tuition_status`,
  `app_payment_allocation` and the overpayment checks), the receipt stays (shown voided).
- **AC1, "the audit entry keeps the reason": by reference, not by copy.** `payment.voided` has
  entity `payment` = the voided payment, whose `void_reason` is write-once; the reader joins the
  entry to the row (tested). The text is not put in `audit_log.data` because audit metadata never
  holds free text (#12: allowlist per action, then a sanitiser that drops any string with a space
  or a non-ASCII letter): a reason typed by staff routinely names a family member or a phone
  number ("Mẹ bé ... chuyển nhầm"), i.e. personal data of minors that would then live in a
  second, longer-retained place. Both places are tuition-restricted, so nothing is lost for the
  people allowed to read it. Rejected: a reason code enum in the entry (a new required field on
  the form for no AC; can be added later as `reasonCode` without a migration of `payment`).
- **AC2, correction = void + new payment in one call.** `app_correct_payment()` (SECURITY
  DEFINER) calls `app_void_payment()` itself, so the void rules cannot drift, then records the
  corrected payment on the **same enrolment** (a correction never moves money to another
  enrolment: that is a void plus a payment there, or the week-4 transfer flow), with
  `corrects_payment_id` = the original, a **new receipt number** (the original keeps its receipt,
  shown voided) and both accrual requests (`payment_voided` for the original, from the void;
  `payment_recorded` for the new one). Rights: a void's **and** a record's
  (`payments.record_roles`); sales may correct only their own payment of today (AC4, through the
  void rule). Any failure rolls back the void too (tested).
- **Link integrity.** Only the definers write `payment` (the app has SELECT). In addition
  `payment_guard` refuses an INSERT whose `corrects_payment_id` is not a payment of the same
  tenant and enrolment voided in this same transaction (`23514 payment_correction_link`), and
  the column is immutable (`payment_immutable`). A payment is corrected at most once (unique
  index; a second correction or void gets `payment_already_voided` first); a correction can be
  corrected again (a chain).
- **Overpayment counts the void**: the balance for the check is price minus payments not voided
  after the void, so correcting a payment up to the whole price passes without confirmation;
  more needs `p_allow_overpayment` (DETAIL `balance_vnd=<balance without the original>`).
- **Backdated date**: the note rule of #84 AC5 applies only when the correction changes
  `paid_at` (an unchanged date was checked when the payment was recorded, and the void reason
  explains the correction). The original's note is not carried over (the form pre-fills it).
- **Nothing changed** (same amount, method, `paid_at` and note) is refused
  (`payment_correction_unchanged`): a correction that changes nothing would only churn receipts.
- **AC5, 403 vs 404 in the database too.** `app_void_payment()` (replaced; same signature,
  effects and grants) and `app_correct_payment()` first check that the caller's role is in
  `payments.void_roles` or `payments.void_own_same_day_roles` at all; those settings hold
  tuition roles only, so HR and teachers get `42501 payment_void_role` (403) without the payment
  being looked up, and a tuition role of another branch gets `P0002 payment_not_found` (404).
  Before `0041` HR and teachers got `P0002` (they cannot see payments).
- **Concurrency**: the per-enrolment advisory lock of `0038`, taken before the idempotency
  lookup, so a double submit replays, a payment recorded meanwhile is counted by the
  overpayment check, and of two corrections of one payment the second gets
  `payment_already_voided` (tested with two connections, both orders).
- **Idempotency** (ADR `0007`): the new payment's `idempotency_key`; a repeat by the same user
  with the same original, amount, method, `paid_at`, note and (trimmed) reason returns the first
  result with `replayed = true` (no second void, no audit); different input:
  `payment_idempotency_mismatch`.
- **Audit**: a correction writes the two entries it consists of, no `payment.corrected` action
  (so the action list, the restricted categories and every reader of `payment.recorded` /
  `payment.voided` stay as they are): `payment.voided` with `replacementPaymentId`, and
  `payment.recorded` with `correctsPaymentId` (ids only, metadata allowlist in
  `src/lib/audit/metadata.ts`). Both are tuition-restricted already.
- **AC6, the payment lines**: `app_enrolment_payments(enrolment_ids)` (SECURITY INVOKER, STABLE,
  at most 1000 ids) lists every payment of the enrolments, voided ones included, with recorder
  and voider names (`app_user`, tenant-level read), receipt id and number, void time and reason,
  and the correction link both ways (`corrects_payment_id`, `corrected_by_payment_id`). Rows only
  where `app_can_read_tuition(branch)`: HR, teacher, portal, anonymous, `system` and other
  branches get zero rows. For the student profile, the enrolment page and the ledger (a
  branch/date ledger read for #88 can reuse `payment_tenant_branch_paid_at_idx`).

```sql
app_correct_payment(p_payment_id uuid, p_reason text, p_amount_vnd bigint, p_method text,
                    p_paid_at timestamptz, p_note text, p_allow_overpayment boolean,
                    p_idempotency_key uuid)   -- SECURITY DEFINER; EXECUTE for iem_app
  RETURNS TABLE (voided_payment_id uuid, voided_amount_vnd bigint, voided_at timestamptz,
                 payment_id uuid, receipt_id uuid, receipt_number text, enrolment_id uuid,
                 branch_id uuid, replayed boolean, balance_vnd bigint, own_same_day boolean)
app_enrolment_payments(p_enrolment_ids uuid[])   -- SECURITY INVOKER, STABLE; EXECUTE for iem_app
  RETURNS TABLE (payment_id uuid, enrolment_id uuid, branch_id uuid, amount_vnd bigint, method text,
                 paid_at timestamptz, note text, created_at timestamptz,
                 recorded_by uuid, recorded_by_name text, receipt_id uuid, receipt_number text,
                 voided_at timestamptz, voided_by uuid, voided_by_name text, void_reason text,
                 corrects_payment_id uuid, corrected_by_payment_id uuid)
```

Errors of `app_correct_payment()`, in check order (`PAYMENT_DB_ERRORS`):

| SQLSTATE | Constraint | When | HTTP (ADR `0007`) |
|---|---|---|---|
| 42501 | `payment_void_role` | not signed-in staff; role in neither void setting (HR, teacher); later: not allowed to void this payment (sales: not own or not today) | 403 |
| 22004 | none | payment, amount, method, paid_at or key null | 400 |
| 23514 | `payment_amount_vnd_check`, `payment_note_check`, `payment_paid_at_check` | input ranges (as recording) | 422 |
| P0002 | `payment_not_found` | not visible (another branch or tenant) | 404 |
| 23505 | `payment_idempotency_mismatch` | key used for different input | 409 |
| 23514 | `payment_already_voided` | already voided or corrected | 409 |
| 23514 | `payment_void_reason_check` | reason empty or over 500 after trim | 422 |
| 42501 | `payment_record_role` | role not in `payments.record_roles` | 403 |
| 23514 | `payment_correction_unchanged` | same amount, method, date and note | 422 |
| 23514 | `payment_note_required` | changed date beyond `payments.backdate_note_days`, no note (DETAIL) | 422 |
| 23514 | `payment_overpayment` | above the balance without the original, not confirmed (DETAIL `balance_vnd`) | 422 (confirm) |
| 23514 | `payment_method_check` | unknown method (table CHECK) | 422 |
| 23505 | `payment_tenant_idempotency_key_key`, `payment_tenant_corrects_payment_key` | concurrent race (retry once) | 409 |

- **TypeScript contract** (`@/modules/records`, `src/modules/records/payments.ts`):
  `correctPayment(tx, CorrectPaymentInput, request?): Promise<CorrectedPayment>` (writes both
  audit entries, none on replay; `RangeError` for a non-safe-integer amount),
  `voidPayment(tx, { paymentId, reason }, request?): Promise<VoidedPayment>` (unchanged), and
  `listEnrolmentPayments(tx, enrolmentIds): Promise<Map<string, PaymentLine[]>>` (non-UUIDs and
  unreadable enrolments absent). The service calls `can("tuition", "write")` first for a clean
  403, then maps the codes above; the screen strikes voided lines through with `voidReason` on
  hover or tap and links a correction to its original.

### Migrated: sign-in reason for invited users (issue #54, `drizzle/0042_sign_in_not_active_reason.sql`)

- Journal order: idx 40 after 0041_payment_correct (`when` 1796733000000; snapshot `prevId` =
  0041's). No audit action is added, so no `audit_log_action_check` list needs chaining.
- `login_attempt_reason_check` gains `account_not_active` (generated from
  `SIGN_IN_FAILURE_REASONS`). Staff sign-in records an `invited` user with it, a `disabled` user
  with `account_disabled` (and still deletes that user's sessions); any other non-active status
  falls back to `account_disabled`. `auth.sign_in_failed` metadata accepts the new reason (the
  zod enum is the same list; there is no database CHECK on audit metadata).
  `PORTAL_SIGN_IN_FAILURE_REASONS` includes it by spreading, but portal sign-in never produces
  it: portal accounts have no `invited` status.
- Rollback rewrites `login_attempt` rows with `account_not_active` to `account_disabled` (what
  was recorded for invited users before 0042; rate-limit counts are unchanged), the one place a
  migration updates `login_attempt`, as the owner with FORCE RLS lifted in the same transaction.
  `audit_log` entries keep `account_not_active`: audit history is never rewritten.
- Tested in `tests/db/auth.test.ts` (invited user) and `tests/db/auth-tables.test.ts`
  (constraint equals the constant, rollback).

### Migrated: lesson report messages (issue #94, `drizzle/0043_lesson_report_message.sql`, ADR `0011` §3d)

- Journal order: idx 41 after 0042_sign_in_not_active_reason (`when` 1796734000000; snapshot
  `0043_snapshot.json`, a copy of 0042's chained after it: no schema change). No audit action,
  table, column, index, CHECK or policy change; no new definer (the inventories are unchanged).
- **Enqueue contract (slice B, lesson report save):** in the transaction that saves the report
  (teacher save and owner / branch manager correction alike), for each `student_id` of
  `app_session_roster(class_session_id)`:
  `enqueueMessage(tx, ctx, { type: "lesson_report_ready", branchId: report.branch_id, studentId,
  recipient: { kind: "student" }, relatedId: report.id }, jobs)`. Every save calls it; the
  idempotency key makes repeats no-ops (one message per report = session and student). Absent
  students are on the roster; students off the roster that day are not. Consent, quiet hours,
  the type's switch, the recipient choice and the fan-out to guardians are the worker's.
- `app_message_render_values` gains `class_session_id` (last column; see the 0033 section).
  Worker contract: for `lesson_report_ready` and `homework_reminder` with a non-NULL
  `class_session_id`, the link target is `/portal/learning/<class_session_id>?child=<student_id>`
  (`message.student_id`), else `PORTAL_LINK_TARGET_PATHS`.
- `app_message_obsolete`: `lesson_report_ready` is cancelled once the student's status is `left`.
  A roster entry ended before the session, or a missing report, fails `related_ok`.
- Rollback `drizzle/down/0043_lesson_report_message.sql`: exact (the 0037 functions). Tested in
  `tests/db/lesson-report-message.test.ts` as `iem_app` (teacher, owner and branch manager
  enqueue, repeats, attacks: guardian recipient, student off the class, another teacher's
  report, the wrong related kind, reading rows back, the worker's read from staff and anonymous
  contexts; render values, fan-out, cancel, mismatch, link path; rollback).

### Migrated: tuition ledger (issue #89, `drizzle/0044_tuition_ledger.sql`)

Journal idx 42, tag `0044_tuition_ledger` (`when` 1796736000000, runs after
`0043_lesson_report_message`; snapshot `0044_snapshot.json` chained after `0043_snapshot.json`,
the snapshot chain tip). No object overlap with 0042 (`login_attempt_reason_check` only) or 0043
(`app_message_obsolete`, `app_message_render_values` only; neither touches the audit action list
or `app_audit_action_category`). Drizzle-visible change: `ledger.exported` in
`audit_log_action_check`. No table, column or index change. Rollback
`drizzle/down/0044_tuition_ledger.sql` drops the new functions, restores
`0032`'s `app_tuition_status`, `0038`'s `app_payment_allocation`, `0008`'s
`app_current_actor_type`, `0039`'s `app_audit_action_category` and the action list; it refuses
while `ledger.exported` entries exist (rolled back and re-applied by hand). Tested as `iem_app` in
`tests/db/tuition-ledger.test.ts`.

**Design decisions.**

- **One read, invoker rights** (AC1, AC5, AC6). `app_tuition_ledger()` and
  `app_tuition_ledger_totals()` are SECURITY INVOKER: rows only where `app_can_read_tuition(branch)`
  (owner, branch manager, accountant, sales of the enrolment's branch). HR, teacher, portal,
  anonymous and `system` contexts get zero rows and zero totals (the service answers 403 for HR
  and teachers with `can("tuition", "read")` first). `p_branch_ids` NULL = every branch of the
  context; a branch outside the context returns nothing, so the switcher's "all branches" can
  never reach further than the session (the entry point still refuses an explicitly named
  foreign branch with `requireBranchAccess`).
- **No rule restated.** Price, paid, balance and status are `app_tuition_status`'s (0032); the next
  instalment is `app_payment_allocation`'s (0038). Both bodies moved into uncapped internal readers,
  `app_tuition_status_rows(ids)` and `app_payment_allocation_rows(ids)`, which the capped public
  functions (1000 ids, unchanged signatures and grants) and the ledger call. They are written as
  grouped joins instead of per-enrolment `LATERAL` subqueries (same results; a DB test compares
  them with the 0032 and 0038 formulations over voids, credit, partial payment and no price), so a
  call over the whole filtered set plans as hash joins. `app_enrolment_next_due(ids)` = the first
  `due` instalment in sequence order whose allocation status is not `paid`: its date and what is
  open on it (amount - allocated). The internal readers have EXECUTE for `iem_app` because the
  invoker chain runs as the app role; they apply the same row security and tuition check, so a
  direct call reveals nothing more (the 1000 cap limited request size only).
- **Rows**: one per enrolment, every enrolment status (filter `p_enrolment_statuses`; the screen's
  default is a slice A / owner decision, see below), with student id, code and name, course,
  branch, salesperson (`enrolment.salesperson_user_id`, name from `app_user`, tenant-level read),
  agreed price, paid (not voided), balance (negative = credit), status `paid` | `partly_paid` |
  `unpaid` | `no_price` (credit is `paid` with a negative balance) and the next due date and
  amount. A student no longer visible to the caller (moved to a branch outside the caller's list
  by a later transfer; enrolments stay at the branch where they were sold) keeps the money row,
  with code and name NULL and sort name `''`.
- **Due date range** (AC2): the row's **next** due date is within `[p_due_from, p_due_to]`
  (inclusive, calendar dates); with either bound set, rows without a next due date (no schedule,
  fully paid, no price) are left out. A missed instalment keeps its date, so "up to today" also
  lists families behind on payments; overdue status itself is week 4 (out of scope).
- **Keyset order** (ADR 0007): `(sort_name COLLATE "C", student_id, enrolment_id)`, with
  `sort_name = app_fold_text(student name)`: accent- and case-insensitive, total, locale
  independent; a student's enrolments stay together. The cursor carries all three keys (all or
  none: `22023 tuition_ledger_cursor`). `p_limit` 1 to 10 000 (`tuition_ledger_limit`); screens
  use pages of 50 (max 200) and ask one more row; the export asks 10 000 once and reports
  `truncated` when the totals' `row_count` is larger. The next due date is computed for the page's
  rows only, and for the whole set only when a due date bound is set.
- **Totals** (AC2): one row over the whole filtered set whatever page is shown: `row_count`,
  `priced_count`, `agreed_price_vnd` (the "due" total; `no_price` rows add 0), `paid_vnd`,
  `balance_vnd` (net), `outstanding_vnd` (positive balances) and `credit_vnd` (credits as a positive
  amount; `balance = outstanding - credit`). Sums are `bigint`.
- **Audit `ledger.exported`** (AC4): written by `recordLedgerExport()` in the export route's
  transaction, **one entry per exported branch**: entity = that branch, `branch_id` set. Metadata:
  `rows` (that branch's rows in the file, counted from the exported items; a covered branch with
  no row still gets an entry with `rows: 0`, so the export is traceable at every branch it
  covered), `truncated` (whole file), `branchCount`, `tuitionStatuses`, `enrolmentStatuses`,
  `courseId`, `salespersonId`, `dueFrom`, `dueTo`; never amounts, names or student ids. The
  per-branch `rows` of one export sum to the file's row count. **Restricted as tuition**
  (`app_audit_action_category`, `AUDIT_RESTRICTED_ACTIONS`) although it carries no amount: a row
  count under a status filter ("37 unpaid enrolments at branch X") is a tuition fact HR and
  teachers do not learn. **Never an entry without a branch** for this action: under `0034` a
  no-branch tuition entry is readable by a tuition user of any branch, so a sales user of branch 2
  would learn branch 1's counts from an owner's several-branch export. With one entry per branch
  the `0034` branch rule applies as for any branch-scoped entry. An export over an empty branch
  list (nothing read, empty file) writes no entry. All entries are written in the same
  transaction as the read, so a failure leaves neither file nor entries.
- **Malformed `?branch=`**: `parseLedgerParams` flags a present but non-UUID branch
  (`branchProblem`) instead of reading it as "all my branches": the export answers 422
  `validation.invalid`, the screen ignores it and shows a notice (`filters.branchProblem`).
- **Performance** (pilot scale, measured on 5 010 enrolments / 15 000 instalments, local
  Postgres 16): a page 0.18 s, totals 0.16 s, a 5 000-row export 0.5 s; before the changes below
  a page took 1.0 s. Two causes, both fixed here: (1) `app_current_actor_type()` (0008) had a
  `FROM` subquery, so it could not be inlined and ran as a separate query for every row every
  branch policy checked (about 25 microseconds per row: 0.37 s just to count 15 000 instalments,
  now 0.06 s); rewritten as a plain expression with the same result, it now inlines together with
  `app_branch_allowed` and `app_can_read_tuition`. This speeds up every branch-scoped read in the
  app. (2) the per-enrolment `LATERAL` sums (above). Existing indexes cover the paths
  (`enrolment_tenant_branch_status_idx`, `enrolment_tenant_course_idx`,
  `enrolment_tenant_salesperson_idx`, `enrolment_price_tenant_enrolment_revision_key`,
  `payment_tenant_enrolment_idx`, `payment_schedule_tenant_enrolment_idx`); no index is added.
  The sort runs over the filtered set in memory (no index on the folded name: it is computed
  after the money figures, which need the whole set anyway for the status filter).

```sql
app_tuition_ledger(p_branch_ids uuid[], p_statuses text[], p_enrolment_statuses text[],
                   p_course_id uuid, p_salesperson_id uuid, p_due_from date, p_due_to date,
                   p_after_sort_name text, p_after_student_id uuid, p_after_enrolment_id uuid,
                   p_limit integer)   -- SECURITY INVOKER, STABLE; EXECUTE for iem_app
  RETURNS TABLE (enrolment_id uuid, enrolment_status text, start_date date,
                 student_id uuid, student_code text, student_name text, sort_name text,
                 course_id uuid, course_name text, branch_id uuid, branch_name text,
                 salesperson_id uuid, salesperson_name text,
                 agreed_price_vnd bigint, paid_vnd bigint, balance_vnd bigint, status text,
                 next_due_date date, next_due_vnd bigint)
app_tuition_ledger_totals(<the seven filter arguments>)   -- SECURITY INVOKER, STABLE; one row
  RETURNS TABLE (row_count bigint, priced_count bigint, agreed_price_vnd bigint, paid_vnd bigint,
                 balance_vnd bigint, outstanding_vnd bigint, credit_vnd bigint)
-- internal (EXECUTE for iem_app, same row security):
app_tuition_ledger_rows(<the seven filter arguments>)   -- filtered set, no next due date
app_enrolment_next_due(p_enrolment_ids uuid[]) RETURNS TABLE (enrolment_id uuid, due_date date, open_vnd bigint)
app_tuition_status_rows(p_enrolment_ids uuid[])        -- body of app_tuition_status
app_payment_allocation_rows(p_enrolment_ids uuid[])    -- body of app_payment_allocation
```

Filter arguments: NULL = no filter, an empty array = no rows. Errors: `22023`
`tuition_ledger_filter` (unknown tuition or enrolment status, a NULL branch id, more than 1000
branches, `p_due_from > p_due_to`), `tuition_ledger_limit`, `tuition_ledger_cursor`; all are
programming errors once input went through `tuitionLedgerFilterSchema`.

- **TypeScript contract** (`@/modules/records`; `src/modules/records/ledger.ts`, pure parts in
  `ledger-params.ts`): `listTuitionLedger(tx, filter, cursor?, pageSize = 50): Promise<{ items:
  TuitionLedgerRow[]; nextCursor: string | null }>`, `tuitionLedgerTotals(tx, filter):
  Promise<TuitionLedgerTotals>`, `exportTuitionLedger(tx, filter): Promise<{ items, totals,
  truncated }>` and `recordLedgerExport(tx, filter, { items, truncated }, request?)` (items = the exported rows, counted per branch);
  `TuitionLedgerFilter = { branchIds, statuses?, enrolmentStatuses?, courseId?, salespersonId?,
  dueFrom?, dueTo? }` (validate with `tuitionLedgerFilterSchema`, then resolve `branchIds` with the
  switcher scope); `encodeTuitionLedgerCursor` / `decodeTuitionLedgerCursor`;
  `TUITION_LEDGER_PAGE_SIZE` (50), `TUITION_LEDGER_MAX_PAGE` (200), `TUITION_LEDGER_EXPORT_MAX`
  (10 000); `TUITION_LEDGER_DB_ERRORS`. An empty `branchIds` returns nothing without a query.
- **Excel file**: the existing writer `writeXlsx()` (`src/lib/xlsx/write.ts`, fflate, deterministic
  bytes, already used by the import error file) is enough; no new dependency. Cells are typed
  (amounts as numbers, dates as `{ date: excelSerial(...) }`), text goes to the shared strings table,
  so a cell starting with `=` is never a formula. The one addition slice A may make there: a
  thousands-separated number style (`numFmtId` 3, `#,##0`) for VND columns, e.g. a cell shape
  `{ vnd: number }` with its own `cellXfs` entry, keeping the output deterministic and unit tested.
  Headers and status labels come from the i18n files; amounts stay whole đồng.
- **Open for the owner / slice A**: whether the ledger shows cancelled (and finished) enrolments
  by default. Most reversible: the database lists all; the screen's default filter decides (the
  totals follow the filter).
### Migrated: message queue follow-ups (issue #230 items 1, 2, 4, `drizzle/0045_message_queue_followups.sql`, ADR `0011` §8a)

- Journal order: idx 43 after 0044_tuition_ledger (`when` 1796737000000; snapshot
  `0045_snapshot.json` chained after 0044's). Its `audit_log_action_check` keeps 0044's
  `ledger.exported`, and the rollback restores 0044's list.
- `message_last_error_code_check` + `internal_error`, `send_unknown`, `rate_limited`;
  `message_sending_check` (`sending` has `last_attempt_at`); indexes `message_tenant_sent_at_idx`
  and the partial `message_tenant_open_attempt_idx (tenant_id, last_attempt_at) WHERE status =
  'sending' OR (status = 'failed' AND last_error_code = 'send_unknown')`, one per branch of the
  rate check's `UNION ALL` count.
- `audit_log_action_check` + `message.send_unknown`, `message.send_resolved`,
  `message.rate_limited` (system actor,
  entity `message`, codes and counts only; not restricted). `AUDIT_ENTITY_TYPES` + `message`.
- `message_guard`: a `failed` / `send_unknown` row may change once more, to its call's late
  outcome (`sent`, or `failed` with a channel code), same attempt and text.
- Definer `app_message_recipient_rate(p_message_id, p_at)`: system actor only, a count of
  messages to the same phone within `messaging.recipient_window_hours` and the two settings.
- Tenant settings (integers, `app_setting_int`): `messaging.send_unknown_after_minutes` (10, 5 to
  1440, row 106), `messaging.max_per_recipient` (20, 1 to 1000) and
  `messaging.recipient_window_hours` (24, 1 to 168, row 107).
- Worker: `recordUnexpectedError` writes `internal_error`; the rate check runs right before the
  channel call (`failed` / `rate_limited` + audit); `markSendUnknown` runs in every sweep; phase 2
  records a late outcome on a `send_unknown` row and audits it (`message.send_resolved`). `src/lib/audit/write.ts` dropped its
  `server-only` marker so the worker can import it (the module index keeps it).
- Rollback `drizzle/down/0045_message_queue_followups.sql`: refuses while messages use the new
  codes or `audit_log` holds the new actions; otherwise exact. Tested in
  `tests/db/message-worker.test.ts` as `iem_app` (stuck rows, the setting, late outcomes, the
  guard's attacks, the rate check by phone and window, the definer refused to owner, branch
  manager, teacher, accountant and anonymous contexts and empty for another tenant, rollback).

### Migrated: payment history import (issue #87, `drizzle/0048_payment_import.sql`)

Journal idx 45, tag `0048_payment_import` (`when` 1796741000000, runs after
`0047_tenant_settings`, which landed first; snapshot `0048_snapshot.json` chained after
`0047_snapshot.json`, the snapshot chain tip). Numbered 0046 while the PR was open and renumbered
0048 when 0047 landed first: drizzle-kit diffs against the highest-numbered snapshot file, so a
migration that runs later must also carry the higher number, or `drizzle-kit generate` would
re-emit its changes (and re-chaining would mean editing 0047's landed snapshot). No object overlap with 0044 (ledger readers,
`app_current_actor_type`, audit category), 0045 (message tables, `message_guard`,
`audit_log_action_check`) or 0047 (`audit_log_action_check` only): 0048 adds no audit action, so
0047's list (0045's plus `setting.changed`) stands, and the two rollbacks are independent. The app
reads `payments.record_roles` through `getTenantSetting()` (ADR `0013`; registry `usedBy` 84, 87).
Drizzle-visible
changes: kind `payments` in `import_job_kind_check` and `import_mapping_kind_check`
(`IMPORT_KINDS`), method `other` in `payment_method_check` (`PAYMENT_METHODS`), `payment.import_job_id`
(`payment_import_job_fk` to `import_job (tenant_id, id, branch_id)`, so an imported payment is at its
job's branch; NO ACTION: a job with payments cannot be deleted), `payment.external_receipt_number`
(`payment_external_receipt_number_check`: imported payments only, trimmed, 1-50 characters),
`payment_import_job_check` (an imported payment is never a correction), indexes
`payment_tenant_import_job_idx` and `payment_tenant_branch_external_receipt_idx` (duplicate
warnings; on `lower(external_receipt_number)`, as the check compares case-insensitively), and `import_row.payment_id` (`import_row_payment_fk`, `ON DELETE SET NULL (payment_id)`,
index `import_row_tenant_payment_idx`). **No audit action is added** (see below). Rollback
`drizzle/down/0048_payment_import.sql` restores every replaced function and policy and refuses while a
`payments` job or mapping, or a payment with method `other` or an import job, exists (rolled back and
re-applied by hand and in the test). Old rollback tests that drop `import_job.kind` (0016) or the
`payment` table (0032) now run 0048's down first, as `pnpm db:rollback` would. Tested as `iem_app` in
`tests/db/payment-import.test.ts`.

**Design decisions.**

- **Kind `payments`, tuition data** (AC6). The import tables were readable by the student-records
  roles (owner, branch manager, accountant, sales: `app_can_see_student_records`, role only, plus
  the branch policy), which today is the same set as the tuition roles. 0048 does not rely on that
  coincidence: restrictive policies `import_job_payments_tuition`, `import_mapping_payments_tuition`
  (`kind <> 'payments' OR app_can_read_tuition(branch_id)`, writes `app_can_write_tuition`) and
  `import_row_payments_tuition` (tuition at the row's branch, or the row's job is visible and of
  another kind; a job the caller cannot see fails closed). HR and teachers see no payment job, row
  (preview, amounts) or mapping; the test proves it stays so even when student records are widened
  to HR. The error file is built from `import_row`, so it is covered by the same rows; the route must
  still answer 403 first (below).
- **Who** (#87 "roles allowed", defaults row 109). `import_job_status_guard` now asks
  `app_import_job_saver(kind, branch)`: kinds `students`, `enrolments`, `syllabus` as before (owner,
  branch manager, sales; syllabus narrowed by its own guard); kind `payments`: a signed-in tuition
  writer of the job's branch, i.e. also the **accountant** (only for this kind). The writers
  (`app_import_payment`, `app_import_undo_payments`) and the used check add `payments.record_roles`.
  The error messages for the other kinds are unchanged.
- **Writer: `app_import_payment()`**, SECURITY DEFINER, one call per file row inside the transaction
  that set the job `committed` (`committed_xact = pg_current_xact_id()`), on a `valid` row without a
  payment. It inserts the payment at the enrolment's branch, which must be the job's branch, with
  `recorded_by` = the importer, a fresh idempotency key (the commit itself is the unit of
  idempotency: a committed job cannot be committed again), `import_job_id` and the file's receipt
  number, then sets the row `imported` with `payment_id` and `enrolment_id`. It takes the
  per-enrolment advisory lock of 0038, so desk payments, voids and schedule saves of the same
  enrolment wait for the import's commit. `payment_guard` refuses any other insert naming
  `import_job_id` (`payment_import_link`) and keeps both new columns immutable;
  `import_row_result_guard` treats `payment_id` like the other results and only accepts a payment of
  the row's own job.
- **No receipt, no counter, no commission** (AC4, AC5). An imported payment gets **no `receipt`
  row**: the money was received in the past and the family already holds the branch's paper; a
  receipt of ours would print a "balance after payment" for a date we never saw. The file's number is
  `external_receipt_number` (not unique: old files repeat numbers; the check warns on a number already
  used at the branch). `receipt_counter` is not touched. No `commission_accrual_job` row (commission
  for past payments is out of scope).
- **Not applied to imports:** the overpayment confirmation and the back-dating note of 0038 (history
  is all back-dated, and a credit in the file is a fact). The check step turns them into warnings
  (defaults row 111). The table checks still apply (amount 1 to 999 999 999 999, date from 2000 and
  not in the future, note at most 500 after trim).
- **Read side unchanged:** imported payments are ordinary `payment` rows, so `app_tuition_status`,
  `app_payment_allocation` (oldest instalment first), `app_replace_payment_schedule`'s "paid now"
  check, the ledger and its totals count them with no change. `app_enrolment_payments` gains two
  last columns, `import_job_id` and `external_receipt_number` (DROP and CREATE, grants restated);
  for an imported payment `receipt_id` and `receipt_number` are NULL, so the screen shows the file's
  number without a receipt link. `app_receipt_detail` is never reached for them.
- **Void and correction** of an imported payment work as for any payment (0041), except for
  commission: 0048 replaces `app_void_payment` (0041's body otherwise verbatim; the down restores
  0041's) so it queues `payment_voided` only for a payment without `import_job_id`. An imported
  payment never had a `payment_recorded` request, so the #117 worker never sees an unmatched void.
  A correction is a desk payment: new receipt number of ours, `payment_recorded` accrual request for
  the new payment, no import link (`payment_import_job_check`); `app_correct_payment` calls
  `app_void_payment`, so the original gets no accrual request either. Defaults row 110.
- **Undo** (AC5, defaults rows 18 and 110). Whole job, same order as #31. `app_import_used_records`
  for kind `payments` takes the enrolment locks in enrolment order, locks the job's payments and
  returns `('payment', payment id, student id, 'voided' | 'edited')`; any row refuses the undo (a
  correction voids its original, so it shows as `voided`). Then the job is set `undone` and
  `app_import_undo_payments(job)` deletes the job's unvoided payments written by its commit. This is
  the **only DELETE a payment allows**: the restrictive `append_only_delete` policy (was `false`)
  admits exactly a payment with `import_job_id` of a `payments` job set `undone` by the current
  transaction, written by that job's `committed_xact`, unvoided, at a branch where the caller writes
  tuition; the app role still has no DELETE grant. `import_row.payment_id` is cleared by its foreign
  key. For kind `enrolments`, a created enrolment with any payment now returns
  `('enrolment', id, student, 'payment')` instead of failing on `payment_enrolment_fk` mid-undo.
- **Audit: no new action.** The job writes `import.uploaded`, `import.checked`,
  `import.error_file_downloaded`, `import.committed` and `import.undone` with `kind: 'payments'` and
  **counts only** (rows created, skipped, removed); these entries stay readable by every staff role
  like other import entries, so their metadata must never carry an amount (`src/lib/audit/actions.test.ts`
  fails on a `...Vnd` key of an unrestricted action). No `payment.recorded` entry per imported
  payment: the import entry plus `payment.import_job_id` is the trail. If the owner wants import
  totals in the log, that needs a restricted action (an `AUDIT_RESTRICTED_ACTIONS` and
  `app_audit_action_category` change in one migration).

```sql
app_import_payment(p_import_row_id uuid, p_enrolment_id uuid, p_amount_vnd bigint, p_method text,
                   p_paid_at timestamptz, p_note text, p_external_receipt_number text)
  RETURNS TABLE (payment_id uuid, branch_id uuid)   -- SECURITY DEFINER, VOLATILE; EXECUTE for iem_app
app_import_undo_payments(p_job_id uuid) RETURNS integer   -- SECURITY DEFINER; rows deleted
app_import_job_saver(p_kind text, p_branch_id uuid) RETURNS boolean   -- invoker helper of the status guard
app_enrolment_payments(p_enrolment_ids uuid[])   -- 0041's columns, then import_job_id uuid, external_receipt_number text
```

Errors of `app_import_payment()`, in check order (note and receipt number are trimmed, blank = none):

| SQLSTATE | Constraint | When | Service |
|---|---|---|---|
| 42501 | `payment_import_role` | not signed-in staff, or role not in `payments.record_roles` | 403 (call `can()` first) |
| 22004 | none | row, enrolment, amount, method or paid_at NULL | programming error |
| 23514 | `payment_amount_vnd_check` | amount not 1 to 999 999 999 999 | row error (check step catches it first) |
| 23514 | `payment_note_check` | note over 500 | row error |
| 23514 | `payment_paid_at_check` | before 2000 or more than 5 minutes ahead | row error |
| 23514 | `payment_external_receipt_number_check` | receipt number over 50 | row error |
| P0002 | `payment_import_row` | row not visible | programming error / 404 |
| 23514 | `payment_import_job` | row's job not a `payments` job committed by this transaction | programming error |
| 23514 | `payment_import_row_status` | row not `valid`, or already has a payment | programming error (skip such rows) |
| 23503 | `payment_enrolment_fk` | enrolment not visible (removed or moved since the check) | 409, run the check again |
| 23514 | `payment_import_branch` | enrolment at another branch than the job | programming error |
| 42501 | `payment_import_role` | no tuition write right at the branch | 403 |
| 23514 | `payment_method_check` | method not in `PAYMENT_METHODS` (map unknown to `other` first) | programming error |

`app_import_undo_payments()`: `42501 payment_import_role` (not staff, role not in
`payments.record_roles`, or no tuition write at the job's branch), `22004`, `P0002
payment_import_job` (job not visible), `23514 payment_import_job` (not a `payments` job set `undone`
by this transaction). `app_import_used_records()` for kind `payments`: `42501 payment_import_role`
for a caller who may not import payments at the branch; the accountant gets the old unnamed `42501`
for other kinds.

**Service contract for slice A** (builder; pure parts unit tested, flows tested as `iem_app`):

- `@/modules/records` (`src/modules/records/payments.ts`): `importPayment(tx, { importRowId,
  enrolmentId, amountVnd, method, paidAt, note?, externalReceiptNumber? }): Promise<{ paymentId,
  branchId }>` (throws `RangeError` for a non-safe-integer amount, like `recordPayment`; writes no
  audit entry), `undoImportedPayments(tx, jobId): Promise<number>`, and the constraint names above in
  `PAYMENT_IMPORT_DB_ERRORS`. `PaymentLine` gains `importJobId: string | null` and
  `externalReceiptNumber: string | null`; `receiptId` / `receiptNumber` are `null` for imported
  payments (`PaymentItem` already allows it). `PaymentItem.method` is `PaymentMethod` (includes
  `other`); the correction dialog pre-fills `""` for `other` (done in this PR).
- **Rights.** Kind `payments` is authorised with `can(ctx, "write", "tuition", job.branchId)` plus the
  role in `payments.record_roles` (`readRecordRoles`), not with the `import` resource (which leaves
  out the accountant); reads of the job, its preview and its error file with
  `can(ctx, "read", "tuition", job.branchId)`. HR and teachers get 403 before any lookup (AC6). Row
  security lets the accountant read jobs of every kind, so the history screen shows them only
  `payments` jobs (filter by kind in the query).
- **Mapping** (AC1, defaults row 48): fields `studentCode`, `studentFullName`, `parentPhone`,
  `courseName`, `enrolmentStartDate`, `paidOn`, `amountVnd`, `method`, `receiptNumber`, `note`; saved
  per branch and kind (`import_mapping`, key includes `kind`).
- **Check** (AC2, AC3): plain branch-scoped reads in the job's branch (not
  `app_import_match_students`, which refuses the accountant and looks across branches): student by
  code, else by folded name + normalised parent phone; enrolments of that student at the branch whose
  course name matches (folded, as the enrolment import), narrowed by start date when there are two;
  no match or still ambiguous = error. Amount with `parseVnd`, missing or 0 = error. Method through a
  heading list (`Tiền mặt`/`TM` cash, `Chuyển khoản`/`CK` bank_transfer, `Thẻ`/`POS` card); anything
  else or blank = `other` with a warning. `paidOn` as a date; stored `paid_at` = start of that day in
  the tenant's time zone (defaults row 105); future or before 2000 = error. Warnings of row 111
  (over the agreed price, finished/cancelled enrolment, likely duplicate by enrolment + date + amount
  or by receipt number at the branch, unknown method). Store the matched `student_id` on the row at
  the check (as the enrolment import); the enrolment id goes in `data` until the commit.
- **Commit** (AC5, one `withTenant` transaction): lock the job `FOR UPDATE`, 409 unless `validated`;
  `update import_job set status = 'committed'`; call `importPayment` for every `valid` row not
  skipped, **ordered by enrolment id, then row number** (the advisory locks are then taken in the same
  order as the undo's, so two concurrent imports cannot deadlock); set skipped rows `skipped`; store
  the summary and write `import.committed` `{ kind: 'payments', created, skipped }` (counts only).
  Any failure rolls back the whole file.
- **Undo** (AC5): the existing order of `undoImport` with a `payments` branch: `usedRecords` (reasons
  `voided`, `edited` for record kind `payment`; add `payment` and `voided` to `UNDO_BLOCK_REASONS` and
  copy), `setJobUndone`, `undoImportedPayments(jobId)` compared with the rows that have
  `status = 'imported'` (mismatch: `UndoConflict`), `markRowsUndone`, summary, `import.undone` with
  a `paymentsRemoved` count (add the key to the metadata allowlist in `src/lib/audit/metadata.ts`).
- **Error file and preview** (AC6): served only after the tuition read check above; the error file
  download keeps `import.error_file_downloaded` (counts only).

### Migrated: center rules (issue #78, `drizzle/0047_tenant_settings.sql`, ADR `0013`)

Journal idx 44, tag `0047_tenant_settings` (`when` 1796740000000, runs after
`0045_message_queue_followups`; snapshot `0047_snapshot.json` chained after `0045_snapshot.json`).
It landed before `0048_payment_import`, which runs after it (idx 45). Drizzle-visible change:
`setting.changed` in `audit_log_action_check`. No table,
column, index, policy, grant or function change. Rollback `drizzle/down/0047_tenant_settings.sql`
restores the 0045 action list and refuses while `setting.changed` entries exist. Tested in
`tests/db/tenant-settings.test.ts` (service as `iem_app`, SQL readers probed as the owner role).

- **Registry and read path** (ADR `0013`): `src/lib/settings/registry.ts` declares every setting
  (kind, default, range, group, defaults row, `managerVisible`, `usedBy`, `db`);
  `getTenantSettings(tx, keys)` (`src/lib/settings/read.ts`) is the only reader of
  `tenant_setting` outside `src/db` (unit-tested), reading the transaction's own center.
  Migrated readers: `readPaymentSettings`, `readScheduleSettings` (now `(tx)`), portal absence
  `maxDaysAhead`.
- **Writes**: `saveCenterRules` (owner only, `center_rules.write`), advisory lock per center,
  per-key `version` check (`conflict.stale`), a value equal to the default deletes the row, one
  `setting.changed` audit entry per changed key (metadata `setting`, `oldValue`, `newValue`,
  `wasDefault`, `isDefault`, or `valuesOmitted`); not a restricted action. RLS unchanged
  (`0015`: owner user, `system` or `platform` writes; every actor reads, the anonymous actor only the portal's keys since `0129`).
- **Agreement**: the DB test compares the registry with the live function sources
  (`app_setting_int` calls, keys read by SQL, range messages, role defaults) and probes each SQL
  reader with valid and invalid values.
- **Never in `tenant_setting`**: restricted figures (pay rates, commission rules, targets, prices),
  because every staff actor reads the table.

### Migrated: registration form (issue #88, `drizzle/0049_registration_form.sql`)

Journal idx 46, tag `0049_registration_form` (`when` 1796742000000, runs after
`0048_payment_import`; snapshot `0049_snapshot.json` chained after `0048_snapshot.json`).
Drizzle-visible change: `registration_form.printed` in `audit_log_action_check`. No table,
column, index, policy or grant change. Rollback `drizzle/down/0049_registration_form.sql` drops
`app_registration_form_detail`, restores `0044`'s `app_audit_action_category` and the 0047/0048
action list, and refuses while `registration_form.printed` entries exist. Tested as `iem_app` in
`tests/db/registration-form.test.ts` (reads per role and branch, HR/teacher/other tenant/system
read nothing from the function or the restricted tables, policy text saved by the owner and
read by sales, the audit entry and its restriction, down and up).

**Design decisions.**

- **A print-friendly A4 HTML page, not a PDF.** AC1 asks for a print page; the receipt (#85)
  already prints from an HTML page with `window.print()`. A PDF (ADR `0012`) would need a second
  layout for long, free-form policy text with no gain for a form signed on paper. If the owner
  later wants a downloadable file, a PDF route can reuse the same view (ADR `0012`).
- **What counts as a print** (AC4): opening the print view. The page renders the form and
  writes one `registration_form.printed` entry in the same transaction; the browser's print
  dialog (button or Ctrl+P) cannot be observed, and every printed copy needs the page open, so
  each print is covered (a reload counts again; over-counting is the safe side for an audit
  trail). No `student.viewed` entry besides it: this entry is the access record (it carries the
  student id). Links to the page use `prefetch={false}` so a prefetch never writes an entry. A
  refused form (below) writes nothing.
- **One read for the form's data**: `app_registration_form_detail(enrolment_id)`, SECURITY
  INVOKER, STABLE, SQL, like `app_receipt_detail`. Zero rows unless the enrolment is in the
  caller's tenant and branches and `app_can_read_tuition(branch)` (owner, branch manager,
  accountant, sales of the branch; AC5: HR, teachers, portal, anonymous and `system` read
  nothing). Guardians and schedule come back as `jsonb` arrays so the form is one row.
- **Current price, not the price at enrolment**: the highest `enrolment_price` revision (as
  `app_tuition_status`); the form is printed for signing now. Its revision is in the audit
  entry, so which price a family was given can be traced.
- **Discounts**: no discount table exists yet (promotions, vouchers and manual discounts are
  slice D, #110, #147). The form shows list price, agreed price and their difference as one
  discount line (`list_price_vnd` is stored with each price revision since `0021`). When slice D
  stores applied discounts, this function gains a `discounts jsonb` column (additive) and the
  form itemises them. Defaults row 113.
- **Refusals** (defaults row 113): no agreed price (`schedule_status = 'no_price'`) or a saved
  schedule that no longer adds up to the current price (`'mismatch'`) → the page shows the
  reason and a link to the enrolment, and writes no audit entry. No saved schedule (`'none'`) →
  the form prints one instalment of the full agreed price due on the start date (defaults row
  46), flagged `scheduleDefault`.
- **Policy text = tenant setting** `registration_form.policy_text` (registry, ADR `0013`; kind
  `text`, format `policy_text`, max 4000 code points and 120 lines, default `""`, group
  `tuition`, `managerVisible`, `db: null`, defaults row 112). Stored form from
  `normalizePolicyText` (LF line ends, NFC, no trailing spaces or edge blank lines); control
  characters other than LF and tab, and U+2028/2029, are refused (`settings.text_invalid`),
  too long → `settings.text_too_long`. `""` = not written: the form prints the built-in
  placeholder from the i18n files (AC2). Owner edits on Settings → Center rules (AC3); read with
  `getTenantSetting` when the form opens, so edits apply to forms printed afterwards. The
  `setting.changed` entry records `valuesOmitted` (the sanitiser refuses text with spaces;
  `auditable()` now also omits strings over 40 characters). Not a restricted figure.
- **Restricted audit**: `registration_form.printed` is tuition in `app_audit_action_category`
  and `AUDIT_RESTRICTED_ACTIONS`. Metadata allowlist: `studentId`, `priceRevision`,
  `instalmentCount`, `scheduleDefault`, `policyPlaceholder`; never an amount, name or the text.

```sql
app_registration_form_detail(p_enrolment_id uuid)   -- SECURITY INVOKER, STABLE; EXECUTE for iem_app
  RETURNS TABLE (enrolment_id uuid, enrolment_status text, start_date date, end_date date,
                 sessions_purchased integer, enrolled_at timestamptz, salesperson_name text,
                 tenant_name text, tenant_logo_url text, tenant_primary_color text, time_zone text,
                 branch_id uuid, branch_code text, branch_name text, branch_address text,
                 student_id uuid, student_code text, student_name text,
                 course_id uuid, course_name text, course_level text, billing_unit text,
                 course_session_count integer, course_month_count integer, session_minutes integer,
                 price_revision integer, list_price_vnd bigint, agreed_price_vnd bigint,
                 price_set_at timestamptz,
                 scheduled_vnd bigint, schedule_status text,      -- 'no_price' | 'none' | 'matches' | 'mismatch'
                 instalments jsonb,   -- [{sequence, dueDate 'YYYY-MM-DD', amountVnd}], due rows by sequence
                 guardians jsonb)     -- [{guardianId, fullName, phone, relationship, isPrimary}], primary first
```

**Service contract (fullstack-builder, slice A).**

- **Module** `src/modules/records/registration-form.ts`, exported from `@/modules/records`:

  ```ts
  type RegistrationForm = {
    enrolmentId: string; status: EnrolmentStatus; startDate: string; endDate: string | null;
    enrolledAt: Date; printedOn: string;            // todayIn(center.timeZone), 'YYYY-MM-DD'
    center: { name: string; logoUrl: string | null; primaryColor: string | null; timeZone: string };
    branch: { id: string; code: string; name: string; address: string | null };
    student: { id: string; code: string; fullName: string };
    guardians: { id: string; fullName: string; phone: string; relationship: GuardianRelationship; isPrimary: boolean }[];
    salespersonName: string | null;
    course: { id: string; name: string; level: string | null; billingUnit: BillingUnit; sessionMinutes: number };
    quantity: { unit: "sessions" | "months"; count: number };   // sessions: sessions_purchased ?? course_session_count; months: course_month_count
    price: { revision: number; listPriceVnd: number | null; agreedPriceVnd: number;
             discountVnd: number | null } | null;               // discount = list - agreed when list > agreed, else null
    schedule: { isDefault: boolean; instalments: { sequence: number; dueDate: string; amountVnd: number }[] };
    policy: { text: string; isPlaceholder: boolean };            // text "" when isPlaceholder
    blockedBy: "registration_form.no_price" | "registration_form.schedule_mismatch" | null;
  };
  getRegistrationForm(tx: Tx, enrolmentId: string): Promise<RegistrationForm | null>;
  recordRegistrationFormPrint(tx: Tx, form: RegistrationForm, request?: AuditRequest): Promise<void>;
  ```

  `getRegistrationForm` returns null for a non-UUID, a missing enrolment, another branch or
  tenant, and for HR/teacher (zero rows); it reads the policy with
  `getTenantSetting(tx, "registration_form.policy_text")`. Amounts are numbers (all below
  10^12). `schedule_status` `none` → `{ isDefault: true, instalments: [{ sequence: 1, dueDate:
  startDate, amountVnd: agreedPriceVnd }] }`; `matches` → the saved rows, `isDefault: false`;
  `no_price` / `mismatch` → `blockedBy` set (`price` null for `no_price`).
  `recordRegistrationFormPrint` refuses (throws) when `blockedBy` is set and writes
  `registration_form.printed`: entity `enrolment` / `form.enrolmentId`, `branchId:
  form.branch.id`, metadata `{ studentId, priceRevision, instalmentCount (saved instalments, 0
  when isDefault), scheduleDefault, policyPlaceholder }`.
- **Route** `src/app/staff/students/[studentId]/enrolments/[enrolmentId]/registration-form/page.tsx`
  (A4 print view, desktop-first, readable at 375 px): `requireStaff()` →
  `checkPageAccess(session, "read", "tuition")` false → `ForbiddenState` (403, audited by
  `checkPageAccess`; AC5) → UUID parse of both ids else `notFound()` → in one `withTenant`:
  `getRegistrationForm`; null or `form.student.id !== studentId` → `notFound()` (404);
  `blockedBy` → an error state with `t(\`errors.${blockedBy}\`)` (HTTP-equivalent 409) and a
  link back to the enrolment page, no audit; else `recordRegistrationFormPrint(tx, form,
  auditRequestFromHeaders(...))` and render. `await connection()` (from `next/server`) at the top of the page, so a prefetch render never reaches the audit write; the project uses `cacheComponents`, so no `dynamic` export.
- **Entry point**: on the enrolment page, a "In phiếu ghi danh" link (shown only when
  `can(ctx, "read", "tuition")` at the enrolment's branch) with `prefetch={false}`.
- **Print layout**: `@page { size: A4; margin: 15mm }`; screen chrome, the print button
  (`window.print()`, as `src/app/staff/receipts/[receiptId]/print-button.tsx`), status
  warnings (finished/cancelled) and the placeholder mark are `print:hidden`. Logo only through
  `safeLogoUrl()`. Policy text rendered by a pure `policyBlocks(text)` (paragraphs split on
  blank lines, consecutive "- " lines as one list, other line breaks kept) into text nodes,
  never HTML. Signature lines for the parent and the center. When `policy.isPlaceholder`, print
  `t("registrationForm.policyPlaceholder")` and show a visible "nội dung mẫu" mark on screen
  (AC2).
- **Center rules screen** (AC3): for `kind === "text" && format === "policy_text"` render a
  full-width `Textarea` (about 12 rows, `maxLength` from the definition, a character counter);
  branch managers see it read-only with line breaks kept (`whitespace-pre-wrap`). The value is
  sent as typed; the service normalises it. Label and help: `centerRules.registration_form.policy_text`
  (drafts added with 0049, for ux-content review).
- **Error codes** (in `src/lib/errors.ts`, Vietnamese drafts in `messages/vi.json`):
  `registration_form.no_price` (409), `registration_form.schedule_mismatch` (409),
  `settings.text_too_long` (422), `settings.text_invalid` (422).
- **i18n** (builder with ux-content): `registrationForm.*` — title "Phiếu ghi danh" (glossary
  `registrationForm`; the word for enrolment on the form is glossary Q5), section labels, the
  placeholder policy text, the placeholder mark, status warnings, signature captions.
- **Tests**: unit tests for the mapping (quantity, discount, default schedule, blocked states)
  and `policyBlocks`; a DB service test of `getRegistrationForm` + `recordRegistrationFormPrint`
  (one entry per call, none when blocked); Playwright: sales prints at 1280 px and 375 px and
  sees the placeholder mark, the owner edits the policy text and a newly opened form shows it,
  HR and a teacher get 403.

### Migrated: refunds, transfers, pauses and follow-up tasks (issue #114, `drizzle/0050_refunds_transfers_pauses.sql`)

Journal idx 47, tag `0050_refunds_transfers_pauses` (`when` 1796743000000, runs after
`0049_registration_form`; snapshot `0050_snapshot.json` chained after `0049_snapshot.json`).
Schema for #118 (overdue list and follow-up task), #120 (block enrolments while overdue), #121
(refund), #122 (transfer), #123 (pause) and #124 (earned tuition). Drizzle-visible changes:
- new tables `refund`, `transfer`, `transfer_amount`, `pause` and `follow_up_task`;
- `commission_accrual_job.payment_id` becomes nullable, and the table gains `refund_id`, the
  event `refund_recorded` and `commission_accrual_job_subject_check`;
- nine new audit actions.

Rollback: `drizzle/down/0050_refunds_transfers_pauses.sql`. It refuses while any new row, any
refund commission request or any new audit action exists. It restores verbatim the 0049
versions of:
- the tuition readers and the payment writers;
- `commission_accrual_job_guard` and `app_audit_action_category`;
- the public `restricted_tuition_select` and `class_enrolment_plan_*` policies.

Tests run as `iem_app` in `tests/db/refunds-transfers.test.ts`. They cover:
- row security per role, branch and tenant, the system actor, and direct writes;
- the money rule and the allocation;
- refund rights and settings, transfers, pauses and overdue tasks;
- portal family A vs B and the student setting;
- down and up.

`tests/db/tuition-definers.test.ts` lists every SECURITY DEFINER function that may run as the
`anonymous` or `system` actor and reaches a restricted tuition table (directly or through any
chain of functions, read from the catalog). A new one fails CI until it is reviewed and added
to the allowlist there; a definer whose first check refuses every actor but a signed-in user
(`app_current_actor_type() IS DISTINCT FROM 'user'`) is not listed.

The seed has every new table in both branches of both tenants (`seedWeek4`).

**The money rule** (one definition: `app_enrolment_money_rows(ids)`, invoker, same row
security as the caller). For an enrolment:

| Figure | Definition |
|---|---|
| `paid_vnd` | payments not voided − **approved** refunds − money carried out by transfers + money carried in |
| `released_vnd` | `price_released_vnd` of approved refunds + of transfers out |
| `due_vnd` | current agreed price − released (NULL without a price) |
| `balance_vnd` | due − paid (negative = credit) |

Every reader and writer that used "sum of payments" and "agreed price" now uses this rule:
- `app_tuition_status(_rows)` (so the ledger, its totals and the CSV);
- `app_payment_allocation(_rows)` and `app_enrolment_next_due`;
- the new overdue readers;
- the overpayment checks of `app_record_payment` / `app_correct_payment`;
- the "paid now" check of `app_replace_payment_schedule`.

The rule moves no stored figure. A schedule still adds up to the **agreed price**. The allocation
fills instalments oldest first with `paid` (0038), and takes `released` off the **latest**
instalments.

`app_payment_allocation(_rows)` gains a last column `released_vnd`. Per instalment, `paid_vnd`
is the paid money that fits beside the released part. `status` is `paid` once
paid + released ≥ amount. The next due amount is amount − paid − released.

A requested or rejected refund counts nowhere.

**Design decisions.**

- **Staff enter both figures.** A refund or transfer carries two amounts:
  - the money (`amount_vnd`: paid back, or carried to the new enrolment);
  - the part of the price that is no longer owed (`price_released_vnd`).

  The database checks only the caps: money ≤ paid, released ≤ due. How these figures are
  proposed (sessions left × price per session, fees) is TypeScript in #121/#122, from defaults
  rows 11 and 114. Nothing is worked out from sessions in SQL, so a center rule change never
  needs a migration.
- **Transfers are append-only history** (`transfer` without money, readable by every staff role
  of the old branch; `transfer_amount` restricted, one `out` row at the old branch and one `in`
  row at the new branch). Past payments, receipts and refunds stay where they were sold
  (defaults row 39). A branch transfer moves `student.branch_id`.

  **For #122: staff of only the new branch cannot see the `transfer` row** (its `branch_id` is
  the old branch). They see the new enrolment, and its tuition roles see the `in` row of
  `transfer_amount` (amount carried, `transfer_id`, and since 0052 `transfer_on`). A "transferred from" line on the new
  enrolment must therefore come from the `in` row (tuition roles only) or from a reader that
  #122 asks the architect for; do not widen the `transfer` policy from TypeScript.
- **A transfer may leave the old enrolment owing or in credit** (defaults row 123). The database
  only caps the figures (carried ≤ paid, released ≤ due); it does not force the old balance to
  zero, because sessions already used are still owed and a credit may be refunded separately.
  #122's form shows the resulting old balance (`from_balance_vnd`, also returned by the call)
  and asks for confirmation when it is not zero. The old enrolment is `finished`, so its debt is
  not in the overdue readers (active enrolments only); it shows in the ledger with finished
  enrolments. Revisit if the owner answers row 123 with "always settle to zero" (then a
  `transfer_unsettled` check in `app_transfer_enrolment`).
- **The old enrolment ends as `finished`.** This applies to a transfer, and to a refund with
  `ends_enrolment`. No new enrolment statuses (they would ripple through filters, CHECKs and
  i18n). Screens show "Đã chuyển" / "Đã hoàn học phí" (glossary `enrolmentStatus`) when a
  `transfer` / approved `refund` row names the enrolment (defaults row 119).

  `app_enrolment_end(enrolment, from)` (internal) does three things:
  - sets the end date to the day before;
  - closes roster places that day;
  - deletes places that start later.

  The definers may close places although an accountant cannot plan classes. For this,
  `class_enrolment`'s update/delete plan policies now apply `TO iem_app`, with owner-role twins
  (`class_enrolment_owner_update` / `_delete`). The twins also admit a place whose enrolment this
  transaction ended (`app_enrolment_ended_here`, a `last_write_xact` check), only to set
  `left_on` or remove it.
- **Refund approval** (defaults row 115, settings `refunds.approval_required` (true),
  `refunds.approve_roles` (owner, branch manager), `refunds.record_roles` (owner, branch manager,
  accountant)). Any tuition role of the branch may request (sales included). An approved refund
  with money queues one `refund_recorded` commission request (#117 decides the reversal,
  defaults row 120). While approval is required, the requester does not approve their own
  refund (`refund_self_approval`), unless `refunds.allow_self_approval` (default false, defaults
  row 122) is on; withdrawing (rejecting) their own request is allowed. With approval off, the
  recording roles record at once, so the rule does not apply.
- **Pauses are rows written through policies, not a definer.** Writers are the owner and branch
  managers (`pause_insert` / `pause_update`). Readers are the student-records roles. There is no
  DELETE grant, so a pause is cancelled, never deleted.

  `pause_stamp` (BEFORE) stamps the row. `pause_guard` (AFTER, so row security answers first
  for a forbidden row) checks:
  - the enrolment is active (insert);
  - a new or lengthened pause lies within the enrolment's start and end dates;
  - a new or lengthened pause longer than `pauses.max_days` (60) needs the owner. Shortening is
    never refused by these two, so a branch manager may shorten a pause the owner made longer;
  - pauses do not overlap (23P01).

  **Not here:** the roster effect (#123 AC1, AC3, defaults row 117). Done in `0054` (§ "Migrated:
  pause effects"), which also narrows the read to the owner, branch managers and accountants.
- **Overdue follow-up tasks are created by one definer, `app_follow_up_overdue_sync(as_of)`.** It
  is run daily by the job as `system`, or by owner/branch manager/accountant for their branches.
  Since `0073` (#257) the post-payment sync is `app_follow_up_overdue_sync_enrolments(ids)` (same
  rules, those enrolments only, sales too; § "Migrated: stored overdue state").
  - Only the `system` actor may pass a date other than today; a user passes `NULL` or today in
    the tenant time zone, else 42501 `follow_up_sync_as_of`. A future date would open tasks for
    instalments not yet overdue (and done is final for its instalment); a past date would close
    and reopen every open task. `due_on` is `least(as_of, today)`.
  - An overdue task cannot be marked done while its `overdue_since` is later than today (tenant
    time zone): 23514 `follow_up_task_not_yet_overdue` (defence in depth).
  - One open overdue task per enrolment (partial unique).
  - One task per episode: (enrolment, `overdue_since`) is unique among open and done overdue
    tasks (partial unique `WHERE kind = 'overdue' AND status <> 'closed'`), so a task marked
    done is not re-created for the same oldest unpaid due date. A **closed** task does not
    count: when the same instalment is overdue again (a payment voided, a schedule changed) the
    next run opens a new task (defaults row 118). A manager who closes a task by hand while it is
    still overdue therefore sees it again the next day; to stop follow-up, mark it done.
  - Assignment: the salesperson when `app_follow_up_assignable(user, branch)` accepts them
    (active, a tuition role, works at the branch; the owner works everywhere), else the first
    active branch manager by id, else none.
  - Tasks are closed (`status = 'closed'`) when nothing is overdue any more.
  - Only the job opens overdue tasks: the app role may insert `renewal` tasks only (restrictive
    `follow_up_task_app_insert TO iem_app`), and `follow_up_task_guard` refuses an overdue insert
    outside the owner role (`follow_up_task_kind`), so staff cannot pre-empt the job with an
    invented `overdue_since`.

  Staff edit tasks through policies (`follow_up_task_update`). Sales see and update only tasks
  assigned to them, and may set only `outcome` and `status = 'done'` (`follow_up_task_guard`).
  Every assignment (insert or change) must satisfy `app_follow_up_assignable` at the task's
  branch (`follow_up_task_assignee`): no HR, teacher, disabled or invited user, nor a user of
  another branch.
- **Portal tuition** (ADR `0006` §2, amended). The three portal definers read through owner-role
  twins that admit the `anonymous` actor, after `app_portal_account_student_ids()`; a student
  account also needs `portal.students_see_payments`. They return enrolments of every status and
  branch, but never:
  - staff names or notes;
  - void or refund reasons;
  - requested or rejected refunds.

**Contract for the builders.** Errors are `RAISE` with the constraint name in
`constraint_name`. Map them in `src/lib/errors.ts` (Vietnamese in `messages/vi.json`).

`app_request_refund` — #121, SECURITY DEFINER, volatile.

```
app_request_refund(p_enrolment_id uuid, p_amount_vnd bigint, p_price_released_vnd bigint,
  p_sessions_returned integer, p_ends_enrolment boolean, p_effective_on date, p_reason text,
  p_method text, p_paid_at timestamptz, p_idempotency_key uuid)
  -> (refund_id, branch_id, status 'requested'|'approved', replayed, balance_vnd)
```

Approves at once when `refunds.approval_required` is false, the role is in
`refunds.record_roles`, and the method and date are given. Errors:
- `refund_request_role` 42501
- `refund_enrolment_fk` 23503 (not found or not in the caller's branches)
- `refund_effect_check`
- `refund_reason_check` (1–500)
- `refund_amount_exceeds_paid` (DETAIL `paid_vnd=`)
- `refund_release_exceeds_due` (DETAIL `due_vnd=`)
- `refund_enrolment_not_active`
- `refund_method_check`
- `refund_paid_at_check`
- `refund_idempotency_mismatch` 23505
- `refund_approved_check` (approval without method or date)

`app_decide_refund` — #121, SECURITY DEFINER, volatile.

```
app_decide_refund(p_refund_id uuid, p_approve boolean, p_method text, p_paid_at timestamptz, p_note text)
  -> (refund_id, enrolment_id, branch_id, status, ends_enrolment, balance_vnd)
```

Errors:
- `refund_decide_role` 42501
- `refund_self_approval` 42501 (the requester approving while approval is required and
  `refunds.allow_self_approval` is off)
- `refund_not_found` P0002
- `refund_already_decided`
- `refund_decision_note_check` (rejection needs a note)
- the money errors above, checked again

`app_transfer_enrolment` — #122, SECURITY DEFINER, volatile.

```
app_transfer_enrolment(p_from_enrolment_id uuid, p_to_course_id uuid, p_to_branch_id uuid,
  p_transfer_on date, p_start_date date, p_sessions_purchased integer, p_agreed_price_vnd bigint,
  p_salesperson_user_id uuid, p_amount_carried_vnd bigint, p_price_released_vnd bigint,
  p_sessions_carried integer, p_reason text, p_idempotency_key uuid)
  -> (transfer_id, to_enrolment_id, kind 'course'|'branch', branch_id, to_branch_id, replayed,
      from_balance_vnd, to_balance_vnd)
```

Inputs:
- `p_to_branch_id` NULL = same branch.
- The agreed price defaults to the course fee at the new branch; a different price follows
  `enrolment_price_fee_guard` (owner only, defaults row 21).

Errors:
- `transfer_role` 42501 (owner or a branch manager holding both branches)
- `transfer_enrolment_not_found` P0002
- `transfer_enrolment_not_active`
- `transfer_unchanged`
- `transfer_course_not_offered`
- `transfer_carried_exceeds_paid` (since 0053: paid as of the transfer date, `app_transfer_carry_limit`)
- `transfer_on_check` (since 0053: no date later than today)
- `transfer_release_exceeds_due`
- `transfer_student_branch`
- `transfer_other_active_enrolments`
- `transfer_price_required`
- `transfer_idempotency_mismatch` 23505
- the enrolment and price checks of 0004/0021

Pause — #123, no definer: write the `pause` table directly through the policies.
- `INSERT` columns: `tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason, sessions_frozen`.
- `UPDATE` is allowed on `ends_on`, and on `status` → `'cancelled'`, with optimistic `version`.
- Errors:
  - 42501 (role or branch, by row security)
  - `pause_owner_required` 42501 (DETAIL `max_days=`)
  - `pause_outside_enrolment` 23514 (DETAIL `start_date= end_date=`)
  - `pause_overlap` 23P01
  - `pause_enrolment_not_active`
  - `pause_immutable`
  - `pause_cancelled_final`
- Reader: `app_enrolment_paused_on(enrolment, date)`.

`app_follow_up_overdue_sync` — #118, SECURITY DEFINER, volatile.

```
app_follow_up_overdue_sync(p_as_of date) -> (follow_up_task_id, enrolment_id, branch_id, change 'created'|'closed')
```

The job writes one `follow_up_task.created` / `.closed` audit entry per returned row. Errors:
`follow_up_sync_role`, `follow_up_sync_as_of` (42501: a user passed a date other than today;
the app passes `NULL`). Tasks are edited through the table:
- `UPDATE` columns: `assigned_user_id, due_on, status, outcome`, with `version`;
- `INSERT` of `renewal` tasks by staff (an `overdue` insert is refused).
- Assignee pickers list users for which `app_follow_up_assignable(user_id, branch_id)` (invoker,
  boolean) is true.

Errors: `follow_up_task_sales` 42501, `follow_up_task_kind` 42501, `follow_up_task_assignee`
23514, `follow_up_task_final`, `follow_up_task_immutable`, `follow_up_task_not_yet_overdue` 23514.

Overdue readers — #118 list, #120 block. Invoker, tuition roles:

```
app_tuition_overdue(ids, as_of) -> (enrolment_id, branch_id, overdue_vnd, overdue_since, days_overdue, instalment_count)
```

- Capped at 1000 ids.
- `_rows` is the internal uncapped variant.
- Rule: active enrolments; an instalment is overdue when it is not covered and due date + grace
  (`payments.overdue_grace_days`, now read in SQL) < `as_of`.
- #120 calls it for the student's active enrolments before `createEnrolment`.

Money breakdown — #121/#122 forms, #124. Invoker, tuition roles:

```
app_tuition_breakdown(ids) -> (enrolment_id, branch_id, agreed_price_vnd, payments_vnd,
  refunded_vnd, carried_out_vnd, carried_in_vnd, released_vnd, paid_vnd, due_vnd, balance_vnd)
```

Capped at 1000 ids.

Portal readers — #114 AC5. SECURITY DEFINER, STABLE, anonymous only, each `(portal_account_id, student_id)`:

```
app_portal_student_tuition -> (enrolment_id, course_name, branch_name, enrolment_status, start_date,
  end_date, agreed_price_vnd, released_vnd, due_vnd, paid_vnd, balance_vnd, status, next_due_date, next_due_vnd)
app_portal_student_instalments -> (enrolment_id, sequence, due_date, amount_vnd, paid_vnd, released_vnd, status)
app_portal_student_payments -> (entry_id, kind 'payment'|'refund'|'transfer_in'|'transfer_out',
  enrolment_id, amount_vnd, method, paid_at, occurred_on, receipt_number)
```

- No rows when the student is not the account's, or the setting hides it.
- A staff context gets 42501.
- Extended by `0119` (#132): overdue figures on the tuition rows, `receipt_id` on payments, and
  `app_portal_receipt_detail` / `app_portal_tuition_visible` ("Migrated: portal payments page").

Audit:
- Actions:
  - `refund.requested`, `refund.approved`, `refund.rejected`
  - `enrolment.transferred`
  - `enrolment.paused`, `enrolment.pause_changed`
  - `follow_up_task.created`, `follow_up_task.updated`, `follow_up_task.closed`
- Entity types: `refund`, `transfer`, `pause`, `follow_up_task`.
- Metadata shapes: in `src/lib/audit/metadata.ts`.
- Restricted as tuition (SQL and TS lists agree): all of these except the two pause actions.
- Services write the entry in the same transaction as the call.

**Ownership.** Slice A owns `refund`, `transfer`, `transfer_amount`, `pause` and
`follow_up_task` (§4 table). Slice B's renewal follow-ups will create `renewal` tasks through a
function slice A documents with that story, not by writing the table from B's code. Slice D's
commission job (#117) reads a refund through its `refund_recorded` accrual request.

### Migrated: leads, lead sources and promotions (issue #75, `drizzle/0051_leads_promotions.sql`)

Journal idx 48, tag `0051_leads_promotions` (`when` 1796744000000, after
`0050_refunds_transfers_pauses`; snapshot `0051_snapshot.json` chained after `0050_snapshot.json`).
Rollback `drizzle/down/0051_leads_promotions.sql` refuses while any lead, promotion or
discount exists or a center changed its lead sources (tested). No audit action is added: #108-#112
add theirs (promotion changes went into their own owner-only `promotion` family instead of
`tuition`: `0079`, "Migrated: promotion setup"). Tested as `iem_app` per role in `tests/db/leads-promotions.test.ts`.

| Table | Scope (RLS) | Extra restriction | App grants |
|---|---|---|---|
| `lead_source` | tenant | read `app_can_see_student_records()`; writes owner only (`TO iem_app`): insert custom rows only (`system_key IS NULL`), delete custom rows only | S I D, U on `name`, `status`, `sort_order`, `version`, `updated_at` |
| `lead` (PK `tenant_id, student_id`) | branch | read `app_can_see_student_records()`; insert/update `app_can_write_student_records()` (PUBLIC, so the definers are bound too); delete false for every role | S I, U on `branch_id`, `lead_source_id`, `next_follow_up_date`, `version`, `updated_at` (and `note` since `0059`) |
| `lead_stage_event` (no branch column) | tenant | read: records roles and the lead visible (`EXISTS lead`), so history follows the lead; insert: lead writers (definers only); update/delete false for every role | S |
| `lead_assignment_pointer` (PK `tenant_id, branch_id`) | branch | read records roles; insert/update lead writers (definer only); delete false | S |
| `promotion` (tenant-level, restricted) | tenant | read `app_can_read_promotion(id, status) OR app_xact_wrote(last_write_xact)`; insert/update owner, or branch manager with `status = 'draft'`; update/delete `app_can_manage_promotion(id)` (writes `TO iem_app`) | S I D, U on every column but `times_used`, `created_by`, `created_at`, `last_write_xact` |
| `promotion_branch` | tenant-wide read (catalog allowlist, branch-checked writes) | read: owner, branch manager, accountant, sales; insert/delete `app_branch_allowed(branch_id) AND app_can_manage_promotion(promotion_id)` | S I D |
| `promotion_course` | tenant | read: the promotion visible; insert/delete `app_can_manage_promotion(promotion_id)` | S I D |
| `enrolment_discount` (restricted, append-only) | branch | read `app_can_read_tuition`, insert `app_can_write_tuition`; update/delete false for every role (removed only by the enrolment cascade) | S I |

**Lead contract (slice D, #108, #109).**
- A lead is a `student` (slice A) plus one `lead` row keyed by the student. Creating a lead = A's
  student insert, then `INSERT INTO lead (tenant_id, student_id, branch_id, assigned_user_id,
  lead_source_id, next_follow_up_date, note)` (`note` since `0059`) in the same transaction; a new lead is always in the
  first stage, `enquiry` (any other `stage` is refused, `lead_initial_stage`), and later stages,
  `enrolled` and `lost` included, are reached only through `app_lead_move`. The database sets
  `created_by`, `created_at`, `stage_changed_at` and writes the `created` history row
  (`lead_created_event`, definer). **Changed with #108 (`0059`, defaults row 146):** the pipeline
  lists `lead` rows only (inner join to `student`). Students in status `lead` without a `lead` row
  (imported, or entered with the student form) are **not** on the pipeline and no row is created
  for them on the fly; only the lead form creates leads. No backfill.
- Checks after row security (trigger `lead_guard`, 23514 unless noted): `lead_student_branch`
  (the lead is at its student's current branch, on insert and when `branch_id` changes; a
  transfer moves the student, then the lead; see "Branch transfer moves the lead" in §5), `lead_assignee` (`app_lead_assignee_ok`: active
  owner, or active sales user or branch manager assigned to the branch; also re-checked when the
  branch changes, so unassign first), `lead_assign_self_only` (42501: sales may name only
  themselves on a new lead), `lead_source_retired`, `lead_immutable`, `lead_lost_reason_check`.
- `app_lead_move(student_id, to_stage, lost_reason, note) → event id`: any stage to any other;
  `lost` requires a reason from `LEAD_LOST_REASONS` (defaults row 124), others none; `enrolled`
  requires an `active` enrolment of the student visible to the caller
  (`lead_enrolled_needs_enrolment`, 23514). Which stages a
  center uses is the settings `leads.placement_test_stage` and `leads.trial_stages` (registry,
  ADR 0013; TypeScript only), checked by the lead service. Slice A's enrolment flow calls D's
  `markLeadEnrolled` (written in #108; see "Migrated: lead pipeline") after inserting the
  enrolment, in the same transaction; it calls `app_lead_move(..., 'enrolled', ...)` when the
  student has a lead row in another stage (#108 AC4).
- An imported student who became a lead blocks the undo of the import that created them
  (`app_import_used_records` reason `lead`, `0051`; Vietnamese `import.undo.reasons.lead`),
  instead of the delete failing on `lead_student_fk`.
- `app_lead_assign(student_id, user_id | null, note) → event id`: owner and branch manager assign,
  reassign or unassign; sales only take an unassigned lead for themselves (`lead_assign_self_only`,
  42501; #109 AC6). `lead_assignee_unchanged` when nothing changes.
- `app_lead_assign_round_robin(student_id) → user id | null` (defaults rows 7, 125): next active
  `sales` user of the lead's branch after the branch pointer, ordered by user id, wrapping; NULL
  (nothing written) when the branch has none. Locks the lead, then the pointer row (created on
  first use with `ON CONFLICT DO NOTHING`), so concurrent calls take turns (two-connection test).
  Sales may call it only for an unassigned lead. The service calls it only when
  `leads.assignment_mode` is `round_robin` (#109 AC5).
- All three are `SECURITY DEFINER` with a pinned `search_path`, bound by the PUBLIC policies in
  the caller's context: P0002 for a lead the caller cannot see, 42501 for roles that do not write
  leads (accountant, HR, teacher, portal, system). History rows carry `clock_timestamp()`.
- `student.lead_source` (free text, `0018`) stays slice A's column for imports and the student
  form; `lead.lead_source_id` is the pipeline's source. Reports by source read `lead`.

**Lead sources** (defaults row 58): rows, not a registry setting (`0005` "Enumerations": leads
reference them by id, renames and retirement keep history, reports group by them). Built-in rows
(`system_key` in `LEAD_SOURCE_KEYS`, `name` NULL: the screen shows `leads.sources.<key>` from
i18n until the owner renames one) are created by the migration for existing centers and by trigger
`tenant_default_lead_sources` (AFTER INSERT on `tenant`) for new ones, so provisioning needs no
extra step. Custom rows have a `name` (unique per center, case-insensitive).

**Promotion contract (slice D, #110-#112).**
- Header `promotion` (name, `kind` standard / sibling / early_renewal, `discount_type` percent
  (`percent_bp`, 1-10000) or amount (`amount_vnd`), `all_courses`, `valid_from`/`valid_to`
  inclusive dates in the tenant zone, `combinable` (defaults row 56), `usage_limit`, `times_used`,
  `renewal_window_days` for early renewal only, `status` draft / active / withdrawn, `created_by`),
  branches in `promotion_branch` ("all branches" = one row per branch, defaults row 126), courses
  in `promotion_course` unless `all_courses`. "Scheduled" and "expired" (#110 AC5) are derived from
  the dates. `promotion_guard` sets `times_used = 0`, `created_by`, `created_at` on insert.
- A branch manager creates a draft and adds its branches in one transaction (the row is visible
  to its writer through `app_xact_wrote(last_write_xact)` until it has a branch); afterwards they
  edit or delete it only while it is a draft and all its branches are theirs. Only the owner sets
  `active`.

**Discount lines (AC4; slice A writes, D computes).** In the transaction that inserts an
`enrolment_price` revision, slice A inserts one `enrolment_discount (branch_id, enrolment_id,
price_revision, promotion_id, amount_vnd)` per promotion from D's quote. Trigger
`enrolment_discount_guard` (AFTER INSERT, definer) first refuses any actor but a signed-in user
(42501, `enrolment_discount_actor`; the gate `tests/db/tuition-definers.test.ts` requires of a
definer that reads tuition since `0050`), then refuses with 23514 and a constraint name:
`enrolment_discount_price_decision` (revision not written by this transaction),
`enrolment_discount_no_list_price` (the revision has no list price),
`enrolment_discount_promotion_unavailable` (not active, not valid today in the tenant zone, not at
the branch or not for the course, or not readable by the caller; since `0084` also a kind other
than `standard`, for every role, until #112), `enrolment_discount_usage_limit`,
`enrolment_discount_over_promotion_value` (DETAIL `amount_vnd=<n> max_vnd=<n>`: an amount
promotion gives at most `least(amount_vnd, list)`; a percent promotion at most
`ceil(list × percent_bp / 10000)` capped at the list, i.e. the exact value rounded up to whole
đồng, defaults row 33's default unit, so the app's whole-đồng rounding in any mode passes, at
most 1 đồng above exact), `enrolment_discount_not_combinable`, `enrolment_discount_over_list_price`
(sum of the revision's lines); on success it raises `times_used` (promotion row locked, so the last
use cannot be taken twice; two-connection test). Deleting the enrolment (owner, a mistake)
cascades and gives the use back (`enrolment_discount_release`; it runs in the caller's context, so
in one that reads no promotion, e.g. a tenant's offboarding, nothing is given back and nothing
fails).
- **Agreed price = list price − Σ lines, checked at commit.** Constraint trigger
`enrolment_discount_agreed_price` (`DEFERRABLE INITIALLY DEFERRED`, AFTER INSERT on
`enrolment_discount`) refuses the commit (23514, DETAIL `list_price_vnd=<n> agreed_price_vnd=<n>
discounts_vnd=<n>`) when a price revision that has discount lines does not satisfy
`agreed_price_vnd = list_price_vnd − Σ amount_vnd`. Revisions without lines are not checked (the
owner's override, imports). Services that want the error at the statement run
`SET CONSTRAINTS enrolment_discount_agreed_price IMMEDIATE` after the last line.
- **Who records discount lines (until `0084`): the owner only, as a consequence.** Since `0084`
  (#111) owner, branch manager and sales do; see "Migrated: price decisions with promotions". `enrolment_price_fee_guard`
  (`0021`) is unchanged: a non-owner's revision 1 of a manual enrolment must equal the fee, so with
  a line it fails the commit check, and `agreed = list − lines` fails the fee guard
  (`enrolment_price_owner_override`). Chosen over a separate "owner only" rule because the
  invariant then holds for every role, including the owner, and #111 only has to relax the fee
  guard (tested both ways).
- **Follow-up for #111 (price calculator), done in `0084`** for (1) and (2) (the cap uses a fixed
  1,000-đồng unit instead of reading the setting); (3) is still open. The deferred check (`enrolment_discount_agreed_price`)
  is in place since `0051`. #111 needs a migration that (1) relaxes `enrolment_price_fee_guard`
  (`0021`) so a non-owner's revision 1 may have `agreed = fee − Σ lines` when the same transaction
  adds discount lines. A BEFORE INSERT guard cannot see lines inserted after the price, so the
  non-owner rule moves to commit time too: deferred, "a non-owner's revision 1 without lines has
  agreed = fee" (with lines, list = fee and `enrolment_discount_agreed_price` already hold it to
  fee − Σ lines);
  (2) makes the percent cap read `money.rounding_unit_vnd` / `money.rounding_mode` if the owner
  may choose a unit coarser than 1 đồng by then (today the cap allows rounding to whole đồng
  only); (3) extends `app_registration_form_detail` with the itemised discounts (`0049` note).
  Request it in #111.

### Migrated: earned tuition (issue #124, `drizzle/0052_earned_tuition.sql`)

Journal idx 49, tag `0052_earned_tuition` (`when` 1796745000000, runs after
`0051_leads_promotions`; snapshot `0052_snapshot.json` chained after `0051_snapshot.json`).
Drizzle-visible change: `transfer_amount.transfer_on date NOT NULL` (backfilled from `transfer`),
unique key `transfer_tenant_id_transfer_on_key (tenant_id, id, transfer_on)` on `transfer`, and
`transfer_amount_transfer_fk` widened to `(tenant_id, transfer_id, transfer_on)` so the copy always
equals the transfer's date. `app_transfer_enrolment` is replaced (same signature) to write it. No
policy or audit action. Two new functions: `app_can_read_finance(branch)` and
`app_earned_tuition_inputs(branches, from, to)`, both invoker. No new SECURITY DEFINER, so
`tuition-definers.test.ts` and the portal sign-in inventory are unchanged. Rollback
`drizzle/down/0052_earned_tuition.sql` drops both functions, puts back 0050's
`app_transfer_enrolment` and FK and drops the column and key (a copy: nothing lost). Tested as
`iem_app` in `tests/db/earned-tuition.test.ts`.

**Design decisions.**

- **SQL gathers, TypeScript decides.** The database returns per enrolment the *inputs* of the
  rule as of two dates; the rule (rates, caps, pauses, rounding) is pure TypeScript. Reasons:
  AC5's edge cases are unit tests without a database; the rounding setting (defaults row 33)
  and any later change of the rule (an owner answer to row 127) never need a migration; one
  shared rounding function is used by every money calculation.
- **Finance roles, enforced in the query** (AC6, issue "roles denied"). `app_can_read_finance`
  = signed-in user, branch allowed, role owner / branch manager / accountant. Sales read tuition
  rows but get **no finance totals** (roles.md "Typical use": finance reports are the
  accountant's), HR and teachers no tuition at all. `app_earned_tuition_inputs` raises 42501
  `earned_tuition_role` for any other role and for the anonymous (portal) and system actors, and
  returns only rows whose branch passes the helper (a foreign branch returns nothing). The map
  gains `finance_reports` (`read`: owner all, branch manager and accountant their branches;
  `write`: none); the DB test keeps it and the helper in agreement. A later dashboard job that
  runs as `system` needs its own reviewed definer (not now).
- **Cumulative figures at two dates.** For a period `[from, to]` the reader returns every input
  as of the end of `from - 1` ("open") and of `to` ("close"). TypeScript computes earned to date
  at both and the period's earned = close − open, each already rounded, so the months of a year
  add up exactly to the year and to the cumulative figure (AC3), and totals are sums of lines.
- **No period close.** Past periods are recomputed from current data: the current agreed price,
  payments not voided now, attendance as corrected. Money is dated by its business date
  (payment date, refund paid-back date, transfer date), not by when it was typed, so a late entry
  lands in its month. Locking a month is out of scope (accounting export is out of scope too);
  defaults row 128.
- **Which sessions are "used"** (defaults rows 8, 29): attendance marks `present`, `late`,
  `absent` (unexcused) of any class place of the enrolment (`class_enrolment.enrolment_id`, so
  make-up places will count when slice B adds them), on sessions not `cancelled`, dated by the
  session's start in the tenant time zone, before the end event. `excused` never counts; its
  make-up credit counts once it **expires unused** (`expired_credits_*`).
- **Make-up credits** (done in `0063`, #115: expired `excused` credits are counted; see that section). Original note: the columns
  `expired_credits_open/close` are returned as 0 now. Slice B's story that creates
  `makeup_credit` asks the architect for a migration that replaces `app_earned_tuition_inputs`
  (same signature) with the count of the enrolment's credits whose expiry date is <= the as-of
  date and < `end_on` and that were not used. No TypeScript change: the rule already adds them.
  A credit **used** for a make-up session is not added: the make-up attendance itself counts.
  **Same visibility trap as transfers:** a make-up taken at another branch puts the
  `class_enrolment` / `attendance` rows at the class's branch, while the enrolment (and its
  credit) stays at the home branch. The current `att` CTE joins attendance to class_enrolment of
  the enrolment under the caller's RLS, so a finance user of the home branch only would miss a
  make-up attended elsewhere (and the other branch's user would not see the enrolment at all).
  The `makeup_credit` migration must count used/attended make-ups from rows of the enrolment's
  branch (e.g. the credit row records its use and date at the home branch) or through a
  reviewed reader, and add a DB test with a home-branch-only context.
- **Month courses: the planned period.** `period_days` = days from `start_date` to `start_date +
  month_count months` (Postgres month arithmetic). `enrolment.end_date` is not used: a refund or
  transfer rewrites it (`app_enrolment_end`) and a pause does not move it (defaults row 117).
  Active pauses come as a list; paused days do not accrue and the accrual continues after the
  planned end until `period_days` days have accrued ("moved by pauses", AC2).
- **Transfer money is dated from `transfer_amount`, not `transfer`** (PR #253 review). `transfer`
  is visible at the old branch only, so joining the `in` row to it hid the money carried in from a
  finance user holding only the new branch. `transfer_amount.transfer_on` (FK-equal to the
  transfer's date) dates both rows at their own branch. Widening the `transfer` policy to
  `to_branch_id` was not chosen: every branch-scoped table is visible by its own `branch_id`
  only, and `tests/db/branch-isolation.test.ts` holds every table to that. **Rule for later
  readers:** a fact needed at a second branch is stored on a row of that branch (as here), or
  read through a reviewed reader; never by joining to a row of the other branch.
- **Prepaid courses** (PR #253 review): an enrolment that starts after the period still has a
  row when money is held or price released at either date, so received-not-earned includes
  money paid before the start.
- **End event** (AC4): `end_on` = the earlier of the effective date of an approved refund with
  `ends_enrolment` and the date of a transfer away. Nothing is earned on or after it, whatever
  the as-of date. A refund that does not end the enrolment is not an end event: it releases
  price, and earned is capped at what is still owed.

**SQL contract.**

```sql
app_can_read_finance(p_branch_id uuid) RETURNS boolean      -- invoker, STABLE; EXECUTE for iem_app
app_earned_tuition_inputs(p_branch_ids uuid[], p_from date, p_to date)   -- invoker, STABLE; EXECUTE for iem_app
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
                 enrolment_status text, billing_unit text, start_date date,
                 agreed_price_vnd bigint,          -- current revision; NULL = no price
                 sessions_purchased integer,       -- sessions courses: enrolment's, else course length
                 period_days integer,              -- months courses: start .. start + month_count months
                 pauses jsonb,                     -- active only: [{"startsOn","endsOn"}] by start
                 end_on date, end_reason text,     -- 'refund' | 'transfer' | NULL
                 attended_open integer, attended_close integer,
                 expired_credits_open integer, expired_credits_close integer,   -- 0 until makeup_credit
                 paid_open_vnd bigint, paid_close_vnd bigint,           -- 0050 money rule as of the date
                 released_open_vnd bigint, released_close_vnd bigint)
```

- Rows: every enrolment (any status) of `p_branch_ids` (NULL = every branch of the context) that
  starts on or before `p_to`, or starts later but has non-zero paid or released at either date
  (prepaid), ordered by branch and enrolment id. Open = as of the end of
  `p_from - 1`, close = as of the end of `p_to` (tenant calendar dates).
- Paid as of D = payments not voided with local payment date <= D − approved refunds with local
  `paid_at` date <= D + money carried in − money carried out by transfer amounts with
  `transfer_amount.transfer_on` <= D. Released as of D = `price_released_vnd` of those refunds and transfers.
- Errors: 42501 `earned_tuition_role`; 22023 `earned_tuition_filter` (NULL date, `p_from >
  p_to`, a NULL branch id, more than 1000 branches; a programming error after zod).
- Cost: one pass over the branches' enrolments, attendance (`attendance_tenant_class_enrolment_idx`,
  `class_enrolment_tenant_enrolment_idx`), payments, refunds, transfers and pauses (existing
  indexes); no index added. Pilot scale (5 000 enrolments) is one query per report.

**TypeScript contract for the builder (#124).**

1. **Shared rounding** (defaults row 33), `src/lib/money/round.ts`, used by every money
   calculation from now on (pay, commission and discounts adopt it with their stories):

   ```ts
   export type VndRoundingRule = { unitVnd: 1 | 100 | 500 | 1000; mode: "nearest" | "up" | "down" };
   export const DEFAULT_VND_ROUNDING: VndRoundingRule; // { unitVnd: 1, mode: "nearest" }
   /** numerator / denominator rounded to a multiple of unitVnd; exact (bigint), nearest = half up. */
   export function roundVnd(numerator: bigint, denominator: bigint, rule: VndRoundingRule): number;
   /** The tenant's rule: settings money.rounding_unit_vnd and money.rounding_mode (getTenantSettings). */
   export function getVndRoundingRule(tx: Tx): Promise<VndRoundingRule>;
   ```

   `numerator >= 0`, `denominator > 0`, result a safe integer, else `RangeError`. Never go through
   `number` for the product (999 999 999 999 × 32 767 is above 2^53). Add `"#124"` (or the module
   path) to the two settings' `usedBy` in the registry.

2. **The rule, pure** — `src/modules/records/earned-tuition-model.ts`:

   ```ts
   export type EarnedTuitionAsOf = { asOf: string; attended: number; expiredCredits: number; paidVnd: number; releasedVnd: number };
   export type EarnedTuitionInput = {
     enrolmentId: string; branchId: string; studentId: string; courseId: string;
     enrolmentStatus: EnrolmentStatus; billingUnit: BillingUnit; startDate: string;
     agreedPriceVnd: number | null; sessionsPurchased: number | null; periodDays: number | null;
     pauses: { startsOn: string; endsOn: string }[];
     endOn: string | null; endReason: EarnedTuitionEndReason | null;
     open: EarnedTuitionAsOf; close: EarnedTuitionAsOf;
   };
   export function earnedToDate(input: EarnedTuitionInput, at: EarnedTuitionAsOf, rule: VndRoundingRule): number | null;
   export function computeEarnedTuitionLine(input: EarnedTuitionInput, rule: VndRoundingRule): EarnedTuitionLine;
   export function sumEarnedTuition(lines: readonly EarnedTuitionLine[]): EarnedTuitionTotals;
   ```

   `earnedToDate` (all amounts whole VND):
   - no price → `null`; `at.asOf` before `startDate` → 0. `due = price − at.releasedVnd`.
   - **sessions**: `used = min(at.attended + at.expiredCredits, sessionsPurchased)`;
     `raw = used === sessionsPurchased ? price : roundVnd(price × used, sessionsPurchased)`.
   - **months**: `last = min(at.asOf, endOn − 1 day)`; `accrued` = days from `startDate` to `last`
     (both included) not inside any pause, capped at `periodDays`;
     `raw = accrued === periodDays ? price : roundVnd(price × accrued, periodDays)`.
   - `earned = min(raw, max(due, 0))`: never more than is still owed after refunds and transfers.
   - The full price at the last session or day (no rounding), so a finished enrolment earns
     exactly its price.

   `EarnedTuitionLine` = the input's ids, unit, status and end event, plus `noPrice: boolean`,
   `sessionsPurchased`, `sessionsUsed` (close, capped; sessions courses), `earnedToDateVnd`
   (close), `earnedInPeriodVnd` (close − open; negative only when a release in the period
   lowered the cap: a reversal), `paidVnd` (close), `receivedNotEarnedVnd = max(0, paid −
   earnedToDate)` (AC1's cap: earned beyond what was paid is never "received"),
   `earnedNotPaidVnd = max(0, earnedToDate − paid)`. A no-price line has `null` earned figures
   and keeps `paidVnd`; how much of its money is earned is unknown, so it is left out of the
   amount totals and counted in `noPriceCount`.
   `EarnedTuitionTotals` = `{ lineCount, noPriceCount, earnedInPeriodVnd, earnedToDateVnd,
   paidVnd, receivedNotEarnedVnd, earnedNotPaidVnd }`, **plain sums of the lines** (no
   re-rounding), priced lines only for the amounts.

3. **The read** — `src/modules/records/earned-tuition.ts`, exported from `@/modules/records`:

   ```ts
   export type EarnedTuitionQuery = { branchIds: string[]; month: string };   // "YYYY-MM", zod
   export type EarnedTuitionReport = {
     month: string; from: string; to: string; rounding: VndRoundingRule;
     lines: EarnedTuitionLine[]; totals: EarnedTuitionTotals;
     byBranch: Record<string, EarnedTuitionTotals>;
   };
   export async function getEarnedTuition(tx: Tx, ctx: StaffContext, q: EarnedTuitionQuery): Promise<EarnedTuitionReport>;
   export const EARNED_TUITION_DB_ERRORS; // earned_tuition_role -> 403, earned_tuition_filter -> programming error
   ```

   `authorize(ctx, "read", "finance_reports")` (no branch, so an empty list cannot hide a refusal), then
   `authorize(..., branch)` for every named branch first (403 and
   `permission.denied` for sales, HR and teachers, AC6); an empty list returns an empty report
   without a query. `from`/`to` = first and last day of the month; one call of
   `app_earned_tuition_inputs`; bigint columns parsed with `Number` (all below 10^12).
   Lines kept (`keepEarnedTuitionLine`, so the totals are true sums over every enrolment with a
   figure): any priced line with a non-zero earned-in-period, earned-to-date or paid, or
   received-not-earned or earned-not-paid above zero; a no-price enrolment that is active in the month. Ordered by branch, then enrolment id (screens sort).
   No audit entry (a read without export; an export later follows the ledger's
   `ledger.exported` pattern).

**Edge cases the builder unit-tests** (AC5, `earned-tuition-model.test.ts`, `round.test.ts`):

- `roundVnd`: each unit and mode, half-up at exactly .5 of a unit, exact results unchanged,
  a product above 2^53, `RangeError` cases.
- Sessions: proportional (3 of 10 of 10 000 000 = 3 000 000); rounding with 3 sessions and unit
  1 / 1000, each mode; used above purchased capped at the price; the last session gives exactly
  the price with an odd price and unit 1000; **mid-course join** (6 sessions purchased of a
  24-session course: price ÷ 6); expired make-up credits add to used (**make-up expiry**),
  also when it reaches the cap.
- Months: a start mid-month (first month partial); a **pause** inside one month, across a month
  end, and making the accrual run past the planned end; the planned end on Jan 31 + months; a
  start after the as-of date (0).
- **Refund** ending the enrolment: months stop at `endOn − 1`; earned capped at price −
  released; received-not-earned after the money went back; a release in the period that makes
  `earnedInPeriodVnd` negative. A refund that does not end the enrolment only caps.
- **Transfer**: the old enrolment stops at `endOn`; the new one with carried money and no
  sessions yet: received-not-earned = carried.
- Paid below earned: received-not-earned 0, earned-not-paid positive. No price: null and
  counted, not summed.
- Totals = sums of lines; the earned of twelve consecutive months = the year's cumulative
  (property test over random inputs).

**Open (defaults rows 127–129):** unused sessions of a finished enrolment without refund stay
"received, not earned" (no expiry breakage yet); a cancelled month enrolment without refund keeps
accruing; past months are recomputed, not locked; sales see no earned figures.

### Migrated: transfers as of their date (issue #122, `drizzle/0053_transfer_as_of.sql`)

Journal idx 50, tag `0053_transfer_as_of` (`when` 1796746000000, runs after
`0052_earned_tuition`; snapshot `0053_snapshot.json` chained after `0052_snapshot.json`, no
Drizzle-visible change). Rollback `drizzle/down/0053_transfer_as_of.sql` puts back 0052's
`app_transfer_enrolment` verbatim and drops the reader (nothing stored). Tested as `iem_app` in
`tests/db/refunds-transfers.test.ts` ("transfers as of their date", "rollback of 0053").

**What changed** (review of PR #253, comment on #122: a back-dated transfer could carry out
payments dated after it):

- New invoker reader `app_transfer_carry_limit(p_enrolment_id uuid, p_transfer_on date) -> bigint`
  (STABLE, EXECUTE for `iem_app`). The most money a transfer dated `p_transfer_on` may carry:
  - the money held as of that date, by the as-of rule of `app_earned_tuition_inputs`:
    - payments not voided, by the payment date;
    - approved refunds, by the date the money was paid back (`refund.paid_at`);
    - money carried in and out, by `transfer_amount.transfer_on`;
    - all dates in the tenant's time zone;
  - and never more than the money held on any **later** date (a refund paid back after the
    transfer date counts against it), so paid never goes below 0 from the transfer date on;
  - never below 0.

  It returns NULL when the caller cannot read the enrolment's tuition (another branch, another
  tenant, HR, teachers, the system actor) or the date is NULL.
- `app_transfer_enrolment` (same signature and privileges):
  - checks `carried ≤ app_transfer_carry_limit(from, transfer_on)` instead of paid now. Same error
    `transfer_carried_exceeds_paid`; DETAIL `paid_vnd=<the limit>`;
  - refuses a transfer date later than today in the tenant's time zone, or before 2000-01-01:
    23514 `transfer_on_check`, DETAIL `today=YYYY-MM-DD` (defaults row 134). Back-dating is
    allowed;
  - keeps the release check against what is owed **now**. Released price only accumulates, so
    what is owed now is the least owed on any date from the transfer date on; that is already the
    as-of check.

**Builder contract for #122** (slice A; enrolment detail → transfer flow). The database pieces
are all in place (0050, 0052, 0053); the builder adds no SQL.

1. **Rights.** Owner, or a branch manager holding the old branch (and the new one for a branch
   transfer). The database refuses everyone else with `transfer_role` 42501. Check the same in
   TypeScript first (AC5: 403 and `permission.denied` for sales, HR, teachers and the accountant).
   There is no `transfers` resource in `src/lib/permissions/map.ts`. Add one (write: owner,
   branch manager) next to `tuition`, or check the role with `requireBranchAccess` on both
   branches.
2. **Proposal** (AC1; defaults rows 11, 130, 134). Reuse the refund model. Do not write a second
   rule:
   - Factor the body of `getRefundProposal` (`src/modules/records/refunds.ts`) into a shared
     reader of the basis as of a date. The basis is `app_earned_tuition_inputs`, as of
     `transfer_on − 1`, with the not-started fallback.
   - Call `proposeRefund(input, rule)` with `effectiveOn = transferOn` and
     `paidVnd = app_transfer_carry_limit(from, transferOn)`, not the breakdown's paid.
   - Its `releasedVnd` is the **price released**.
   - Its `amountVnd` is the **money carried**: what was paid beyond the part still owed, capped
     at the limit.
   - Its `sessionsLeft` is `p_sessions_carried` (NULL for courses sold by months).
   - Staff may edit both amounts. The form caps the carried amount at the limit and the release
     at `due_vnd` (`app_tuition_breakdown`).
3. **Price of the new enrolment.** List price = `course_fee` of the target course at the target
   branch. `p_agreed_price_vnd` NULL = that fee. A different price is owner only
   (`enrolment_price_fee_guard`). No fee at the target branch → `transfer_price_required`
   (the owner types a price).
   - The function writes price revision 1 with no discount lines. Promotions on a transfer are
     out of scope (#111). An owner who needs one can insert `enrolment_discount` lines for
     revision 1 in the same transaction (0051 rules apply).
4. **Price difference shown** (AC1). Both figures come back from the call:
   - new agreed price − carried = what the student pays (> 0) or a credit on the new enrolment
     (< 0; refund it through #121 on the new enrolment). This is `to_balance_vnd`;
   - the old enrolment's balance after the transfer = due − released − (paid now − carried). This
     is `from_balance_vnd`.

   Show the old balance and ask for confirmation when it is not 0 (defaults row 123). A payment
   dated after a back-dated transfer stays on the old enrolment as a credit.
5. **Confirm** (AC2, AC3). One call per confirmation:
   - `app_transfer_enrolment(...)`, with the idempotency key created when the form opens
     (ADR 0007);
   - `p_transfer_on`: today by default; the form refuses later dates (row 134);
   - `p_start_date`: default = the transfer date.

   The function itself:
   - ends the old enrolment as `finished` the day before the date. Its roster places are left
     that day; places starting later are removed (`app_enrolment_end`). A removal fails with
     23503 when attendance was taken on a place that starts on or after a back-dated transfer
     date: show "attendance was taken after this date" and ask for a later date;
   - moves `student.branch_id` on a branch transfer. Old-branch staff lose the student; past
     enrolments, payments and receipts stay at the old branch;
   - writes `transfer` and both `transfer_amount` rows.
6. **Audit**, in the same transaction, unless `replayed`. Action `enrolment.transferred`
   (tuition; metadata schema in `src/lib/audit/metadata.ts`):
   - one entry with entity = the old enrolment at the old branch;
   - for a branch transfer, a second entry with entity = the new enrolment at the new branch.

   The actions.ts doc mentions sessions carried, but the metadata schema has no field for it.
   Add `sessionsCarried` (nullable count) to the schema, or drop it from the doc. This is
   TypeScript only.
7. **Placement prompt** (AC4). When the old enrolment had a roster place open on the transfer
   date, offer the classes of the new course at the new branch. Add the student with
   `addStudentsToClass` (`src/features/classes/roster.ts`, #39), which has its own rights and
   audit. Pass the new `to_enrolment_id`, and set the join date on or after `p_start_date`.
8. **"Transferred from / to" lines.**
   - At the old branch: read `transfer` (every staff role there).
   - At the new branch: `transfer` is not readable there. Tuition roles read the `in` row of
     `transfer_amount` (`transfer_id`, `transfer_on`, `amount_vnd`). Other roles see no origin.
   - Do not widen the `transfer` policy.
9. **Errors to map** in `src/lib/errors.ts` / `messages/vi.json`: the 0050 list (§ "refunds,
   transfers, pauses"), plus `transfer_on_check`.

**Not enforced (open, defaults row 134 and the PR notes):**
- a new start date earlier than the transfer date;
- refunds are still checked against what is paid now (a back-dated refund could make a past
  day's paid figure negative);
- a future-dated transfer would need the roster and status changes deferred, so it is refused
  rather than half-supported.

### Migrated: pause effects (issue #123, `drizzle/0054_pause_rosters.sql`)

Journal idx 51, tag `0054_pause_rosters` (`when` 1796747000000, after `0053_transfer_as_of`;
snapshot `0054_snapshot.json` chained after `0053_snapshot.json`). Drizzle-visible: one index,
`pause_tenant_branch_ends_on_idx` (`tenant_id, branch_id, ends_on` where active). Everything else
is hand-written. Rollback: `drizzle/down/0054_pause_rosters.sql` restores the replaced bodies
verbatim and the 0050 `pause_select`; no data involved (checked: `pg_get_functiondef` and ACLs
identical after down, and identical again after up). Defaults rows 136-139.

**The rule (one place, read at query time).** On a local date inside an active pause of an
enrolment, the student is *not expected* at any session of any class place of that enrolment.
`class_enrolment` is never written by a pause: the seat is held, and the student is expected
again from `ends_on + 1` with nothing to undo. Shortening or cancelling a pause changes the
answer at once. There is no job. Every reader that lists "the students of a session" must use
`app_session_roster` or add `NOT app_enrolment_paused_on(ce.enrolment_id, <session local date>)`.

| Reader / writer | Effect of a pause |
|---|---|
| `app_session_roster` (attendance sheet, teacher session view, lesson report and its message) | paused students left out: never marked absent, so no absent notice and no make-up credit |
| `attendance_guard` | a mark on a paused day: 23514 `attendance_enrolment_paused` (service: `roster_changed`) |
| `pause_guard` | a new or longer pause covering a day with attendance of the enrolment: 23514 `pause_attendance_taken` (DETAIL `first_day=`) |
| `app_class_roster` | still listed; new columns `paused_from`, `paused_to` = the current or next active pause as of `p_on` (today when NULL); DROP + CREATE |
| `app_session_absences` | paused students left out (no excused pre-mark, no notice skip needed) |
| `app_absence_sessions` (portal absence form) | paused days have no session |
| `app_portal_student_sessions` (portal timetable) | paused sessions left out |
| `app_message_related_holds` | class-session, lesson-report and exercise messages for a paused day no longer hold: a message queued before the pause is dropped as `related_mismatch` |
| portal past lessons (`0031`) | unchanged: the family still sees what the class learnt (defaults row 136 asks) |

**Concurrency.** `pause_guard` takes the exclusive advisory lock `pause:<tenant>:<enrolment>`
(as in 0050) before its overlap and attendance checks; `attendance_guard` takes the same key in
SHARED mode before its pause check. A pause and a mark saved at the same time cannot both
commit; attendance saves never wait for each other.

**Who reads pauses.** `pause_select` (TO iem_app) is now owner, branch manager, accountant (was
every student-records role, so sales lose it). The reason stays on the row. Other roles learn the
dates only through `app_enrolment_pause_periods(enrolment_ids uuid[]) -> (enrolment_id, starts_on,
ends_on)`: SECURITY DEFINER, any signed-in staff user (actor `user` with a role), bound by the
tenant and branch policies, active pauses only, at most 1000 ids (54000). Portal definers see
pauses through `pause_portal_read` (TO iem_owner, anonymous actor of the tenant), like
`enrolment_portal_read`.

**Returns (AC3).** `app_pause_returns(branch_ids uuid[], from date, to date)`, SECURITY INVOKER:

```
-> (pause_id, enrolment_id, student_id, branch_id, starts_on, ends_on, return_on,
    return_state 'returns' | 'class_ended' | 'no_class', class_id, next_session_at)
```

One row per active pause of an active enrolment ending in `[from, to]` (local dates), by
`ends_on`. `returns`: a place open on or after `return_on` in a planned or open class has a
session not cancelled on or after `return_on` (earliest one given). `class_ended`: a place open
during or after the pause exists but no such session is left. `no_class`: no such place. Errors:
42501 `pause_returns_role` (not a signed-in owner, branch manager or accountant), 22023
`pause_returns_filter` (NULL date, from > to, window > 367 days, NULL branch id, > 1000 branches).

**Month courses (AC2), TypeScript only.** Setting `pauses.extend_month_courses` (boolean, true,
defaults row 137). Planned end of a month course = `start_date + month_count months - 1 day`, plus
the paused days of active pauses when the setting is on. `enrolment.end_date` is not written by a
pause (a stored end date from an import or a staff edit is shifted the same way for display).
The earned-tuition and refund rules (#124, #121) must honour the same setting: when it is off,
pass no pauses for month courses. Payment due dates never move (row 137).

**Contract for the #123 service** (`src/features/pauses/`, `src/modules/records/pauses.ts`).
Permission resource `pauses` (to add to `src/lib/permissions/map.ts` and `roles.md`): read owner
`all`, branch manager and accountant `branch`; write owner `all`, branch manager `branch`.

| Function | Input | Writes | Result errors |
|---|---|---|---|
| `pauseEnrolment` | `enrolmentId, startsOn, endsOn, reason` | `pause` insert (`sessions_frozen` = sessions purchased - used as of `startsOn - 1` for courses sold by sessions, from the refund basis; NULL for months; a snapshot taken when the pause is saved, so for a pause that starts later it still counts sessions to be taught before the start, and it is not recomputed), audit `enrolment.paused` | `pause.not_active`, `pause.outside_enrolment`, `pause.owner_required` (`maxDays`), `pause.overlap`, `pause.attendance_taken` (`firstDay`), `validation.invalid`, 403/404 |
| `changePauseEnd` | `pauseId, endsOn, version` | `ends_on`, audit `enrolment.pause_changed` (`cancelled: false`) | as above, plus `pause.cancelled`, `pause.past_end` (new end before yesterday), `conflict.stale` |
| `cancelPause` | `pauseId, version` | `status = 'cancelled'`, audit `enrolment.pause_changed` (`cancelled: true`) | `pause.cancelled`, `conflict.stale` |
| `listEnrolmentPauses` | `enrolmentId` | none | 403/404 |
| `listPauseReturns` | `branchId?`, window | none | 403 |

"End the pause today" = `changePauseEnd` with `endsOn = today - 1`, or `cancelPause` when that
is before `starts_on`. DB errors: 42501 by row security (role or branch) -> 403;
`pause_owner_required` 42501 -> `pause.owner_required` (not 403); `pause_outside_enrolment`,
`pause_enrolment_not_active`, `pause_attendance_taken`, `pause_immutable`,
`pause_cancelled_final` 23514; `pause_overlap` 23P01.

### Migrated: referrals, vouchers, discount requests, targets and commission (issue #117, `drizzle/0055_commission_referrals.sql`)

Journal idx 52, tag `0055_commission_referrals` (`when` 1796748000000, after `0054_pause_rosters`;
snapshot `0055_snapshot.json` chained after `0054_snapshot.json`). Drizzle-visible: the eight
tables, their checks, foreign keys and indexes, and three new columns on `commission_accrual_job`
(`outcome`, `seq`, `paid_before_vnd` with `commission_accrual_job_paid_before_check`) with the key
`(tenant_id, id, branch_id)`. Everything else is hand-written. Rollback
`drizzle/down/0055_commission_referrals.sql` refuses while any row of the eight tables exists
(tested), restores 0050's `commission_accrual_job_guard` verbatim and drops `outcome`, `seq` and
`paid_before_vnd`. Rolling back an older migration in a test now rolls 0055 back first
(`tests/db/rollback-0055.ts`). No audit action is added: #147-#153 add theirs, and the ones that
carry figures go into the restricted categories of `app_audit_action_category`. Tested as `iem_app`
per role in `tests/db/commission.test.ts`. Defaults rows 9, 10, 36, 120 and 140-142.

| Table | Family | Read | Write | App grants |
|---|---|---|---|---|
| `referral` (one per referred lead; FK to `lead`) | tuition-like | `app_can_read_tuition` or `system` | insert `app_can_write_student_records()`; update the same or `system`; delete owner or branch manager while `recorded` | S I D, U on `referring_guardian_id`, `status`, `reward_*`, `version`, `updated_at` |
| `voucher` (code unique per center, stored in capitals) | tuition-like | `app_can_read_tuition` | insert owner; update `app_can_write_tuition` (a use = `used_count + 1`; everything else owner only, `voucher_guard`); delete owner while unused | S I D, U on `expires_on`, `usage_limit`, `used_count`, `status`, `version`, `updated_at` |
| `enrolment_gift` (cascades with the enrolment) | tuition-like | `app_can_read_tuition` | insert/update `app_can_write_tuition AND app_can_write_student_records()` (owner, branch manager, sales); delete owner or branch manager while not given | S I D, U on `given_at`, `version`, `updated_at` |
| `discount_request` (cascades with the enrolment) | own (row 36) | `app_can_read_discount_request(branch, enrolment)`: owner, branch manager, accountant of the branch; sales only on enrolments credited to them | insert/update a user who is owner or branch manager; deciding is owner only (`discount_request_decide_role`), never above the requested amount (`discount_request_decided_exceeds_requested`); delete false | S I, U on `status`, `decided_amount_vnd`, `decision_note`, `price_revision`, `version`, `updated_at` |
| `sales_target` (branch target when `sales_user_id` is NULL) | commission | `app_can_read_commission(branch, sales_user_id)`: sales read only their own targets, not the branch target (see §5) | `app_can_set_sales_target(branch)`: owner, or branch manager when `sales.targets_branch_manager_edit` is on | S I D, U on `revenue_target_vnd`, `enrolment_target`, `version`, `updated_at` |
| `commission_rule` (a tenant setting as rows) | commission | `app_can_read_commission_rule(branch)`: owner, branch manager, accountant, `system`; sales only when `commission.sales_see_rules` is on | owner only (`app_can_write_commission AND role = owner`); immutable but for `to_month` (`commission_rule_guard`); a used rule cannot be deleted (FKs) | S I D, U on `to_month`, `version`, `updated_at` |
| `commission_statement` (per salesperson, branch and month) | commission | `app_can_read_commission`; sales only once `approved` | `app_can_write_commission` (owner, accountant, `system`); approving is owner only; an approved statement is locked; `tier_rule_id` names a `tier_bonus` rule only (`commission_statement_tier_rule_kind`); delete while `draft` | S I D, U on `status`, `tier_bonus_vnd`, `tier_rule_id`, `version`, `updated_at` |
| `commission_line` (append-only) | commission | `app_can_read_commission` (TO iem_app); owner-role twin adds sales users for the leaderboard definer | insert: `system` only (`commission_line_system_only`, 42501; and no INSERT grant, so only the definer writes); update: only `statement_id`, by `app_can_write_commission`, never out of an approved statement or into a statement of another month; delete false | S, U on `statement_id` |

**Commission helpers** (closes the §5 item): `app_can_read_commission(branch, sales_user_id)` =
branch allowed AND (`system` OR a user who is owner, branch manager or accountant OR sales whose
own row it is). `app_can_write_commission(branch)` = branch allowed AND (`system` OR owner or
accountant). HR, teachers, the portal and anonymous contexts read nothing in the family. Sales
never write their own rows. ADR `0006` §2 stays as written except that `sales_target` writes use
`app_can_set_sales_target`, not the write helper (targets are management's, the accountant does not
set them, and the system has no reason to).

**Settings** (registry, ADR `0013`, read in SQL): `commission.sales_see_rules` (boolean, default
false; row 36), `sales.targets_branch_manager_edit` (boolean, default false; row 141),
`commission.refund_reversal` (`proportional` | `none`, default `proportional`; row 120). Readers
`app_commission_sales_see_rules()`, `app_sales_targets_branch_manager_edit()` (EXECUTE to the app,
used by policies) and `app_commission_refund_reversal()` (definer-internal). A missing or invalid
stored value reads as the registry default instead of raising: a raise inside a policy would refuse
every read of the table, and inside the job would stall the tenant's accrual on every run.

**The accrual job (AC4).** `app_commission_accrue_pending(p_limit integer) → (accrual_job_id,
event, outcome)`: SECURITY DEFINER, pinned `search_path`, `system` actor only
(`commission_accrual_actor`, 42501), `p_limit` 1..10000. Takes the per-tenant advisory lock
`commission_accrual:<tenant>`, handles pending requests in queue order (`seq`, an identity column:
requests of one transaction share `created_at`), each through the internal
`app_commission_accrue_job(job_id)`, and marks each done with its `outcome` (`accrued`,
`no_salesperson`, `nothing_to_reverse`, `reversal_off`). Idempotent twice over: a done request is
never picked again, and the line keys `(tenant_id, payment_id, kind)` and `(tenant_id, refund_id,
sales_user_id)` turn a second write into a no-op. The worker's `commission.accrue` queue
(`src/jobs/commission-accrual.ts`, cron every 5 minutes, batch 500 per tenant, singleton) calls it
per active tenant under `withSystemActor`; the seed calls it once. The rules it applies are
defaults row 140: credited salesperson when the job runs, most specific rule of the payment's
branch for the payment's month (tenant time zone), percent rounded half up to the đồng, fixed
amount once per enrolment, voids reversed on the void date (capped at what the salesperson still
holds on the enrolment, so a void after a refund never leaves a negative net), refunds reversed in
proportion (setting): held base and amount × refund / `paid_before_vnd`, the money paid just before
the refund, stamped on the request by `commission_accrual_job_guard` when the refund is approved;
"held" counts the lines of earlier requests (lower `seq`) only, so the result does not depend on
when the job runs or on payments, voids and transfers after the refund. A failing request rolls
the tenant's batch back and is re-raised with its SQLSTATE and constraint and a message naming only
the request id and `seq`; the worker logs tenant id, error class, SQLSTATE, constraint and request
(no message text, no figures). The unassigned list (#152 AC4) is `commission_accrual_job` with `outcome =
'no_salesperson'`.

**The leaderboard (AC5).** `app_sales_leaderboard(p_month date, p_branch_ids uuid[]) →
(branch_id, sales_user_id, rank, revenue_vnd, is_me)`: SECURITY DEFINER, STABLE, users with role
owner, branch manager, accountant or sales only (`sales_leaderboard_role`, 42501). Ranks per
branch by the month's credited revenue (sum of `base_vnd`); `revenue_vnd` is NULL for sales. The
branch policy still applies inside, so nobody ranks a branch they do not hold.

**Contracts for #147-#153, #164.**
- Discount request (#147): insert `(tenant_id, branch_id, enrolment_id, requested_amount_vnd,
  reason)`; the database sets `status = 'pending'`, `proposed_by`, times. One pending per enrolment
  (`discount_request_tenant_enrolment_pending_key`). Decide: owner updates `status` to `approved`
  (optional `decided_amount_vnd`, default the requested amount) or `declined` (note required);
  then the price service writes the next `enrolment_price` revision and sets `price_revision`
  once. The proposer or the owner may set `withdrawn` while pending. Decisions are final.
- Vouchers (#148): a use is `UPDATE voucher SET used_count = used_count + 1` in the enrolment's
  transaction (refused when expired in the tenant's time zone, used up or not active:
  `voucher_unavailable`); the redemption link to the enrolment is the gift or discount line of
  that enrolment (`enrolment_gift.voucher_id`; a voucher discount line is #148's).
- Referrals (#149): recorded with the lead; reward marked by staff or by a later system job
  (`status = 'rewarded'`, `reward_kind`, `reward_value_vnd`, `reward_note`); final once rewarded.
- Targets (#150), rules (#151), lines (#152), statements and tier bonus (#153): as in the table;
  the statement build (assigning lines, computing `tier_bonus_vnd` from a `tier_bonus` rule) is
  #153's service, run by the owner or accountant (or `system`).

**Known limits.** Voucher codes are unique per center, so a branch user learns that a code exists at
another branch when theirs is refused. A referral stays at the branch where it was recorded. A
guardian who referred someone cannot be removed by an import undo (raw foreign key error until the
undo lists it as a reason). A refund request queued before 0055 has no `paid_before_vnd`; the job
falls back to the money paid when it runs plus the refund (the pre-0055 rule). Requests
are ordered by `seq`, drawn at insert: two concurrent transactions can commit out of `seq` order,
so a request with a lower `seq` can become visible after a later one was handled; the fixed
amount may then go to the other payment of the enrolment, and a refund handled first does not
count that payment's line. Accepted (payments of one enrolment are recorded one at a time by
people) rather than serialising every payment on a lock.

### Migrated: overdue tuition blocks new enrolments (issue #120, `drizzle/0056_overdue_enrolment_block.sql`)

Journal idx 53, tag `0056_overdue_enrolment_block` (`when` 1796749000000, after
`0055_commission_referrals`; snapshot `0056_snapshot.json` chained after `0055_snapshot.json`).
Independent of 0055 (no shared function or constraint): 0055 adds no audit action and does not
replace `app_audit_action_category`. Tests that roll back 0055 or older roll 0057 and 0056 back
first (`ROLLBACK_0055` in `tests/db/rollback-0055.ts`, after `dropAuditRowsOutside`).
Drizzle-visible: the audit action `enrolment.overdue_override` only. No table or column. Rollback:
`drizzle/down/0056_overdue_enrolment_block.sql` (refuses while override entries exist; restores
the 0050 `app_audit_action_category` verbatim and the 0050 action list). Defaults rows 4 and 143.

**One overdue rule.** "Overdue" is `app_tuition_overdue_rows` (0050; defaults row 4, setting
`payments.overdue_grace_days`). Nothing in 0056 restates it.

| Object | Kind | What it does |
|---|---|---|
| `app_overdue_blocks_enrolment()` | SQL reader, EXECUTE for iem_app | setting `payments.overdue_blocks_enrolment`, JSON boolean, default true (row 143); 22023 on a malformed value |
| `app_student_overdue(student_id uuid) -> (overdue_vnd bigint, overdue_since date, overdue_count int)` | SECURITY INVOKER, EXECUTE for iem_app | the rule summed over the student's active enrolments; one row when something is overdue, none otherwise. Tuition roles of the branch only (owner, branch manager, accountant, sales); HR, teachers, other branches and centers get no row |
| `enrolment_overdue_guard` | BEFORE INSERT trigger on `enrolment`, SECURITY INVOKER | see below |
| `app_audit_action_category` | replaced | `enrolment.overdue_override` is a tuition entry (0034 restricted read) |

**The guard.** Skipped at once when `current_user` is `iem_owner` (the migration role, owner of
every SECURITY DEFINER function: the only definer that inserts enrolments is
`app_transfer_enrolment`, owner or branch manager only; plus seed and maintenance), or when the
statement runs as `iem_app` and the caller may not create enrolments
(`app_can_write_student_records()` false; they keep the 0021 row-security error). Any other
database role is checked in full, so the bypass fails closed (PR 265 review; until then it tested
`current_user <> 'iem_app'`). Otherwise it applies when the setting is on and
`app_student_overdue(NEW.student_id)` returns a row, and refuses with **23514
`enrolment_overdue_block`** unless the caller is the owner or a branch manager holding
`NEW.branch_id` and:

- `source = 'manual'` (enrol service, renewals included): `audit_log` has an
  `enrolment.overdue_override` entry with: actor = this user, `entity_type = 'student'`,
  `entity_id = NEW.student_id`, `branch_id = NEW.branch_id`, `data.courseId = NEW.course_id`, a
  `data.reasonCode`, and `occurred_at = transaction_timestamp()` (written in this transaction;
  holds inside savepoints too). A salesperson who writes such an entry is still refused. **One
  entry admits every matching insert of the same transaction** (same user, student, course and
  branch): the guard checks for an entry, it does not consume it. The enrol service inserts one
  enrolment per transaction, so one override = one enrolment in practice; a future caller that
  inserts several enrolments for one student and course in one transaction must write one entry
  per decision itself.
- `source = 'import'` (#30 enrolment import): no override entry. The owner's or branch manager's
  import of historical records is traced by `import.committed` (actor, job, counts) and by each
  enrolment's `import_job_id`, which already says who brought the row in and when; a per-row
  override entry would add nothing an auditor cannot get from the job. A salesperson's import of a
  student who is overdue is refused like a hand-made enrolment (PR 265 review, blocker B1: sales
  may run imports, and the import must not bypass the block). "Overdue" is read from the
  enrolments already in the database, including those written earlier in the same import
  (instalments come after their enrolment, so a file's own rows rarely matter). The import
  service is to report the 23514 as a row error (slice A).

Exempt by design (row 143): transfers (`app_transfer_enrolment`, a definer, owner or branch
manager only, via the `iem_owner` bypass). Payment import (#87) creates no enrolment. AC3:
nothing but `enrolment` INSERT reads the guard; `class_enrolment`, attendance, pauses, rosters
and the portal are untouched (tested).

**`overdue_count` counts enrolments**, not instalments: it is the number of the student's active
enrolments with something overdue (`app_tuition_overdue_rows` returns one row per overdue
enrolment). UI copy must say "enrolments" (`overdueCount` in the service and the audit entry
has the same meaning).

Known limit: overdue figures are read with the caller's rights. A student's active enrolments
are always at the student's branch (`enrolment_student_branch_guard`, 0004; a branch transfer
first ends the others, 0050), which every caller allowed to enrol there can read, so nothing is
missed today. If students ever keep active enrolments at two branches, revisit.

**Contract for the #120 service** (`src/features/enrolments/service.ts`, slice A).

Permission resource to add (`src/lib/permissions/map.ts` and `roles.md`):
`overdue_override`, read and write `{ owner: "all", branch_manager: "branch" }`. Sales, the
accountant, HR and teachers: none. Same roles as the guard.

Reader (`src/modules/records/overdue.ts`):

```ts
export type StudentOverdue = { overdueVnd: number; overdueSince: string /* YYYY-MM-DD */; overdueCount: number };
/** app_student_overdue; null when nothing is overdue or the caller reads no tuition there. */
export async function getStudentOverdue(tx: Tx, studentId: string): Promise<StudentOverdue | null>;
```

`enrolOptions` adds `overdue: StudentOverdue | null` (null when the setting is off, read with
`getTenantSettings()`) and `canOverrideOverdue: boolean` (`can(ctx, "write", "overdue_override",
student.branchId)`). Sales read the amount legitimately: they read tuition at their branch
(roles.md), and `app_student_overdue` gives them nothing they could not already see.

`createEnrolmentSchema` adds `overdueOverride: z.strictObject({ reasonCode:
z.enum(OVERDUE_OVERRIDE_REASON_CODES) }).optional()`. In `createEnrolment`, after the student
lock, the course and price checks and the duplicate warning, before the insert:

1. If the setting is on and `getStudentOverdue()` returns a row:
   - no `overdueOverride`: return `fail("enrolments.overdue_blocked", { meta: { overdueVnd,
     overdueSince, overdueCount, canOverride } })` (409; the form shows the Vietnamese block
     message with the amount, and the override dialog when `canOverride`);
   - `overdueOverride` given but the caller lacks `overdue_override` write at the branch:
     `fail("auth.forbidden")` (403, audited as `permission.denied` by the entry point);
   - otherwise `writeAudit(tx, { action: "enrolment.overdue_override", entityType: "student",
     entityId: student.id, branchId: student.branchId, metadata: { courseId, overdueVnd,
     overdueSince, overdueCount, reasonCode } })` **before** the enrolment insert.
2. Insert as today; `enrolment.created` metadata gains `overdueOverridden: boolean`.
3. If the insert still fails with constraint `enrolment_overdue_block` (something fell overdue
   between the read and the insert, or the setting was turned on): return
   `fail("enrolments.overdue_blocked")` without amounts (the transaction is aborted; the user
   reloads and sees the figure).
4. An `overdueOverride` sent when nothing is overdue is ignored (no audit entry).

New error code: `enrolments.overdue_blocked` (409) in `src/lib/errors.ts` and `messages/vi.json`.
Reason labels (glossary, ux-content): `payment_promised`, `paid_not_recorded`,
`manager_decision`, `other`. The setting's label and help are in `messages/vi.json`
(`centerRules.payments.overdue_blocks_enrolment`; ux-content to review).

Tests: `tests/db/overdue-enrolment-block.test.ts` (reader per role, sales blocked even with a
self-written entry, branch manager needs the exact entry, owner too, other roles and branches
keep row security, setting off and malformed, sales import of an overdue student refused while
the owner's and a branch manager's go through without an entry, transfers exempt, the bypass is
`iem_owner` only, AC3, rollback);
`tests/db/tenant-settings.test.ts` probes the reader. Tests that enrol seeded students (the seed
has overdue instalments) and are not about the block turn the setting off in their transaction,
or import as the owner (`tests/db/enrolment-import.test.ts`, `tests/db/import-undo.test.ts`: the
seed's left branch-2 student is overdue).

### Migrated: commission rule preview (issue #151, `drizzle/0057_commission_rule_preview.sql`)

Journal idx 54, tag `0057_commission_rule_preview` (`when` 1796750000000, after
`0056_overdue_enrolment_block`; snapshot `0057_snapshot.json` chained after `0056_snapshot.json`). Drizzle-visible: the audit action list (three new actions) and two
unique indexes on `commission_rule`. Everything else is hand-written. Rollback
`drizzle/down/0057_commission_rule_preview.sql` refuses while `audit_log` holds a
`commission_rule.*` entry, restores 0055's `app_commission_accrue_job` and 0056's audit list and
`app_audit_action_category` verbatim (0057's are 0056's plus the `commission_rule` family), and drops
the functions and indexes below. Rolling back 0056 or older in a test rolls 0057 back first
(`ROLLBACK_0057` in `tests/db/rollback-0057.ts`; `ROLLBACK_0055` runs 0057, 0056, then 0055). Tested in `tests/db/commission-rules.test.ts`; `tests/db/commission.test.ts`
(accrual) runs unchanged against the new job body.

**Decision: branch managers read the commission rules of their branches, read-only** (defaults row
36; #151 lists the branch manager among the denied roles for editing). This is what
`app_can_read_commission_rule` (0055) already does: owner, branch managers and accountants of the
branch and the `system` actor read; sales only when `commission.sales_see_rules` is on; HR,
teachers, the portal and anonymous contexts never. Only the owner writes rules.

**One definition of "which rule" and "how much"** (defaults row 140), used by the accrual job, the
preview and the statement build (#153); a rule change is made in these functions only.

| Function | Returns | Notes |
|---|---|---|
| `app_commission_rule_pick(p_branch_id uuid, p_kind text, p_course_id uuid, p_enrolment_kind text, p_month date)` | `commission_rule` (all NULL when nothing matches) | `p_kind` `percent` or `fixed_per_enrolment`, else 22023 `commission_rule_pick_kind`. Valid in the month, course rule over all-course rule, new/renewal over `any`, latest `from_month`, then `created_at` desc, id. INVOKER (the caller's policies decide which rules exist), STABLE, pinned `search_path`, EXECUTE to the app. plpgsql because an SQL function cannot raise. |
| `app_commission_percent_vnd(p_amount_vnd bigint, p_percent_bp integer)` | `bigint` | Half up to the đồng (`numeric(20, 0)`), the 0055 job's expression. IMMUTABLE. |
| `app_commission_tier_bonus(p_branch_id uuid, p_month date, p_revenue_vnd bigint)` | `TABLE(rule_id uuid, threshold_vnd bigint, bonus_vnd bigint)`, 0 or 1 row | Active tier set = the branch's `tier_bonus` rules valid in the month with the latest `from_month` among them (a newer set replaces the whole older one). The tier with the highest `threshold_vnd` at or below the revenue; bonus = `amount_vnd`, or `percent_bp` of the **whole** month revenue. One tier only. No row when revenue <= 0 or below every threshold (defaults row 145). INVOKER, STABLE. |
| `app_commission_preview(p_branch_id uuid, p_month date, p_course_id uuid, p_enrolment_kind text, p_amount_vnd bigint, p_first_payment boolean, p_month_revenue_vnd bigint)` | `TABLE(rule_id uuid, kind text, course_id uuid, enrolment_kind text, from_month date, to_month date, outcome text, commission_vnd bigint)` | #151 AC2. One row per rule of the branch valid in `p_month`. See below. INVOKER, STABLE, EXECUTE to the app. |

`app_commission_accrue_job` keeps 0055's body except the marked lines: its two rule queries call
`app_commission_rule_pick` and its rounding `app_commission_percent_vnd`.

**Preview.** Readers: `app_can_read_commission_rule(p_branch_id)`, else 42501
`commission_rule_read_role`. Validation, 22023 with constraint names `commission_preview_month`
(NULL or not a first day), `commission_preview_enrolment_kind` (not `new` / `renewal`),
`commission_preview_amount` (not 1..999 999 999 999), `commission_preview_first_payment` (NULL),
`commission_preview_revenue` (not NULL and not 0..999 999 999 999). `p_course_id` NULL = a course
no course rule names. `p_first_payment` = the enrolment has earned no fixed amount yet (the job's
test). `outcome`:

- `percent` / `fixed_per_enrolment`: `other_course`, `other_enrolment_kind` (the filters), else
  `applies` (the rule `app_commission_rule_pick` returns; a fixed winner on a later payment is
  `not_first_payment`) or `overridden`;
- `tier_bonus`: `older_tier_set`, `no_revenue` (NULL or 0), `below_threshold`, `applies` (the
  tier of `app_commission_tier_bonus`), `lower_tier`.

`commission_vnd` is set for `applies` and `overridden` (what that rule would pay on the sample) and
NULL otherwise; the `applies` rows are exactly the line the job would write for such a payment
(tested). Rows are ordered by kind (percent, fixed, tier), specificity, `from_month` newest first,
threshold highest first.

**Uniqueness.** `commission_rule_scope_month_key` UNIQUE `(tenant_id, branch_id, kind,
coalesce(course_id, '00000000-0000-0000-0000-000000000000'), enrolment_kind, from_month)` where
kind is `percent` or `fixed_per_enrolment`; `commission_rule_tier_month_key` UNIQUE `(tenant_id,
branch_id, from_month, threshold_vnd)` where kind is `tier_bonus`. 23505 with those names: the
service maps them to "a rule for this scope already starts that month". Two rules that tie on every
ordering key can no longer exist, so the pick never falls back to `created_at` between them.

**Audit.** `commission_rule.created`, `commission_rule.ended` (end month set or changed),
`commission_rule.deleted`; entity `commission_rule`, `branch_id` = the rule's branch; category
`commission` (owner, branch managers and accountants of the branch read them; sales, HR, teachers,
the portal and jobs never). Metadata allowlists in `src/lib/audit/metadata.ts`.

**Contract for the #151 service** (slice D module, built next). Permission resource to add to
`src/lib/permissions/map.ts` and `roles.md`: `commission_rules`, read owner `all`, accountant and
branch manager `branch`, sales `branch` only when `commission.sales_see_rules` is on (the database
checks the setting again); write owner only.
Center-wide rules are stored once per branch (ADR 0006 §2): "all branches" writes one row per
branch in one transaction with one audit entry per row. A change is a new rule from a chosen month
plus `to_month` on the old one (#151 AC3; `commission_rule_guard` refuses any other update). The
month a rule may start: defaults row 144 (checked in the service, not the database). Deleting is
for unused rules only (foreign keys from lines and statements answer 23503: "in use, end it
instead"). Approved statements never change: lines keep their rule ids and rates.

### Migrated: lead pipeline (issue #108, `drizzle/0059_lead_pipeline.sql`)

Journal idx 55, tag `0059_lead_pipeline` (`when` 1796752000000, after
`0057_commission_rule_preview`; snapshot `0059_snapshot.json` chained after `0057_snapshot.json`;
0058 is unused).
Drizzle-visible: the audit action list (0057's plus `lead.created`, `lead.moved`,
`lead.list_viewed`), `lead.note` (text, NULL) and `lead_note_check` (NULL, or 1..1000 characters
after `btrim`; 23514). Hand-written: `GRANT UPDATE (note) ON lead TO iem_app` (the 0051
`lead_update` policy covers it: owner, branch manager, sales of the lead's branch).
`app_audit_action_category` is unchanged (lead entries are not restricted). No policy, function,
trigger or index change: the 0051 indexes cover the board's filters. Rollback
`drizzle/down/0059_lead_pipeline.sql` refuses while `audit_log` holds a `lead.*` entry or any lead
has a note, then revokes the grant, drops the check and the column and restores 0057's action list
verbatim. Rolling back 0057 or older in a test rolls 0059 back first (`ROLLBACK_0059` in
`tests/db/rollback-0059.ts`; `ROLLBACK_0057` runs it first, so `ROLLBACK_0055` does too). Tested
in `tests/db/lead-pipeline.test.ts` (note check, grant, audit actions, can() against the lead
policies for all six roles, rollback).

**Permission resource `leads`** (`src/lib/permissions/map.ts`, roles.md): read owner `all`,
branch manager, accountant and sales `branch`; write owner `all`, branch manager and sales
`branch`; HR and teachers none. Same as `lead_read` (`app_can_see_student_records`) and
`lead_insert` / `lead_update` / `app_lead_*` (`app_can_write_student_records`).
`STAFF_SECTION_PERMISSIONS.leads = { action: "read", resource: "leads" }`, so `/staff/leads` (the
placeholder until the page ships) refuses HR and teachers with an audited 403.

**Audit** (entity type `student`, entity id = the lead's student id, `branchId` = the lead's
branch; never names, phones or note text; keys avoid "lead" and "note", which the sanitiser drops):

| Action | Metadata |
|---|---|
| `lead.created` | `stage` (`enquiry`), `sourceId` \| null, `assignedUserId` \| null (the final value), `followUpSet`, `memoSet` (a note was given), `assignment` (`self` \| `chosen` \| `round_robin` \| `none`, #109) |
| `lead.moved` | `eventId` (the `lead_stage_event` row), `fromStage`, `toStage`, `lostReason` \| null, `automatic` (markLeadEnrolled), `memoSet`, `followUpChanged` |
| `lead.list_viewed` | `rows` (count shown), `view` `board` \| `list`, `filtered`; entity and branch as `student.list_viewed` (the branch listed, or the tenant for several) |

**Contract for the #108 service** (`src/features/leads/service.ts`, slice D, built next; same
shape as `src/features/students/service.ts`). Deps `{ tx, request?, now? }` like `StudentDeps`;
results are `Result<T>`; `authorize()` before parsing and again on the re-read row. A database
error aborts the transaction: catch it, map it, return the failure.

`createLead(deps, ctx, raw): Result<{ studentId }>` (AC1)
- Input (zod, strict): `studentFullName` (person name); `guardian { fullName (person name), phone
  (required phone), relationship (GUARDIAN_RELATIONSHIPS, optional: blank saved as "other",
  defaults row 149) }`; `branchId` uuid; `leadSourceId` uuid, **required** (defaults row 150);
  `learningGoal` optional text <= 500 → `student.learning_goal`; `note` optional, trimmed, empty →
  NULL, <= 1000 → `lead.note`; `nextFollowUpDate` optional ISO date from today to today + 365 in the
  tenant zone (`tenantToday`); `overrideDuplicate` boolean, default false. No date of birth or
  school (minors' data kept minimal).
- Steps: `authorize(write, leads, null)`, then `authorize(write, leads, branchId)`. Duplicate check
  via `app_import_match_students(phone)` + `compareNames` (same name → likely, similar → possible);
  without the override → `leads.possible_duplicate` with `meta { match, studentCode, branchId,
  studentId (only when the matched student is at one of the user's branches) }`. Insert the student
  and parent through a helper refactored out of `createStudent` in
  `src/features/students/service.ts`, `insertStudentWithParent(deps, ctx, input, { duplicateLevel })`,
  with no behaviour change for #33: an existing parent phone is reused and linked (row 38),
  `student.created` and `student.guardian_linked` are still written, `student.status` stays the
  default `lead`, `student.lead_source` stays NULL, no consent is recorded. Then `INSERT INTO lead
  (tenant_id, student_id, branch_id, assigned_user_id, lead_source_id, next_follow_up_date, note)`
  with the salesperson chosen as in "Migrated: lead assignment (#109)" below (before #109: the
  caller for sales and NULL otherwise, defaults row 151), stage left to the default `enquiry`.
  Audit `lead.created`.
- Errors: `validation.invalid`, `auth.forbidden`, `leads.possible_duplicate` (status per ADR 0007),
  `leads.source_retired` (23514 `lead_source_retired`), `leads.follow_up_in_past`,
  `leads.follow_up_too_far`, `conflict.stale` (23505 `guardian_tenant_phone_key` /
  `student_tenant_code_key`, as `createStudent`). One `withTenant` transaction as `iem_app`: the
  student, guardian and link inserts pass the 0018 policies (owner, branch manager, sales of the
  branch), the lead insert passes `lead_insert`, and `lead_created_event` writes the `created`
  history row. The accountant is refused by the database as well; HR and teachers see nothing.

`moveLead(deps, ctx, raw): Result<{ eventId, version }>` (AC2, AC3)
- Input: `studentId` uuid; `version` int >= 1; `toStage` (LEAD_STAGES); `lostReason`
  (LEAD_LOST_REASONS) nullable; `note` optional <= 1000 (goes on the history row);
  `nextFollowUpDate` undefined = unchanged, null = clear, a date = same range as above.
- Steps, in this order: re-read the lead under row security (missing → `not_found`);
  `authorize(write, leads, lead.branchId)` (accountant 403); version mismatch → `conflict.stale`;
  `toStage = enrolled` → `leads.enrolled_automatic` (only an enrolment moves a lead there); the
  target stage must be enabled by `leads.placement_test_stage` / `leads.trial_stages`, else
  `leads.stage_not_used` (moving **out of** a disabled stage is allowed); same stage →
  `leads.stage_unchanged`; `lost` needs a reason (field error on `lostReason`:
  `leads.lost_reason_required`) and a reason on another stage is `validation.invalid`; moving out
  of `enrolled` while the student has an active enrolment → `leads.has_active_enrolment`. Then
  `select app_lead_move(studentId, toStage, lostReason, note)`; if `nextFollowUpDate` was given,
  `UPDATE lead SET next_follow_up_date`. Audit `lead.moved`.
- Database errors: P0002 → `not_found`; 42501 → `auth.forbidden`; 23514 `lead_lost_reason_check`
  → `leads.lost_reason_required`; 23514 `lead_stage_unchanged` → `leads.stage_unchanged`; 23514
  `lead_enrolled_needs_enrolment` → `internal`.

`markLeadEnrolled(deps, ctx, studentId): Promise<{ moved }>` (AC4, called by slice A)
- Called by `createEnrolment` (`src/features/enrolments/service.ts`) right after the student's
  status update and before the `enrolment.created` audit, in the same transaction. Not a trigger.
  No `authorize()` (the caller passed `enrolments.write`; the database checks again). No lead row,
  or already `enrolled` → `{ moved: false }`. Otherwise `app_lead_move(studentId, 'enrolled', null,
  null)` (clears a lost reason) and audit `lead.moved` with `automatic: true`. Lock order: student,
  then lead (`moveLead` never locks the student). Errors are not caught: the enrolment rolls back.
- Also called by the Excel enrolment import since #271 (below). Transfers need nothing (a branch
  transfer already moves the lead with the student, #122).

**Enrolment import and leads (issue #271, no migration; defaults row 147).** Contract:
- `markLeadEnrolled(deps, studentId, opts?: { importJobId?: string })` now returns
  `{ moved: false } | { moved: true; eventId; fromStage; lostReason }` (the stage and lost reason
  read under its `FOR UPDATE`). `importJobId` goes into the `lead.moved` audit (new optional key
  `importJobId: z.uuid()` in `src/lib/audit/metadata.ts`; `automatic: true` as today).
  `createEnrolment` is unchanged apart from the wider return type.
- **Commit** (`commitEnrolmentImport`): in the existing "AC5" loop, for each student with an
  **active** plan (the set `enrolStudent` handles; `app_lead_move` refuses `enrolled` without an
  active enrolment), right after `enrolStudent` locks the student, call it through a new repository
  method `markLeadEnrolled(studentId, importJobId)` (real repo delegates to the leads service with
  the job's tx/request; the fake keeps leads in memory). Iterate the distinct students in
  **student id order** (lock order: students in id order, each student before its lead; the same
  order `app_import_used_records` locks students). Any stage other than `enrolled` moves, `lost`
  included, exactly as by hand. The first imported row of that student stores
  `undoData.lead = { eventId, fromStage, lostReason }` (alongside `createdEnrolment` and
  `previousStudentStatus`). Counts: `CommitCounts.leadsEnrolled` (+ optional `COUNT` key on
  `import.committed`). Errors are not caught: the commit rolls back.
- **Permissions.** No definer and no skip path: the import roles (`import` resource: owner, branch
  manager, sales) are exactly `app_can_write_student_records()`, which `app_lead_move` and the lead
  policies require; the students are matched in the job's branch and a lead is always at its
  student's branch (`lead_student_branch`), so the importer can always move them. Moving has no
  "own lead" rule for sales (only assignment has). Overdue block (#120): checked before the
  enrolment insert; if it refuses, nothing (lead included) is written.
- **Undo** (`undoImport`, kind `enrolments`): after `deleteJobEnrolments` and the student status
  restores, for each row with `undoData.lead`, in student id order, call a new leads-service
  function `undoLeadEnrolled(deps, studentId, undo: { eventId, fromStage, lostReason },
  importJobId): Promise<{ restored: true; eventId } | { restored: false; reason: "not_found" |
  "moved" | "still_enrolled" }>` (via a repository method). It locks the lead `FOR UPDATE`
  (students are already locked by `app_import_used_records` where restored; the lead is never
  locked before a student), then **leaves the lead as it is** when: no lead visible
  (`not_found`); `stage <> 'enrolled'`, or the latest `lead_stage_event` of kind `stage` for the
  student (order `occurred_at desc, id desc`) is not `undo.eventId` (`moved`: a person, or a later
  automatic move, changed the stage after the import; assignments, follow-up dates and notes do
  not count); the student still has an active enrolment after the job's were deleted
  (`still_enrolled`, the rule `moveLead` applies: `leads.has_active_enrolment`). Otherwise
  `app_lead_move(studentId, fromStage, lostReason, null)` (history row by the undoing user) and
  audit `lead.moved` with `fromStage: 'enrolled'`, `toStage: fromStage`, `lostReason`,
  `automatic: true`, `importJobId`. A lead left alone never blocks or fails the undo (AC3), and is
  not a `UsedRecord` (`app_import_used_records` is unchanged). Counts: `UndoCounts.leadsRestored`,
  `leadsKept` (+ optional `COUNT` keys on `import.undone`). Moving back into a stage the center
  has since disabled is allowed (it restores history; `moveLead`'s enabled-stage check is for
  moves into a stage by hand).
- Why no stamp: `lead` has no `last_write_xact`, and `version` also moves on assignment and
  follow-up edits, which must not stop the undo; the history row id is exact and already exists.

Reads (one statement each, under row security; the accountant included):
- `listLeads(tx, ctx, params): { items, total, page }`, 50 per page, `stage_changed_at` desc.
- `getLeadBoard(tx, ctx, params): { columns: [{ stage, enabled, count, items }] }`: columns follow
  `LEAD_STAGES` filtered by the settings; a disabled stage's column shows only while it holds leads
  (no moves into it); open columns show at most 200 cards with a "see list" link; `enrolled` and
  `lost` show the last 30 days by `stage_changed_at`.
- params: `branchId?` (must be in `ctx.branchIds`, else 403; otherwise the branch switcher's scope
  as on the students page); `assigned?` uuid \| `"unassigned"` \| `"me"`; `sourceId?`;
  `followUp?` `"overdue"` \| `"today"` \| `"next_7_days"` \| `"not_set"` (tenant zone); list only:
  `stage?`, `page`.
- `LeadRow`: `studentId`, `studentCode`, `studentFullName`, `guardianFullName` \| null,
  `guardianPhone` \| null (primary parent), `branchId`, `stage`, `lostReason` \| null, `source {
  id, systemKey | null, name | null } | null` (label = `name ?? t("leads.sources." + systemKey)`),
  `assignedUser { id, fullName } | null`, `nextFollowUpDate` \| null, `stageChangedAt` (UTC ISO),
  `createdAt`, `version`, `isOwn` (`assigned_user_id = ctx.userId`, AC5).
- `getLeadFormOptions(tx, ctx)`: the allowed branches, active sources by `sort_order`, enabled
  stages, salespeople for the filter (users `app_lead_assignee_ok` accepts at the visible branches,
  plus "unassigned").
- `getLeadHistory(tx, studentId)` for the lead history section of the student profile (slice A
  page, AC4): events `{ id, kind, fromStage, toStage, lostReason, fromUser, toUser, byUser { id,
  fullName } | null, note, occurredAt }`; row security returns `[]` to roles that do not see leads.

Pages and actions:
- `src/app/staff/leads/page.tsx`: board by default, `?view=list`. `const session = await
  requireStaff()` first, then `checkPageAccess(session, "read", "leads", params.branchId)`. One
  `lead.list_viewed` per load. The page replaces the `/staff/[section]` placeholder for `leads`.
- Lead form at `/staff/leads/new` (or a dialog) with a write check; the Add button only when
  `can(session, "write", "leads")`. Reuse `lookupParentPhoneAction` for the sibling hint.
- `src/app/staff/leads/actions.ts` (`"use server"`): `createLeadAction`, `moveLeadAction` through
  the `run()` pattern: `handleStaffAction` → `await requireStaff()` → `withTenant` → service.
- Move dialog on a card: stage select, reason when lost, note, follow-up date; drag and drop is
  optional on desktop. At 375 px the board is a stage tab strip showing one column at a time. The
  accountant gets no add or move controls. A card opens `/staff/students/[id]`, which gets the lead
  history section.
- Error codes (`src/lib/errors.ts` + `messages/vi.json`): `leads.possible_duplicate`,
  `leads.source_retired`, `leads.follow_up_in_past`, `leads.follow_up_too_far`,
  `leads.enrolled_automatic`, `leads.stage_not_used`, `leads.stage_unchanged`,
  `leads.lost_reason_required`, `leads.has_active_enrolment`.

Isolation (AC6, AC7): another tenant's or an unheld branch's lead id is hidden by row security →
`not_found` (P0002 from the functions → `not_found`). A request naming an unheld branch → 403
`auth.forbidden` with one `permission.denied` entry. `/staff/leads` is walked by
`tests/e2e/isolation-pages.spec.ts` through the section permission. Server actions are not walked
by the route isolation suite, so the service gets isolation tests in `tests/db/lead-service.test.ts`
(other tenant's ids → `not_found`; unheld branch → `auth.forbidden` and one `permission.denied`;
each with an own-branch control).

### Migrated: students who left a branch (issue #167 QA, `drizzle/0060_student_former_branch.sql`)

Journal idx 56, tag `0060_student_former_branch` (`when` 1796753000000, after `0059_lead_pipeline`;
snapshot `0060_snapshot.json` chained after `0059_snapshot.json`). Rolled back before 0059 and
after 0061: `ROLLBACK_0059` (`tests/db/rollback-0059.ts`) runs `ROLLBACK_0061`, then `DOWN_0060`.

**Problem.** A branch transfer moves `student.branch_id` to the new branch; the old enrolment, its
refunds, pauses and its `out` `transfer_amount` row stay at the old branch. `student` is visible
at its current branch only, so a finance user holding only the old branch counted that money but
the cash report drill-downs (#167), which joined `student`, dropped the rows. The `in` side was
never affected (the new enrolment and the student are both at the new branch).

**Decision.** Per the rule above (a fact needed at a second branch is stored on a row of that
branch): `student_former_branch` keeps, at the branch left, the student's **code and full name as
on leaving** and nothing else (defaults row 152, an owner question: name or code only).

- Written only by `app_student_former_branch_track()` (SECURITY DEFINER, pinned `search_path`, no
  EXECUTE for anyone), fired `AFTER UPDATE OF branch_id ON student` when the branch changes, in the
  mover's context: upserts the row at the old branch, deletes the row at the new branch (back at a
  branch they left, the live row is visible again). Since `0067` the only way `branch_id` changes
  is `app_transfer_enrolment` (see "Migrated: a student changes branch only by a transfer"), and
  the copy holds the OLD code and name.
- Read: restrictive `SELECT TO iem_app` on `app_can_read_finance(branch_id)` (owner, branch
  manager, accountant of that branch). The app has SELECT only. Sales, HR, teachers, the portal
  and jobs read nothing (`tests/db/student-former-branch.test.ts`).
- A deleted student takes their rows (FK `ON DELETE CASCADE`; since `0067` a student with a copy
  always keeps the transfer's enrolments, so the app cannot delete them). A later change of name or code at the
  new branch does **not** reach the copy (the old branch's view is as on leaving). A future erasure
  or anonymisation feature must clear this table too.
- Backfill: every (student, branch) where the student has an enrolment at a branch other than their
  current one.

**Not chosen.** Widening the `student` policy (the whole profile would become visible at the old
branch). A SECURITY DEFINER reader of `student`: definers run as `iem_owner`, which is bound by
`tenant_branch_isolation` too, so it would need a new owner-role policy on `student` that every
definer would inherit. A snapshot on `transfer_amount` only: refunds and pauses of the old
enrolment would still lose the name.

**Readers.** `getCashReport` (`src/features/finance-reports/cash-service.ts`): drill-downs
`left join student` and `left join student_former_branch` on the money row's own branch,
`coalesce` live first; `movedAway` tells the screen not to link to a profile the user cannot open.
The tuition ledger reads the copy the same way since `0067` (`app_tuition_ledger_rows`).

### Migrated: a student changes branch only by a transfer (issue #273, `drizzle/0067_student_branch_move.sql`)

Journal idx 60, tag `0067_student_branch_move` (`when` 1796763000000, after
`0064_commission_reversal_fix`; snapshot `0067_snapshot.json` chained after `0064_snapshot.json`;
number 0062 is retired: this migration first carried it and was renumbered to 0067 so its tag sorts
above every snapshot on main, with 0065 and 0066 claimed by other work (0065 became 0068, #127); 0061, 0063 and 0064 replace none of the functions, triggers or policies 0067 replaces, so its
down script restores the 0044/0053/0060 bodies that are still current on main). Follow-ups of the
#167 review. Rolled back before 0064 and after 0068 (renewal audit actions, #127, idx 61), 0070
(finance report audit action, #270, idx 62), 0072 (commission statements, #153, idx 63), 0073
(stored overdue state, #257, idx 64), 0075 (sales targets, #150, idx 65) and 0077 (students report, #169, idx 66):
`ROLLBACK_0067` in `tests/db/rollback-0067.ts` runs `ROLLBACK_0068` (0077, 0075, 0073, 0072, 0070, then 0068), then
`DOWN_0067`, and `REAPPLY_0067` re-applies `UP_0067`, then `REAPPLY_0068` (0068, 0070, 0072, 0073, 0075, then 0077); `ROLLBACK_0064` in `tests/db/rollback-0064.ts`
runs `ROLLBACK_0067` before 0064's down and `REAPPLY_0064` re-applies `REAPPLY_0067` after
`UP_0064`; `ROLLBACK_0063` / `REAPPLY_0063`, `ROLLBACK_0061` / `REAPPLY_0061`,
`DOWN_0060` / `UP_0060` (`tests/db/rollback-0060.ts`) and so `ROLLBACK_0059` and every older
chain include them (`UP_0060_ALONE` for a test that skips 0052/0053 on the way back).

**Problem.** `iem_app` could `UPDATE student.branch_id` wherever `app_can_write_student_records`
held (owner, branch manager, sales, at both branches through the row policy), moving the student
while their enrolments, money, lead and messages stayed at the old branch (defaults row 39: to
study at another branch the student is transferred).

**Decision.**

- Trigger `student_branch_transfer_only` (`BEFORE UPDATE ON student`, `WHEN` the branch changes;
  function `app_student_branch_transfer_only()`, SECURITY INVOKER, pinned `search_path`) refuses
  the change (42501, constraint `student_branch_transfer_only`) unless **both** hold:
  `current_user` is the owner of `student` (the migration owner: the change runs inside a SECURITY
  DEFINER function, or an owner session), and the transaction-local marker
  `app.student_branch_move` names this student. Only `app_transfer_enrolment()` sets the marker,
  just before its `UPDATE`, and clears it just after. The app role can set the marker itself but is
  never the table owner; no other definer writes `student.branch_id`. Fail closed: a lead (no
  enrolment) cannot change branch either (owner question below).
- Not chosen: a column grant (`REVOKE UPDATE (branch_id)`): every later column of `student` would
  need its own grant, and the definer path would be no tighter.
- No app path changed: the student form has no branch field after creation, imports and the other
  services insert students or update other columns only. The transfer service
  (`src/modules/records/transfers.ts`) moves the lead after the definer, as before.
- `app_student_former_branch_track()` copies `OLD.student_code` / `OLD.full_name` (as on
  leaving): with `NEW`, one `UPDATE` that renamed and moved planted, at the branch left, a name the
  student never had there.
- `app_tuition_ledger_rows()` (`0044`; `app_tuition_ledger` and `_totals` read it) left-joins
  `student_former_branch` on the enrolment's branch, live row first (`coalesce`), for the code,
  the name and the sort key. Read under that table's policy (SECURITY INVOKER): the owner, branch
  managers and accountants of the old branch see the name; sales of that branch, who read the
  ledger, still get none. The row still links to the enrolment page, which answers not-found for a
  user who cannot see the student (as before).
- Index `transfer_amount_tenant_branch_on_idx (tenant_id, branch_id, transfer_on)` for the cash
  report's transfers per branch and month (#167).
- Seed: per center, two more students (one per branch, nothing paid) are moved to the other branch
  by `app_transfer_enrolment()` itself (`week4.moves`; old price released in full, nothing
  carried); the seed no longer writes `student_former_branch`. Tests that compare the database
  with the seed use `studentsAfterMoves` (`scripts/db/seed-data.mts`) and `enrolmentsAfterMoves`
  (`tests/db/seed-moves.ts`: the transfer creates the new enrolment, so its id is not fixed).

**Tests.** `tests/db/student-branch-move.test.ts` (as `iem_app`: owner, branch manager and sales
refused, even with the marker set and in one rename-and-move `UPDATE`; tenant B; the transfer
moves the student, keeps OLD values and clears the marker; the owner role with the marker keeps
OLD values; the seed's copies are all explained by branch transfers; the ledger names a moved
student for the old branch's finance roles only; rollback round trip restoring the exact previous
bodies). `tests/db/branch-isolation.test.ts` counts the guard's refusal as the `student` move check.

**Rollback.** `drizzle/down/0067_student_branch_move.sql` drops the trigger, its function and the
index and restores the bodies of `app_transfer_enrolment` (`0053`), `app_student_former_branch_track`
(`0060`) and `app_tuition_ledger_rows` (`0044`). No data changes.

### Migrated: lead assignment (issue #109, `drizzle/0061_lead_assigned_audit.sql`)

Journal idx 57, tag `0061_lead_assigned_audit` (`when` 1796756000000, after
`0060_student_former_branch`; snapshot `0061_snapshot.json` chained after `0060_snapshot.json`;
0058 is unused). Drizzle-visible: the audit action list (0059's plus `lead.assigned`; 0060 does
not touch `audit_log`). Hand-written: header comment only. `app_audit_action_category` is
unchanged (`lead.assigned` carries ids, a mode and a flag: not restricted). Rollback
`drizzle/down/0061_lead_assigned_audit.sql` refuses while `audit_log` holds a `lead.assigned`
entry, then restores 0060's action list (= 0059's) verbatim. Rolling back 0060 or older in a test
rolls 0068, 0067 and then 0061 back first (`ROLLBACK_0061` in `tests/db/rollback-0061.ts`, run by
`DOWN_0060`; `ROLLBACK_0059` runs `DOWN_0060`, then 0059's down, so every older chain does too;
a test that re-applies `UP_0059` re-applies `UP_0060`, which is 0060, 0061, 0063, 0064, 0067, then 0068).
Tested in `tests/db/lead-assignment-schema.test.ts` (audit action, can() against `app_lead_assign` for all six roles, rollback).

**The database layer is 0051's** (see "Migrated: leads, lead sources and promotions"):
`lead_assignment_pointer`; `app_lead_assign(student, user | NULL, note)` (owner and branch
manager: anyone `app_lead_assignee_ok` accepts at the lead's branch; sales: only themselves and
only while the lead has nobody; writes a `lead_stage_event` of kind `assignment` with from/to
user; returns its id); `app_lead_assign_round_robin(student)` (SECURITY DEFINER, sales only while
the lead is unassigned; the next active **sales** user of the lead's branch after the pointer, by
user id, wrapping; returns that user or NULL when the branch has none; writes the history row only
when the user changes); `app_lead_assignee_ok(user, branch)`; `lead_guard`
(`lead_assignee`, `lead_assign_self_only` on insert). The tenant setting `leads.assignment_mode`
(`round_robin` | `manual`, default `round_robin`, defaults row 7) is read by the service; the
database does not read it.

**Concurrency.** Both functions lock the lead row, then the round-robin locks the branch's pointer
row `FOR UPDATE`, held until commit. So in `createLead` the round-robin call is the **last data
write** (only the audit insert after it): the pointer lock is held as briefly as possible and two
parallel creations at one branch get different users.

**Permission resource `lead_assignment`** (`src/lib/permissions/map.ts`, roles.md): read owner
`all`, branch manager, accountant, sales `branch`; write owner `all`, branch manager `branch`,
sales `own` (only themselves: pass `subjectUserId` = the new salesperson; `null` (unassign) and
no subject (round-robin) are refused for sales by `authorize()`); accountant, HR and teachers
none. The "only while unassigned" half of the sales rule is not expressible in the map: the
service checks it before calling the database (which checks it again).

**Audit** (entity type `student`, entity id = the lead's student id, `branchId` = the lead's
branch; keys avoid "lead" and "note"):

| Action | Metadata |
|---|---|
| `lead.assigned` | `eventId` (the `lead_stage_event` row of kind `assignment`), `fromUserId` \| null, `toUserId` \| null, `mode` `manual` \| `round_robin` \| `take` \| `transfer` (a branch transfer cleared a salesperson who does not work at the new branch, #277), `memoSet` |

`lead.created` gains `assignment` (`self` \| `chosen` \| `round_robin` \| `none`), and its
`assignedUserId` is the final value (after the round-robin). Both are in the allowlist
(`src/lib/audit/metadata.ts`).

**Contract for the #109 service** (`src/features/leads/service.ts`, slice D, built next):

`createLead` (changed): new input `assignee?: "auto" | <uuid>` (omitted = the role's default).
- Sales: default themselves (`assignment: "self"`); `"auto"` only when `leads.assignment_mode =
  round_robin`, else 422 `leads.auto_assign_off`; any uuid other than their own →
  `ForbiddenError` (403, `permission.denied` audited, reason `own`).
- Owner and branch manager: default `"auto"` in `round_robin` mode, unassigned in `manual` mode;
  a uuid must pass `app_lead_assignee_ok(uuid, branchId)`, else 422 field error on `assignee`:
  `leads.assignee_not_eligible`.
- Run **all** of these checks before inserting the student (a `Result` failure after the inserts
  would not roll them back).
- Insert the lead with the chosen user, or NULL for `"auto"`; for `"auto"`, `select
  app_lead_assign_round_robin(studentId)` as the last data write.
- Result `{ studentId, assignedUserId: uuid | null, autoAssignEmpty: boolean }`; `autoAssignEmpty`
  is true when the round-robin returned NULL (no active sales user at the branch: the lead stays
  unassigned and the form shows a notice).
- An auto-assigned lead has two history rows (`created`, then `assignment` null → user). Expected.
- Audit `lead.created` with `assignedUserId` = final value and `assignment` = `self` (sales, own),
  `chosen` (a manager named someone), `round_robin` (the function returned a user) or `none`
  (manual mode default, or the round-robin found nobody).

`assignLead(deps, ctx, raw): Result<{ eventId: uuid | null, version, assignedUserId: uuid | null }>`
- Input (zod, strict): `studentId` uuid; `version` int >= 1; `userId` uuid \| null \| `"auto"`;
  `note` optional, trimmed, <= 1000 (goes on the history row).
- Steps: `authorize(write, leads, null)`; lock and read the lead (`FOR UPDATE`, under row
  security; missing → `not_found`; version mismatch → `conflict.stale`); `authorize(write,
  lead_assignment, lead.branchId, { subjectUserId: userId === "auto" ? undefined : userId })`;
  for sales, if the lead already has a salesperson or the target is not themselves →
  `ForbiddenError` (reason `own`) before any database call; `"auto"` (owner and branch manager
  only; `manual` mode → 422 `leads.auto_assign_off`) → `app_lead_assign_round_robin`, NULL → 422
  `leads.no_active_sales`; otherwise `app_lead_assign(studentId, userId, note)`.
- `eventId` is null only when the round-robin picked the user the lead already had (the function
  then moves the pointer but writes no history row); no `lead.assigned` entry then. Re-read
  `version` after the call.
- Database errors: 42501 `lead_assign_self_only` → `auth.forbidden`; 23514 `lead_assignee` →
  field error `leads.assignee_not_eligible`; 23514 `lead_assignee_unchanged` →
  `leads.assignee_unchanged` (409); P0002 → `not_found`.
- Audit `lead.assigned` with `mode` `manual` (owner or branch manager chose a user or cleared it),
  `round_robin`, or `take` (sales took an unassigned lead).
- Server action `assignLeadAction` in `src/app/staff/leads/actions.ts` (the `run()` pattern).

**Unassigned includes leads of staff who left (AC4, read time, no data change).** The
`assigned=unassigned` filter is `assigned_user_id IS NULL OR (stage NOT IN ('enrolled', 'lost') AND
NOT app_lead_assignee_ok(assigned_user_id, branch_id))`. `LeadRow` gains `assigneeInactive:
boolean` (the second half of that expression), so the card shows the name with a "has left"
badge. `getLeadFormOptions().salespeople` becomes `[{ id, fullName, branchIds[] }]` so pickers
offer only users eligible at the lead's branch.

**Error codes** (`src/lib/errors.ts` + `messages/vi.json`): `leads.auto_assign_off` (422),
`leads.assignee_not_eligible` (422), `leads.assignee_unchanged` (409), `leads.no_active_sales`
(422). Settings registry: `usedBy` of `leads.assignment_mode` gains 109.

**UI.** No lead detail page (the card opens the student profile). `assign-lead-dialog.tsx` next to
the move dialog, on the card, the list row and the lead section of the student profile: users
eligible at the lead's branch, "Auto (round-robin)" in `round_robin` mode, "Unassign"; optional
note. Sales get only a "Take" button on unassigned leads. New-lead form: owner and branch manager
pick a salesperson (default Auto in `round_robin` mode, Unassigned in `manual`); sales choose "Me"
(default) or "Auto-assign" (hidden in `manual` mode). A toast when `autoAssignEmpty`. The
"Unassigned" filter label hints that it includes leads of staff who have left.

**Tests** (real database, like `tests/db/lead-service.test.ts`): `createLead` by role and mode
(sales default themselves; sales auto; sales naming someone else → 403 and no student written;
manager auto rotates over three sales users with one disabled; a branch with no sales user →
unassigned and `autoAssignEmpty`; manual → unassigned; an ineligible uuid → 422). `assignLead`:
reassign → history from/to and audit; unassign; stale; unchanged 409; sales take an unassigned lead;
sales reassign someone else's or give away their own → 403 and `permission.denied`; accountant, HR,
teacher 403; another branch's or tenant's lead → `not_found`; auto in manual mode → 422. The
unassigned filter includes open leads of a disabled user or a user moved off the branch and
excludes their closed leads. Two parallel `createLead` at one branch (two connections) get
different users. Playwright at 375 and 1280 px: a manager reassigns from a card; sales have no
reassign control on others' leads; the unassigned filter shows a deactivated user's lead; the auto
option is hidden in manual mode.

### Migrated: make-up credits, renewals, assessments and inbound absence conversations (issue #115, `drizzle/0063_student_care_renewals.sql`)

Journal idx 58, tag `0063_student_care_renewals` (`when` 1796757000000, after
`0061_lead_assigned_audit`; snapshot `0063_snapshot.json` chained after `0061_snapshot.json`).
0061 only changes the audit action list, which 0063 does not touch: the two are independent, so
0061's down script alone runs correctly with 0063 applied. Rollback chains still go newest first:
`ROLLBACK_0061` runs `ROLLBACK_0063` (`tests/db/rollback-0063.ts`), which runs `ROLLBACK_0064`
(0064, commission reversal fix, idx 59) first; helpers rolling back 0060 or 0022 run
`ROLLBACK_0063` first. The down file refuses while any row of the six tables exists (student-care history is never
deleted by a rollback) and restores verbatim `follow_up_task_guard` (0050),
`app_earned_tuition_inputs` (0052), `app_import_used_records` (0051) and the
`follow_up_task_select` / `_update` policies for every role; it drops
`attendance_makeup_credit_guard` from `attendance`. Tests: `tests/db/student-care-v4.test.ts`,
`tests/db/import-undo-service.test.ts` (undo blocked by a renewal).

**New tables** (all with `tenant_id`, `version`, `updated_at` touch trigger, composite FKs on
`(tenant_id, ...)`, an index led by `tenant_id` for every FK, forced RLS):

| Table | Scope | Read | Write |
|---|---|---|---|
| `renewal_rule` | branch; one per (course, branch) | owner, branch manager, sales, accountant of the branch | owner, branch manager (`app_can_manage_renewal_rule`) |
| `renewal` | branch (the enrolment's) | owner, branch manager, sales, accountant (`app_can_read_renewal`) | UPDATE only, owner, branch manager, sales (`app_can_write_renewal`); no INSERT or DELETE grant |
| `makeup_credit` | branch (the enrolment's) | student-records roles, `system` | INSERT `system`, owner, branch manager (exceptions); UPDATE also sales; no DELETE |
| `assessment` | branch (the student's at entry) | owner, branch manager, sales, accountant; teachers for students of their classes | INSERT: class teacher (class tests only), sales (placement only), owner, branch manager; UPDATE/DELETE: owner, branch manager any, a teacher or salesperson only what they entered (`app_can_change_assessment`) |
| `inbound_message` | tenant (branch unknown before matching) | `app_can_see_family_message` | INSERT `system` only; UPDATE (match, status) by readers |
| `absence_conversation` | tenant | same | INSERT `system` only; staff resolve (state, student, report) |

HR and teachers read no renewal, rule or credit (defaults rows 23, 42).

**Renewals (#127).**
- `renewal_rule`: `days_before_end` (month courses) or `sessions_left_threshold` (session
  courses), optional `next_course_id`. Stamped `updated_by` by `renewal_rule_stamp`. **One row
  per (course, branch)**: #127's rule screen sets a rule for a course at several branches by
  writing one row per branch (in one transaction), each checked against that branch's rights.
  The next course must be offered at the rule's branch (`course_branch`; checked when set, by
  the trigger, not a foreign key, so the courses page can still stop offering it later); the
  same check applies when staff change `renewal.next_course_id`.
- `renewal` statuses: `due`, `reminded`, `renewed`, `lost`, `closed`. Due vs reminded is derived
  from `reminders_sent` (the system only increments it; it never goes down). `lost` needs
  `lost_reason` (`finished`, `moved`, `unhappy`, `price`, `schedule`, `other`; `other` needs a
  note). `closed` (enrolment cancelled or transferred away) is set by the sync only and is final.
  The credited salesperson (`salesperson_user_id`, from the enrolment) is changed by the owner or
  a branch manager, to an owner, manager or salesperson of the branch; last contact is any writer.
  All of this is `renewal_guard` (BEFORE); error constraints below.
- **"Renewed" is set by a trigger, not a service** (#127 AC4). `enrolment_renewal_match` is a
  `DEFERRABLE INITIALLY DEFERRED` constraint trigger on enrolment insert, SECURITY INVOKER: every
  path that saves an enrolment marks the renewal without each builder remembering to, with the
  saver's own rights (renewal writers are exactly the enrolment savers). Deferred because
  `app_transfer_enrolment` inserts the new enrolment before its transfer row; transfer targets
  (`app_enrolment_is_transfer_target`) never renew. Rule: source `manual`, not cancelled; an open
  renewal of the same student at the same branch for an earlier enrolment, whose next course is
  this course or NULL (next-course match first, then oldest), and this enrolment is not the one
  staff unlinked from it (`unlinked_enrolment_id`). A refusal by `renewal_guard` or row security (check or privilege error)
  leaves the renewal open with a WARNING instead of undoing the enrolment; other errors still fail
  the commit. It takes the sync's per-tenant advisory lock (`'renewal_sync:' || tenant`) before
  it looks, so a sync running at the same time is either seen or sees the enrolment. Staff may
  also link a later enrolment by hand (`renewed_enrolment_id`). Tests that roll back run `SET
  CONSTRAINTS enrolment_renewal_match IMMEDIATE`.
- `renewal.unlinked_enrolment_id` (FK `(tenant_id, unlinked_enrolment_id, branch_id,
  student_id)`, `ON DELETE SET NULL (unlinked_enrolment_id)`; not writable): stamped by
  `renewal_guard` with `renewed_enrolment_id` when the owner or a branch manager reopens a
  **renewed** renewal; kept when staff reopen a lost one or the sync reopens one (step 2). Automatic
  matching (trigger and sync step 4) skips that one enrolment, so an enrolment staff unlinked is
  not linked again, while an enrolment saved while the renewal was lost (or renewed by another
  enrolment) is still linked after a reopening. Only the last unlinked enrolment is remembered:
  if staff unlink a second one, the first may be linked again; the #127 screen then offers to name
  the next course, link by hand or mark it lost.
- **#127 UI: no renewal or task write and enrolment insert in one transaction.** Do not update a
  `renewal` or its `follow_up_task` and insert an enrolment in the same transaction (e.g. "mark
  contacted and enrol" in one action). The row lock on the renewal is held until commit, when the
  deferred `enrolment_renewal_match` waits for the `renewal_sync` advisory lock, while a sync
  holding that lock waits for the renewal row: Postgres aborts one of them as a deadlock. Commit
  the renewal or task change first, then save the enrolment (or the other way round) in separate
  transactions.
- `app_renewal_sync(p_as_of date)` (SECURITY DEFINER, like `app_follow_up_overdue_sync`): the
  daily job as `system` (any date) or the owner / a branch manager (today only, their branches).
  Steps: close renewals of cancelled or transferred-away enrolments; reopen renewals whose
  renewing enrolment was cancelled; create due renewals for active enrolments that reached their
  rule (or `renewed` at once when the student already enrolled again); **re-match every open
  renewal** against later enrolments with the trigger's rule (one renewal per enrolment;
  catches an enrolment saved while the renewal was being created, a refused trigger, and a
  renewal reopened in step 2 when another later enrolment exists); give every open renewal
  without a task a `renewal` follow-up task (credited salesperson if `app_renewal_assignable`,
  else the first active branch manager, else unassigned). Returns ids and the change only.
- `follow_up_task.renewal_id` (FK `(tenant_id, renewal_id, branch_id, enrolment_id)`;
  `follow_up_task_renewal_check`: set exactly for `kind = 'renewal'`). Older renewal tasks were
  backfilled with a renewal (`due` while the enrolment is active, else `closed`, its open
  tasks closed with it).
  `follow_up_task_select` / `_update` are now `TO iem_app`, with owner-role twins limited to
  renewal tasks, so the definers act on them. Restrictive `follow_up_task_renewal_insert` /
  `_update` keep the accountant read-only on renewal tasks; `follow_up_task_guard` refuses a
  renewal task for a renewal that is not open and an accountant as assignee.
  `app_renewal_close_tasks` (AFTER UPDATE OF status) closes the open task when a renewal leaves
  the open statuses.

**Make-up credits (#125, #126; defaults row 5).** One per (enrolment, missed session).
`kind` `excused` (from an excused absence) or `exception` (granted by the owner or a branch
manager for an unexcused absence; reason required). Lifecycle `available -> scheduled -> used`,
`available | scheduled -> expired`, `scheduled -> available | scheduled` (unbook, move); `used`
and `expired` final (`app_makeup_credit_transition_ok`, `makeup_credit_guard`). Sales may
schedule and unbook; only the system, owner or a branch manager mark used, expire or change the
expiry. `makeup_credit_missed` (AFTER INSERT) checks the attendance mark: `excused` for an
excused credit, `absent` for an exception (never an exception on an excused absence), on a
session not cancelled, through a place of the credit's enrolment. `expires_at` is never before
the missed session's start.
- **Used sessions** (`app_enrolment_sessions_left` and `app_earned_tuition_inputs`, same rule):
  present, late and absent marks on sessions not cancelled + expired credits **whose missed
  session is still marked `excused` (through a place of the same enrolment) and not cancelled,
  whatever the credit's kind**. Keyed on the mark, so each missed session counts exactly once
  (or not at all when cancelled) whatever happened after the credit: an excused mark corrected to
  present, an exception credit (it stands on an absent mark, which already counts; row 162), a
  session cancelled after expiry. `0063` replaces `app_earned_tuition_inputs` (same signature,
  the 0052 contract) so `expired_credits_open/close` count those credits **dated by
  `expired_at`** (the moment it was marked expired, tenant calendar), before `end_on`: a late
  expiry job never moves earned tuition into a month already reported; a credit planned to
  expire on the 31st and marked on the 1st counts in the new month. The credit and its missed
  session are at the enrolment's branch, so a home-branch-only finance user sees both (test with
  an accountant of branch 1 only). Sessions bought falls back to the course's session count when
  the enrolment has none (as earned tuition does). A direct `system` call of
  `app_enrolment_sessions_left` through the app role is refused (it reads no attendance there);
  the system counts only inside a definer such as `app_renewal_sync`.
- **Marks with a credit are frozen** (`attendance_makeup_credit_guard`, BEFORE UPDATE OF status
  OR DELETE on `attendance`, SECURITY DEFINER so it sees credits when a teacher corrects a mark;
  `makeup_credit_owner_select` admits, for the owner role only, a teacher for the credits of a
  missed session they teach, substitute if set, else teacher; inlined rather than
  `app_attendance_teacher_may_write` so 0015's down script stays independent of 0063): the mark of a session
  and student with an `available`, `scheduled` or `used` credit does not change status and is
  not deleted (23514 `attendance_makeup_credit`; defaults row 163). The fix path: a manager expires the credit,
  then corrects the mark (the rule above counts the session once). Expired credits never block.
  `makeup_credit_missed` and this guard share the advisory lock `'makeup_mark:' || tenant ||
  ':' || session || ':' || student`, so a credit and a correction made at the same time cannot
  both pass. **#125 contract (revised by `0082`):** an `available` credit no longer freezes its
  mark: a status change cancels it (§ "Migrated: make-up credits from attendance"); a `scheduled`
  or `used` one still does, and the attendance service maps 23514 `attendance_makeup_credit` to
  `attendance.makeup_booked`; the credits service never creates an exception for an excused mark.
- **Definers reading `makeup_credit` check the caller's role themselves.** Inside any SECURITY
  DEFINER function (current user `iem_owner`), `makeup_credit_owner_select` admits a teacher for
  the credits of sessions they teach, which the app role never shows them. A definer that
  reads `makeup_credit` for any other purpose must check `app_current_role()` (or the
  student-records predicate) itself before it reads or returns anything about credits;
  `attendance_makeup_credit_guard` is safe only because it answers by refusing or not.

**Assessments (#173, #165; defaults row 23).** `kind` `placement`, `mid_course`,
`end_of_course`; score / max score or a level. Class tests name the class; the class teacher (or a
substitute of one of its sessions) writes them for a student holding a place in that class
(`app_can_write_assessment`; never a placement, even with a class). Changing or deleting a
result: the owner and branch managers any; a teacher or salesperson only a result they entered
and could still insert (`app_can_change_assessment(kind, class, student, entered_by)`), so a
teacher never edits the owner's or another teacher's result. Teachers read assessments of students of any class they teach
(`app_teacher_teaches_student`, definer returning a boolean). Sales write placements only. HR, the
accountant and the system write none. `assessment_stamp` sets `entered_by`;
`assessment_student` refuses a student of another branch.

**Inbound messages and absence conversations (#135, #136).** Stored by the webhook / AI worker as
`system` only; `(tenant_id, channel, provider_message_id)` is unique. Read and resolved by the owner
(unmatched messages too) and by branch managers and sales who can see the student or one of the
guardian's children (`app_can_see_family_message`). Staff set state, student and the resulting
`absence_report`; the AI's fields are not writable by staff (`absence_conversation_guard`);
`absence_conversation_links` (AFTER UPDATE, staff only) checks the student is the guardian's and
the report is the student's.

**Contract.**

```
app_renewal_sync(p_as_of date) -> (renewal_id, follow_up_task_id, enrolment_id, branch_id,
                                   change 'closed'|'reopened'|'created'|'renewed'|'task')
app_enrolment_sessions_left(p_enrolment_ids uuid[]) -> (enrolment_id, sessions_purchased,
                                   sessions_used, sessions_left)   -- NULL left for month courses
app_earned_tuition_inputs(...)     -- 0052 signature; expired_credits_* now filled
app_can_read_renewal(branch) / app_can_write_renewal(branch) / app_can_manage_renewal_rule(branch)
app_renewal_assignable(user, branch)   -- follow-up assignable and not an accountant
app_makeup_credit_transition_ok(from, to)
app_can_read_assessment(student) / app_can_write_assessment(kind, class, student)
app_can_change_assessment(kind, class, student, entered_by)   -- UPDATE/DELETE policies
app_import_used_records(job)       -- 0051 contract; also ('enrolment', id, student, 'renewal')
app_can_see_family_message(guardian, student)
```

#127's job writes one audit entry per returned sync row (`follow_up_task.created` exists; the
`renewal.*` actions are added to `src/lib/audit/actions.ts` and `metadata.ts` by #127, not by
`0063`). `app_renewal_sync` is on the system-definer allowlist
(`tests/db/tuition-definers.test.ts`): it returns ids only and reads no amount.

**Import undo and renewals.** The sync opens renewals for imported enrolments too (the pilot
center's current students arrive by import). `app_import_used_records` therefore reports an
enrolment the job created that has a renewal, or renews one, as `('enrolment', id, student,
'renewal')`, so the undo is refused cleanly (409, `UNDO_BLOCK_REASONS` gains `renewal`, copy in
`messages/vi.json`) instead of failing on `renewal_enrolment_fk` (23503). In practice an
enrolment import can be undone until the first nightly sync after it reaches a renewal rule
(defaults row 164). A
sync running during an undo of the same enrolments waits for the undo and then fails on the
foreign key; the job retries the next day.

**Errors** (constraint names): `renewal_insert`, `renewal_immutable`, `renewal_final`,
`renewal_reminder_role`, `renewal_reminders_sent`, `renewal_transition`,
`renewal_renewed_enrolment`, `renewal_lost_role`, `renewal_lost_reason`, `renewal_close_role`,
`renewal_reopen_role`, `renewal_salesperson_role`, `renewal_salesperson`,
`renewal_last_contact_future`, `renewal_next_course_branch`, `renewal_rule_next_course_branch`;
`renewal_sync_role`, `renewal_sync_as_of`, `sessions_left_role` (42501);
`follow_up_task_renewal_closed`; `makeup_credit_initial_status`, `makeup_credit_exception_role`,
`makeup_credit_immutable`, `makeup_credit_final`, `makeup_credit_transition`,
`makeup_credit_role`, `makeup_credit_session_cancelled`, `makeup_credit_not_missed`,
`makeup_credit_expires_before_session`, `attendance_makeup_credit`; `assessment_student_branch`; `absence_conversation_staff`,
`absence_conversation_follow_ups`, `absence_conversation_student`, `absence_conversation_report`.

### Migrated: commission reversal fix (issues #264 and #152, `drizzle/0064_commission_reversal_fix.sql`)

Journal idx 59, tag `0064_commission_reversal_fix` (`when` 1796760000000, after
`0063_student_care_renewals`; snapshot `0064_snapshot.json` chained after `0063_snapshot.json`).
Number 0062 was claimed by work not on `main` when this was written: a migration that merges after
this one takes a `when` above 1796760000000, the next idx and a snapshot chained after
`0064_snapshot.json` (`scripts/db/migrations-journal.test.mts`). 0063 and 0064 touch no common
object, so 0064's down script restores exactly what was current after 0063. Drizzle-visible: the paid-before
check and the partial index below. Hand-written: `app_commission_accrue_job` (0057's body except
the lines marked `-- 0064`). Rollback `drizzle/down/0064_commission_reversal_fix.sql` refuses while
a refund request's `paid_before_vnd` is above 999 999 999 999 (tested), restores 0057's job body
verbatim and 0055's check, and drops the index; lines already written stay as they are. Rolling
back an older migration in a test rolls 0064 back first (`ROLLBACK_0063` runs `ROLLBACK_0064`,
`tests/db/rollback-0064.ts`; `ROLLBACK_0061` runs `ROLLBACK_0063`). No backfill (no production data accrued yet). Tested in
`tests/db/commission.test.ts` ("commission reversal fix", "rollback of 0064").

- **Fixed amount on refunds (#264 item 1).** A refund line now records the fixed share it takes
  back: the salesperson's fixed amount still held on the enrolment (sum of `fixed_vnd` on the lines
  of earlier requests) × refund ÷ `paid_before_vnd`, rounded half up, never more than held nor more
  than the refund line's amount. Its `fixed_rule_id` is the rule of that salesperson's payment line
  whose fixed amount still stands (no earlier void line; else the latest). The amount taken back
  is unchanged (the fixed share was always part of it); only the split is recorded.
- **Voids reverse only the fixed amount still held.** Fixed reversed = least(line fixed, held
  fixed); amount reversed = least(line amount − line fixed + fixed reversed, held amount); base as
  before. A void after refunds no longer takes the fixed amount back twice. #264's example (5 %,
  fixed 100 000): A 10 000 000 → +600 000 (fixed +100 000); B 10 000 000 → +500 000; refund
  2 000 000 → −110 000 (fixed −10 000); refund 3 000 000 → −165 000 (fixed −15 000); void A →
  −575 000 (fixed −75 000). Net 250 000, net fixed 0 (was 225 000).
- **"Fixed amount already earned?"** = the enrolment has a payment line with a fixed amount whose
  payment has no `payment_void` line (was: the enrolment's `fixed_vnd` sum is above zero, which a
  full refund's fixed share would now bring to zero). A refund never makes it earnable again; a
  void does.
- **`commission_accrual_job_paid_before_check` (#264 item 2)**: lower bound only (`>= 1`); an
  enrolment's paid total has no cap, so a refund on an enrolment paid above 999 999 999 999 no
  longer fails approval.
- **Index** `commission_accrual_job_tenant_branch_unassigned_idx` on `(tenant_id, branch_id,
  created_at) WHERE outcome = 'no_salesperson'`, for the unassigned-payments list.

**Known limit: imported payments dilute the refund share (#264 item 4).** Payments brought in by
the payment history import (0048) have no accrual request, so they earn no line, yet they count in
the enrolment's paid total and so in `paid_before_vnd`. A refund then takes back held × refund ÷
(paid including imported money): a smaller share of the salesperson's commission than if every
payment had a line. Accepted: imported payments predate the center's use of commission here, and
the refund is still never more than held. If a center needs it, a later change can stamp the paid
total from non-imported payments only.

**Read contract (#152, builder: `src/features/commission/{service,form,access}.ts`).** Pattern of
`src/features/commission-rules/service.ts`: deps `{ tx, request?, now? }`, `PermissionContext`,
raw input parsed with zod, returns `Result<T>`. Reads run in the user's own transaction (RLS); never
`withSystemActor`.

- *Permissions* (`src/lib/permissions/map.ts`): reuse `commission` (read: owner all, branch manager
  and accountant their branches, sales own; HR and teachers denied; the entry point audits the 403).
  New resource `commission_unassigned`: read owner (all), branch manager and accountant (branch);
  no write. Update `roles.md` "In code", `sections.ts`, `map.test.ts`. Sales asking for someone
  else's lines or for the team view → 403 (`ForbiddenError`, reason own).
- *Input*: `month` `"YYYY-MM"` optional, default the current month in the tenant's time zone
  (`tenantToday`). Lines filter `earned_on >= first day AND earned_on < first day of next month`
  (`earned_on` is already a tenant-local date: no time-zone maths). The unassigned list filters
  `payment.paid_at` with UTC bounds computed in TypeScript from the tenant's time zone.
- `getCommissionSummary(deps, ctx, { month?, branchId? })` → `{ month, rows: [{ branchId,
  branchName, salesUserId, salesName, baseVnd, amountVnd, lineCount }], totals: { baseVnd,
  amountVnd }, pendingCount }`. Sales: their own rows only (the running total on "My commission").
  Others: one row per salesperson × branch. Sums every kind (voids and refunds are negative).
  `pendingCount` = pending accrual requests on the caller's own enrolments (sales) or branches
  (others), for the "updates within about 5 minutes" note.
- `listCommissionLines(deps, ctx, { month?, branchId?, salesUserId? })` → `{ lines: [{ id,
  earnedOn, kind: payment | payment_void | refund, branchId, enrolmentId, studentName, courseName,
  receiptNumber | null, baseVnd, amountVnd, enrolmentKind: new | renewal, percentBp | null,
  fixedVnd | null }] }`. Sales: `salesUserId` forced to the caller; another id → 403. `percentBp`
  and `fixedVnd` are null for sales unless `commission.sales_see_rules` is on (defaults row for
  question 3 below). Sorted by `earned_on` desc, then `created_at`.
- `listUnassignedPayments(deps, ctx, { month?, branchId? })`, resource `commission_unassigned`:
  requests with `outcome = 'no_salesperson'` and event `payment_recorded`, joined to a payment that
  is not voided → `[{ paymentId, paidAt (ISO, UTC), amountVnd, branchId, branchName, enrolmentId,
  studentId, studentName, courseName, receiptNumber | null }]`. Informational only: a salesperson
  cannot be named later (defaults, question 1). Sales are refused by the service.
- *Money*: integer VND as `number`; sums cast `::bigint`; `Number.isSafeInteger` checked.
- *Errors* (`src/lib/errors.ts` + `vi.json`): `commission.month_invalid` (422),
  `commission.sales_user_invalid` (422: not a salesperson at a branch the caller holds). Forbidden
  via `ForbiddenError`. No new audit action (reads); denials are `permission.denied` as today.
- *Pages*: `/staff/commission` (nav "Hoa hồng", read `commission`). Sales: month total, month
  picker, their lines; phone-first at 375 px. Owner, branch manager, accountant: per-salesperson
  table, branch filter, drill-down `?salesUserId=`, link to the unassigned list; desktop-first.
  `/staff/commission/unassigned` (read `commission_unassigned`; nav and `sections.ts`). Copy via
  i18n only. Pages call `const session = await requireStaff()` first, then `checkPageAccess`.
- *Tests*: unit (month parsing and the default at a month boundary in the tenant's time zone; rule
  columns hidden for sales when the setting is off). DB service tests
  `tests/db/commission-read-service.test.ts`: sales own only and 403 for another `salesUserId`;
  branch manager their branches; accountant assigned branches; owner all; HR and teacher 403 on all
  three; sales 403 on the unassigned list; month bounds include the 1st and exclude the next 1st;
  a void or refund lowers the total in its own month; an unassigned payment appears and disappears
  once voided; tenant B sees nothing of A. Playwright: sales see the running total after a payment
  once the job ran (helper calling `accrueCommissionTenant`); the owner sees an unassigned payment;
  teacher and HR get the 403 page and no nav entry; 375 and 1280 px.

### Migrated: renewal list and renewal rules (issue #127, `drizzle/0068_renewal_audit.sql`)

Journal idx 61, tag `0068_renewal_audit` (`when` 1796764000000, after `0067_student_branch_move`;
snapshot `0068_snapshot.json` chained after `0067_snapshot.json`). This migration first carried
number 0065 and was renumbered to 0068 so its tag sorts above every snapshot on main (0065 is
retired). 0063, 0064 and 0067 touch neither the audit action list nor `app_audit_action_category`,
so both are 0061's (list) and 0057's (categories) plus the renewal actions. A later migration that
changes either rechains after this one and regenerates the audit action list as the union of both
(the list is generated from `AUDIT_ACTIONS`). Drizzle-visible: the audit action list (0067's =
0061's, plus the ten renewal actions below). Hand-written: `app_audit_action_category` puts the ten
actions in the `tuition` family. **No renewal table, column, policy or function changes**: the
database layer is 0063's (see "Migrated: make-up credits, renewals, ..." above), and the list reads
it directly under row security. Rollback `drizzle/down/0068_renewal_audit.sql` refuses while
`audit_log` holds a `renewal.*` / `renewal_rule.*` entry, then restores 0057's category function and
0067's action list verbatim (= 0061's). It does not depend on 0063, 0064 or 0067. Rolling back 0067
or older in a test rolls 0068 back first (`ROLLBACK_0068` in `tests/db/rollback-0068.ts`, which
clears the renewal entries; `ROLLBACK_0067` in `tests/db/rollback-0067.ts` runs it before
`DOWN_0067` and `REAPPLY_0067` re-applies `UP_0068` after `UP_0067`; `ROLLBACK_0064` /
`REAPPLY_0064` fold those in, so `ROLLBACK_0063`, `ROLLBACK_0061`, `DOWN_0060` / `UP_0060`,
`ROLLBACK_0059` and every older chain do too). Tested in `tests/db/renewal-audit-schema.test.ts`
(actions and category, audit visibility = renewal visibility for all six roles, map vs 0063 helpers
and `renewal_guard` for all six roles, rollback).

**Audit** (entity type `renewal` or `renewal_rule`, both added to `AUDIT_ENTITY_TYPES`;
`branchId` = the row's branch). All ten are `tuition`-restricted: its readers
(`app_can_read_audit_category`: owner, branch manager, accountant, sales of the branch) are
exactly the renewal readers, so HR and teachers read none (leaving reasons such as `unhappy` or
`price` are about a family). Keys avoid "note", "link" and "session" (sanitiser).

| Action | Written by | Metadata |
|---|---|---|
| `renewal_rule.saved` | rule editor, one per branch row | `courseId`, `daysBeforeEnd` \| null, `leftThreshold` \| null (= `sessions_left_threshold`), `nextCourseId` \| null, `created` |
| `renewal_rule.deleted` | rule editor, one per branch row | `courseId`, `daysBeforeEnd`, `leftThreshold`, `nextCourseId` (what it was) |
| `renewal.list_viewed` | list page load | `rows`, `filtered` (entity = the branch, or the tenant for several branches, as `lead.list_viewed`) |
| `renewal.created` | sync change `created` | `enrolmentId`, `dueOn`, `dueReason`, `salespersonUserId` \| null, `nextCourseId` \| null |
| `renewal.renewed` | sync change `renewed` (`automatic: true`), staff link (`false`) | `enrolmentId`, `renewedEnrolmentId`, `automatic` |
| `renewal.marked_lost` | staff | `enrolmentId`, `lostReason`, `memoSet` |
| `renewal.reopened` | sync change `reopened` (`automatic: true`, `fromStatus: renewed`), managers (`false`) | `enrolmentId`, `fromStatus` `renewed` \| `lost`, `automatic`, `detachedEnrolmentId` \| null (= the row's `unlinked_enrolment_id` after a manager reopens a renewed one) |
| `renewal.closed` | sync change `closed` | `enrolmentId` |
| `renewal.contacted` | staff | `enrolmentId`, `memoSet`, `taskDone` |
| `renewal.updated` | staff (next course), managers (salesperson) | `enrolmentId`, `fields` (`nextCourseId`, `salespersonUserId`), `nextCourseId`, `salespersonUserId` (values after) |

Sync change `task` keeps writing `follow_up_task.created` (`kind: 'renewal'`, `assignedUserId`,
`dueOn`; no `overdueSince`). A renewal marked renewed by the `enrolment_renewal_match` trigger at
enrolment save has no entry of its own (the enrolment's `enrolment.created` is the record; the row
keeps `renewed_at` and `renewed_enrolment_id`). A task closed by `app_renewal_close_tasks` has no
`follow_up_task.closed` entry (the renewal's own entry covers it).

**Permission resources** (`src/lib/permissions/map.ts`, roles.md):

| Resource | Read | Write | Database |
|---|---|---|---|
| `renewals` | owner all; branch manager, accountant, sales `branch` | owner all; branch manager, sales `branch` | `app_can_read_renewal` / `app_can_write_renewal` |
| `renewal_rules` | as `renewals` | owner all; branch manager `branch` | `app_can_manage_renewal_rule` |
| `renewal_management` (reopen; change the credited salesperson) | owner, branch manager | owner, branch manager | `renewal_guard` (`renewal_reopen_role`, `renewal_salesperson_role`) |

HR and teachers: 403 (audited `permission.denied`) on the list, the rule editor and every action
(AC5). The accountant: list and rules read-only (defaults row 161); every write control hidden and
refused. Sales see every renewal of their branches (the database does not narrow them to their
own); the list's default filter for sales is "mine" (`salesperson = me`), changeable. Add the staff
section `renewals: { action: "read", resource: "renewals" }` to `src/lib/permissions/sections.ts`.

**No new tenant setting.** The rule is per course and branch data (defaults row 61), not a setting.
Leaving reasons are the fixed `renewal_lost_check` list (see Open items: same as lead lost reasons).
Reminder timing (defaults row 3) is #128's.

**Contract for the #127 service** (slice B, `src/features/renewals/`: `service.ts`, `rules.ts`,
`params.ts` (list URL params and cursor), `types.ts`; server actions in
`src/app/staff/renewals/actions.ts` and the course page's actions; the `run()` pattern). Every
function: `authorize()` first (before any lookup), then `withTenant`; the database checks again.
Inputs are zod `strictObject`s; text is trimmed, NFC, whitespace collapsed, empty = absent.

`listRenewals(tx, ctx, params): Promise<{ items: RenewalRow[]; nextCursor: string | null }>`
- `authorize(read, renewals, branch)` for a single branch filter, else `allowedBranchIdsFor(ctx,
  "read", "renewals")` (empty → empty list).
- Params (URL): `branchId?`; `status?` `open` (default: `due` + `reminded`) \| `due` \| `reminded`
  \| `renewed` \| `lost` \| `closed` \| `all`; `salesperson?` uuid \| `me` \| `none`; `courseId?`
  (the enrolment's course); `dueFrom?`, `dueTo?` (on `renewal.due_on`, the day it became due,
  inclusive); `after?` (cursor). Page size 50. A filter value the user cannot see simply matches
  nothing.
- One statement under row security: `renewal r` JOIN `enrolment e` (`r.tenant_id, r.enrolment_id`)
  JOIN `course c` (e's course) LEFT JOIN `student s`, LEFT JOIN `course nc` (`r.next_course_id`),
  LEFT JOIN `app_user sp` (`r.salesperson_user_id`), LEFT JOIN `app_user lc` (`r.last_contact_by`),
  LEFT JOIN LATERAL the newest renewal task (`follow_up_task t WHERE t.renewal_id = r.id ORDER BY
  t.created_at DESC LIMIT 1`; sales see only tasks assigned to them, so the task columns may be
  null for them: show "assigned to someone else" only when `taskVisible` is false and the renewal
  is open). `ORDER BY r.due_on, r.id`; keyset `(r.due_on, r.id) > (cursor)`; index
  `renewal_tenant_branch_status_idx (tenant_id, branch_id, status, due_on)`.
- End date (month courses; shown for every course whose enrolment has one): exactly the sync's
  rule, `coalesce(e.end_date, CASE WHEN c.billing_unit = 'months' THEN (e.start_date +
  make_interval(months => c.month_count))::date - 1 END)`. Put it in one SQL fragment in
  `service.ts` with a comment pointing at `app_renewal_sync` step 3; do not re-derive it in TS.
- Sessions left: after the page query, one call `select * from app_enrolment_sessions_left($ids)`
  for the page's enrolment ids (NULL for month courses). It raises 42501 `sessions_left_role` for
  any role but owner, branch manager, accountant, sales: never reached after `authorize()`.
- `RenewalRow`: `{ id, version, branchId, enrolmentId, studentId, studentCode, studentName,
  courseId, courseName, billingUnit, endOn: string | null, sessionsLeft: number | null,
  sessionsPurchased: number | null, dueOn, dueReason, status, remindersSent, nextCourseId,
  nextCourseName, salespersonUserId, salespersonName, salespersonInactive (not
  app_renewal_assignable at the branch), lastContactAt (ISO UTC), lastContactByName,
  lastContactNote, lostReason, lostNote, renewedEnrolmentId, task: { id, version, status,
  dueOn, assignedUserId, assignedName, outcome } | null, taskVisible: boolean }`.
- Audit `renewal.list_viewed` once per load (`rows`, `filtered`).

Writes (each: lock and read the renewal `FOR UPDATE` under row security; missing → `not_found`;
`version` mismatch → `conflict.stale`; then one `UPDATE renewal ... SET version = version + 1`;
re-read `version`; audit; return `{ version }`):
- `recordRenewalContact(deps, ctx, { renewalId, version, contactedAt?, note?, markTaskDone? })`:
  `authorize(write, renewals, branch)`. Sets `last_contact_at` (default now; a past time allowed,
  never more than 5 minutes ahead: 23514 `renewal_last_contact_future` →
  `renewals.contact_in_future`) and `last_contact_note` (<= 1000; empty keeps NULL);
  `renewal_guard` stamps `last_contact_by`. **This is the "last contact" of the list** (one value:
  the latest contact; the history of contacts is the audit trail). With `markTaskDone`, the open
  renewal task of this renewal (if the caller sees it) is set `done` with `outcome` = the note, in
  the same transaction (sales: only their own task; follow_up_task_guard). The sync gives a renewal
  with a done task no new task, so the UI offers this as an explicit choice, default off. Open
  renewals only (`renewals.not_open`, 409). Audit `renewal.contacted`.
- `markRenewalLost(deps, ctx, { renewalId, version, reason, note? })`: `authorize(write,
  renewals)`. `reason` in `RENEWAL_LOST_REASONS`; `other` requires a note (422
  `renewals.lost_note_required` before the database; 23514 `renewal_lost_check` maps there too);
  missing reason → `renewals.lost_reason_required`. Sets `status = 'lost'`, `lost_reason`,
  `lost_note`; the guard stamps `lost_at` / `lost_by`; `app_renewal_close_tasks` closes the open
  task. Not open → `renewals.not_open`. Audit `renewal.marked_lost`.
- `linkRenewal(deps, ctx, { renewalId, version, enrolmentId })`: staff link a later enrolment by
  hand (`authorize(write, renewals)`). `status = 'renewed', renewed_enrolment_id`. 23514
  `renewal_renewed_enrolment` → 422 `renewals.renewing_enrolment_invalid` (must be a later, not
  cancelled, non-transfer enrolment of the same student at the same branch). Offer only candidates
  from that rule (list the student's later enrolments at the branch). Audit `renewal.renewed`
  (`automatic: false`).
- `reopenRenewal(deps, ctx, { renewalId, version })`: `authorize(write, renewal_management,
  branch)`. From `renewed` or `lost` to `due` (the guard derives `reminded` and clears the fields;
  reopening a renewed one stamps `unlinked_enrolment_id`, which automatic matching then skips).
  42501 `renewal_reopen_role` → `auth.forbidden`; `closed` (final, 23514 `renewal_final`) →
  `renewals.closed`. The next sync gives it a new task. Audit `renewal.reopened` (`automatic:
  false`, `fromStatus`, `detachedEnrolmentId` = the re-read `unlinked_enrolment_id` when
  `fromStatus = 'renewed'`, else null).
- `updateRenewal(deps, ctx, { renewalId, version, nextCourseId?, salespersonUserId? })` (absent
  = unchanged; null clears): next course needs `write renewals` (23514
  `renewal_next_course_branch` → field error `renewals.next_course_not_offered`); the salesperson
  needs `write renewal_management` (23514 `renewal_salesperson` → field error
  `renewals.salesperson_not_eligible`; pickers offer users passing `app_renewal_assignable(user,
  branch)`). Changing the salesperson does not reassign the open task (managers do that on the task,
  follow-ups service, kept separate). Audit `renewal.updated`.

Rules (course detail → "Renewal rule", `rules.ts`):
- `getRenewalRules(tx, ctx, courseId): { billingUnit, branches: [{ branchId, branchName,
  rule: { id, version, daysBeforeEnd, sessionsLeftThreshold, nextCourseId } | null,
  canEdit }] }`: one entry per `course_branch` of the course the caller reads (`read
  renewal_rules`); `canEdit = can(write, renewal_rules, branchId)`. Next-course options per branch:
  active courses offered there (`course_branch`).
- `saveRenewalRule(deps, ctx, { courseId, branchIds: uuid[] (1..n, distinct), daysBeforeEnd,
  sessionsLeftThreshold, nextCourseId, versions?: Record<branchId, number> })`: `authorize(write,
  renewal_rules, b)` for **every** branch first (any refusal → 403, nothing written). AC1 per
  billing unit, checked in the service before the database: `months` → `daysBeforeEnd` required
  (1..365), `sessionsLeftThreshold` must be null; `sessions` → `sessionsLeftThreshold` required
  (1..200), `daysBeforeEnd` optional (fires on an enrolment end date, whichever comes first).
  Errors: `renewals.rule_trigger_required` (422). Then **one row per (course, branch) in one
  transaction**: insert, or update the existing row with its `version` (stale →
  `conflict.stale`); 23514 `renewal_rule_next_course_branch` → field error
  `renewals.next_course_not_offered` naming the branch; 23503 on the `course_branch` FK → 422
  `renewals.course_not_offered`. One `renewal_rule.saved` per row. Existing renewals keep their
  due date and next course (a rule change affects enrolments not yet due).
- `deleteRenewalRule(deps, ctx, { courseId, branchId, version })`: `authorize(write,
  renewal_rules, branchId)`; existing renewals stay. Audit `renewal_rule.deleted`.
- After a successful save, the action may run `syncRenewalsNow` (below) in a **separate**
  transaction so newly reached enrolments appear at once; its failure does not undo the rule.

Sync (`app_renewal_sync`, 0063):
- **Daily job**: new pg-boss queue `renewal.sync` in `src/lib/messaging/queue/queues.ts`
  (`RENEWAL_SYNC_QUEUE`, cron `RENEWAL_SYNC_CRON = "45 0 * * *"` with `RENEWAL_SYNC_TZ =
  "Asia/Ho_Chi_Minh"`, after `tuition.overdue_sync` at 00:30; `QUEUES` entry like the overdue
  sync's: `singleton`, `retryLimit: 1`, `retryDelay: 300`, `expireInSeconds: 1800`,
  `deleteAfterSeconds: 7 days`; no job data). The migrate step creates it from `QUEUES`
  (`scripts/db/pgboss.mts`). Worker: `src/jobs/renewal-sync.ts` modelled on
  `src/jobs/overdue-sync.ts` (`syncRenewalTenant(tenantId)` → `withSystemActor`, `select * from
  app_renewal_sync(null::date)`, audit each returned row in the same transaction, counts only;
  `syncRenewalTenants(ids, onError)` per tenant, a failing tenant logged by class name and the next
  one runs; `TenantNotActiveError` → zeros); register `boss.work` + `boss.schedule` in
  `src/jobs/message-worker.ts`. The call and the audit mapping live in
  `src/features/renewals/sync.ts` (no `server-only`, like `src/modules/records/overdue-sync.ts`)
  so the job and `syncRenewalsNow` share them. Idempotent: a second run the same day changes
  nothing.
- `syncRenewalsNow(deps, ctx)`: owner or branch manager only (`authorize(write,
  renewal_management)` for the branches in scope; the database also refuses sales, 42501
  `renewal_sync_role`), today only (`p_as_of` NULL), their branches only (the function's policies).
  Returns counts per change.
- Audit mapping per returned row: `created` → `renewal.created` (read the row for `dueOn`,
  `dueReason`, salesperson, next course); `renewed` → `renewal.renewed` (`automatic: true`,
  `renewedEnrolmentId` from the row); `reopened` → `renewal.reopened` (`automatic: true`,
  `fromStatus: 'renewed'`, `detachedEnrolmentId: null`); `closed` → `renewal.closed`; `task` →
  `follow_up_task.created` (entity = the task, `kind: 'renewal'`). Actor `system` in the job, the
  user in `syncRenewalsNow`.

**Deadlock rule (binding for the UI and every service).** Never update a `renewal` or its
`follow_up_task` **and** insert an enrolment in the same transaction (e.g. "mark contacted and
enrol", or "link" by creating the enrolment). The renewal row lock is held until commit, where the
deferred `enrolment_renewal_match` waits for the `renewal_sync` advisory lock, while a sync holding
that lock waits for the renewal row: Postgres aborts one as a deadlock. The renewal screen's
"Enrol in next course" opens the normal enrolment form (its own transaction; the trigger then marks
the renewal renewed). Tests that enrol a seeded student (seed students have overdue tuition) turn
`payments.overdue_blocks_enrolment` off inside the test transaction, and run `SET CONSTRAINTS
enrolment_renewal_match IMMEDIATE` when they assert the renewal before commit.

**Leaving reasons and the glossary.** `renewal.lost_reason` codes are the glossary's "Leaving
reason" (`leavingReason`) values one for one: `finished` Học xong, `moved` Chuyển nơi ở, `unhappy`
Không hài lòng, `price` Học phí, `schedule` Lịch học không phù hợp, `other` Khác (`other` needs a
note). i18n keys `renewals.lostReasons.<code>` (ux-content adds them from the glossary). Statuses:
`due` "Đến hạn gia hạn", `reminded` "Đã nhắc", `renewed` "Đã gia hạn", `lost` "Không gia hạn",
`closed` "Đã đóng" are proposals for ux-content; the glossary term for renewal is "Gia hạn".

**Error codes** (`src/lib/errors.ts` + `messages/vi.json`): `renewals.not_open` (409),
`renewals.closed` (409), `renewals.lost_reason_required` (422), `renewals.lost_note_required`
(422), `renewals.contact_in_future` (422), `renewals.renewing_enrolment_invalid` (422),
`renewals.next_course_not_offered` (422), `renewals.salesperson_not_eligible` (422),
`renewals.rule_trigger_required` (422), `renewals.course_not_offered` (422). 42501 from
`renewal_guard` (`renewal_lost_role`, `renewal_reopen_role`, `renewal_salesperson_role`) →
`auth.forbidden` (never reached after `authorize()`; map defensively).

**Tests** (real database, like `tests/db/lead-assignment-service.test.ts`): list by role (owner
both branches; branch manager branch 1; sales branch 2 with `me` default; accountant read-only;
HR and teacher 403 + `permission.denied`), each filter, keyset paging across a page boundary,
sessions left for a session course and end date for a month course (enrolment with and without
`end_date`), task columns hidden from sales for a task assigned to someone else. Contact (with and
without `markTaskDone`; future time refused; stale). Lost (reason required; `other` needs a
note; task closed). Link by hand (valid, earlier enrolment refused). Reopen (manager only;
renewed → `unlinked_enrolment_id` set and the next sync does not re-link that enrolment; sales
403). Next course not offered at the branch. Rules: save for two branches in one call (one row
each, two audit entries); a branch manager naming a branch they do not hold → 403 and nothing
written; month course with a threshold → 422; delete. Sync job: creates renewals and tasks, audit
rows by change, second run no-op, one failing tenant does not stop the next. AC4: saving an
enrolment in the next course marks the renewal renewed (trigger; separate transaction). Playwright
at 375 and 1280 px: sales record a contact and mark lost from the list; a manager edits the rule on
the course page; HR gets 403.

### Migrated: finance report exports get their own audit action (issue #270, `drizzle/0070_finance_report_audit.sql`)

Journal idx 62, tag `0070_finance_report_audit` (`when` 1796766000000, after
`0068_renewal_audit`; snapshot `0070_snapshot.json` chained after `0068_snapshot.json`; 0069 was
claimed by other work). Follow-up of the #168 review (issue #270 item 1). Drizzle-visible: the
audit action list (0068's plus `finance_report.exported`). Hand-written: `app_audit_action_category`
(0068's body plus `finance_report.exported` → `'tuition'`; same signature, IMMUTABLE, grants kept,
no index uses it).

- **Why.** The "Earned and outstanding" (#168) and "Cash collected" (#167) Excel exports wrote
  `ledger.exported` and were told apart from the tuition ledger only by `metadata.report`.
- **Now.** `recordFinanceReportExport` (`src/features/finance-reports/service.ts`) and
  `recordCashExport` (`cash-service.ts`) write `finance_report.exported`: one entry per exported
  branch, entity = the branch, `branch_id` set. Metadata allowlist (`src/lib/audit/metadata.ts`):
  `report` (`earned_outstanding` | `cash_collected`), `month`, `toMonth` (cash only), `rows`,
  `truncated`, `branchCount`. These keys moved off `ledger.exported`, which is the tuition ledger
  only again. Entries written before 0070 keep `ledger.exported` with their `report` key (audit
  history is never rewritten).
- **Restriction.** Tuition, like `ledger.exported`: `AUDIT_RESTRICTED_ACTIONS` and the database
  function agree (`tests/db/audit-restricted.test.ts`), so `audit_log_restricted_read` hides the
  entries from teachers, HR, portal and system contexts.
- **Rollback.** `drizzle/down/0070_finance_report_audit.sql` refuses while `audit_log` holds a
  `finance_report.exported` entry, then restores 0068's `app_audit_action_category` and 0068's
  action list verbatim. No data changes. In tests, `tests/db/rollback-0070.ts` (`ROLLBACK_0070`
  rolls 0077, 0075, 0073 and 0072 back first, then clears 0070's entries and runs its down script; `REAPPLY_0070`
  re-applies `UP_0070`, then `REAPPLY_0072` (`UP_0072`, `UP_0073`, `UP_0075`, then `UP_0077`)): `ROLLBACK_0068` runs it before 0068's down script and
  `REAPPLY_0068` re-applies `REAPPLY_0070` after `UP_0068` (`tests/db/rollback-0068.ts`);
  `ROLLBACK_0067` / `REAPPLY_0067` wrap those, `ROLLBACK_0064` / `REAPPLY_0064` use those, and so
  every older chain rolls back 0077, 0075, 0073, 0072 and 0070 first and re-applies them last. Tested in
  `tests/db/finance-report-audit.test.ts`.
- **Concurrent migration (resolved).** PR #281 (commission statements) also rewrites the audit
  action list and `app_audit_action_category`. This one merged first, so #281's migration was
  renumbered `0072_commission_statements` (idx 63), rechained after `0070_snapshot.json`, takes
  this list and function body verbatim plus its own actions, and its down script restores this
  migration's list and function (see the next section). The comment in `0070_finance_report_audit.sql`
  that calls it "0069" predates the renumbering; merged migration files are not edited.

### Migrated: commission statements (issue #153, `drizzle/0072_commission_statements.sql`)

Journal idx 63, tag `0072_commission_statements` (`when` 1796767000000, after
`0070_finance_report_audit`; snapshot `0072_snapshot.json` chained after `0070_snapshot.json`).
Numbers 0066 and 0069 are retired: this migration first carried 0066, was renumbered to 0069 when
0067 merged first, rechained after 0068 (#127) when that merged first, and renumbered to 0072 when
0070 (#270) merged first (0071 is reserved for the enrolment reports work). A migration that merges
after this one takes a `when` above 1796767000000, the next idx and a snapshot chained after
`0072_snapshot.json`. 0070 replaced the audit action list and `app_audit_action_category` (0068's
plus `finance_report.exported`), so 0072 rebuilds both as the union (0070's plus the statement
family) and its down script restores 0070's definitions verbatim; 0067, 0068 and 0070 replace none
of the guards 0072 replaces, so the down script still restores 0055's guards. Drizzle-visible: the
audit action list (0070's plus
`commission_statement.built`, `.discarded`, `.approved`, `.exported`) and three indexes
(`commission_line_tenant_unfiled_idx` on `(tenant_id, branch_id, sales_user_id, earned_on) WHERE
statement_id IS NULL`, `commission_statement_tenant_branch_month_idx`,
`commission_statement_tenant_draft_month_idx` on `(tenant_id, period_month) WHERE status =
'draft'`). Hand-written: `app_audit_action_category` (0070's, plus the four actions in `commission`),
`commission_statement_guard` (0055's plus the stale-tier check), `commission_line_guard` (0055's
plus row locks on the statements) and `app_commission_build_statements`. No table or column changes: 0055 already had the statement, the
lock and the policies. Rollback `drizzle/down/0072_commission_statements.sql` refuses while a
`commission_statement.*` audit entry exists (tested), restores 0055's two guards, 0070's category and
0070's action list verbatim, and drops the function and indexes; statements and filed lines stay.
Rolling back an older migration in a test rolls 0072 back first (after 0077, the students report,
#169, 0075, sales targets, #150, and 0073, the stored overdue state, #257, which are newer): `ROLLBACK_0072`
(`tests/db/rollback-0072.ts`: `ROLLBACK_0073` (`ROLLBACK_0075` (`ROLLBACK_0077`, then 0075's), then `DOWN_0073`), then
`CLEAR_0072` and `DOWN_0072`; `REAPPLY_0072` = `UP_0072`, then `REAPPLY_0073` (`UP_0073`, then
`REAPPLY_0075`: `UP_0075`, then `UP_0077`)) heads every older chain:
`ROLLBACK_0070` (`tests/db/rollback-0070.ts`) runs it before 0070's own rollback and
`REAPPLY_0070` re-applies `REAPPLY_0072` after `UP_0070`; `ROLLBACK_0068` / `REAPPLY_0068` use those,
and `ROLLBACK_0067` / `REAPPLY_0067` and `ROLLBACK_0064` / `REAPPLY_0064` wrap them, so every
older chain does too. Tested in `tests/db/commission-statements.test.ts`.
Defaults rows 145, 166 and 177-180.

- **Lifecycle.** `draft` (built, rebuilt any number of times, or discarded = deleted, which
  releases its lines) → `approved` (owner only; final). There is no "reopen" (row 178).
- **Build** `app_commission_build_statements(p_branch_id, p_month)` (INVOKER; owner or accountant
  holding the branch, else 42501 `commission_statement_build_role`; month NULL 22004; a month after
  the tenant's current month 22023 `commission_statement_month_future`; an earlier draft at the
  branch 55000 `commission_statement_earlier_draft`; an unfiled line of the branch from an earlier
  month whose salesperson has no statement of that month 55000
  `commission_statement_earlier_month_unbuilt`, DETAIL the earliest such month `YYYY-MM-01`, the
  service answers `commission_statement.earlier_month_unbuilt` with `meta { month, year }`: months
  are built in order, row 178). Creates a draft for each salesperson with lines to file at the
  branch (unfiled, earned in the month, or in an earlier month the salesperson has a statement of:
  late lines of an approved month), locks the month's drafts, files those lines, recomputes the tier from the statement's revenue
  (sum of `base_vnd` on it, row 177) with `app_commission_tier_bonus`, bumps `version`, and returns
  one row per draft with its counts and totals. A salesperson whose month is approved gets nothing:
  late lines of an approved month join the next month's build (rows 166, 178).
- **Total** = sum of the lines' `amount_vnd` + `tier_bonus_vnd`, computed on read (never stored;
  it cannot change after approval because neither part can). May be negative.
- **Approval** is the 0055 update (`status = 'approved'`, owner only, stamped by the guard). 0072 adds
  23514 `commission_statement_tier_stale` when the stored tier is not what the current lines and
  rules give (a line filed by hand or a tier rule changed since the build): rebuild, then approve.
  0072 also redefines `commission_line_guard` (0055's plus `FOR SHARE` on the old and new
  statement rows): a line moving onto or off a statement waits for a concurrent approval of it
  (and the approval for the move), so an approval and a move can no longer both commit. Writers
  lock the statement before its lines (build `FOR UPDATE`, discard `DELETE`).
  "Only after the month has ended" (row 179) is checked by the service, not the database.
- **Access** (0055, unchanged): owner, branch managers and accountants of the branch read
  statements, drafts included; sales their own approved ones; owner and accountant write; HR,
  teachers, the portal and jobs nothing. Permission resources `commission_statements` and
  `commission_statement_approval` (map entries come with the service).
- **Contract** for the service, pages, exports and audit metadata: published with the issue
  (service `src/features/commission-statements/`, pages `/staff/commission/statements`,
  `/staff/commission/statements/[statementId]`, `/staff/commission/approvals`, export routes
  `/api/commission/statements/[statementId]/export?format=xlsx|pdf` and
  `/api/commission/statements/export?month=&branchId=`). Audit metadata allowlists are in
  `src/lib/audit/metadata.ts`.

### Migrated: stored overdue state (issue #257, `drizzle/0073_overdue_state.sql`)

Journal idx 64, tag `0073_overdue_state` (`when` 1796772000000, after `0072_commission_statements`;
snapshot `0073_snapshot.json` chained after `0072_snapshot.json`; 0071 is claimed by other work).
It touches no object 0072 changes, so its down script restores the 0050/0044/0067 bodies and the
0063 policies unchanged; test chains roll it back first (`ROLLBACK_0072` runs `ROLLBACK_0073`). Follow-up of the #118 review: the overdue features scanned every active enrolment.
Drizzle-visible: the table `enrolment_overdue_state`, the key `enrolment_tenant_id_id_branch_id_status_key`
it references and the column `enrolment.created_xact`. No audit action changes.

- **The state.** `enrolment_overdue_state` (slice A, tuition-restricted): one row per enrolment
  with an instalment the allocation rule does not cover; `oldest_unpaid_due_date` = the due date
  of the oldest such instalment (from `app_payment_allocation_rows`, i.e. the one money rule).
  It does not depend on the date or on `payments.overdue_grace_days`, so **overdue as of D** =
  `enrolment_status = 'active' AND oldest_unpaid_due_date < app_tuition_overdue_before(D)`
  (= D − grace days), exactly the test of `app_tuition_overdue_rows`, whose `overdue_since` is
  then the same date. No row = nothing unpaid. `branch_id` and `enrolment_status` follow the
  enrolment through the composite foreign key `(tenant_id, enrolment_id, branch_id,
  enrolment_status)` ON UPDATE / ON DELETE CASCADE (referential actions bypass row security), so
  a status change by any path (an app UPDATE, `app_enrolment_end`) is reflected with no trigger.
  Consequence: `enrolment.status` is now part of a unique key, so a status UPDATE takes the
  stronger row lock (FOR UPDATE) and waits for in-flight inserts of rows that reference the
  enrolment (they hold KEY SHARE until they commit). Partial indexes `(tenant_id,
  oldest_unpaid_due_date, enrolment_id)` and `(tenant_id, branch_id, oldest_unpaid_due_date)`,
  both `WHERE enrolment_status = 'active'`.
- **Row security.** `tenant_branch_isolation`; `restricted_tuition_select` TO `iem_app`
  (`app_can_read_tuition(branch_id)`): owner, branch managers, accountants and sales of the row's
  branch (the fact sits at the enrolment's branch, like every money row of it); HR, teachers,
  portal and the app role as `system` read nothing. `restricted_tuition_owner_all` TO `iem_owner`
  (tuition reader of the branch or the `system` actor) for the definers. The app role has SELECT
  only.
- **Maintenance (no definer changed).** Statement-level AFTER INSERT / UPDATE / DELETE triggers
  (transition tables) on `payment`, `payment_schedule`, `refund`, `transfer_amount` and
  `enrolment_price` call `app_enrolment_overdue_state_sync()` (SECURITY DEFINER), which runs
  `app_enrolment_overdue_state_refresh(ids, false)` for the enrolments the statement touched:
  takes each enrolment's **money lock** (the advisory lock `'payment_schedule:<tenant>:<enrolment>'`
  every money writer already takes, `app_enrolment_money_lock`; re-taking a lock the transaction
  holds adds no lock-table entry), then recomputes in a later statement
  (`app_enrolment_overdue_state_write`; fresh snapshot: whoever held the lock before has
  committed), so the last refresh to commit saw every earlier write. **Enrolments inserted by the
  current transaction take no lock** (`app_xact_wrote(enrolment.created_xact)`): no other
  transaction can see them before commit. `enrolment.created_xact` (xid8) is stamped by the
  trigger `enrolment_stamp_created_xact` on INSERT and kept on UPDATE; NULL for older rows (fails
  closed: locked). `last_write_xact` would not do: it also names a transaction that only updated
  an older, visible enrolment. Why: advisory locks share the lock table
  (`max_locks_per_transaction` × connections, 6,400 entries by default); an enrolment import of
  up to 10,000 rows fires the `enrolment_price` trigger per 500-row batch and would otherwise hold
  one lock per enrolment until commit ("out of shared memory"). Bulk writes on **existing**
  enrolments still hold one lock per enrolment, as before 0073 (the payment import and its undo
  take them themselves; the per-enrolment sync is capped at 1000 ids per call). Covers recording, voiding, correcting and importing payments,
  import undo, schedule edits, refunds, transfers, pauses (they change schedules or end
  enrolments) and price revisions. A signed-in caller must read tuition at the branch (always
  true for a money writer); otherwise 42501 `enrolment_overdue_state_rights`. A status change
  racing the insert fails the foreign key; the refresh retries (3 times).
- **Per-enrolment task sync (AC1).** `app_follow_up_overdue_sync_enrolments(ids uuid[])`
  (SECURITY DEFINER, EXECUTE for `iem_app`): the rules of `app_follow_up_overdue_sync`
  (`app_follow_up_overdue_apply`, internal) for those enrolments only, as of today: closes the
  open overdue task of an enrolment no longer overdue, opens one when it is overdue again (a
  void). No scan, no tenant lock: it waits only for those enrolments' money locks, which the
  payment command in the same transaction holds. Callers: owner, branch manager, accountant,
  **sales** (42501 `follow_up_sync_role` otherwise) or `system`; ids of another tenant, outside
  the caller's branches or tuition write are ignored; at most 1000 (54000). Returns task ids and
  changes only. The owner-role `follow_up_task` policies (`follow_up_task_owner_select`,
  `_owner_update`, new `_owner_insert`) also admit an overdue task at a branch where the caller
  writes tuition, so a salesperson's sync closes a task assigned to someone else; the app role
  keeps the 0050 policies (`follow_up_task_insert` now applies TO `iem_app`; staff still never
  insert an overdue task, `follow_up_task_app_insert` / `follow_up_task_kind`).
- **The daily job stays the full reconciler.** `app_follow_up_overdue_sync(as_of)` (same
  signature, rights and result) (1) compares the state of every active enrolment in scope with
  the rule and refreshes the ones that differ (try-lock), then (2) takes the candidates from the
  state (overdue without an open or same-date done task; open tasks the state no longer shows as
  overdue), try-locks their money locks and applies the rules with the rule's figures. The
  tenant-wide advisory lock `'follow_up_overdue:<tenant>'` is gone. The job never waits for a
  payment (a locked enrolment is skipped: its writer or the next run handles it); a payment waits
  for the job only when the job is deciding that same enrolment, until the job commits.
- **Readers.** `app_tuition_overdue_page(branch_ids, min_days, max_days, after_since,
  after_enrolment_id, limit 1..1000)` (invoker, EXECUTE for `iem_app`): one keyset page of the
  overdue list, oldest unpaid due date then enrolment id, candidates from the state, figures from
  `app_tuition_overdue_rows` for the page's rows only; sales only enrolments with a non-closed
  overdue task they see; 22023 `tuition_overdue_page` on bad input. `app_tuition_overdue_before(as_of)`
  (invoker): the cut-off date. `app_tuition_ledger_rows` accepts the status `'overdue'` (a row
  matches when its tuition status is listed OR `'overdue'` is listed and it is overdue today, from
  the state); `app_tuition_ledger` (dropped and recreated, same arguments and grants) returns two
  more columns, `overdue_vnd` and `overdue_since` (the rule, page rows only; NULL when nothing is
  overdue). `app_tuition_ledger_totals` follows the filter.
- **App contract.** `syncOverdueFollowUpsFor(tx, ids)` (`src/modules/records/overdue-sync.ts`,
  chunks of 1000); `syncOverdueAfterPayment(deps, ctx, enrolmentIds)` and
  `runThenSyncOverdue(deps, session, command, enrolmentIds(value), opts)` /
  `syncOverdueSafely(...)`, `inputEnrolment(input)` (`src/features/follow-ups/after-payment.ts`):
  the student Server Actions pass the enrolments each command changed (record, void, correct,
  refund request and decision, both enrolments of a transfer, a saved payment schedule, a pause
  and its end change, cancellation or early end; marking a student as left changes no enrolment
  and syncs nothing); the payment import's repository syncs the imported (and undone)
  enrolments. Audited as before (`follow_up_task.created` / `.closed`, actor the user).
  `listOverdue` pages through `app_tuition_overdue_page`; `listOverdueFigures` takes its candidates
  from the state. Ledger: filter value `overdue` (`LEDGER_STATUS_FILTERS` in `src/db/schema.ts`,
  also allowed in the `ledger.exported` metadata), `TuitionLedgerRow.overdueVnd` /
  `overdueSince`, two export columns ("Số tiền quá hạn", "Quá hạn từ ngày", from the overdue list's
  copy).
- **Backfill.** The migration writes the state of every enrolment of every tenant as the `system`
  actor with `app_enrolment_overdue_state_write` (no money locks: one per enrolment of every
  tenant would overflow the lock table). Safe because the `CREATE TRIGGER` statements earlier in
  the same transaction hold SHARE ROW EXCLUSIVE on the five money tables until commit, so no money
  write runs meanwhile (FORCE RLS lifted on `tenant` only to list tenants, same transaction).
- **Rollback.** `drizzle/down/0073_overdue_state.sql` drops the triggers, the new functions, the
  owner insert policy, the table, the key and `enrolment.created_xact` with its stamp trigger,
  and restores verbatim `app_follow_up_overdue_sync` (0050), `app_tuition_ledger` (0044), `app_tuition_ledger_rows` (0067) and the `follow_up_task`
  policies (0050, 0063). The state is derived: nothing is lost; tasks changed stay as they are.
  Roll the app back first (it calls the new functions). Verified: the catalog (functions, grants,
  policies, constraints, triggers, relations) after down equals main's before 0073, and up again
  equals 0073's. In tests, `tests/db/rollback-0073.ts`: `ROLLBACK_0073` runs `ROLLBACK_0075` (sales targets,
  #150, newer; it runs `ROLLBACK_0077`, students report, #169, first) before `DOWN_0073`, and
  `REAPPLY_0073` re-applies `UP_0073`, then `REAPPLY_0075` (`UP_0075`, then `UP_0077`);
  `ROLLBACK_0072` runs `ROLLBACK_0073` first and `REAPPLY_0072` re-applies `REAPPLY_0073` last;
  `ROLLBACK_0070` / `REAPPLY_0070` and `REAPPLY_0068` use those.
- **Tests.** `tests/db/overdue-state.test.ts` (as `iem_app` per role, branch and tenant B, and
  the owner role): the state equals the rule for every enrolment of both tenants as seeded and
  after a battery of writes (schedules, payments by owner, sales and accountant, voids,
  corrections, an approved refund releasing value, a transfer, status changes, three grace
  settings); the job repairs a tampered state; row security; no app writes or internal calls; the
  per-enrolment sync (sales closing a task assigned to someone else, a void reopening, rights,
  limits); page = rule over every enrolment, keyset, buckets, branches, sales; ledger filter and
  columns = rule; concurrency (no tenant lock, the job skips a locked enrolment without waiting,
  a payment does not wait for the job except on the enrolment it is deciding); rollback round
  trip; lock-table use (an import of 1,500 enrolments with prices holds no advisory lock per
  enrolment, a payment holds one money lock per enrolment, the backfill takes none). Unit tests:
  `src/app/staff/students/actions.test.ts` (which actions sync which enrolments).
  `tests/db/tuition-definers.test.ts` lists the two new definers that may run as `system`.

### Migrated: sales targets (issue #150, `drizzle/0075_sales_targets.sql`)

Journal idx 65, tag `0075_sales_targets` (`when` 1796773000000, after `0073_overdue_state`;
snapshot `0075_snapshot.json` chained after `0073_snapshot.json`). 0074 is not used here (it was
#169's number then; that migration is now 0077, chained after this one). A
migration that merges after this one takes a `when` above 1796773000000, the next idx and a
snapshot chained after `0075_snapshot.json`. No table or column
changes: 0055 already created `sales_target` (a NULL `sales_user_id` is the branch target; one row
per branch, month and person, `UNIQUE NULLS NOT DISTINCT`; `month` is the first day; revenue
0..999 999 999 999 VND and enrolments 0..100 000, either may be NULL but not both), its policies
and the setting `sales.targets_branch_manager_edit`. Drizzle-visible: the audit action list (0072's
plus `sales_target.set`, `sales_target.cleared`). Hand-written: `app_audit_action_category`
(0072's plus the two actions in `commission`) and `sales_target_guard` (0055's, but a target's
person must be the owner or a `sales` / `branch_manager` user assigned to the branch, as for lead
assignment; 0055 accepted any role; checked on insert only, 23514 `sales_target_user`). Rollback
`drizzle/down/0075_sales_targets.sql` refuses while a `sales_target.*` audit entry exists, restores
0055's guard, 0072's category and 0072's action list verbatim; targets stay. `ROLLBACK_0075`
(`tests/db/rollback-0075.ts`) runs `ROLLBACK_0077` (students report, #169, the newer migration
that rebuilds the list and function on top of 0075's) first, and `REAPPLY_0075` re-applies
`UP_0075`, then `UP_0077`: `ROLLBACK_0073` runs `ROLLBACK_0075` first and `REAPPLY_0073`
re-applies `REAPPLY_0075` after `UP_0073`; `ROLLBACK_0072` / `REAPPLY_0072` use those (0077,
0075, 0073, then 0072), and `ROLLBACK_0070` / `REAPPLY_0070` use those. 0073 changes no audit
action, so 0075's list and category stay 0072's plus the two actions, and its down script
restores 0072's (= 0073's) definitions.
Tested in `tests/db/sales-targets.test.ts`. Defaults rows 34, 67, 141, 186-188.

- **Read** (0055, unchanged; `app_can_read_commission`): owner all, branch managers and accountants
  their branches (the accountant per `roles.md`, row 186, though the issue listed it as denied),
  sales only their own rows (never the branch target or a colleague's), HR, teachers, the portal and
  jobs nothing.
- **Write** (0055, unchanged; `app_can_set_sales_target`): the owner; a branch manager of the
  branch only while `sales.targets_branch_manager_edit` is on (a non-boolean value reads as off).
  Not the accountant, sales or the system actor. Insert, update of the two figures plus `version`,
  delete; branch, month and person never change. `updated_by` is stamped by the guard.
- **Branch total** (row 67): the branch row when set, per figure; otherwise the sum of the
  people's targets at the branch for that figure (computed by the service, never stored).
- **Targets feed nothing**: no database function reads `sales_target` (tested); commission, tier
  bonus (0057) and statements (0072) use revenue only.
- **Actual so far** (row 188): revenue from `getCommissionSummary` (sum of `base_vnd` per salesperson
  and branch for the month, read as the caller); enrolments not shown yet.
- **Audit**: `sales_target.set` / `sales_target.cleared`, restricted as commission (owner, branch
  managers and accountants of the target's branch). Metadata allowlists in `src/lib/audit/metadata.ts`.

### Contract: sales dashboard (issue #164, no migration)

No schema change: every figure comes from tables and functions that already exist, read as the
caller, so row-level security limits each role exactly as on the commission, targets and lead
screens. Slice D owns the module `src/features/sales-dashboard/` (service, access, params) and the
page `/staff/commission/dashboard`. It reads other modules only through their functions:
`listSalesTargets` (targets, #150), `getCommissionSummary` (revenue, pending count, #152) and
`app_sales_leaderboard` (0055 §12); the lead and commission-line counts are its own read-only
queries on slice D tables. Defaults rows 34, 68, 140, 141, 186-190.

- **Permission**: new resource `sales_dashboard` (read: owner all, branch managers and accountants
  their branches, sales `own`; no write; in `OWN_ROWS_FORBIDDEN`), section `commission/dashboard`,
  nav item after `commission`. HR and teachers get an audited 403. The rank list keeps using
  `sales_leaderboard` (sales `branch`).
- **Revenue**: `getCommissionSummary` (sum of `base_vnd`, row 188). **Enrolments** (row 189): a
  salesperson's enrolment counts in the month of their first non-voided `payment` line on it, at
  the line's branch, filtered by the setting `sales.enrolment_target_counts` (`new_and_renewal` |
  `new_only`, TypeScript only). Branch totals are the sum of the people's figures (an enrolment that
  changed salesperson between payments may count once for each; accepted). **New against renewal**:
  the same lines by `enrolment_kind` (counts) and all lines of the month by `enrolment_kind`
  (revenue). Commission lines are what the caller may read (`restricted_commission_select`), so a
  salesperson's figures equal the manager's view of the same person.
- **Pipeline**: `lead` by `stage` for the person (`assigned_user_id`), open stages now, `enrolled` /
  `lost` with `stage_changed_at` in the month; stages the center does not use are hidden unless they
  hold leads (`enabledStages`). **Conversion by source**: leads created in the month (UTC bounds of
  the local month) per `lead_source_id`, with how many are now `enrolled` and `lost`.
- **Rank**: `app_sales_leaderboard(month, branches)`; it already returns `revenue_vnd` NULL to
  sales. The service never adds another person's amount to a sales payload.
- **Indexes**: existing ones cover every path (`commission_line_tenant_branch_earned_idx`,
  `_tenant_enrolment_idx`, `_tenant_payment_kind_key`; `lead_tenant_branch_stage_idx`,
  `lead_tenant_assigned_user_idx`). If conversion by `created_at` gets slow on large centers, a
  later migration adds `lead (tenant_id, branch_id, created_at)`.
- **Audit**: viewing is not audited (no personal record is opened; commission screens are not
  either); refusals are, by the entry point.

### Migrated: students report and student_leaving (issue #169, `drizzle/0077_student_leaving.sql`)

Journal idx 66, tag `0077_student_leaving` (`when` 1796776000000, after
`0075_sales_targets`; snapshot `0077_snapshot.json` chained after `0075_snapshot.json`).
First numbered 0071 (chained after 0070); renumbered 0074 when 0072 (#153) merged first, and
rechained after 0073 (#257), which changes neither the audit action list nor
`app_audit_action_category`; renumbered 0077 (0071 and 0074 are retired numbers) and rechained
after 0075 (sales targets, #150), which merged first and adds the `sales_target` family to
both. So 0077 builds on 0075's list and function (the union of both) and its down script
restores 0075's verbatim. A migration that lands
after this one and changes the audit action list or `app_audit_action_category` rechains after
it, as a union of both. Drizzle-visible: the table `student_leaving`, the index
`enrolment_tenant_branch_start_idx` (tenant, branch, start_date) and the audit action list (0075's
plus the two actions below). Hand-written: row security, the trigger, the category function
(0075's plus the two actions) and the backfill. Rollback `drizzle/down/0077_student_leaving.sql`
refuses while `audit_log` holds a `student_report.*` entry, then restores 0075's category function
and action list verbatim and drops the triggers, the function, the table and the index (the
leaving dates are lost). Rolling back 0075 or older in a test rolls 0077 back first
(`ROLLBACK_0077` in `tests/db/rollback-0077.ts`; `ROLLBACK_0075` runs it before 0075's own
rollback and `REAPPLY_0075` re-applies `UP_0077` after `UP_0075`; `ROLLBACK_0073` /
`REAPPLY_0073` wrap those, `ROLLBACK_0072` / `REAPPLY_0072` wrap those, and `ROLLBACK_0070` /
`REAPPLY_0070` and `ROLLBACK_0068` / `REAPPLY_0068` use those, so every older chain does too).
Tested in `tests/db/student-leaving.test.ts`.

**Why a table.** `student` says whether a student has left and why, not when, and coming back
clears the reason. A monthly leavers figure needs the date and must not change when somebody
returns, so every leaving is a row, written by the database whichever screen changed the status
(profile edit, the leave question after a refund, an enrolment that brings a student back, an
enrolment import and its undo).

**`student_leaving`** (slice A; branch-scoped): `branch_id` (the student's branch when they left),
`student_id`, `leaving_reason` (NULL = none recorded), `left_at`, `returned_at` (NULL = still
left), `returned_xact`, `seq` (bigint identity: write order). At most one open row per student
(`student_leaving_tenant_student_open_key`). Written only by `app_student_leaving_track()`
(SECURITY DEFINER as `iem_owner`, triggers `student_leaving_track_insert` /
`student_leaving_track_update` on `student`), in the writer's context: a move to `left` opens a row
at the student's branch now (INSERT bound by the tenant and branch policy); a reason change while
left updates the open row; leaving `left` closes it (`returned_at`, `returned_xact`). A row never
changes branch, but the student can (a branch transfer of an active enrolment while `left`,
`app_transfer_enrolment`, does not look at the status), so the UPDATEs must reach the open row at
any branch of the tenant: two permissive policies `TO iem_owner`, `student_leaving_writer_read`
(SELECT) and `student_leaving_writer_update` (UPDATE), are tenant-only and apply only inside a
trigger (`pg_trigger_depth() > 0`) while `current_setting('app.student_leaving_writer', true) =
'on'`, which the function turns on around each of its UPDATEs and puts back right after
(allowlisted in `BRANCHLESS_PERMISSIVE_POLICIES`, `tests/db/catalog.ts`). The setting is not a
security boundary (any session can set it); the role is: the policies never apply to `iem_app`
(which has no UPDATE grant either), the only owner-role code that writes `student_leaving` is
this trigger, which only touches rows of the student the caller just updated under `student`'s
own row security, and the tenant predicate always holds. The setting and the trigger depth only
keep another owner-role definer outside a trigger at the caller's branches (review B1 and S1 on
PR #284; regression tests in `tests/db/student-leaving.test.ts`, including an import undo by a
user of the new branch). Times are `clock_timestamp()`; "the last leaving" is ordered
by `left_at`, then `seq`, never by the random `id`; a student
INSERTed with `import_job_id` set and status `left` gets no row (defaults row 44: the day is
unknown); an enrolment import's undo (the job's `undone_xact` is the current transaction and the
student is on one of its rows) reopens the row the commit closed and writes no new one. The app
has SELECT only. Read by `app_can_see_student_records()` roles of the row's branch (owner, branch
manager, accountant, sales); HR, teachers, the portal and jobs read nothing. A deleted student
takes their rows along. Backfill: students `left` now whose move to `left` is in the audit log
(latest `student.updated` with `statusTo = left`) get one open row at that time; the others (left
by import, or before the audit log) get none. Seed: the seeded leaver is at branch 2; a branch-1
student leaves and comes back during the seed, so each branch has a row.

**Audit** (`tuition`-restricted, like `renewal.*`: the readers are the report's readers, and
leaving reasons are about a family; entity = the branch, always: one entry per branch of the
query, never a tenant-level entry, see the Excel paragraph below).

| Action | Written by | Metadata |
|---|---|---|
| `student_report.list_viewed` | each load of a drill-down list, one entry per branch of the query | `kind` (`new` \| `renewal` \| `returning` \| `left`), `month` (absent = whole range), `leavingReason` (leavers only; `none` = no reason), `rows` (this branch's rows), `branchCount` |
| `student_report.exported` | each Excel download, one entry per branch exported | `month` (first), `toMonth` (last), `rows` (list rows of this branch), `truncated`, `branchCount` |

The summary page itself (counts only) is not audited.

#### Contract for the builder (Reports > Students)

No other schema change and no definer: every query runs as the caller inside `withTenant`, under
row security. Nothing in the report is money (no price, payment, discount or commission), so
"sales without amounts" (AC4) is met by the report as a whole: sales get the same page, lists and
file for their branches (defaults row 184). Do not add any amount, even in the file.

**Permission.** New resource `student_reports` in `src/lib/permissions/map.ts`:
`read: OFFICE` (owner all; branch manager, accountant, sales their branches), `write: {}`; section
`"reports/students": { action: "read", resource: "student_reports" }` in `sections.ts`; a line in
`roles.md`. HR and teachers: audited 403 on the page, the lists and the export (AC4). Branch scope
as the cash report: `?branch=` must be one of the user's branches (403 otherwise; malformed = 422
on the export), "all" = the user's branches (`branchScopeFromSelection`). Row security backs it
(`student`, `student_leaving`, `renewal`, `transfer_amount` are not readable by HR or teachers);
`enrolment` is readable by HR and teachers, so the 403 is the check for them, tested.

**Files** (slice A, `src/features/student-reports/`): `params.ts` (reuse `parseCashParams`,
`monthsBetween`, `monthBounds`, `reportMonths`: range of months, default the current month and
the five before, at most 24 months back), `service.ts`, `export.ts`, `labels.ts`; page
`src/app/staff/reports/students/page.tsx` (summary) and `.../students/list/page.tsx` (drill-down);
route `GET /api/reports/students/export?from=YYYY-MM&to=YYYY-MM[&branch=<uuid>]`.

```ts
export type StudentReportQuery = { branchIds: string[]; from: string; to: string }; // YYYY-MM
export type LeavingReasonKey = LeavingReason | "none";
export type StudentReportFigures = {
  newCount: number; renewalCount: number; returningCount: number;
  leftCount: number; leftByReason: Record<LeavingReasonKey, number>;
};
export type StudentReportRow = StudentReportFigures & { branchId: string; branchName: string; month: string };
export type StudentReport = {
  months: string[];
  rows: StudentReportRow[];                       // every branch x month, zero-filled
  combined: (StudentReportFigures & { month: string })[]; // per month, all branches in the query
  total: StudentReportFigures;                    // the whole range, all branches
};
export async function getStudentReport(tx: Tx, ctx: StaffContext, q: StudentReportQuery): Promise<StudentReport>;

export type StudentReportListQuery = StudentReportQuery & {
  kind: StudentReportKind;          // "new" | "renewal" | "returning" | "left" (src/db/schema.ts)
  month?: string;                   // one month of the range; absent = whole range
  leavingReason?: LeavingReasonKey; // kind "left" only
};
export type StudentReportEnrolmentItem = {
  kind: "new" | "renewal" | "returning"; month: string; branchId: string; branchName: string;
  studentId: string; studentCode: string | null; studentName: string | null; // null: not visible (moved branch)
  enrolmentId: string; courseName: string; startDate: string; salespersonName: string | null;
};
export type StudentReportLeaverItem = {
  kind: "left"; month: string; branchId: string; branchName: string;
  studentId: string; studentCode: string | null; studentName: string | null; // null: not visible (moved branch)
  leftOn: string; leavingReason: LeavingReason | null; returnedOn: string | null;
};
export const STUDENT_REPORT_LIST_PAGE_MAX = 200;
export const STUDENT_REPORT_EXPORT_MAX = 5000;
export async function listStudentReportItems(tx: Tx, ctx: StaffContext, q: StudentReportListQuery, max?: number):
  Promise<{ items: (StudentReportEnrolmentItem | StudentReportLeaverItem)[]; truncated: boolean }>;
export async function recordStudentReportListView(tx: Tx, ctx: StaffContext, q: StudentReportListQuery, rows: number, request?: AuditRequest): Promise<void>;
export async function buildStudentReportFile(tx: Tx, ctx: StaffContext, q: StudentReportQuery, labels: StudentReportExportLabels, request?: AuditRequest, now?: Date): Promise<{ bytes: Uint8Array; fileName: string }>;
```

**Definitions** (tenant calendar; `$start` / `$end` = first day of `from` / first day after `to`;
`$tz` = `tenant.time_zone`):

- *Enrolments counted*: `enrolment` at a branch of the query, `status <> 'cancelled'`,
  `start_date >= $start and start_date < $end` (month = `to_char(start_date, 'YYYY-MM')`), and not
  the new side of a transfer: `not exists (transfer_amount ta where ta.enrolment_id = e.id and
  ta.direction = 'in')` (the `in` row is at the new branch and readable by every report role; the
  `transfer` row is only at the old branch, so do not use it). Count enrolments, not students.
- *Renewal* (Gia hạn): a counted enrolment that is `renewed_enrolment_id` of a `renewal` with
  `status = 'renewed'` (the #127 list's meaning, defaults row 158; month = the new enrolment's start
  month, not `renewed_at`).
- *Returning* (other re-enrolment): not a renewal, and the student has another enrolment that is
  not cancelled and comes earlier in the commission's order (the "renewal" test of
  `app_commission_enrolment_kind`, defaults row 140): `(o.start_date, o.created_at, o_first_paid,
  o.id) < (e.start_date, e.created_at, e_first_paid, e.id)`, where `first_paid` is the earliest
  `payment.created_at` of the enrolment's desk payments (`import_job_id IS NULL`), voided ones
  included, `'infinity'` when it has none (0083, #290; was `(start_date, created_at, id)` in 0055
  and 0077).
- *New* (Ghi danh mới): every other counted enrolment. New + renewal + returning = enrolments counted.
- *Leavers* (Nghỉ học): `student_leaving` rows of the query's branches with
  `left_at >= ($start::timestamp at time zone $tz) and left_at < ($end::timestamp at time zone $tz)`;
  month = `to_char(left_at at time zone $tz, 'YYYY-MM')`. Per branch and month a student counts
  once, with the reason of their last leaving that month (`distinct on (branch_id, month,
  student_id) ... order by left_at desc, seq desc`). A student who came back still counts in the month they
  left (defaults row 182); the list shows the return date. Reason NULL is the column "none"
  (Chưa ghi lý do). Imported leavers have no row and never count (defaults row 183).
- *Branch*: the enrolment's `branch_id`; the leaving row's `branch_id` (the student's branch on the
  day they left). Combined = sum of the branch rows (a student can only be in one branch's leavers
  for one leaving).
- *Drill-down*: same filters; enrolments ordered by start date, branch, student name; leavers by
  `left_at`, `seq`. Names come from `student` by a left join, for leavers **and enrolments**
  (amended after review of PR #284: an enrolment stays at the branch where it was sold, while a
  branch transfer moves the student, so a counted enrolment's student can be at a branch the user
  does not hold). `studentCode` / `studentName` are then null: the screen shows
  `studentReport...notVisible` ("Hồ sơ ở chi nhánh khác"), the Excel file leaves both cells empty
  (as for leavers); the row still counts.
  No fallback to `student_former_branch`, which only finance roles read. The leaving note is not shown (the profile has it). Course name from `course`,
  salesperson from `app_user.full_name` (enrolment's `salesperson_user_id`). Each list load writes
  `student_report.list_viewed`.

**Excel** (`buildStudentReportFile`, `xlsx` helper as the cash report; texts from the i18n file):
sheet 1 *Tổng hợp*: Tháng, Chi nhánh, Ghi danh mới, Gia hạn, Quay lại học (returning), Nghỉ học
(total), then one column per reason in `LEAVING_REASONS` order and Chưa ghi lý do; rows per month
and branch, a combined row per month when more than one branch, a range total. Sheet 2 *Ghi danh*
(glossary `studentReportSheets`, `newEnrolments`, `returningStudents`; enrolment = Ghi danh, Q5):
Tháng, Chi nhánh, Loại (new/renewal/returning), Mã học viên, Họ tên, Khóa học, Ngày bắt đầu,
Nhân viên tư vấn. Sheet 3 *Nghỉ học*: Tháng, Chi nhánh, Mã học viên, Họ tên, Ngày nghỉ, Lý do,
Ngày quay lại. Lists capped at `STUDENT_REPORT_EXPORT_MAX` each (`truncated` in the audit). File
name `hoc-vien-<from>[-<to>]-<yyyymmdd>.xlsx`. One `student_report.exported` per branch exported,
in the transaction that reads the data; response `private, no-store`. An export over an empty
branch scope (nothing read, an empty file) writes **no** entry, as the tuition ledger export (§4
"ledger"): these actions are `tuition`-restricted, and under `0034` an entry without a branch is
readable by the tuition readers of every branch, so the report never writes one (decided on the
review of PR #284, which suggested a tenant-level entry). For the same reason
`student_report.list_viewed` over several branches is written **once per branch of the query**
(entity = that branch, `rows` = that branch's rows, plus `branchCount`), not as one tenant entry
(amended; the builder implements both).

**Indexes used**: `enrolment_tenant_branch_start_idx` (0077), `enrolment_tenant_student_idx`,
`renewal_tenant_renewed_enrolment_idx`, `transfer_amount_tenant_enrolment_idx`,
`student_leaving_tenant_branch_left_at_idx` (0077).

**Tests the builder adds**: unit (params, figures model, export sheets, labels); DB (definitions:
new / renewal / returning / cancelled / transfer-in excluded, month boundaries in the tenant time
zone for leavers, a returned leaver still counted, distinct per student, reason `none`); role
matrix (owner, branch manager, accountant, sales of the branch: 200; HR, teacher: 403 audited;
another branch: 403); sales and the accountant see the same numbers as the owner for the same
branch; tenant isolation; Playwright at 375 and 1280 px (summary, drill-down, download).

### Migrated: promotion setup (issue #110, `drizzle/0079_promotions.sql`)

Journal idx 67, tag `0079_promotions` (`when` 1796779000000, after `0077_student_leaving`;
snapshot `0079_snapshot.json` chained after `0077_snapshot.json`). 0078 is not used here. A
migration that merges after this one takes a `when` above 1796779000000, the next idx and a
snapshot chained after `0079_snapshot.json`; if it changes the audit action list,
`app_audit_action_category` or `app_can_read_audit_category`, it rebuilds them as the union with
0079's. No table or column changes: 0051 already created `promotion`, `promotion_branch`,
`promotion_course`, their policies (see "Migrated: leads, lead sources and promotions") and the
usage counter. Drizzle-visible: the audit action list (0077's plus the five `promotion.*`
actions). Hand-written: the audit family `promotion`, three read helpers and the fee check.
Rollback `drizzle/down/0079_promotions.sql` refuses while a `promotion.*` audit entry exists,
restores 0077's action list and category function and 0034's `app_can_read_audit_category`
verbatim, and drops the helpers and triggers; promotions stay. `ROLLBACK_0077`
(`tests/db/rollback-0077.ts`) now runs `ROLLBACK_0079` first and `REAPPLY_0077` re-applies
`UP_0077`, then `UP_0079`; `REAPPLY_0075` uses `REAPPLY_0077`, so every older chain rolls 0079
back first and re-applies it last. Tested as `iem_app` in `tests/db/promotions.test.ts` (0051's
role matrix stays in `tests/db/leads-promotions.test.ts`). Defaults rows 33, 36, 56, 126, 191-193.

**How each #110 acceptance criterion is held.**

| AC | Where |
|---|---|
| 1 Form fields | `promotion` columns (0051): `name`, `discount_type` + `percent_bp` (basis points, 1-10000) or `amount_vnd`, `all_courses` or `promotion_course` rows, `promotion_branch` rows, `valid_from` / `valid_to` (inclusive, tenant zone), `combinable`, `usage_limit` (NULL = none). "All branches" = one row per branch existing at save time (defaults row 126: a branch opened later is not added); "all courses" = `all_courses = true` (courses added later are included). The screen shows "all branches" when the rows cover every open branch |
| 2 Percent > 100, amount > a course's fee | percent: 0051's `promotion_value_check` (23514). Amount: deferred constraint triggers `promotion_amount_within_fees` (below), 23514 `promotion_amount_over_fee` |
| 3 Disappears when expired or used up | `app_promotions_applicable` filters on `app_promotion_state(...) = 'active'`; 0051's `enrolment_discount_guard` refuses the same cases when a line is saved (`enrolment_discount_promotion_unavailable`, `enrolment_discount_usage_limit`). Nothing is stored or scheduled: the state is computed from today's date in the tenant zone |
| 4 Branch manager drafts, owner activates | 0051's policies: insert/update `WITH CHECK` owner, or branch manager with `status = 'draft'`; `app_can_manage_promotion` lets a branch manager touch only a draft whose branches are all theirs; branch rows only at their own branches. Activation and withdrawal (`status` to `active` / `withdrawn`) are owner-only (42501 otherwise) |
| 5 List with state and times used | `app_promotion_state(status, valid_from, valid_to, usage_limit, times_used, app_tenant_today())` per row; `times_used` is the database's counter (0051) |
| 6 Sales active only; HR and teachers nothing; accountant read only | 0051's `app_can_read_promotion`: sales never read drafts, HR, teachers, the portal and jobs read nothing, the accountant has no write policy. "Active only" for sales: the list service shows sales `app_promotions_applicable` rows (state `active` today) only; see "Sales and non-draft promotions" below |
| 7 Audit | `promotion.created`, `promotion.updated`, `promotion.activated`, `promotion.withdrawn`, `promotion.deleted`, family `promotion` (owner only) |

**Read helpers (all `SECURITY INVOKER`, granted to `iem_app`).**
- `app_tenant_today() → date`: today in the current center's `time_zone`; NULL without a tenant.
  Generic (not promotion-specific); use it wherever "today for the center" is needed in SQL.
- `app_promotion_state(status text, valid_from date, valid_to date, usage_limit int, times_used int, today date) → text`
  (IMMUTABLE): `draft`, `withdrawn`, then for `active` rows `expired` (today > valid_to),
  `used_up` (times_used >= usage_limit), `scheduled` (today < valid_from), else `active`. NULL
  when status or today is NULL. Values = `PROMOTION_STATES` (`src/db/schema.ts`, tested).
- `app_promotions_applicable(branch_id uuid, course_id uuid DEFAULT NULL)` →
  `(promotion_id, name, kind, discount_type, percent_bp, amount_vnd, all_courses, combinable,
  valid_from, valid_to, usage_limit, times_used)`: promotions whose state is `active` today,
  offered at the branch, and for the course (or `all_courses`; NULL course = any course). Empty
  for a branch outside the caller's branches, and for every role that reads no promotion. All
  kinds are returned (`sibling` and `early_renewal` carry conditions #112 checks). Order: ending
  soonest, then name. **#111's price calculator lists offers only through this function**; the
  discount guard re-checks the same rule when the line is saved, so a promotion that expires or is
  used up between quote and save is refused there.

**Fee check (#110 AC2).** `app_promotion_check_fees()` behind three constraint triggers named
`promotion_amount_within_fees` (`DEFERRABLE INITIALLY DEFERRED`): on `promotion` (only when
`discount_type = 'amount'`) AFTER INSERT, and AFTER UPDATE only when `discount_type`,
`amount_vnd` or `all_courses` really changes (OLD compared with NEW, because the services SET
every column) or `status` moves into `active`; AFTER INSERT on `promotion_branch` and on
`promotion_course`. Withdrawal and edits of other fields (name, dates, usage limit, combinable)
of a promotion never run it, so a promotion whose course fee was cut below its amount can still
be renamed, re-dated or withdrawn (defaults row 193). At
commit it refuses (23514, `promotion_amount_over_fee`, DETAIL `course_id=<uuid> branch_id=<uuid>`,
never the fee) when a `course_fee` row at one of the promotion's branches, for one of its courses
(with `all_courses`: any `active` course), has `fee_vnd < amount_vnd`. A course without a fee at
a branch is not checked there. Activation re-checks against today's fees; a later fee cut does
not re-check (the discount line is capped at the list price by `enrolment_discount_guard`).
Services run `SET CONSTRAINTS promotion_amount_within_fees IMMEDIATE` after the last row to get
the error at the statement and map it to the form.
- **How it works for a branch manager.** `course_fee` is tuition-restricted, read with
  `app_can_read_tuition(branch_id)`, which includes branch managers at their own branches. The
  check runs as the caller (no definer), and a branch manager can only write a draft whose branches
  are all theirs, so every fee that matters is visible to them; the DETAIL names the course and
  branch, never the figure. The owner sees every branch. When the owner activates a branch
  manager's draft, the check re-runs with the owner's view.

**Audit (`promotion` family).** Entity `promotion`, `branch_id` NULL (a promotion spans
branches). `app_audit_action_category` maps the five actions to `promotion`;
`app_can_read_audit_category('promotion', NULL)` is true for the owner only (holding at least one
branch, as 0034's rule for branch-less entries). Rationale: entries carry the value of drafts,
which sales must not read, and a branch-less entry would otherwise reach branch managers and
accountants of branches the promotion is not offered at (defaults row 192). Metadata allowlists
(`src/lib/audit/metadata.ts`): `created` / `updated` carry the terms after the write (status,
kind, type, `percentBp`, `amountVnd`, `allCourses`, `courseCount`, `branchIds`, dates,
`combinable`, `usageLimit`; `updated` adds `fields` from `PROMOTION_AUDIT_FIELDS` and `version`),
never the name; `activated` `{previousStatus, timesUsed, version}`; `withdrawn` `{timesUsed,
version}`; `deleted` `{status, discountType, percentBp, amountVnd, timesUsed}`.

**Service contract for slice D (#110).** `src/features/promotions/`:
- `listPromotions(ctx, {branchId?, state?})`: rows read under row security with
  `app_promotion_state(...)` and `times_used`; for sales only rows whose state is `active`
  (through `app_promotions_applicable` per branch, or the same filter), never drafts.
- `createPromotion(ctx, input)`: one transaction: insert `promotion` (branch managers:
  `status = 'draft'` only), its `promotion_branch` rows ("all branches" = the caller's allowed
  branches that are open, one row each), its `promotion_course` rows unless `all_courses`;
  `SET CONSTRAINTS promotion_amount_within_fees IMMEDIATE`; `promotion.created`.
- `updatePromotion(ctx, id, version, input)`: optimistic `version`; branch and course rows are
  replaced by delete + insert; `promotion.updated` with the changed fields. 23514
  `promotion_usage_check` when the new limit is below `times_used`.
- `activatePromotion` / `withdrawPromotion` (owner only): status change with `version`;
  `promotion.activated` / `promotion.withdrawn`.
- `deletePromotion`: only when no discount line uses it (otherwise 23503 on
  `enrolment_discount_promotion_fk`: offer "withdraw" instead); `promotion.deleted`.
- Error codes to map: 42501 (row security: not allowed), `promotion_value_check`,
  `promotion_valid_dates_check`, `promotion_usage_check`, `promotion_amount_over_fee`,
  `promotion_name_check`.

**Permission resource (needed; platform plumbing in `src/lib/permissions/map.ts`).**
`promotions`: read owner `all`, branch manager, accountant and sales `branch`; write owner `all`,
branch manager `branch` (drafts only; the database refuses anything else); HR and teacher none.
`STAFF_SECTION_PERMISSIONS.promotions` becomes `{ action: "read", resource: "promotions" }`
(today `null`), so HR and teachers get the audited 403. Activation is owner-only: check
`ctx.role === "owner"` in the action (or a resource `promotion_activation`, write owner only),
the database refuses it anyway.

**Sales and non-draft promotions.** Row security lets sales read every non-draft promotion at
their branches (active, scheduled, expired, used up, withdrawn), because discount lines they read
(tuition family) name their promotion. AC6's "active only" is applied by the list service and
`app_promotions_applicable`; a sales user querying `promotion` directly can see a scheduled or
past promotion's terms, never a draft's. Tightening the policy to "active today" would hide the
promotion name on past enrolments' discount lines (defaults row 191).

### Migrated: make-up credits from attendance (issue #125, `drizzle/0082_makeup_credits.sql`)

Journal idx 68, tag `0082_makeup_credits` (`when` 1796780000000, after `0079_promotions`;
snapshot `0082_snapshot.json` chained after `0079_snapshot.json`; first written as 0078 before
0079 merged, renumbered; 0080 and 0081 are held by other open branches). Builds on 0079's audit action
list and `app_audit_action_category` (the union of both) and on 0063's make-up credit functions;
its down script restores those verbatim. A migration that lands after this one and changes the
audit action list or `app_audit_action_category` rechains after it, as a union of both.
Drizzle-visible: `makeup_credit_withheld`; `makeup_credit.cancelled_at` with
`makeup_credit_cancelled_check`; the status `cancelled`; the unique key on (tenant, enrolment,
missed session) replaced by the partial unique index `makeup_credit_tenant_enrolment_session_live_key`
(`WHERE status <> 'cancelled'`); `makeup_credit_tenant_available_expires_idx` (tenant,
expires_at) `WHERE status = 'available' AND expires_at IS NOT NULL`; the audit action list (0079's
plus five). Hand-written: settings readers, `app_makeup_credit_expires_at`, the lifecycle
(`app_makeup_credit_transition_ok`, `makeup_credit_guard`), `attendance_makeup_credit_guard`,
`app_makeup_credit_sync_marks`, `app_makeup_credit_expire_due`, the withheld table's row security
and the category function. No backfill: excused marks saved before 0082 never earn a credit
(defaults row 195). Rollback `drizzle/down/0082_makeup_credits.sql` refuses while `audit_log` holds
a `makeup_credit.*` entry or a credit is `cancelled`; withheld rows do not block (each decision is
also an audit entry) and are dropped with the table. `ROLLBACK_0082` (`tests/db/rollback-0082.ts`)
clears both first (after `ROLLBACK_0083`, which rolls back the newer 0084, #111, and 0083, #290,
first; `REAPPLY_0082` = `UP_0082` + `REAPPLY_0083`, i.e. 0083 then 0084, see both sections below);
`ROLLBACK_0079` now runs it before 0079's own rollback and `REAPPLY_0079`
(= `UP_0079` + `REAPPLY_0082`) re-applies it; `ROLLBACK_0077` runs `ROLLBACK_0079` and `REAPPLY_0077`
(= `UP_0077` + `REAPPLY_0079`), so every older chain inherits it (`REAPPLY_0075` uses
`REAPPLY_0077`). Tests: `tests/db/makeup-credits.test.ts`; `tests/db/student-care-v4.test.ts`
(frozen-mark case revised); settings probes in `tests/db/tenant-settings.test.ts`; definer
inventory in `tests/db/portal-sign-in.test.ts`.

**Decisions** (defaults rows 5, 162, 163 revised, 194-198):

- **Creation is a definer called by the attendance save, not a trigger.** Only `saveAttendance`
  writes marks; teachers save them and have no write on `makeup_credit` (0063). A trigger would
  also fire for the seed and for every test that writes marks by hand, and could not tell the
  service what it did. `app_makeup_credit_sync_marks` runs in the save's savepoint, so a refused
  save leaves no credit, and it switches to the `system` actor for its own writes only (0027
  precedent), so `created_by` is NULL ("system creates", issue roles) and the audit entry names
  the user who saved.
- **Decided when a mark becomes excused** (inserted as excused or changed to excused), once per
  change; an unchanged excused mark re-saved never gets a credit later (row 195). Idempotent: a
  live credit on (enrolment, session) gives `existing`.
- **A corrected mark cancels its unused credit** (row 163 revised). 0063 froze any mark with a
  live credit; with credits created at save time that would refuse a teacher's ordinary
  correction (a child pre-marked excused turns up late). Now an `available` credit is set
  `cancelled` (new final status, never counted anywhere) by `attendance_makeup_credit_guard` as the
  system actor; a `scheduled` or `used` credit still freezes the mark (23514
  `attendance_makeup_credit`), and deleting a mark with any live credit is still refused. A mark
  changed back to excused earns a new credit (the partial unique index allows it; the cancelled
  one stays as history). An exception on an absent mark is cancelled the same way when the mark
  leaves `absent`. Only the system inside a definer may cancel (42501 `makeup_credit_role`
  otherwise); a manager who wants to withdraw a credit expires it (which counts the session).
- **Why not (AC2)**: `makeup_credit_withheld`, one row per (enrolment, missed session), the latest
  decision: `disabled` (setting off) or `limit_reached` (with `held_count`, `max_held`). Shown on
  the profile only while the mark is still excused and no live credit stands on it.
- **Limit** (row 197): unused = `available` + `scheduled` credits of the **enrolment**, any kind;
  counted under the advisory lock `'makeup_enrolment:' || tenant || ':' || enrolment`.
  Exceptions ignore the limit (and take no lock) but count towards it.
- **Expiry** (row 194): `expires_at` = start of the local day after (missed session's local date
  + `makeup.credit_valid_days`), from `app_makeup_credit_expires_at(session)`; NULL = never.
  Shown as "valid until" = `(expires_at AT TIME ZONE tenant.time_zone)::date - 1`. The daily job
  expires **available** credits only; a booked make-up is honoured past the date (row 196).
- **Excused without a credit is not a used session** (row 29, row 198 asks the owner); the
  counting functions (`app_enrolment_sessions_left`, `app_earned_tuition_inputs`) are unchanged:
  present, late, absent, plus expired credits whose mark is still excused. An available or
  cancelled credit does not reduce sessions left (AC5).
- **Audit category `tuition`** for the five actions: the tuition readers (owner, branch manager,
  accountant, sales of the branch) are exactly the credit readers, so HR and teachers read none,
  like `renewal.*`. A teacher's save writes `makeup_credit.created` entries it cannot read back
  (allowed: `audit_log_insert` is tenant-only).

**Database contract.**

```
app_makeup_credit_sync_marks(p_class_session_id uuid, p_student_ids uuid[])   -- SECURITY DEFINER
  -> (student_id, enrolment_id, attendance_id, credit_id, outcome, kind, valid_until date, withheld_reason)
  outcome: 'created' | 'existing' | 'withheld' | 'not_eligible' | 'cancelled'
  caller: user owner | branch_manager (branch held) | teacher (app_attendance_teacher_may_write);
          else 42501 makeup_credit_sync_role. Cancelled session: no rows.
  'cancelled' rows: credits on this session cancelled in this transaction (cancelled_at = now()),
          for the listed students: call it ONCE per save (a second call in the same transaction
          reports them again).
  'not_eligible': the place has no enrolment, or the enrolment is at another branch.
app_makeup_credit_expire_due() -> (credit_id, branch_id, enrolment_id, student_id,
          missed_class_session_id, kind, expires_at)     -- system actor only (42501 makeup_credit_expire_role)
app_makeup_credit_expires_at(p_class_session_id uuid) -> timestamptz   -- invoker
app_makeup_credit_for_excused() -> boolean               -- setting readers (db: "sql"), 22023 on a bad value
app_makeup_credit_valid_days() -> integer | NULL
app_makeup_max_credits_held() -> integer | NULL
app_makeup_credit_transition_ok(from, to)                -- 0063's moves + available -> cancelled
```

| Table | Scope | Read | Write |
|---|---|---|---|
| `makeup_credit_withheld` | branch (the enrolment's) | student-records roles, `system` | only the `system` actor inside a definer (`app_makeup_credit_sync_marks`); app role SELECT only; no DELETE |

New constraint and error names: `makeup_credit_tenant_enrolment_session_live_key` (23505),
`makeup_credit_cancelled_check`, `makeup_credit_withheld_reason_check`,
`makeup_credit_withheld_limit_check`, `makeup_credit_sync_role`, `makeup_credit_expire_role`
(42501). `makeup_credit_role` (42501) now also refuses a cancel outside the definer;
`makeup_credit_final` covers `cancelled`.

**Permission resource** (`src/lib/permissions/map.ts`, roles.md "Student care"; the builder adds it):
`makeup_credits`: read `OFFICE` (owner all; branch manager, accountant, sales `branch`); write
owner `all`, branch manager `branch` (grant an exception). HR and teachers: none (403, audited
`permission.denied`). #126 adds scheduling for sales (its own resource or a write scope).
Database twins: read = `makeup_credit_select` / `makeup_credit_withheld_select`
(`app_can_see_student_records`); grant = `makeup_credit_insert` + `makeup_credit_guard`
(`makeup_credit_exception_role`). Teachers see a credit only as #126's roster tag; #125 shows them
nothing (the attendance sheet carries no credit information).

**Contract for the #125 service** (slice B, `src/features/makeup-credits/`: `service.ts`
(profile list, grant), `sync.ts` (no `server-only`: the save's call and its audit mapping, the
expiry run and its audit mapping, shared with the job), `types.ts`, `schemas.ts`; server actions in
`src/app/staff/students/[studentId]/actions.ts`; the `run()` pattern). Every function:
`authorize()` first, then `withTenant`; the database checks again. Inputs are zod `strictObject`s;
text trimmed, NFC, whitespace collapsed, empty = absent.

1. **Attendance save** (`src/features/attendance/service.ts`, `saveAttendance`), inside the
   existing savepoint, after the inserts, corrections and the taught update and before the audit
   entries: `changed` = students of `plan.inserts` plus students of `plan.corrections` whose
   **status** changed (`c.previous.status !== c.status`; a note-only correction is not passed).
   If non-empty, `select * from app_makeup_credit_sync_marks(${s.id}, ${changed}::uuid[])` once,
   through `syncMakeupMarks(tx, ctx, { sessionId, classId, branchId, missedOn }, changed,
   request)` in `sync.ts`, which writes per row (entity type `makeup_credit`, entity = the credit;
   `withheld`: entity type `attendance`, entity = `attendance_id`; branch = the session's):
   `created` -> `makeup_credit.created` {enrolmentId, studentId, classId, missedOn, validUntil};
   `withheld` -> `makeup_credit.withheld` {enrolmentId, studentId, classId, missedOn, reason}
   (`heldCount` / `maxHeld` are not returned to the save: omit them); `cancelled` ->
   `makeup_credit.cancelled` {enrolmentId, studentId, classId, missedOn, kind}; `existing` and
   `not_eligible` -> nothing. `missedOn` = the session's local date (already computed for the
   sheet). The save's result and the teacher's screen show nothing about credits.
   `writeFailure` must test `constraint === "attendance_makeup_credit"` **before** the generic
   23514 mapping: -> new code `attendance.makeup_booked` (409, "this absence has a booked or used
   make-up; unbook it first"). 22023 from a settings reader is rethrown (500). 42501
   `makeup_credit_sync_role` can only mean the teacher's window closed between the check and the
   call, which the existing 42501 -> `attendance.closed` mapping already says.
2. **Profile section** "Make-up credits" (AC2, AC5): `listMakeupCredits(tx, ctx, studentId):
   Promise<MakeupCreditsView | null>`; `authorize(read, makeup_credits, student.branch_id)` after
   reading the student under row security (missing -> `not_found`). Returns:
   - `credits: MakeupCreditRow[]`: `makeup_credit m` (student's, under row security) JOIN
     `class_session ms` (missed) JOIN `class c` JOIN `enrolment e` JOIN `course co` LEFT JOIN
     `class_session ss` (scheduled) LEFT JOIN `app_user g` (granted_by), ordered live first
     (`available`, `scheduled`), then by missed session start descending. Row: `{ id, version,
     enrolmentId, courseName, kind, status, missedOn, className, classCode, validUntil: string |
     null, expired: boolean (status), scheduledOn: string | null, usedAt, expiredAt, cancelledAt
     (ISO UTC), exceptionReason (owner and branch managers only; null for accountant and sales),
     grantedByName }`. Index `makeup_credit_tenant_student_idx`.
   - `withheld: WithheldRow[]`: `makeup_credit_withheld w` JOIN `attendance a` ON (tenant,
     session, student) AND `a.status = 'excused'` JOIN `class_session cs` (not `cancelled`)
     WHERE NOT EXISTS a live credit on (tenant, enrolment, session) (`status <> 'cancelled'`).
     Row: `{ enrolmentId, courseName, missedOn, className, reason, heldCount, maxHeld,
     decidedAt }`. Index `makeup_credit_withheld_tenant_student_idx`.
   - `held: { enrolmentId, unused: number, maxHeld: number | null }[]` per enrolment shown
     (`app_makeup_max_credits_held()`), so staff see "3 of 3 held".
   - `sessionsLeft`: from the existing `getSessionsLeft` (`app_enrolment_sessions_left`); no
     new rule (unused credits do not reduce it).
   - `canGrant = can(write, makeup_credits, branch)` and, only when true, `grantable`: the
     student's `absent` marks (session not `cancelled`, `starts_at` in the last 120 days, newest
     first, at most 50) on places of an enrolment at the student's branch with no live credit:
     `{ attendanceId, enrolmentId, courseName, missedOn, className }`.
   No audit entry of its own (the profile load writes `student.viewed`).
3. **Grant an exception** (AC4): `grantMakeupException(deps, ctx, { attendanceId, reason })`
   -> `Result<{ creditId }>`: reason required (1..500 after normalising; `makeup.reason_required`
   / `validation.too_long`). Read the mark under row security with its place's enrolment and the
   session (missing -> `not_found`), `authorize(write, makeup_credits, mark.branch_id)`; the mark
   must be `absent` (`makeup.not_absent`, 422, also for `excused`: an excused absence earns an
   excused credit, never an exception, row 162). Insert `makeup_credit (tenant_id, branch_id,
   enrolment_id, student_id, missed_class_session_id, kind 'exception', exception_reason,
   expires_at = app_makeup_credit_expires_at(session))`. Map: 23505
   `makeup_credit_tenant_enrolment_session_live_key` -> `makeup.already_granted` (409); 23514
   `makeup_credit_not_missed` -> `makeup.not_absent`; 23503 on `makeup_credit_enrolment_fk` /
   `makeup_credit_missed_session_fk` (enrolment at another branch) -> `makeup.not_absent`; 42501
   `makeup_credit_exception_role` -> `auth.forbidden`. The limit is not applied (row 197); the UI
   shows the held count next to the button. Audit `makeup_credit.granted` {enrolmentId,
   studentId, classId, missedOn, validUntil, reasonSet: true}; the reason text never goes to the
   log.
4. **Daily expiry job** (AC3): queue `makeup.expire` in `src/lib/messaging/queue/queues.ts`
   (`MAKEUP_EXPIRE_QUEUE`, `MAKEUP_EXPIRE_CRON = "40 0 * * *"`, `MAKEUP_EXPIRE_TZ =
   "Asia/Ho_Chi_Minh"`: after the overdue sync (00:30) and **before** the renewal sync (00:45),
   so sessions left already count the day's expiries; `QUEUES` entry like the renewal sync's:
   `singleton`, `retryLimit: 1`, `retryDelay: 300`, `expireInSeconds: 1800`,
   `deleteAfterSeconds: 7 days`; no job data). Worker `src/jobs/makeup-expiry.ts` modelled on
   `src/jobs/renewal-sync.ts`: `expireMakeupTenant(tenantId)` -> `withSystemActor`, `select x.*,
   ((x.expires_at at time zone t.time_zone)::date - 1)::text as valid_until from
   app_makeup_credit_expire_due() x cross join tenant t where t.id = app_current_tenant_id()`,
   one `makeup_credit.expired` per row (actor system; {enrolmentId, studentId, kind,
   validUntil}) in the same transaction; `expireMakeupTenants(ids, onError)`, a failing tenant
   logged by class name and the next one runs; `TenantNotActiveError` -> 0. Register `boss.work` +
   `boss.schedule` in `src/jobs/message-worker.ts`. Idempotent (a second run expires nothing).
   The time zone is already in `expires_at` (a local midnight), so the cron's zone only sets how
   soon after midnight it runs.
5. **Settings**: `makeup.credit_for_excused`, `makeup.credit_valid_days`, `makeup.max_credits_held`
   are now `db: "sql"`, `usedBy: [125]` (registry); the settings screen already lists them.
   Changing them affects only marks saved afterwards (row 195); existing credits keep their
   expiry (a manager may change one credit's `expires_at`, 0063, not in #125's UI).

**Error codes** (`src/lib/errors.ts` + `messages/vi.json`): `attendance.makeup_booked` (409),
`makeup.not_absent` (422), `makeup.already_granted` (409), `makeup.reason_required` (422).
Statuses for ux-content (glossary "Học bù"): available "Chưa dùng", scheduled "Đã xếp lịch",
used "Đã học bù", expired "Hết hạn", cancelled "Đã huỷ"; withheld reasons `disabled` "Trung tâm
không cấp buổi học bù cho nghỉ có phép", `limit_reached` "Đã giữ tối đa {max} buổi học bù" are
proposals.

**Tests the builder adds**: unit (schemas, the audit mapping of each outcome, validUntil
formatting); DB through the services (real database): a teacher's save with an excused student
creates one credit and a `makeup_credit.created` entry (actor the teacher) that the teacher cannot
read; re-save no-op; excused -> late cancels with `makeup_credit.cancelled`; a booked credit
refuses the correction with `attendance.makeup_booked`; setting off and limit reached give a
withheld row shown on the profile; grant by a branch manager (absent mark; excused refused; second
grant 409; sales, accountant 403; HR and teacher 403 audited); profile list per role (owner,
branch manager, accountant, sales of the branch: rows; exception reason hidden from accountant and
sales; HR, teacher 403); expiry job (expires available only, audit rows, second run no-op, one
failing tenant does not stop the next); tenant isolation. Playwright at 375 and 1280 px: front desk
(sales) sees the credits with status and expiry; a branch manager grants an exception with a
reason; a teacher saves attendance and sees no credit information; HR gets 403.

### Migrated: commission new/renewal tie-break (issue #290, `drizzle/0083_commission_kind_tiebreak.sql`)

Journal idx 69, tag `0083_commission_kind_tiebreak` (`when` 1796781000000, after
`0082_makeup_credits`; snapshot `0083_snapshot.json` chained after `0082_snapshot.json`, identical
apart from `id` / `prevId`: the change is one function). First written as 0080 before 0079 and
0082 merged, renumbered; neither redefines `app_commission_enrolment_kind` or touches `payment`,
`enrolment` or `transfer`, so the down script still restores 0055's definition. Found in the PR #289 review (#164 sales
dashboard), which shows the stamped kind.

**The problem.** `app_commission_enrolment_kind` (0055, defaults row 140) ordered a student's
enrolments by `(start_date, created_at, id)`. Two enrolments saved in one transaction (one
`created_at`, since `now()` is the transaction's start) were ordered by their random uuids, so the
enrolment paid first could be stamped `renewal` and the other `new`, depending on the ids.

**The order now** ("earlier" for row 140; total, and stable once a line is stamped):
1. `start_date`;
2. `created_at` of the enrolment (as before: of two enrolments saved at different times, the one
   saved first is the earlier, whatever is paid first);
3. when its first desk payment was recorded: `min(payment.created_at)` over the enrolment's
   payments with `import_job_id IS NULL` (`created_at` set by `payment_guard`), voided ones
   included, `'infinity'` when it has none;
4. `id`, only when enrolments were saved together and first paid in one transaction.

**Why desk payments only.** The order must never change once a line is stamped, so it may only use
rows that are never deleted or changed. A desk payment is never deleted (the app role has no DELETE
grant and `append_only_delete` refuses it; a void or correction keeps the row) and never changed
(`payment_immutable` covers `created_at` and `import_job_id`). An imported payment can be deleted:
`app_import_undo_payments` (0048) deletes the payments of an undone payment import, the only path
that deletes payment rows (`append_only_delete` admits nothing else, `payment_enrolment_fk` is
`NO ACTION`, so nothing cascades from enrolment; only deleting a tenant cascades). Had imported
payments counted, this would stamp both enrolments `renewal`: import a payment on E1; a desk payment
on E2 is stamped `renewal` (E1 ranks first); undo the import; a desk payment on E1 is stamped
`renewal` too (E2 now ranks first). Imported payments never accrue commission (no accrual request,
0048), so the job loses nothing by ignoring them; an enrolment paid only through an import counts as
not yet paid in this order.

Stable for the accrual: a line is only stamped once its enrolment has a desk payment. A same-day
sibling saved in the same transaction with no desk payment yet is after it then, and its first one
comes later (a later `created_at`), so it stays after; a sibling already paid at the desk stays as
it was. A void does not move an enrolment back (voided payments count). Known limit, as for the accrual `seq`:
`payment.created_at` is the recording transaction's start, so two payments recorded concurrently
on two same-day siblings can commit in the other order and both lines may be stamped `new`.

**Who uses it.** The accrual job (via the helper; the job itself is unchanged) and the students
report's *returning* kind (`src/features/student-reports/service.ts`, row 181), which runs the same
order as the signed-in user under row security. A sibling enrolment at a branch the reader cannot
see is not seen at all (as before #290, since `enrolment` is branch-filtered), and the payments of a
visible enrolment are always visible: a payment carries its enrolment's branch
(`payment_enrolment_fk` includes `branch_id`) and every role that reads the report (owner, branch
manager, accountant, sales) reads the payments of its branches (`app_can_read_tuition`). The renewal list (0063, `src/features/renewals/service.ts`, row 158)
keeps `(start_date, created_at, id)` on purpose: it links a later enrolment to one that is
finishing, usually before any payment, so payments do not belong in its order.

**No backfill.** `commission_line` is append-only (`commission_line_guard`, 0055 / 0072), and the
kind chose the rule and therefore the amount: rewriting the kind of a stamped line would leave its
amount from the other rule, and correcting it means reversal and re-accrual lines, an owner
decision. Only lines whose enrolment shared `start_date` and `created_at` with a non-cancelled
sibling of the same student can differ; to list them (as the owner role):

```sql
SELECT l.tenant_id, l.id, l.enrolment_id, l.enrolment_kind, l.statement_id
  FROM commission_line l JOIN enrolment e ON e.tenant_id = l.tenant_id AND e.id = l.enrolment_id
 WHERE EXISTS (SELECT 1 FROM enrolment o
                WHERE o.tenant_id = e.tenant_id AND o.student_id = e.student_id AND o.id <> e.id
                  AND o.status <> 'cancelled' AND o.start_date = e.start_date AND o.created_at = e.created_at);
```

Rollback `drizzle/down/0083_commission_kind_tiebreak.sql` (no precondition) restores 0055's
function verbatim; lines stamped meanwhile keep their kind. In tests, `ROLLBACK_0083` /
`REAPPLY_0083` (`tests/db/rollback-0083.ts`; since #111 `ROLLBACK_0083` runs `ROLLBACK_0084`
first and `REAPPLY_0083` = `UP_0083` + `UP_0084`, see the next section); `ROLLBACK_0082` runs
`ROLLBACK_0083` first and `REAPPLY_0082` (= `UP_0082` + `REAPPLY_0083`) re-applies it last; `REAPPLY_0079` uses `REAPPLY_0082`,
`ROLLBACK_0077` / `REAPPLY_0077` use `ROLLBACK_0079` / `REAPPLY_0079`, and `REAPPLY_0075` uses
`REAPPLY_0077`, so every older chain rolls 0083 back first and re-applies it last. Tested in
`tests/db/commission-kind.test.ts` (both payment orders, a void, an earlier start, a cancelled
sibling, neither paid, an import undone between two desk payments, the report as owner, sales and
branch manager, and the rollback showing 0055's rule got it wrong). The test backdates a payment by
replacing `payment_guard` inside its own rolled-back transaction (no table lock, nothing other
sessions can see).

### Migrated: price decisions with promotions (issue #111, `drizzle/0084_promotion_price_decisions.sql`)

Journal idx 70, tag `0084_promotion_price_decisions` (`when` 1796782000000, after
`0083_commission_kind_tiebreak`, idx 69, `when` 1796781000000; snapshot `0084_snapshot.json`
chained after `0083_snapshot.json`, identical schema: nothing is Drizzle-visible). First written as
0081 at idx 68, renumbered to 0084 when 0082 merged first, then moved after 0083 (#290) when that
merged first; 0080 and 0081 are not used. Neither 0082 nor 0083 touches the price or discount
guards or the audit functions (0083 replaces only `app_commission_enrolment_kind`); 0084 does not
touch the audit functions or 0083's function. A migration that merges after this
one takes a `when` above 1796782000000, the next idx and a snapshot chained after
`0084_snapshot.json` (0086, #76, did). No table, column, policy or audit action changes; no new audit action.
Rollback `drizzle/down/0084_promotion_price_decisions.sql` refuses while a revision-1 price of a
manual enrolment that has discount lines was created by anyone but an owner (`created_by` not an
`owner` app user), then drops the commit check and restores 0021's `enrolment_price_fee_guard`
and 0051's `enrolment_discount_guard` verbatim (existing lines are not re-checked; the owner may
again apply sibling and early-renewal promotions, as before). The creator is classified by their
`app_user` role at rollback time (no table keeps the role at insert time): a salesperson promoted
to owner since is missed, a demoted owner is refused (conservative); check role changes by hand.
`ROLLBACK_0083` (`tests/db/rollback-0083.ts`) runs `ROLLBACK_0084` first and `REAPPLY_0083`
re-applies `UP_0083`, then `REAPPLY_0084` (`UP_0084`, then `REAPPLY_0085`: `ROLLBACK_0084` runs
`ROLLBACK_0085` first, #133, which runs `ROLLBACK_0087` first, #116); `ROLLBACK_0082` runs
`ROLLBACK_0083` first and
`REAPPLY_0082` re-applies `UP_0082`, then `REAPPLY_0083`; `ROLLBACK_0079` runs `ROLLBACK_0082` first and
`REAPPLY_0079` re-applies `UP_0079`, then `REAPPLY_0082`; `REAPPLY_0077` uses `REAPPLY_0079`, so
every older chain rolls 0084 back first and re-applies it last. Tested as `iem_app` in
`tests/db/manual-enrolment.test.ts` (role matrix, commit-time refusals including a real commit,
rollback) and `tests/db/leads-promotions.test.ts` (cap with the 1,000-đồng unit, non-owner lines,
two salespeople racing for the last use on two connections). Defaults rows 21, 33, 36, 56,
199-203.

**What changed in the database.**

| Object | Before (0021 / 0051) | 0084 |
|---|---|---|
| `enrolment_price_fee_guard` (BEFORE INSERT, invoker) | non-owner revision 1 of a manual enrolment: agreed = fee, else 42501 `enrolment_price_owner_override` | non-owner: 0 ≤ agreed ≤ fee at the insert (above the fee or below 0: same 42501); every other rule unchanged (`enrolment_price_list_price_fee`, `enrolment_price_fee_required`) |
| `enrolment_price_agreed_fee` (new constraint trigger, `DEFERRABLE INITIALLY DEFERRED`, AFTER INSERT, `WHEN revision = 1 AND list_price_vnd IS NOT NULL AND agreed_price_vnd <> list_price_vnd`; function `enrolment_price_agreed_fee_check()`, invoker) | – | at commit: a manual enrolment's revision 1 priced by a caller other than the owner, below its list price, must have discount lines on that revision; otherwise 42501 `enrolment_price_owner_override` (DETAIL `list_price_vnd=<n> agreed_price_vnd=<n>`). Skipped for the owner, imports, a caller without `app_can_write_tuition(branch)` and a price no longer visible (enrolment deleted later in the transaction) |
| `enrolment_discount_agreed_price` (0051, deferred) | unchanged | with lines, agreed = list − Σ lines (23514) |
| `enrolment_discount_guard` (0051, definer) | percent cap `least(ceil(list × bp / 10000), list)` (whole đồng); any kind of promotion | percent cap `least(ceil(list × bp / (10000 × 1000)) × 1000, list)`; amount cap unchanged `least(amount_vnd, list)`; a promotion whose `kind` is not `standard` (`sibling`, `early_renewal`) is refused for every role, the owner included, with 23514 `enrolment_discount_promotion_unavailable` (their conditions are #112's and checked nowhere yet; without this a non-owner tuition writer could apply one through SQL now that non-owners record lines; #112 relaxes it); every other check unchanged |

Together: a non-owner's first price is the fee, or the fee less valid promotion lines (each
a standard promotion, active today, at the branch, for the course, within its usage limit,
combinable, within its cap),
and nothing else. The owner keeps the free override (no lines). The cap unit is fixed at
1,000 đồng, not read from the setting: `money.rounding_unit_vnd` allows 1, 100, 500 or 1,000, all
divisors of 1,000, so any unit and mode of the shared rounding stays within it (portable: the
database does not parse the JSON setting). A percent line may therefore be up to 999 đồng above
the exact value; the total is still held by `enrolment_discount_agreed_price`, and the app rounds
with the center's rule (below). Transfers (`app_transfer_enrolment`) insert a revision 1 with no
lines: a non-owner's price other than the fee is now refused at commit instead of at the insert
(the transfer service refuses it first, unchanged). The accountant is a tuition writer: the
database lets them add lines to a revision 1 they insert (an unpriced manual enrolment), but no
app path offers it (they do not enrol, and `quotePrice` is 403 for them).

**Error codes the app maps (createEnrolment).** Statement errors abort the transaction: return
the failure at once (the action rolls back), as the service does today for the fee guard.

| Postgres error | When | `Result` |
|---|---|---|
| 23514 `enrolment_discount_promotion_unavailable` | expired, withdrawn, not at the branch / course since the quote (AC5); a sibling / early-renewal promotion (never offered by the app) | `enrolments.promotion_unavailable` (409; UI refreshes the quote) |
| 23514 `enrolment_discount_usage_limit` | last use taken by someone else | `enrolments.promotion_used_up` (409; refresh) |
| 23514 `enrolment_discount_not_combinable` | combinable flag changed since the quote | `enrolments.promotions_not_combinable` (409; refresh) |
| 23514 `enrolment_price_list_price_fee` | fee changed since the read (unchanged) | `conflict.stale` |
| 23514 `enrolment_discount_over_promotion_value`, `enrolment_discount_over_list_price`, `enrolment_discount_agreed_price`; 42501 `enrolment_price_owner_override`, `enrolment_price_fee_required` | the app's arithmetic disagrees with the database (a bug, or terms edited between reads) | `conflict.stale` (and the error is logged) |
| 42501 `enrolment_discount_actor`, row security | not a signed-in user / not allowed | rethrow (500 / audited 403 already raised by `authorize`) |

The service runs `SET CONSTRAINTS enrolment_price_agreed_fee, enrolment_discount_agreed_price
IMMEDIATE` after the last line, so the commit-time errors surface at that statement and are
mapped like the others.

#### Contract for slice D: the quote (#111)

**Pure rule, `src/features/pricing/quote.ts`** (no database, no `server-only`; imported by the
service and by the enrol form for live updates, AC2). It rounds with the shared `roundVnd`; the
builder moves `roundVnd` and `VndRoundingRule` into a module without `server-only` (e.g.
`src/lib/money/round-core.ts`, re-exported from `src/lib/money/round.ts`, behaviour unchanged).

```ts
export type QuotePromotion = {
  promotionId: string; name: string; kind: PromotionKind;
  discountType: PromotionDiscountType; percentBp: number | null; amountVnd: number | null;
  combinable: boolean; validTo: string | null; usageLimit: number | null; timesUsed: number;
};
export type QuoteDisabledReason =
  | "not_combinable"      // another selected promotion, or this one, is not combinable (AC2)
  | "no_value"            // its value on this list price rounds to 0 đồng
  | "nothing_left"        // the promotions already selected take the price to 0
  | "needs_conditions";   // sibling / early_renewal: conditions are #112's, not offered yet
export type QuoteOption = QuotePromotion & {
  valueVnd: number;                     // what it gives on the list price alone
  selected: boolean;
  disabledReason: QuoteDisabledReason | null;   // null = can be ticked / unticked
};
export type QuoteLine = { promotionId: string; amountVnd: number };  // > 0
export type Quote = {
  listPriceVnd: number; options: QuoteOption[]; lines: QuoteLine[];
  discountVnd: number; agreedPriceVnd: number;  // list − discount, ≥ 0
};
export type QuoteError = "promotion_unavailable" | "not_combinable" | "no_value" | "nothing_left" | "needs_conditions";
export function computeQuote(input: {
  listPriceVnd: number;                 // integer VND ≥ 0
  promotions: readonly QuotePromotion[];  // app_promotions_applicable order
  selectedIds: readonly string[];
  rounding: VndRoundingRule;
}): { ok: true; quote: Quote } | { ok: false; error: QuoteError; promotionId: string };
```

Rules (defaults rows 33, 56, 199-202):
1. Value of each promotion on the **list price** (not compounding, row 199): amount →
   `min(amountVnd, list)`, not rounded (a fixed amount is already whole đồng); percent →
   `min(roundVnd(list × percentBp, 10000, rounding), list)` (row 200, AC3).
2. Lines follow the order of `promotions` (ending soonest, then name), not the order of ticking,
   so the same selection always gives the same lines. Line = `min(value, list − Σ earlier lines)`;
   a selected promotion whose line would be 0 is an error (`no_value` / `nothing_left`).
3. A selection is valid when it has at most one promotion, or all are combinable (row 56). For an
   unselected option: `not_combinable` when something is selected and it or any selected one is
   not combinable.
4. `kind` other than `standard`: listed with `needs_conditions`, never selectable, until #112.
5. A selected id not in `promotions` → `promotion_unavailable` (the caller refreshes).
6. `agreedPriceVnd = list − Σ lines`, an integer ≥ 0 (AC3). All arithmetic in integers
   (`bigint` inside `roundVnd`); no floats.

Unit tests (`quote.test.ts`): rounding in each unit and mode, the 999-đồng worst case against the
database cap formula, amount larger than the list, two combinable lines reaching 0, ordering,
disabled reasons, unknown id.

**Service, `src/features/pricing/service.ts`** (slice D):

```ts
export type PriceQuote = {
  studentId: string; branchId: string; courseId: string;
  today: string;                       // tenant zone; promotions valid today (row 201)
  feeVnd: number | null;               // null: no fee, no promotions (owner types a price)
  rounding: VndRoundingRule;           // for computeQuote on the client
  promotions: QuotePromotion[];        // empty when feeVnd is null
  quote: Quote | null;                 // computeQuote(fee, promotions, valid part of the selection)
  selectionError: { error: QuoteError; promotionId: string } | null;
};
export async function quotePrice(
  deps: { tx: Tx }, ctx: PermissionContext,
  input: { studentId: string; courseId: string; selectedPromotionIds?: string[] },
): Promise<Result<PriceQuote>>;
/** For slice A's createEnrolment, inside its transaction (no authorize of its own). */
export async function priceDecision(
  tx: Tx,
  input: { branchId: string; courseId: string; listPriceVnd: number; promotionIds: string[] },
): Promise<{ ok: true; quote: Quote } | { ok: false; error: QuoteError; promotionId: string }>;
```

- AC1's `(student, course, branch, date)`: the branch is the student's (enrolments are made at
  the student's branch) and the date is today in the tenant zone, decided by the server; the
  client sends neither.
- `quotePrice`: read the student under row security (hidden → `not_found`), then
  `authorize(ctx, "write", "enrolments", student.branchId)`: owner, branch manager and sales of
  the branch pass; accountant, HR and teacher get the audited 403 (AC6, row 203). The course must
  be active and offered at the branch (`enrolments.course_not_offered`). Fee from `course_fee`;
  promotions only through `app_promotions_applicable(branch, course)` (via
  `listApplicablePromotions`' query, without its `read promotions` check, already covered);
  rounding from `getVndRoundingRule(tx)`. Read-only, no locks, no audit entry (a quote changes
  nothing; the saved enrolment is audited). An invalid `selectedPromotionIds` returns the quote
  of the selection without the offending promotion plus `selectionError`, so the form can show
  the reason.
- Server action `quotePriceAction` next to `createEnrolmentAction`
  (`src/app/staff/students/actions.ts`): called when the course changes and after a refused
  save; ticking recomputes on the client with `computeQuote`.

#### Contract for slice A: `createEnrolment` with promotions (#111 AC4, AC5)

- Schema additions: `promotionIds: z.array(z.uuid()).max(10).default([])` (distinct; duplicates
  → `validation.invalid`) and `expectedAgreedPriceVnd` (VND integer, optional: the price the form
  showed).
- `agreedPriceVnd` (owner override) together with a non-empty `promotionIds` →
  `invalid({ agreedPriceVnd: "enrolments.override_with_promotions" })` (row 202). A course
  without a fee and promotions → `invalid({ courseId: "enrolments.course_has_no_fee" })`.
- **Order and locks** (unchanged prefix, then): (1) student `FOR NO KEY UPDATE`; (2) reads and
  the overdue check as today; (3) `priceDecision(tx, {branchId, courseId, listPriceVnd: fee,
  promotionIds})`; an error → `enrolments.promotion_unavailable` (or the matching code) with
  `meta.promotionId`, nothing written; (4) when `expectedAgreedPriceVnd` is given and differs
  from `quote.agreedPriceVnd` → `fail("enrolments.quote_changed", { meta: { agreedPriceVnd } })`
  (409; the form refreshes and the user confirms the new price; never save a price the user did
  not see); (5) insert `enrolment`; (6) insert `enrolment_price` revision 1 (list = fee, agreed =
  `quote.agreedPriceVnd`); (7) insert one `enrolment_discount (branch_id, enrolment_id,
  price_revision 1, promotion_id, amount_vnd)` per `quote.lines`, **in ascending
  `promotion_id` order** (each insert locks its promotion row `FOR UPDATE` inside
  `enrolment_discount_guard` and raises `times_used`, AC4; one global order means two
  enrolments sharing promotions never deadlock); (8) `SET CONSTRAINTS enrolment_price_agreed_fee,
  enrolment_discount_agreed_price IMMEDIATE`; (9) student status, `markLeadEnrolled`, audit, as
  today. The promotion rows are locked from (7) to commit, so a concurrent use of the last place
  waits and then gets `enrolment_discount_usage_limit` (tested on two connections).
- Errors from (5)-(8): the table above.
- Audit `enrolment.created`: metadata adds `promotionIds` (array of uuid, line order, at most 10;
  `[]` when none) and `discountVnd` (Σ lines, VND; 0 when none). `listPriceVnd` = fee,
  `agreedPriceVnd` = fee − discount; `priceOverridden` stays the owner's manual price only (false
  with promotions). Allowlist in `src/lib/audit/metadata.ts`; no new action (the family stays
  `tuition`). The promotion's `times_used` is the database's counter; no promotion audit entry.
- `enrolOptions`: add `canApplyPromotions: true` for every role that reaches it (owner, branch
  manager, sales); `canChangePrice` stays owner-only.
- New error codes (`src/lib/errors.ts`, Vietnamese in the i18n files from the glossary):
  `enrolments.promotion_unavailable` (409), `enrolments.promotion_used_up` (409),
  `enrolments.promotions_not_combinable` (409), `enrolments.quote_changed` (409),
  `enrolments.override_with_promotions` (422).

**Not in 0084 (follow-ups).** `app_registration_form_detail` (0049) does not list the discount
lines yet (the form shows list and agreed price); itemising them needs a migration, request it
when the registration form story wants it. `enrolment_discount` policies are PUBLIC with no
owner-role twin: portal and system definers cannot read lines (0051 note in #111), unchanged.
Manual discounts and vouchers (week 4) and sibling / early-renewal conditions (#112) are out of
scope.

### Migrated: portal attendance and make-up credits (issue #133, `drizzle/0085_portal_attendance.sql`)

Parents (own children) and students (self) see the child's attendance history and make-up credits
in the portal, and the timetable marks make-up sessions. No table, column, index or audit action
changes. Journal idx 71, tag `0085_portal_attendance` (`when` 1796785000000, after
`0084_promotion_price_decisions`, idx 70, `when` 1796782000000; snapshot `0085_snapshot.json` =
0084's schema with its own id, `prevId` = 0084's, so `pnpm db:generate` reports no changes). First
chained after 0083 at idx 70; moved after 0084 (#111) when that merged first. 0084 touches none of
0085's objects (it replaces only the enrolment price and discount guards) and 0085 none of 0084's.
A migration that merges after this one takes a `when` above 1796785000000, the next idx and a
snapshot chained after `0085_snapshot.json` (0086, #76, did: idx 72, and 0087, #116, idx 73
after it; `ROLLBACK_0085` now runs `ROLLBACK_0086`, which runs `ROLLBACK_0087` first, and
`REAPPLY_0085` = `UP_0085` + `REAPPLY_0086`). Rollback
`drizzle/down/0085_portal_attendance.sql` (reversible, no data): drops the two new functions and
`makeup_credit_portal_read`, restores 0063's `makeup_credit_owner_select` and 0054's
`app_portal_student_sessions` verbatim. `ROLLBACK_0085` (`tests/db/rollback-0085.ts`) is that
script; `ROLLBACK_0084` (`tests/db/rollback-0084.ts`) now runs it first and `REAPPLY_0084` (=
`UP_0084` + `UP_0085`) re-applies it; `ROLLBACK_0083` runs `ROLLBACK_0084` first and
`REAPPLY_0083` (= `UP_0083` + `REAPPLY_0084`) re-applies both; `ROLLBACK_0082` / `REAPPLY_0082`
use those, so every older chain inherits it. The 0054 rollback test
runs `ROLLBACK_0085` before 0054's down and `UP_0085` after its up (0054's down re-creates the
timetable function with the old result type). Tests: `tests/db/portal-attendance.test.ts`;
definer inventory in `tests/db/portal-sign-in.test.ts`; `makeup_credit.makeup_credit_portal_read`
in `BRANCHLESS_PERMISSIVE_POLICIES` (`tests/db/catalog.ts`). The new definers read no tuition table
(not on the `tuition-definers` allowlist).

**Decisions** (defaults rows 204-206):

- **Policies, as 0031.** `makeup_credit` is branch-scoped and its owner-role SELECT twin admitted
  staff, `system` and the session's teacher only. `makeup_credit_owner_select` (restrictive, `TO
  iem_owner`) now also admits the anonymous actor; `makeup_credit_portal_read` (permissive, `TO
  iem_owner`, SELECT, current tenant and anonymous actor) has the shape of
  `attendance_portal_read`. The app role gains nothing (its anonymous context reads no credit,
  tested). Checked: no other definer that reads `makeup_credit` can run as the anonymous actor
  (`app_makeup_credit_sync_marks` refuses all but staff users; `attendance_makeup_credit_guard` is
  a trigger on a table the portal cannot write; the invoker readers `app_enrolment_sessions_left`
  and `app_earned_tuition_inputs` are called by no portal definer). A future portal definer that
  calls them would now count credits too (correctly).
- **Teacher note (AC1, row 204).** No per-mark "shown to parents" flag exists: `attendance.note` is
  free text about a minor that may name a health reason and stays staff-only (row 92), so it is
  never returned. The note shown is `lesson_report.teacher_note`, the note to the whole class that
  the #92 form tells teachers the class's parents read (already shown on the lesson page, #95).
  If the owner wants a per-child note for families, a later migration adds a flag on
  `attendance` and the sheet a tick box.
- **Which sessions (AC1, row 205).** Sessions that have started (`starts_at <= now()`) the child
  was expected at: the roster rule of 0031 (a place in the session's class on its local date,
  classes of any status) minus paused days (0054's rule: a paused child was not expected), plus
  every session a credit of the child is booked into or was used in (`scheduled_class_session_id`,
  status `scheduled` or `used`), even in a class the child is not on (#126 may also add a one-day
  roster row: the same session, listed once). Cancelled and moved sessions are listed with their
  `session_status`; a session without a mark has `attendance_status` NULL ("not marked yet").
- **Report of a make-up session (AC1, #133 review).** The report note and lesson link follow
  0031's rule for `app_portal_student_lesson`: families see reports of their own roster classes
  only. A session reached only through the child's own booked or used credit, in a class where the
  child has no place on its local date, returns `has_report = false` and `teacher_note = NULL`
  (the report's `LEFT JOIN` is gated on 0031's roster predicate, pause ignored as in 0031), so the
  page shows no lesson link that would answer 404 and no other class's note. A one-day roster row
  #126 may add for the make-up makes the report visible, consistently with the lesson page (0086
  adds those places and marks them `is_makeup`; see its section and defaults row 209). If the
  owner wants families to read the make-up class's report, 0031's rule and this one change together.
- **Which credits (AC2, row 205).** Every credit of the child except `cancelled` (a corrected mark,
  0082: never a make-up the family had). The status is the effective one: an `available` credit
  past `expires_at` is `expired` before the 00:40 job marks it. `valid_until` as #125 (last usable
  local day; NULL = never expires). Never `exception_reason` (may name a health reason),
  `granted_by`, `scheduled_by`, money. `kind` is returned (the UI may leave it out).
- **Timetable marks (AC3, row 206).** `app_portal_student_sessions` gains `is_makeup` (DROP +
  CREATE; same arguments, so the inventory entry is unchanged) and lists booked make-up sessions
  too (any class status; no pause rule: the booking is explicit, #126 must refuse a paused day).
  `status` already carries `cancelled` and `moved`. A moved session shows its new time only: the
  previous time is not stored (slice C's schedule change log is not built), so the mark says
  "time changed" without "from".
- **Gap until #126.** Nothing writes `scheduled_class_session_id` yet (only staff by hand through
  the update grant, which no screen offers), so in practice the portal shows no `scheduled` or
  `used` credit and no make-up session until #126 lands; the functions and their tests already
  cover them (fixtures book credits as the owner). No change is needed when #126 lands, provided
  it keeps writing `scheduled_class_session_id` on the credit.
- **No audit entry.** A family reading its own child's attendance status, the class's report note
  and make-up dates reads no sensitive record (no note, no reason): same as the portal lessons
  (0031) and timetable (0015). The minors'-data rule (log access to sensitive records) is met by
  not returning the sensitive fields at all.

**Database contract** (SECURITY DEFINER, STABLE, pinned `search_path`, EXECUTE for `iem_app` only;
42501 outside the anonymous context of a tenant; no rows when the student is not one of the
account's eligible students):

```sql
app_portal_student_attendance(p_portal_account_id uuid, p_student_id uuid,
                              p_before_starts_at timestamptz, p_before_session_id uuid, p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, session_status text,
                 attendance_status text, is_makeup boolean, has_report boolean, teacher_note text)
  -- started sessions, starts_at DESC, id DESC; keyset as app_portal_student_lessons (pass the last
  -- row's (starts_at, class_session_id); both NULL = first page; id NULL = strictly earlier);
  -- p_limit 1-50 (NULL or < 1: none; > 50: 54000). session_status 'scheduled'|'moved'|'cancelled'|
  -- 'taught'; attendance_status 'present'|'absent'|'late'|'excused'|NULL; teacher_note = the
  -- lesson report's note to the class (NULL without one); has_report: link to /portal/learning/[sessionId]
app_portal_student_makeup_credits(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (credit_id uuid, kind text, status text, course_name text,
                 missed_class_session_id uuid, missed_class_name text, missed_starts_at timestamptz,
                 missed_on date, valid_until date,
                 scheduled_class_session_id uuid, scheduled_class_name text,
                 scheduled_starts_at timestamptz, scheduled_ends_at timestamptz, scheduled_on date,
                 scheduled_branch_name text, scheduled_room_name text)
  -- status 'scheduled'|'available'|'used'|'expired' (effective); unpaged; ordered scheduled
  -- (soonest make-up first), available (soonest expiry first, never-expiring last), used, expired
  -- (newest missed first), then id. scheduled_* set for scheduled and used credits only.
app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)  -- 1-50
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, status text, branch_name text, room_name text,
                 teacher_display_name text, is_makeup boolean)    -- is_makeup added by 0085
```

**Contract for the #133 service** (slice B, `src/features/portal-attendance/`: `service.ts`
(`server-only`), `format.ts` (pure: row to view, cursor; unit-tested); no server actions, read
only). Same shape as `src/features/portal-lessons/service.ts`; portal code never reads the tables.

1. `loadPortalAttendance(tx, account, requested, cursor?) -> PortalAttendance`: `portalChildren` +
   `selectChild` (from `portal-timetable`) on every request; `not_found` -> the page calls
   `notFound()` (AC4: another family's child, unknown id, no hint). Then `portalTimeZone`,
   `app_portal_student_attendance(account, child, cursor?.startsAt, cursor?.sessionId, 20 + 1)`
   (one extra row tells whether a next page exists; page size `ATTENDANCE_PAGE = 20`) and, on the
   first page only, `app_portal_student_makeup_credits`. Result `{ status: "ok", kind, children,
   showSwitcher, child, items: PortalAttendanceItem[], next: cursor | null, credits:
   PortalMakeupCredit[] | null }`.
   - `PortalAttendanceItem = { sessionId, className, date (yyyy-mm-dd local), time ("HH:mm–HH:mm"
     local, `formatTimeRange`), sessionStatus: "scheduled" | "moved" | "cancelled" | "taught",
     attendance: "present" | "absent" | "late" | "excused" | null, makeup: boolean, lessonHref:
     string | null (`/portal/learning/<sessionId>?child=<id>` when has_report), teacherNote: string |
     null }`. Unknown enum values from the database map to null (as `portal-lessons`).
   - `PortalMakeupCredit = { id, status: "available" | "scheduled" | "used" | "expired",
     courseName, missedOn, missedClassName, validUntil: string | null, scheduled: { date, time,
     className, branchName, roomName: string | null } | null }`. Leave `kind` out of the view
     unless ux-content wants it.
   - Cursor: reuse the `portal-lessons` `cursorParam` / `parseCursor` format (`?before=`);
     an invalid cursor is the first page.
2. `portalStudentSessions` (`src/features/portal-timetable/service.ts`) reads the new `is_makeup`
   column into `PortalSessionView` (`makeup: boolean`) and the home marks it; `status` `moved`
   gets a mark too (today only `cancelled` has one).
3. **Route**: `/portal/attendance` (`src/app/portal/(app)/attendance/page.tsx`), `?child=` as the
   other portal pages, behind `requirePortalConsent(await requirePortal())` and
   `portalTimetableEnabled()` (the consent flag; off = placeholder). The bottom navigation already
   holds `BOTTOM_NAV_MAX` (5) items: do not add a sixth. Link to it from the home (timetable) and
   from the learning page ("Điểm danh"); ux-content decides the exact placement.
4. **i18n** (`messages/vi.json`, new `portalAttendance` namespace; glossary terms "Điểm danh",
   "Học bù"; ux-content owns wording): page title per child/self, the four attendance statuses
   (reuse the glossary's), "Chưa điểm danh" for null, session marks "Đã hủy", "Đổi lịch",
   "Học bù", the credits section title, credit statuses (as #125: "Chưa dùng", "Đã xếp lịch", "Đã
   học bù", "Hết hạn"), "Dùng đến hết ngày {date}" / "Không giới hạn thời gian", "Học bù lúc
   {time} ngày {date}", empty states (no sessions yet; no credits), "Xem bài học" link, "Xem
   thêm" (next page), and the timetable's new marks under `portalHome.sessions`.
5. **375 px (AC5)**: one card per session (date and time, class, status badge, marks, the note
   clamped to a few lines with the lesson link); the credits as a short list above the history.

**Tests the builder adds**: unit (format: status mapping, null attendance, cursor, valid-until and
scheduled date formatting, `makeup` mark); DB through the service (real database, anonymous
context): parent sees each child's list, switcher, the student account sees itself only, another
family's child and an unknown id are `not_found`, the attendance note and exception reason never
appear in the view, paging; Playwright at 375 and 1280 px: a parent opens Điểm danh, sees statuses
and credits with dates, switches child, and `?child=` of another family answers 404; the home marks
a cancelled and a make-up session.

### Migrated: availability, leave requests, substitutions and room bookings (issue #76, `drizzle/0086_availability_leave_rooms.sql`)

Journal idx 72, tag `0086_availability_leave_rooms` (`when` 1796786000000, after
`0085_portal_attendance`, idx 71; snapshot `0086_snapshot.json` chained after
`0085_snapshot.json`; first written at idx 70 after 0083, moved after 0084 when #111 merged first
and after 0085 when #133 merged first). 0084 touches only the price and discount guards, none of
0086's objects; 0086 redefines 0085's `app_portal_student_attendance` and
`app_portal_student_sessions` for make-up and trial places (below). Schema v3 part 5 for slice C's week-3 stories:
availability (#103), leave and substitutes, clash checks (#100), trial booking (#154) and make-up
scheduling (#126). No audit actions (each story adds its own; planned names below), so the audit
action list and `app_audit_action_category` are untouched. Rollback
`drizzle/down/0086_availability_leave_rooms.sql` refuses while a `makeup` or `trial` roster place
exists, drops the five tables **with their rows** and the busy slots of bookings and leave parts,
and restores 0005's `app_teacher_timetable`, the table-level `SELECT` on `teacher_busy_slot`, 0015's
`class_enrolment_course_guard`, 0082's `app_makeup_credit_sync_marks`, 0085's two portal functions
and the 0083 `class_enrolment` shape verbatim. `ROLLBACK_0086` (`tests/db/rollback-0086.ts`) clears
those places first; `ROLLBACK_0085` runs it first and `REAPPLY_0085` (= `UP_0085` + `REAPPLY_0086`)
re-applies it last (`REAPPLY_0084` = `UP_0084` + `REAPPLY_0085`, `REAPPLY_0083` = `UP_0083` +
`REAPPLY_0084`), so every older chain inherits it.
Tests: `tests/db/staff-time-rooms.test.ts` (attacks as `iem_app`, concurrency, rollback; portal
make-up and trial places); catalog
entries in `tests/db/catalog.ts`; definer inventory in `tests/db/portal-sign-in.test.ts`; busy-slot
columns in `tests/db/schema-v2-schedule.test.ts`.

| Table | Scope (RLS) | Read | Write | App grants |
|---|---|---|---|---|
| `teacher_availability` (teacher, branch, ISO weekday, `available` hours or `day_off` (times NULL = whole day), local times, `valid_from`/`valid_to` dates) | branch | every staff role of the branch; a teacher only their own rows | `app_can_write_availability(teacher, branch)`: the teacher themself, or owner, HR, branch manager, at a branch they hold; key `(tenant, teacher, branch)` → `teacher_branch` (cascade: removing the link removes the rows) | S I D, U on the times, kind, weekday, dates, `version`, `updated_at` (teacher and branch fixed) |
| `leave_request` (teacher, `home_branch_id` at request time, `starts_on`/`ends_on` local dates (< 366 days), `reason`, `status` active/withdrawn, `withdrawn_at`, `created_by`) | tenant | the teacher; HR of the home branch; whoever reads one of its parts (restrictive `leave_request_read`) | inserted only by `app_leave_request_submit()`; withdrawn (only change, `leave_request_guard`) by the teacher, the owner or HR holding the home branch | S, U on `status`, `version`, `updated_at` |
| `leave_request_part` (request, teacher and home branch copied, `branch_id`, `status` pending/approved/declined, `decided_by`/`decided_at` stamped, `note`) | branch | restrictive `leave_request_part_read`: owner, branch manager, HR, the teacher (own); plus `leave_request_part_reader` (`TO iem_owner`, marker `app.leave_request_reader`) for `app_leave_request_parts` and the withdrawal trigger | decided by `app_can_decide_leave(branch_id)` (owner, branch manager of that branch); never back to pending; frozen once withdrawn; inserted only by the definer (`leave_request_part_submit_insert`, `TO iem_owner`) | S, U on `status`, `note`, `version`, `updated_at` |
| `substitution` (session, branch, the session's teacher, `substitute_teacher_id` (NULL = cover removed), `assigned_by`, `assigned_at`) | branch | staff of the branch; a teacher rows where they are the teacher or the substitute | only the `SECURITY DEFINER` trigger `class_session_substitution_log` (on every change of `class_session.substitute_teacher_id`); backfilled for existing covers (`assigned_by` NULL) | S |
| `room_booking` (room, `starts_at`/`ends_at` (≤ 24 h), `purpose` placement_test/trial/makeup/meeting/event, optional teacher, `note`, `status` booked/cancelled, `created_by` stamped) | branch | every staff role of the branch; a teacher only bookings they lead | `app_can_plan_schedule()` (owner, branch manager, sales); key `(tenant, room, branch)` → `room`; teacher key → `teacher_branch` (`SET NULL (teacher_id)`); `room_booking_guard`: active room and teacher, no double booking | S I D, U on room, times, purpose, teacher, note, status, `version`, `updated_at` (branch fixed); 0090 (#107): no D, U also on `people_count` |

**Decisions.**

- **No double booking of a room, without `btree_gist`.** An exclusion constraint cannot span two
  tables and would need `btree_gist` for the uuid column (ADR 0005), so the rule is
  `app_room_clash_check(tenant, room, starts, ends, class_session_id, room_booking_id)`, called by
  AFTER ROW triggers on `class_session` (`class_session_room_clash`: insert with a room, a room or
  time change, back from `cancelled`) and `room_booking` (`room_booking_guard`: insert, room or time
  change, booked again). It takes `pg_advisory_xact_lock(hashtextextended('room:' || tenant || ':'
  || room, 0))` and then looks for an overlap (`[starts, ends)`, back to back is fine) among
  sessions that are not cancelled and booked bookings, so concurrent writers of a room run one after
  the other and, at READ COMMITTED (the app's level), the second sees the first's committed row (the
  0015 roster pattern; the test commits two real transactions). At REPEATABLE READ or SERIALIZABLE
  the check would read the transaction's snapshot and miss that row, so it refuses those levels
  (SQLSTATE `55000`, constraint `room_clash_isolation`); nothing in the app, seed or tests uses
  them. Refusal: SQLSTATE `23P01`,
  constraint name `room_double_booking`. AFTER ROW triggers fire at the end of the statement, so
  moving all sessions of a class in one UPDATE is checked on the final state. Sessions that already
  overlapped before 0086 are left alone (the migration does not refuse, so a deploy cannot be
  blocked); only a change that keeps them overlapping is refused. Find them with a self-join of
  `class_session` on `(tenant_id, room_id)` with overlapping times and `status <> 'cancelled'`.
  Builders: class create and edit, session moves and `carryTeacherAndRoom` must map `23P01
  room_double_booking` to a field error (until #100 lands they surface as a server error);
  `checkClashes` (#100) reads sessions and bookings of the room to explain a clash before saving.
- **Busy, nothing more (defaults row 35).** The app's `SELECT` on `teacher_busy_slot` is now
  column-level, without `source_type`/`source_id`, so no role can tell a leave slot from a session
  (a `select *` fails: name the columns). `app_teacher_timetable` became `SECURITY DEFINER` (pinned
  `search_path`) to keep reading `source_id`, and answers **signed-in staff only**
  (`app_current_actor_type() = 'user'`; no rows for the anonymous/portal or system actor). The
  check is needed because the owner role also passes `class_session_portal_read` (0015, `TO
  iem_owner`, anonymous actor): without it a portal context would get every session of any
  teacher. No job reads a timetable, so the system actor is not admitted. For a user the other
  class_session policies apply to every role (none is `TO iem_app`), so the rows are those of
  0005, and every slot that is not a session the caller may see is `busy` with branch and times
  only. The other definers of 0086 were checked for the same leak: `app_leave_request_submit` and
  `app_leave_request_parts` refuse or return nothing for any actor but `user`; the busy-slot sync
  triggers and `class_session_substitution_log` return nothing and run only on writes the caller's
  own policies admitted (the anonymous actor has no branches); `app_room_clash_check` is `SECURITY
  INVOKER`. New sources, each with a `SECURITY DEFINER` sync trigger:
  `room_booking` (a booked booking with a teacher, its branch and times) and `leave_request_part`
  (an **approved** part of an **active** request: the whole local days `[starts_on 00:00,
  ends_on + 1 00:00)` in the tenant's zone, `app_leave_bounds`, at the part's branch; defaults row
  207). A declined part, a withdrawal or a deleted part removes the slot. **Known limit:** a leave
  slot spans whole local days (00:00 to 00:00), while session and booking slots are a few hours, so
  a planner at another branch who sees a full-day `busy` slot can guess it is leave (or a day off);
  the reason and the request stay hidden. Accepted for now; defaults row 207 asks the owner.
- **A decision and a withdrawal of one request are serialised.** Both take
  `pg_advisory_xact_lock(hashtextextended('leave_request:' || tenant || ':' || request, 0))` in
  their BEFORE ROW trigger (`leave_request_part_guard` on every part update, `leave_request_guard`
  when the status changes) and hold it to commit; it is the only lock the two share (a decision
  never locks the request row, a withdrawal never locks a part row), so there is no lock-order
  cycle. After the lock the part guard re-reads the request's status and the withdrawal's AFTER
  trigger deletes the slots of every part, each as a new statement, so at READ COMMITTED each sees
  what the other committed: either the approval lands first and the withdrawal removes its slot,
  or the withdrawal lands first and the decision is refused (`leave_request_part_withdrawn`). No
  approved slot outlives its request. Other isolation levels are refused (`55000
  leave_request_isolation`). The test commits two real transactions in both orders.
- **Leave: one request, one part per affected branch** (spec 04, defaults rows 54 and 208).
  `app_leave_request_submit` finds the branches from the teacher's `class_session` busy slots on
  those days (sessions they teach or cover; one already handed to a substitute is not theirs) and
  creates one pending part per branch, or one at the home branch when there is none (row 54).
  Parts are decided per branch by the owner or that branch's manager; HR decides none. The reason is
  readable only by the teacher, the owner, HR of the home branch and the staff who read a part
  (managers and HR of that branch); sales and accountants read nothing. A branch-scoped table may
  carry no branchless permissive policy for the app role (branch-isolation suite), so "HR of the
  home branch sees every decision" goes through `app_leave_request_parts`, which turns the owner-role
  read policy on only for the teacher, the owner and HR of the home branch (0077 marker precedent).
  It sets the marker itself for every caller (`''` before it reads anything, `'on'` only for that
  group) and puts the caller's own value back, so a caller who sets `app.leave_request_reader`
  beforehand gains nothing (the policy is `TO iem_owner`, so the app role's own reads ignore it).
  Dates and reason never change (withdraw and submit again). No overlap check between a teacher's
  requests (the service warns). Approved sessions "needing a substitute" are derived (sessions of
  the teacher at the part's branch on those days without a substitute), not stored.
- **Substitutions are a log, the session column stays the source** (#56, AC4): the pay basis and
  attendance keep reading `class_session.substitute_teacher_id`; the app writes only that column
  (`class_session_guard` still checks the substitute teaches at the branch) and the trigger records
  who changed it and when.
- **Make-up and trial places** (closes the §5 item). `class_enrolment.tag` is `regular`, `makeup`
  or `trial`. `makeup` and `trial` are one-day places (`class_enrolment_one_day_check`: `left_on =
  joined_on`); a trial has no enrolment (`enrolment_id` is nullable, `class_enrolment_trial_check`:
  NULL exactly for `trial`), keeps the student by `class_enrolment_student_fk`, and is for a student
  of the class's branch (`class_enrolment_trial_student`). A make-up is a place of an active
  enrolment of the class's course at its branch (the enrolment key), outside the enrolment's
  one-class-at-a-time rule, which now counts regular places only. One regular place per class and
  enrolment is the partial unique index `class_enrolment_tenant_class_enrolment_key` (same name,
  `WHERE tag = 'regular'`); one make-up or trial place per student, class and day is
  `class_enrolment_tenant_class_student_day_key`. The tag never changes after insert
  (`class_enrolment_tag_fixed`). Rosters, attendance and the counting functions need no change:
  attendance on a make-up place counts for its enrolment like any session (the missed one is
  excused, so the student uses one session), and trial places drop out of every per-enrolment count
  (inner joins on `enrolment_id`). A student's clash between their own class and a make-up or trial
  at the same time is for `checkClashes`; capacity stays in slice code (all tags count).
  `app_makeup_credit_sync_marks` (0082) is redefined so that an excused mark on a make-up or trial
  place (`tag <> 'regular'`) is `not_eligible` and earns no credit (a make-up already spends one);
  the down script restores 0082's text. **Known limit:** a trial lead with portal access sees the
  class's syllabus in the portal like a student of the class (0031's portal reads follow
  `class_enrolment`, whatever the tag). Accepted:
  the syllabus is not personal data. Slice B narrows it if the owner asks.
- **Make-up and trial places in the portal** (0085, #133; defaults row 209, a guess). 0085's
  `app_portal_student_attendance` (history) and `app_portal_student_sessions` (timetable) read every
  `class_enrolment` row by one rule (roster dates, the enrolment's pause; for the timetable also the
  class status and the left-before-today rule). That rule already fits one-day places: a `makeup` or
  `trial` place lists exactly its day's session; a make-up place on a paused day of its enrolment is
  left out, as the attendance guard refuses a mark there (`attendance_enrolment_paused`); a trial
  has no enrolment and so no pause. What it missed is the mark: `is_makeup` was true only when a
  credit pointed at the session. 0086 redefines both functions with that one change (same
  signatures, columns and rows, `CREATE OR REPLACE`; the down script restores 0085's text):
  `is_makeup` is also true when the student has a `makeup` place in the session's class on its
  local day. Decisions:
  - a **make-up place** shows that day's session as a make-up, with its mark and, like any lesson
    the child sat in, the class's report note and lesson link (`has_report` / `teacher_note` keep
    0085's rule, a place of any tag covering the day, which is 0031's rule for the lesson page and
    lessons list, so `has_report` true still means the lesson page answers). A credit booked into
    a session without a place keeps `has_report` false;
  - a **trial place** shows that day's session as an ordinary lesson (`is_makeup` false; no trial
    column, which would change the contract before #154 needs it), with its mark and the class's
    report note: the note is written to the parents of the children in that lesson. Hiding trial
    lessons from families instead (row 209 asks) would narrow 0031's `app_portal_student_lessons`,
    `app_portal_student_lesson`, `app_portal_student_syllabus_progress` and these two together, in
    one migration, so the pages stay consistent.

**Database contract.**

```
app_leave_request_submit(p_teacher_id uuid, p_starts_on date, p_ends_on date, p_reason text)
  -> (leave_request_id, leave_request_part_id, branch_id)       -- SECURITY DEFINER, one row per part
  -- dropped by 0106 (#104): replaced by the six-argument form with part-day times (below)
  caller: the teacher (active profile of the login) or app_can_manage_teacher(home branch);
          else 42501 leave_submit_role. Unknown or inactive teacher: 23514 leave_submit_teacher.
          Bad dates: 22023 leave_submit_dates. Reason trimmed, empty = NULL (CHECK: 1000 characters).
app_leave_request_parts(p_leave_request_id uuid)
  -> (leave_request_part_id, branch_id, status, decided_by, decided_at, note, version)
  every part for the teacher, the owner and HR of the home branch; the branch policy otherwise;
  no rows when the caller cannot read the request.
app_can_write_availability(p_teacher_id uuid, p_branch_id uuid) -> boolean
app_can_decide_leave(p_branch_id uuid) -> boolean
app_leave_bounds(p_starts_on date, p_ends_on date) -> (starts_at, ends_at)   -- whole local days
app_room_clash_check(...)   -- trigger helper; raises 23P01 room_double_booking (55000 room_clash_isolation)
app_teacher_timetable(...)  -- unchanged signature; SECURITY DEFINER, `user` actor only (no rows otherwise)
```

Writes the services make directly (one `withTenant`, optimistic locking on `version`): availability
rows; `UPDATE leave_request_part SET status, note, version = version + 1` (decision);
`UPDATE leave_request SET status = 'withdrawn'`; `class_session.substitute_teacher_id`; room
bookings; `class_enrolment` rows with `tag` `makeup` / `trial` and `left_on = joined_on`. Error
names: `room_double_booking` (23P01), `room_booking_room_inactive`, `room_booking_teacher_inactive`,
`leave_request_withdraw_only`, `leave_request_part_decided`, `leave_request_part_withdrawn`,
`class_enrolment_tag_fixed`, `class_enrolment_trial_student` (23514), `room_clash_isolation` and
`leave_request_isolation` (55000, a transaction outside READ COMMITTED), and the CHECK and key
names above.

**Planned audit actions** (added by the stories, with their migration; metadata ids, dates and
enums only, **never the leave reason or a note**): `availability.created|updated|deleted`
(entity `teacher_availability`), `leave.requested`, `leave.withdrawn` (entity `leave_request`),
`leave.decided` (entity `leave_request_part`, branch of the part, `status`), `substitute.assigned`
(entity `class_session`; the log table already records who and when), `room_booking.created|
updated|cancelled`, `class.trial_added` and `class.makeup_added` (entity `class_enrolment`; #154 named its actions `trial.booked` and `trial.cancelled` instead, 0094). None
carries a figure, so none is restricted; a `leave.*` entry must have the part's or the home branch
so the branch rule of the audit screen applies.

### Migrated: pay and waiting lists (issue #116, `drizzle/0087_pay_and_waiting_lists.sql`)

Journal idx 73, tag `0087_pay_and_waiting_lists` (`when` 1796787000000, after
`0086_availability_leave_rooms`, idx 72, `when` 1796786000000; snapshot `0087_snapshot.json`
chained after `0086_snapshot.json`). First written at idx 70 after 0083, moved after 0084 (#111),
0085 (#133) and then 0086 (#76) when those merged first. Serves #141 (rates),
#142 (calculation), #143 (review, approval, the teacher's phone view), #170 (pay in finance reports)
and the waiting list of spec 03. Defaults rows 8, 13, 33, 40, 64 and 210-213.

**Tables** (all with `tenant_id`, composite foreign keys, forced RLS, an index per lookup path;
money `bigint` đồng; dates are days in the tenant's time zone, timestamps UTC):

| Table | Scope | What |
|---|---|---|
| `pay_rate` | branch, pay family | `teacher_id`, `branch_id`, `unit` (`per_session`, `per_hour`), `amount_vnd` (1 to 999 999 999 999), optional `course_id` **or** `level` (never both; `level` is compared with `course.level`), `effective_from`. Unique per (teacher, branch, course, level, day), nulls equal. A center-wide rate is one row per branch. |
| `payroll_period` | tenant-level, no figures | `starts_on`, `ends_on` (inclusive, under a year), `status` `open` / `in_review` / `approved`, `approved_by`/`at`. Periods of a center never overlap. |
| `pay_statement` | branch, pay family | One per (period, teacher, branch): `status` `draft` / `approved`, `approved_by`/`at`. No stored total. |
| `pay_statement_line` | branch, pay family | `statement_id` (same branch and teacher: composite foreign key, `ON DELETE CASCADE`), `teacher_id`, `kind` `session` / `adjustment`, `class_session_id`, `pay_rate_id`, `unit`, `quantity` (sessions for `per_session`, **minutes** for `per_hour`), `rate_vnd`, `amount_vnd`, `corrects_line_id`, `note`. |
| `waiting_list_entry` | branch, student records | `class_id` (the class's branch; `ON DELETE CASCADE` with the class), `student_id`, `status` `waiting` / `placed` / `withdrawn`, `note`, `added_by`, `added_at`, `status_changed_at`. One `waiting` entry per class and student. |

**Per-branch statements (ADR `0006` §2, kept).** The spec's "one pay statement per teacher per
month across branches, each line showing its branch" is the set of a teacher's `pay_statement` rows
for a period, one per branch; its total is the sum of their lines. Each row is approved on its own
by a pay writer of its branch (defaults row 211): the service of #143 approves every draft part of
the teacher's period that the caller may approve; a part at a branch the approver does not hold
waits for someone who does. A single cross-branch header was rejected: its status would have to be
readable by managers of every branch with lines (so either readable center-wide or recursive with
the line policies), and the approver could not see the lines of branches they do not hold.

**Who reads and writes** (`roles.md` "Teacher pay"; `src/lib/permissions/map.ts` `teacher_pay`
already says the same and `tests/db/pay-waiting-lists.test.ts` compares the two):

| | owner | branch manager | accountant | HR | teacher | sales, portal, `anonymous`, `system` |
|---|---|---|---|---|---|---|
| `pay_rate` | read, write | read (their branches) | read, write (their branches) | read, write (their branches) | read own (their branches) | nothing |
| `pay_statement`, `pay_statement_line` | read, write | read (their branches, drafts too) | read, write | read, write | own **approved** only (any branch through the definers below) | nothing |
| `payroll_period` | read, write | read | read, write | read, write | read | nothing |
| `waiting_list_entry` | read, write | read, write | read | nothing | nothing | sales: read, write (their branches); others nothing |

Helpers (all `STABLE`, revoked from `PUBLIC`, `EXECUTE` to `iem_app`):
- `app_can_read_pay(p_branch_id uuid, p_teacher_id uuid)`: the branch is allowed, a `user` actor, and
  the role is owner, branch manager, accountant or HR, or `teacher` with `p_teacher_id =
  app_current_teacher_id()` (the active profile linked to the login, `0005`).
- `app_can_write_pay(p_branch_id uuid)`: the branch is allowed, a `user` actor, owner, accountant or HR.
- `app_can_read_own_pay(p_teacher_id uuid)`: a signed-in teacher and their own profile, **no branch
  check**; used only together with `status = 'approved'`.
- `app_can_read_payroll_period()`, `app_can_write_payroll_period()` (the latter also needs at least
  one branch).

**Change to ADR `0006` §2 (amended):** pay rows carry `teacher_id` (the `teacher` profile), not a
copied `teacher_user_id`. A rate is often set before the teacher has a login, and the profile's
login can change; `app_current_teacher_id()` is one indexed lookup. A teacher whose profile is
deactivated (`is_active = false`) or not linked reads no own pay row.

Policies: `pay_rate`, `pay_statement` and `pay_statement_line` have `tenant_branch_isolation` plus
restrictive `restricted_pay_select` / `_insert` / `_update` / `_delete` (only the verbs granted).
`restricted_pay_select` on statements is `(status = 'approved' AND app_can_read_own_pay(teacher_id))
OR (app_current_role() IS DISTINCT FROM 'teacher' AND app_can_read_pay(branch_id, teacher_id))`; on
lines the first part asks for an approved statement through a subquery on `pay_statement` (whose
policies never read lines: no recursion). `payroll_period` has `tenant_isolation` plus restrictive
policies on the two period helpers. `waiting_list_entry` has `tenant_branch_isolation` plus
`app_can_see_student_records()` (read) and `app_can_write_student_records()` (writes), as `student`.

Grants: `pay_rate` `SELECT, INSERT, DELETE` + `UPDATE (unit, amount_vnd, effective_from, version,
updated_at)`; `payroll_period` and `pay_statement` `SELECT, INSERT, DELETE` + `UPDATE (status,
version, updated_at)`; `pay_statement_line` `SELECT, INSERT, DELETE` (never `UPDATE`; also
`pay_statement_line_no_update` `USING (false)`); `waiting_list_entry` `SELECT, INSERT, DELETE` +
`UPDATE (status, note, version, updated_at)`.

**Approved means locked (#116 AC5; defaults row 212).** Guards (`BEFORE` triggers, `SECURITY
INVOKER`, pinned `search_path`):
- `pay_statement_guard`: insert is a `draft` with `created_by`, into a period that is not approved
  (55000 `pay_statement_period_locked`); branch, period and teacher never change
  (`pay_statement_immutable`); an approved statement never changes (`pay_statement_locked`) and is
  never deleted (also the delete policy: drafts only). `draft -> approved` refuses a session line
  without a rate (`pay_statement_unpriced`, #142 AC2) and a line whose rate was changed since it was
  built or does not apply on the session's day (`pay_statement_rate_stale`: rebuild), and a session
  line whose session is no longer `taught`, no longer taught by the statement's teacher
  (`coalesce(substitute_teacher_id, teacher_id)`) or no longer on a day of the period
  (`pay_statement_session_stale`: rebuild), or for a `per_hour` line whose `quantity` no longer
  equals the session's minutes (a session shortened or lengthened after the line was built; same
  constraint). It first locks the period, the rates and the sessions
  it uses `FOR SHARE`, in that order (pay rows before sessions; session writers never lock pay
  rows). The session lock needs the `class_session` UPDATE policy (planners), so it holds for the
  owner; for accountants and HR row security leaves the sessions unlocked (§5). Stamps
  `approved_by` / `approved_at`.
- `pay_statement_line_guard`: lines are added only to a draft (`pay_statement_line_locked`; the
  statement is locked `FOR SHARE`, so a line and an approval of its statement run one after the
  other) whose period is not approved (55000 `pay_statement_period_locked`, the period locked
  `FOR SHARE` after the statement: a draft left at a closed branch, §5, takes no new lines and can
  only be discarded), never updated (`pay_statement_line_immutable`) and removed only from a draft. A `session`
  line needs a `taught` session (`pay_statement_line_untaught`, row 8) whose effective teacher
  (`coalesce(substitute_teacher_id, teacher_id)`, row 40) is the statement's
  (`pay_statement_line_teacher`) on a day of the period (`pay_statement_line_period`); a session is
  paid on at most one session line (unique index). **Quantity is tied to the session:** a
  `per_session` line's `quantity` is 1 (shape check); a `per_hour` line's is the session's
  scheduled length in **whole minutes, seconds dropped**:
  `floor((extract(epoch from ends_at) - extract(epoch from starts_at)) / 60)` (23514
  `pay_statement_line_minutes`). Sessions are planned on whole minutes, so nothing is dropped in
  practice; flooring means pay never covers time that was not scheduled. `starts_at` / `ends_at`
  are `timestamptz` (microseconds), so the rule is stated rather than assumed. The builder computes
  `Math.floor((endsAt - startsAt) / 60000)`. A rate is copied as it is
  (`pay_statement_line_rate_mismatch`) and must apply on the session's day
  (`pay_statement_line_rate_not_effective`); the rate, the corrected line and the statement have the
  line's branch and teacher (composite foreign keys). A **correction** is an `adjustment` (note
  required, amount not zero; positive bonus, negative deduction) on a draft of a later period with
  `corrects_line_id` naming a line of an approved statement of an earlier period
  (`pay_statement_line_correction`); an adjustment names no session (shape check). **Amounts:** a
  `per_session` line's `amount_vnd = rate_vnd` (quantity 1, shape check); a `per_hour` line's
  `amount_vnd = app_round_vnd(quantity × rate_vnd, 60, unit, mode)` with the center's rule
  (`money.rounding_unit_vnd`, `money.rounding_mode`, read by `app_vnd_rounding_unit()` /
  `app_vnd_rounding_mode()`; 23514 `pay_statement_line_amount_rounding`), checked when the line is
  added (a draft built before the rule changed keeps its amounts until rebuilt).
  `app_round_vnd(numerator numeric, denominator numeric, unit integer, mode text) RETURNS bigint`
  (`IMMUTABLE STRICT`) is the SQL twin of `roundVnd` (`src/lib/money/round-core.ts`; the DB test
  compares them; it raises 22023 for `NaN` / `Infinity`, bad numbers and an unknown mode, where
  `roundVnd` rounds an unknown mode as `nearest`); the builder computes `roundVnd(BigInt(minutes × rate), 60n, rule)`.
- `pay_rate_guard`: a rate is added only for a teacher who teaches at its branch (`teacher_branch`;
  23514 `pay_rate_teacher_branch`, on insert only, as `class_guard`: leaving a branch keeps the
  rates); teacher, branch, course and level never change (`pay_rate_immutable`, and no
  grant); unit, amount and start day change only while no approved statement uses the rate
  (`pay_rate_locked`). A rate any line uses cannot be deleted (foreign key).
- `payroll_period_guard`: insert is `open`; no overlap (23P01 `payroll_period_overlap`, inserts of a
  tenant serialised by a transaction advisory lock); dates never change; `approved` only from
  `in_review` (55000 `payroll_period_not_in_review`), by a caller holding **every active** branch
  (42501 `payroll_period_approve_scope`, so the check cannot miss drafts it cannot see; `closed`
  branches do not count, see §5), with no draft
  statement in the period (55000 `payroll_period_draft_statements`); an approved period is locked.
  An open period without statements may be deleted.
- `waiting_list_entry_guard`: insert is `waiting`, stamps `added_by` / `added_at`, and the student
  must be readable by the caller (42501 `waiting_list_entry_student_hidden`: the foreign key alone
  would take any student id of the center); class, student and who added it never change;
  `status_changed_at` is stamped when the status changes. Not limited to `planned` classes (the
  list is described for planned classes; the service decides, row 213).

Deletes that cascade (tenant offboarding, a discarded draft's lines) pass the guards
(`pg_trigger_depth() > 1`, as in `0063`); row security does not apply to them either.

**A teacher's own statements from a former branch (§5 item, decided; defaults row 210).** A
teacher keeps seeing their own **approved** statements and lines of every branch of the center,
including branches no longer in their list, through two `SECURITY DEFINER` functions (pinned
`search_path`, `EXECUTE` to `iem_app` only, refused with 42501 `pay_own_teacher_only` unless the
caller is a signed-in teacher with a linked active profile):

```sql
app_my_pay_statements()
  RETURNS TABLE (statement_id uuid, period_id uuid, starts_on date, ends_on date, branch_id uuid,
                 approved_at timestamptz, line_count integer, total_vnd bigint)   -- newest period first
app_my_pay_statement_lines(p_period_id uuid)
  RETURNS TABLE (line_id uuid, statement_id uuid, branch_id uuid, kind text, class_session_id uuid,
                 unit text, quantity integer, rate_vnd bigint, amount_vnd bigint, corrects_line_id uuid,
                 note text, created_at timestamptz)                                 -- by branch, then added
```

They read through two owner-role permissive policies (`pay_statement_own_select`,
`pay_statement_line_own_select`, `TO iem_owner`, listed in `BRANCHLESS_PERMISSIVE_POLICIES`); the
app role's own policies stay branch-scoped (the isolation suite refuses a branchless permissive
policy for `iem_app`), so a direct query by a teacher shows only their current branches. Rates are
not widened (a teacher sees their rates at their current branches). The teacher's phone view (#143
AC3) reads through these two functions; branch names come from `branch` (tenant-level), and a session
at a former branch is shown by date and branch only (its `class_session` row is not readable there).

**Contract for the builders.**
- #141: rates are rows; "all branches" inserts one row per branch the caller holds (and the
  teacher teaches at). The applicable rate for a session is the most specific with
  `effective_from <= ` the session's day: course, then level (`course.level`), then general (row
  64); since `0089` resolved by `app_pay_rate_pick` (§ "Migrated: pay rate pick and audit"), shared
  with #142. A rate used by an approved statement is replaced by a new row from a later day.
- #142: one statement per (period, teacher, branch), built by `app_pay_build_statements` since
  `0093` (§ "Migrated: pay statement build"); recalculation deletes the draft's `session`
  lines and inserts them again (adjustments stay); `amount_vnd` comes from the shared rounding
  function (row 33), `quantity` is 1 (`per_session`) or the session's whole minutes
  (`per_hour`, `floor((ends_at - starts_at) / 1 minute)`; both enforced, see the guard above). A session with
  no rate is inserted unpriced (rate, unit and amount NULL) so the statement shows the flag. Monthly
  periods are the calendar month (row 13); a tenant setting for period start and payday can come
  with #142 without a migration (periods store their dates).
- #143: approve = `UPDATE pay_statement SET status = 'approved'` on each draft part; export follows
  read. Audit actions for rates are added by `0089` (#141, `pay_rate.*`); for periods and the
  build (`payroll_period.*`, `pay_statement.built` / `.rebuilt` / `.discarded`) by `0093` (#142);
  approval, adjustments and export are not added yet: #143 asks the architect for them, in the `pay` category of `app_audit_action_category` (already read by owner,
  branch managers, accountants and HR of the entry's branch, `0034`).
- #170: approved pay per month and branch = sum of `pay_statement_line.amount_vnd` of approved
  statements, read as the caller (HR and accountants their branches); drafts are provisional.
- Substitutions and leave (#76, `0086`): `class_session.substitute_teacher_id` stays the single
  source of who taught a session (#76 AC4); #142 builds session lines from
  `coalesce(substitute_teacher_id, teacher_id)` of `taught` sessions, as the guards check, and
  never from `substitution`. `substitution` is 0086's log (one row per change of the column,
  written by the `class_session_substitution_log` trigger: who assigned and when); #142 and #143
  may read it under row security to explain a line ("covered for ...") but not to decide who is
  paid. 0086 adds no trigger or policy on `class_session` or `teacher` that touches who taught
  (`class_session_room_clash` checks rooms and times only, and takes only a room advisory lock, so
  the approval's lock order, pay rows then sessions, is unchanged). Leave (`leave_request_part`)
  has no pay effect: a session the teacher did not teach is not `taught` by them, so it is not on
  their statement. No pay table references a `0086` table; a link, if #142 needs one, is a later
  migration, not a change of these tables' keys.
- #142 / #143: the service must not update a payroll period and approve (or add lines to) its
  statements in the same transaction unless it locks the period first (`SELECT ... FOR UPDATE` on
  `payroll_period`): the statement and line guards take the period `FOR SHARE`, and two such
  transactions that both hold the share lock and then update the period deadlock on the upgrade.

Rollback `drizzle/down/0087_pay_and_waiting_lists.sql` refuses while any row of the five tables
exists (pay history and waiting lists are never dropped by a rollback; removing approved rows by
hand also means disabling `pay_statement_guard` and `pay_statement_line_guard` around the deletes),
then drops the tables, the guards, the definers and the helpers; it restores nothing (0087 changes
no earlier object). In tests `ROLLBACK_0087` (`ROLLBACK_0089` first since #141, then
`CLEAR_0087`, then the down script) and `REAPPLY_0087` (= `UP_0087` + `REAPPLY_0089`,
`tests/db/rollback-0087.ts`); `ROLLBACK_0086` runs `ROLLBACK_0087` first and
`REAPPLY_0086` (= `UP_0086` + `REAPPLY_0087`) re-applies it last; `ROLLBACK_0085` /
`REAPPLY_0085` use those, then `ROLLBACK_0084` / `REAPPLY_0084` and `ROLLBACK_0083` /
`REAPPLY_0083`, so every older chain does too (the 0054 rollback tests run `ROLLBACK_0085` and
`REAPPLY_0085`). Seed (`makePay`): rates for the
three teachers, an approved period 2020-01 and an open one 2020-02 (far past, so they never overlap
a period a test or dev center opens), four approved and two draft statements with one adjustment
each, one waiting entry per branch, in both centers. Tests: `tests/db/pay-waiting-lists.test.ts`.

### Migrated: pay rate pick and audit (issue #141, `drizzle/0089_pay_rate_pick.sql`)

Journal idx 74, tag `0089_pay_rate_pick` (`when` 1796789000000, after
`0087_pay_and_waiting_lists`, idx 73; snapshot `0089_snapshot.json` chained after
`0087_snapshot.json`). 0088 is held by another branch (#131; it landed as 0096): whichever of the two merges second
rechains after the other, its audit action list and `app_audit_action_category` the union of
both. No table, column, index, policy or grant changes: 0087's `pay_rate` (one row per branch, its
guards and row security) is used as it is. Defaults rows 13 and 64.

**What it adds.**
- Audit actions `pay_rate.created`, `pay_rate.changed`, `pay_rate.deleted` (entity type
  `pay_rate`, branch = the rate's branch), in the `pay` family of `app_audit_action_category` and
  `AUDIT_RESTRICTED_ACTIONS` (`tests/db/audit-restricted.test.ts` keeps them equal):
  `app_can_read_audit_category` (0079) already lets the owner, branch managers, accountants and HR
  of the entry's branch read them; sales, teachers, the portal and jobs never. Metadata
  allowlists (`src/lib/audit/metadata.ts`): `teacherId`, `scope` (`course` / `level` / `general`,
  `PAY_RATE_SCOPES` in `src/db/schema.ts`, derived from the row, never stored), `courseId`, `unit`,
  `amountVnd`, `effectiveFrom`; `created` adds `allBranches` and `branchCount`; `changed` has
  `previousUnit`, `previousAmountVnd`, `previousEffectiveFrom` and the new three. Never the level's
  text (free text stays on the row) or names.
- `app_pay_rate_pick(p_teacher_id uuid, p_branch_id uuid, p_course_id uuid, p_day date) RETURNS
  pay_rate` (`STABLE`, `SECURITY INVOKER`, pinned `search_path`, `EXECUTE` to `iem_app` only): the
  one definition of "which rate applies" for the #141 preview and the #142 build. Candidates are
  the teacher's rates at that branch with `effective_from <= p_day` that are the course's, the
  course's level's (`level = course.level`, exact, as stored) or general; the most specific scope
  wins (course, level, general) even when a less specific rate started later; within the scope the
  latest start day (then id). No match: a row of NULLs (`id IS NULL`). `p_course_id` NULL: general
  rates only. 22023 `pay_rate_pick_args` when teacher, branch or day is NULL. `p_day` is the
  session's local day, `(starts_at AT TIME ZONE tenant.time_zone)::date`, as the pay guards compute
  it. Row security decides what exists for the caller: pay readers of the branch see the branch's
  rates, a teacher their own at their current branches, everyone else gets the NULL row.

**Decisions** (made here, reversible without a migration unless noted):
- **"All branches" is a choice of the form, not a row.** The service inserts one row per branch in
  (the caller's write branches) ∩ (the teacher's `teacher_branch` rows) ∩ (for a course rate, the
  branches offering the course), in one transaction, one `pay_rate.created` entry per row. A branch
  the teacher joins later gets no rate until HR adds one (its sessions come out unpriced on the
  draft statement, #142 AC2). A stored "all branches" rate would need a branchless pay row, which
  the per-branch read rules (branch managers) cannot filter: rejected.
- **A rate has no end day.** A change of pay is a new row of the same scope from a later day (AC3);
  the old row stays as history and still prices sessions before that day. A course or level rate
  that should stop is replaced by a new rate of the same scope (there is no "back to general"
  without deleting); if the owner needs that, an `effective_to` column is a later migration (it
  touches 0087's line and approval guards).
- **Correcting and deleting** follow 0087's guards: unit, amount and start day may be corrected
  while no **approved** statement uses the rate (`pay_rate_locked`); a correction of a rate a
  draft uses makes that draft stale until it is recalculated (approval refuses
  `pay_statement_rate_stale`). A rate any statement line uses (draft or approved) cannot be deleted
  (`pay_statement_line_pay_rate_fk`); recalculating or discarding the draft frees it.
- **Teachers read their own rates at their current branches only** (0087, unchanged): no definer
  like `app_my_pay_statements`. A rate is a current term of work, not history the teacher is owed.

**Contract for the builder (#141, slice C, `src/features/pay-rates/`).**
- Permission resource: **`teacher_pay`** (`src/lib/permissions/map.ts`, already the #141 matrix:
  read owner all, branch manager / accountant / HR their branches, teacher `own`; write owner all,
  accountant / HR their branches; sales nothing). No new resource. `teacher_pay` is in
  `OWN_ROWS_FORBIDDEN`: a teacher's read passes `authorize(ctx, "read", "teacher_pay", branchId,
  { subjectUserId: teacher.app_user_id })` with the profile's linked login, so a teacher opening
  another teacher's profile gets 403 before any query; row security filters again.
  The tab "Teacher profile → Pay rates" shows when `can(ctx, "read", "teacher_pay", branchId,
  { subjectUserId })` holds for one of the profile's branches.
- `listPayRates(deps, ctx, { teacherId, branchId? })`: the teacher's rates the caller reads, per
  branch, newest start first, each with `scope`, `unit`, `amountVnd`, `courseId` (and course
  name), `level`, `effectiveFrom`, `phase` (`upcoming` / `current` / `superseded`: `current` is the
  latest started rate of its scope at its branch), `inUse` (any line uses it: no delete) and
  `locked` (an approved line uses it: no correction), and `version`. One query for the rates and
  one for the usage flags (`EXISTS` on `pay_statement_line` joined to `pay_statement`), no per-row
  queries. Not audited (no personal data of minors; the pay family's reads are not logged
  elsewhere either).
- `createPayRates(deps, ctx, { teacherId, branchIds: string[] | "all", unit, amountVnd, courseId?,
  level?, effectiveFrom })`: authorize `write` per branch; course and level never both; `level`
  trimmed, one of the levels of the course catalogue (`select distinct level from course`), so it
  matches `course.level` exactly; amount a whole number from 1 to 999 999 999 999. Inserts one row
  per branch (see "all branches"); one `pay_rate.created` per row (`allBranches`, `branchCount`).
  A start day in the past is allowed (approved statements keep their copied amounts; drafts pick
  it up on recalculation); the screen says so when the day is on or before the end of an approved
  period.
- `updatePayRate(deps, ctx, { rateId, version, unit, amountVnd, effectiveFrom })`: authorize
  `write` on the rate's branch; optimistic `version`; `pay_rate.changed` with the before and after
  values. Teacher, branch, course and level never change (add a new rate).
- `deletePayRate(deps, ctx, { rateId, version })`: authorize `write`; `pay_rate.deleted` with what
  the rate was.
- `previewPayRate(deps, ctx, { teacherId, branchId, courseId | null, day, draft? })`: authorize
  `read`; returns the rate `app_pay_rate_pick` gives (or none) and its scope. With `draft` (the
  form's unsaved rate; authorize `write`), the draft is inserted in a savepoint, picked and rolled
  back, as `previewCommission` does (#151), so the preview runs the same SQL as pay. Not audited.
- #142 builds session lines with `CROSS JOIN LATERAL app_pay_rate_pick(coalesce(cs.substitute_teacher_id,
  cs.teacher_id), cs.branch_id, cl.course_id, (cs.starts_at AT TIME ZONE tz)::date)` (one indexed
  lookup per session, no N+1 round trips); a NULL id is an unpriced line.
- Error codes (`src/lib/errors.ts` + `messages/vi.json`, builder with ux-content): 23505
  `pay_rate_tenant_teacher_branch_scope_key` → `pay_rate.duplicate` (409: a rate of that scope
  already starts that day at that branch); 23514 `pay_rate_teacher_branch` →
  `pay_rate.teacher_not_at_branch` (422); 23514 `pay_rate_locked` → `pay_rate.locked` (409: "an
  approved statement uses this rate; add a new rate from a later day"); 23503
  `pay_statement_line_pay_rate_fk` → `pay_rate.in_use` (409: recalculate or discard the draft
  first); 23514 `pay_rate_immutable` → `pay_rate.immutable` (409, never expected from the form);
  `pay_rate.course_not_at_branch`, `pay_rate.no_branch` (all branches resolved to none),
  `pay_rate.unknown_level` (422, service validation); 42501 (row security) and a missing rate →
  `ForbiddenError` / not found, never the row's figures in the message; version mismatch →
  `conflict.stale`.

Rollback `drizzle/down/0089_pay_rate_pick.sql` refuses while `audit_log` holds a `pay_rate.*`
entry, then drops `app_pay_rate_pick` and restores 0082's audit action list and
`app_audit_action_category` verbatim (rates stay). In tests `ROLLBACK_0089` (`ROLLBACK_0090` first
since #107, then `CLEAR_0089`, then the down script) and `REAPPLY_0089` (= `UP_0089` +
`REAPPLY_0090`, `tests/db/rollback-0089.ts`); `ROLLBACK_0087` runs
`ROLLBACK_0089` first (the function returns the `pay_rate` row type, so 0087's down cannot drop
the table while it exists) and `REAPPLY_0087` (= `UP_0087` + `REAPPLY_0089`) re-applies it last, so
every older chain does too. A test that runs an older down script on its own calls
`dropAuditRowsOutside()` with it (it removes `pay_rate.*` rows: no older list has them). Tests:
`tests/db/pay-rates.test.ts` (pick order and dates, who the pick shows rates to, grants, audit
family and readers, rollback), `src/lib/audit/metadata.test.ts`, `src/lib/audit/actions.test.ts`.

### Migrated: room bookings (issue #107, `drizzle/0090_room_bookings.sql`)

Journal idx 75, tag `0090_room_bookings` (`when` 1796790000000, after `0089_pay_rate_pick`,
idx 74; snapshot `0090_snapshot.json` chained after `0089_snapshot.json`; rechained after #141
landed first: the audit action list is 0089's plus `room_booking.*`, and
`app_audit_action_category` stays 0089's. 0088 is assigned to another branch (#131; it landed as 0096): if it lands later it
rechains after 0090 and, if it changes the audit action list, writes the union). Slice C's room calendar and booking dialog on the
`room_booking` table of 0086 (#76). Rollback `drizzle/down/0090_room_bookings.sql` refuses while a
`room_booking.*` audit entry exists, then restores 0086's `room_booking_guard`, the app's `DELETE`
with `room_booking_plan_delete`, drops `people_count` (bookings stay) and restores 0089's audit
action list verbatim. `ROLLBACK_0090` (`tests/db/rollback-0090.ts`; since #100 it runs `ROLLBACK_0092`,
which since #142 runs `ROLLBACK_0093`, first and `REAPPLY_0090` ends with `REAPPLY_0092`) clears those entries first;
`ROLLBACK_0089` runs it first and `REAPPLY_0089` (= `UP_0089` + `REAPPLY_0090`) re-applies it last,
so every older chain (`ROLLBACK_0087` runs `ROLLBACK_0089` first) inherits it. Tests: `tests/db/room-bookings.test.ts` (attacks as `iem_app`,
capacity, reads per role, the clash read-back, audit actions, rollback);
`tests/db/staff-time-rooms.test.ts` now books with a head count and cleans its committed bookings
as the owner role.

| Change | Detail |
|---|---|
| `room_booking.people_count` | `smallint NOT NULL`, `room_booking_people_count_check` 1-500 (`ROOM_BOOKING_PEOPLE_MAX` = the rooms service's `MAX_ROOM_CAPACITY`). Added with `DEFAULT 1`, default dropped at once: rows made before 0090 (seed and tests only) count 1 person; new rows must say. App may update it (column grant) |
| `room_booking_guard` | 0086's plus: a `booked` booking for more people than its room's `capacity` is refused (23514 `room_booking_over_capacity`) on insert, room change, head-count change or booked again. A later, smaller room capacity does not touch existing bookings (they can be cancelled; a time-only or note edit is not re-checked) |
| Cancel, never delete | `REVOKE DELETE ON room_booking FROM iem_app`; `room_booking_plan_delete` dropped. A booking ends as `status = 'cancelled'` and stays. Rows still go with their tenant (cascade). The 0086 table row above now reads: app grants S I, U on the listed columns plus `people_count` |
| Audit actions | `room_booking.created`, `room_booking.updated`, `room_booking.cancelled` (entity `room_booking`, branch = the booking's). Not in `app_audit_action_category` (general entries: no figure of a restricted family) |

Unchanged from 0086 and checked against #107: RLS (branch policy; every staff role of the branch
reads; a teacher reads only bookings whose `teacher_id` is their profile; inserts and updates need
`app_can_plan_schedule()` = owner, branch manager, sales); `version` (optimistic locking by the
service, `version = version + 1 ... where version = $expected`); `created_by` stamped; the room
double-booking check across `class_session` and `room_booking` (23P01 `room_double_booking`,
advisory lock per room, READ COMMITTED only).

**Decisions.**

- **"Teachers see bookings they are part of" = the booking's one teacher** (defaults row 219). No
  participant table: a booking has at most one teacher, who sees it and is busy for it
  (`teacher_busy_slot`). Several teachers would be a `room_booking_teacher` table (migration).
- **The clashing item is read back, not carried in the error.** `app_room_clash_check` raises only
  `23P01 room_double_booking`, without ids. The service reads the overlapping sessions and bookings
  itself (`findRoomUse`, below) under the caller's RLS, before saving and again after a 23P01 from a
  concurrent writer. No leak: only planners write, a room belongs to one branch, every session and
  booking that uses a room is at the room's branch (keys `(tenant, room, branch)` on both tables),
  and planners read every session and booking of their branches (the teacher-only restrictive
  policies do not apply to them). If the re-read finds nothing (the other writer's row is not yet
  visible or was cancelled meanwhile) the error has an empty list and the dialog says "the room was
  just taken, try again".
- **Class sessions report a room clash the same way (#100; contract in "Migrated: clash checks").** Class create/edit, session moves and
  `carryTeacherAndRoom` keep mapping 23P01 `room_double_booking` to `class.room_double_booked` on
  `roomId` (`guardFailure` in `src/features/classes/service.ts`) and may attach `findRoomUse(...)`
  items for the session's time (excluding its own `class_session` id) in `details.clashes`; #100
  (`checkClashes`) reuses `findRoomUse` for the room part.
- **The week calendar is a plain read under RLS** (no definer). Rooms of the branch; sessions not
  cancelled and booked bookings overlapping the week. Teachers get their own sessions (taught or
  covered) and bookings only; HR and accountants everything at their branches. No pay or tuition
  is read.
- **Rooms service follow-up (done in #107):** deleting a room that has bookings meets
  `room_booking_room_fk` (23503); `src/features/rooms/service.ts` treats it like `class_room_fk`
  (`rooms.in_use`) and counts bookings in `inUse`.

**Service contract** (`src/features/room-bookings/`, slice C; permission resource
`room_bookings`: read owner all, branch manager / accountant / sales / HR their branches, teacher
`own`; write owner all, branch manager and sales their branches. Times are UTC ISO strings on the
wire; the screen converts from the tenant's zone; `weekStart` is a local Monday):

```ts
type RoomBookingPurpose = "placement_test" | "trial" | "makeup" | "meeting" | "event";
type RoomBookingView = {
  id: string; branchId: string; roomId: string; startsAt: string; endsAt: string;
  purpose: RoomBookingPurpose; peopleCount: number; teacherId: string | null; teacherName: string | null;
  note: string | null; status: "booked" | "cancelled"; version: number;
  canEdit: boolean; // planner at the branch, booking booked and not ended (defaults rows 218, 220)
};
type RoomCalendarItem =
  | { kind: "session"; id: string; classId: string; className: string; classCode: string;
      startsAt: string; endsAt: string; status: "scheduled" | "moved" | "taught"; teacherId: string | null }
  | ({ kind: "booking" } & RoomBookingView);
type RoomClashItem =
  | { kind: "session"; id: string; classId: string; className: string; classCode: string; startsAt: string; endsAt: string }
  | { kind: "booking"; id: string; purpose: RoomBookingPurpose; startsAt: string; endsAt: string };

getRoomCalendar(ctx, { branchId, weekStart }): Promise<Result<{
  branchId: string; weekStart: string; closedDays: string[];   // local dates closed (row 221: shown, not blocking)
  rooms: { id: string; name: string; capacity: number; isActive: boolean; items: RoomCalendarItem[] }[] }>>
  // read room_bookings at branchId; inactive rooms only when they have items that week
findRoomUse(tx, ctx, { roomId, startsAt, endsAt, excludeBookingId?, excludeSessionId? }): Promise<RoomClashItem[]>
  // sessions with status <> 'cancelled' and bookings with status 'booked'; [starts, ends) overlap
createRoomBooking(ctx, input: { branchId; roomId; startsAt; endsAt; purpose; peopleCount; teacherId?: string | null; note?: string | null },
  request): Promise<Result<{ id: string; version: number }>>
updateRoomBooking(ctx, input: { id; version; roomId; startsAt; endsAt; purpose; peopleCount; teacherId: string | null; note: string | null },
  request): Promise<Result<{ version: number }>>    // move = new room and/or times
cancelRoomBooking(ctx, { id, version }, request): Promise<Result<{ version: number }>>
```

One `withTenant` per write: validate (zod: end after start, at most 24 h, note trimmed, empty =
NULL, ≤ 500 characters, head count 1-500 whole number), read the room (not found / inactive /
capacity), `findRoomUse` (refuse with the list), write, `writeAudit`, all in the same transaction.

| Error code | HTTP | When | Database backstop |
|---|---|---|---|
| `validation.invalid` (per field) | 400 | bad input | CHECKs |
| `forbidden` | 403 | `authorize(ctx, "write", "room_bookings", { branchIds: [branchId] })` fails (HR, accountant, teacher, other branch) | RLS |
| `not_found` | 404 | booking or room not visible | RLS, `room_booking_room_fk` |
| `conflict.stale` | 409 | `version` differs (0 rows updated) | |
| `room_bookings.clash` | 409 | overlap; `details.clashes: RoomClashItem[]` | 23P01 `room_double_booking` |
| `room_bookings.over_capacity` | 409 | `peopleCount` > room capacity; `details.capacity` | 23514 `room_booking_over_capacity` |
| `room_bookings.room_inactive` | 409 | room deactivated | 23514 `room_booking_room_inactive` |
| `room_bookings.teacher_unavailable` | 409 | teacher inactive or not at the branch | 23514 `room_booking_teacher_inactive`, 23503 `room_booking_teacher_branch_fk` |
| `room_bookings.cancelled` | 409 | update or cancel of a cancelled booking (row 218) | none (service rule) |
| `room_bookings.in_past` | 409 | start (create, move) or end (any change, cancel) not after now (row 220) | none (service rule) |

A busy teacher is a warning (`warnings: ["room_bookings.teacher_busy"]` on success, from
`teacher_busy_slot`, read by its granted columns), not a refusal (row 219).

**Audit metadata** (`src/lib/audit/metadata.ts`; ids, UTC instants, codes and counts, never the
note text):

| Action | Metadata |
|---|---|
| `room_booking.created` | `roomId`, `startsAt`, `endsAt`, `purpose`, `peopleCount`, `teacherId` |
| `room_booking.updated` | `fields` (subset of `roomId`, `startsAt`, `endsAt`, `purpose`, `peopleCount`, `teacherId`, `note`), `moved` (room or a time changed), `roomId`, `startsAt`, `endsAt`, `peopleCount`, `teacherId`, `previousRoomId`, `previousStartsAt`, `previousEndsAt` |
| `room_booking.cancelled` | `roomId`, `startsAt`, `endsAt`, `purpose` |

### Migrated: clash checks (issue #100, `drizzle/0092_class_clash_override.sql`)

Journal idx 76, tag `0092_class_clash_override` (`when` 1796792000000, after `0090_room_bookings`,
idx 75; snapshot `0092_snapshot.json` chained after `0090_snapshot.json`; 0088 and 0091 were held
by other branches (0091 became 0093, #142, which rechained after this one): whichever lands later rechains after the newest snapshot on main and, if it
changes the audit action list, writes the union). **The only schema change is one audit action**,
`class.clash_overridden`; everything else is a TypeScript service over existing tables and the
existing definer `app_teacher_timetable` (0086). `app_audit_action_category` stays 0089's (no
restricted figure: a general entry). Rollback `drizzle/down/0092_class_clash_override.sql` refuses
while a `class.clash_overridden` entry exists, then restores 0090's audit action list verbatim.
`ROLLBACK_0092` (`tests/db/rollback-0092.ts`) clears those entries first; `ROLLBACK_0090` runs it
first and `REAPPLY_0090` (= `UP_0090` + `REAPPLY_0092`) re-applies it last, so every older chain
inherits it. Tests: `tests/db/class-clash-override.test.ts` (entry, allowlist, rollback, chain).

**Decisions.**

- **One check, three severities.** `checkClashes` returns every clash with a severity: `block`
  (never saved: room double booking, more students than the room holds), `override` (blocks unless
  an allowed role overrides with a reason code: teacher clash, student clash) and `warning` (shown,
  never blocks: teacher unavailable (#103 availability), closed day, more students than the class
  maximum but within the room). Defaults rows 24, 219, 222-225.
- **Teacher time is read through `app_teacher_timetable`, never `teacher_busy_slot` directly.** The
  definer (0086, signed-in staff only) returns the teacher's sessions the caller may see with their
  class (`teacher` / `substitute` / `replaced`) and every other slot (another branch's session, a
  booking, an approved leave) as `busy` with branch and times only. That is what lets the check
  drop the class's own sessions (`class_id`), sessions handed to a substitute (`replaced`) and
  cancelled ones, which the busy slots alone cannot tell (no source columns, defaults row 35). The
  app still has no read of `source_type` / `source_id`.
- **Another branch shows only "busy" (AC2, defaults row 35).** A teacher clash whose other item is
  at a branch other than the proposal's is `with: { kind: "busy" }`: no class, room, booking
  purpose, times, branch or source, **even when the caller could read it** (an owner holds every
  branch), so the panel never names another branch's class. `otherBranch: true` and `travel` say
  why. At the proposal's own branch a visible session is named (class code and name), a booked
  booking with that teacher and the same times is named by its purpose, and anything else (an
  approved leave, a day off) stays `busy`.
- **Travel buffer (defaults row 12).** Tenant setting `schedule.travel_buffer_minutes` (registry,
  0-240, default 30; read once per check with `getTenantSettings`). Two items of one teacher
  clash when they overlap (`[starts, ends)`; back to back at the same branch is fine), or when they
  are at **different branches** and the gap between them is **less than** the buffer: a gap of
  exactly 30 minutes is allowed, 29 is a clash (`travel: true`). The buffer applies to sessions,
  bookings and every other busy slot alike. One center-wide value (no per branch pair; ADR 0013
  reserves `scope: "branch"`).
- **Student clashes are for students the save puts in the class** (defaults row 224). A new class
  has no roster, so creating a class never has student clashes. Editing a class checks the
  students whose place (any tag) covers each proposed session's local date; a roster add (#39, a
  follow-up) passes the new `studentIds`. A student clashes when another place of theirs (another
  class, any tag, covering that date) has a session that is not cancelled and overlaps (no travel
  buffer for students). Read under the caller's row security: planners read rosters of their
  branches, so a place at a branch the caller does not hold (rare: after a transfer) is not seen
  (known limit, no definer). Pauses are not considered.
- **Capacity** counts, per proposed session, the class's places covering its local date (all
  tags, as the roster rules do) plus `studentIds` not already on that day's roster. More than the
  session room's capacity: `block` (row 24: nobody exceeds the room). More than the class maximum
  but within the room: `warning` (the overfill was an owner or branch manager decision with a
  reason when students were added, row 24). A class maximum above the room capacity with nobody
  enrolled stays #37's `overRoomCapacity` warning, not a clash.
- **Closed days are a warning** (defaults row 223, a guess). The generator already skips closed
  days (rows 20, 28), so a class proposal never has one; the kind exists for one-off moves. A
  holiday of the whole center or of the proposal's branch covering the session's local date.
- **Teacher unavailable is a warning (AC3).** From `teacher_availability` at the proposal's branch
  (row security: staff of the branch read it), rows valid on the session's local date
  (`valid_from <= date <= coalesce(valid_to, date)`): a `day_off` on that weekday (whole day, or
  its times overlapping the session) is `day_off`; otherwise, when the teacher has **any** valid
  `available` row at that branch, a session that does not fit entirely inside one `available`
  range of that weekday is `outside_hours`. A teacher with no availability recorded at the branch
  gets no warning (defaults row 225).
- **Who may override** (AC4, defaults row 222): roles in the tenant setting
  `schedule.clash_override_roles` (`role_list`, options and default owner and branch manager,
  group `schedule`, `db: null`; registered by #100 like `classes.max_override_roles`). Sales plan
  classes (row 41) and see every clash, but a teacher or student clash stops them (the panel says
  a manager must save it). Override is per save, for every `override` clash of that save, with a
  reason code (`CLASH_OVERRIDE_REASON_CODES`: `teacher_agreed`, `family_agreed`,
  `temporary_arrangement`, `manager_decision`, `other`; TypeScript only, never free text).
- **Enforcement on save is in the service, the room also in the database.** The class service
  runs `checkClashes` inside its transaction **before** writing, on the sessions the save will
  create or change (below). Room double booking keeps its database backstop (0086's
  `app_room_clash_check`, 23P01 `room_double_booking`, advisory lock per room); a concurrent writer
  that takes the room between the check and the write is mapped as below. Teacher and student
  clashes have **no database backstop**: two planners saving at the same moment at two branches
  can both pass. Accepted: both rules are overridable, the next edit or preview shows the clash,
  and a cross-branch lock per teacher would serialise all planning of a center.
- **No N+1, no new index.** For a proposal of n sessions the check runs a fixed number of
  statements whatever n is: settings (1), teacher (1 per distinct teacher, `unnest` of the
  proposed instants `CROSS JOIN LATERAL app_teacher_timetable(...)`, plus 1 for same-branch
  bookings), room (1, `unnest` joined to `class_session` and `room_booking`), holidays (1),
  availability (1), roster and other places (1-2), room capacities (1). Indexes used, all existing:
  `class_session_tenant_teacher_starts_idx`, `class_session_tenant_substitute_starts_idx`,
  `teacher_busy_slot_tenant_teacher_starts_idx`, `class_session_tenant_room_starts_idx`,
  `room_booking_tenant_room_starts_idx`, `class_session_tenant_class_starts_key`,
  `class_enrolment_tenant_student_idx`, `holiday_tenant_start_idx`,
  `teacher_availability_tenant_teacher_idx`. AC5's budget: 30 sessions under 1 second.

**Module and contract** (`src/features/clashes/`, slice C: `types.ts`, `rules.ts` (pure, no I/O,
unit-tested), `service.ts`; callers: the classes service and its preview action now, one-off
session moves and roster adds later; other slices do not call it):

```ts
// types.ts
export const MAX_PROPOSED_SESSIONS = 400;     // a class plan; more is validation.invalid
export type ClashKind = "teacher" | "teacher_unavailable" | "room" | "student" | "closed_day" | "capacity";
export type ClashSeverity = "block" | "override" | "warning";

export type ProposedSession = {
  key: string;                 // the caller's handle, echoed in each clash (e.g. String(sequenceNo) or a session id)
  startsAt: Date; endsAt: Date; // UTC instants, end after start, at most 24 h
  teacherId: string | null;    // the effective teacher (the substitute when there is one)
  roomId: string | null;
};
export type ClashDraft = {
  branchId: string;            // every proposed session is at this branch (the class's)
  sessions: ProposedSession[]; // 1 .. MAX_PROPOSED_SESSIONS
  classId?: string | null;     // an existing class: its own sessions are never clashes; its roster is read
  excludeSessionIds?: string[];// sessions being replaced or moved (one-off moves; not used by #100)
  maxStudents?: number | null; // the class maximum for the capacity check (null: none)
  studentIds?: string[];       // students the save adds (roster add), at most 50
  kinds?: ClashKind[];         // limit the check (default: every kind)
};

type ClashBase = {
  key: string;
  date: string;                // local date (tenant zone) of the proposed session, YYYY-MM-DD
  startsAt: string; endsAt: string; // the proposed session, ISO UTC
};
export type TeacherClashWith =
  | { kind: "session"; classSessionId: string; classId: string; className: string; classCode: string;
      startsAt: string; endsAt: string; role: "teacher" | "substitute" }       // proposal's branch only
  | { kind: "booking"; roomBookingId: string; purpose: RoomBookingPurpose; startsAt: string; endsAt: string } // proposal's branch only
  | { kind: "busy" };                                                          // anything else: no detail at all
export type Clash = ClashBase & (
  | { kind: "teacher"; severity: "override"; teacherId: string; otherBranch: boolean;
      travel: boolean;          // true: no overlap, less than the travel buffer at another branch
      with: TeacherClashWith }
  | { kind: "teacher_unavailable"; severity: "warning"; teacherId: string; reason: "day_off" | "outside_hours" }
  | { kind: "room"; severity: "block"; roomId: string; with: RoomClashItem }   // room-bookings/types.ts
  | { kind: "student"; severity: "override"; studentId: string; studentCode: string; fullName: string;
      with: { classSessionId: string; classId: string; className: string; classCode: string; startsAt: string; endsAt: string } }
  | { kind: "closed_day"; severity: "warning"; holidayName: string; scope: "center" | "branch" }
  | { kind: "capacity"; severity: "block" | "warning"; count: number; maxStudents: number | null; roomCapacity: number | null }
);
export type ClashReport = {
  clashes: Clash[];            // by startsAt, then kind (block, override, warning), then key
  blocked: boolean;            // some clash is `block`
  needsOverride: boolean;      // some clash is `override`
  canOverride: boolean;        // ctx.role is in schedule.clash_override_roles
  travelBufferMinutes: number;
};

// rules.ts (pure; the unit tests of AC6 live next to it)
teacherConflict(p: { startsAt: Date; endsAt: Date; branchId: string },
                other: { startsAt: Date; endsAt: Date; branchId: string },
                bufferMinutes: number): null | { travel: boolean }   // exactly bufferMinutes apart: null
availabilityProblem(rows: AvailabilityRow[], s: { date: string; weekday: number; startTime: string; endTime: string })
  : null | "day_off" | "outside_hours"
capacityClash(count: number, maxStudents: number | null, roomCapacity: number | null)
  : null | { severity: "block" | "warning" }
summarize(clashes: Clash[], canOverride: boolean): Pick<ClashReport, "blocked" | "needsOverride" | "canOverride">

// service.ts
checkClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft): Promise<ClashReport>
  // authorize(ctx, "write", "classes", draft.branchId): owner, branch manager, sales of the branch
  // (row 41); HR, accountant, teacher: ForbiddenError. Signed-in staff only (the definer answers
  // nothing for other actors). Reads only; writes nothing, no audit.

// src/features/room-bookings/service.ts (batched sibling of findRoomUse; findRoomUse may delegate to it)
findRoomUseMany(tx, ctx, items: { key: string; roomId: string; startsAt: Date; endsAt: Date }[],
                exclude?: { classId?: string; sessionIds?: string[]; bookingId?: string })
  : Promise<Map<string, RoomClashItem[]>>   // same rules as findRoomUse; one statement
```

**Class service changes (#100, `src/features/classes/`).**

```ts
// sessions.ts: the plan regenerate() writes, without writing (regenerate calls it, so they never differ)
planClassSessions(tx, ctx, input: { classId?: string; branchId: string; courseId: string; startDate: string;
  slots: Slot[]; teacherId: string; roomId: string }): Promise<{ sessions: ProposedSession[]; plannedEndDate: string | null }>
// service.ts
classInputSchema / classUpdateSchema gain
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish()
ClassSaved gains  clashWarnings: Clash[]          // the `warning` clashes of the save
previewClassClashes(tx, ctx, raw): Promise<Result<ClashReport & { sessionCount: number; plannedEndDate: string | null }>>
  // raw: the create fields (branchId, courseId, startDate, slots, teacherId, roomId, maxStudents) or the edit
  // fields with `id`; validation as the save; read only, one withTenant; the form calls it (debounced) when
  // the pattern, dates, teacher or room change (AC2)
```

Which sessions a save proposes (and with which kinds):

| Save | Proposed sessions | Kinds |
|---|---|---|
| create | every planned session (`planClassSessions`), class teacher and room | all |
| edit, start date or pattern changed | the sessions regeneration would create (after the kept ones), new teacher and room, `classId` set | all |
| edit, teacher and/or room changed only | future scheduled sessions `carryTeacherAndRoom` would change, with the new values | teacher change: `teacher`, `teacher_unavailable`; room change: `room`, `capacity` |
| edit, maximum changed only | future sessions not cancelled | `capacity` |
| anything else (name, code, minimum, status) | none | none |

Order in the save (one `withTenant`, before the savepoint that writes): validate, references,
`checkClashes`; then:

| Report | Override in the input | Answer |
|---|---|---|
| `blocked` | any | `classes.clashes` (409), `details: { clashes, canOverride }`; nothing written |
| `needsOverride`, not blocked | none | `classes.clashes` (409), same details; the form shows the reason picker when `canOverride` |
| `needsOverride`, not blocked | given, role not allowed | `classes.clash_override_not_allowed` (403, field `clashOverride`) |
| `needsOverride`, not blocked | given, role allowed | saved; `class.clash_overridden` written in the same savepoint after `class.created` / `class.updated` |
| neither | ignored (no entry) | saved, `clashWarnings` = the warnings |

A 23P01 `room_double_booking` from the write (a concurrent writer took the room) keeps the code
`class.room_double_booked` on `roomId` and now carries `details.clashes` (`checkClashes` with
`kinds: ["room"]`, run after the savepoint rolled back; may be empty: "the room was just taken").
`carryTeacherAndRoom` and regeneration need no change beyond `planClassSessions`.

**Audit metadata** (`src/lib/audit/metadata.ts`; codes, counts, ids and UTC instants):

| Action | Metadata |
|---|---|
| `class.clash_overridden` (entity `class`, branch = the class's) | `reasonCode` (`CLASH_OVERRIDE_REASON_CODES`), `via` (`class_created` / `class_updated`; TypeScript list, later stories add values), `kinds` (subset of `teacher`, `student`), `clashCount`, `teacherIds` (≤ 50), `studentIds` (≤ 500), `firstStartsAt`, `lastStartsAt` |

Never a class name, the other branch's class or session, a student name or free text.

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad draft (more than `MAX_PROPOSED_SESSIONS`, end not after start, more than 50 `studentIds`) |
| `forbidden` | 403 | not a planner of the branch (HR, accountant, teacher, other branch) |
| `classes.clashes` | 409 | blocked, or override needed and not given; `details: { clashes: Clash[]; canOverride: boolean }` |
| `classes.clash_override_not_allowed` | 403 | override given by a role outside `schedule.clash_override_roles` (sales by default) |
| `class.room_double_booked` | 409 | 23P01 from the write (concurrent writer); `details.clashes` |

**Builder checklist (#100).** Registry: `schedule.clash_override_roles` (defaults row 222) and
`usedBy: [100]` on it and on `schedule.travel_buffer_minutes`; i18n for both settings' labels, the
clash panel, the two error codes and the reason codes (ux-content, glossary); errors in
`src/lib/errors.ts`. Tests: `src/features/clashes/rules.test.ts` (every kind; buffer at 29, 30 and
31 minutes and at the same branch back to back; availability day off, outside hours, none
recorded; capacity block versus warning), `tests/db/class-clashes.test.ts` as the app role (a
branch-1 manager sees a teacher's branch-2 session only as `busy` with no class name, also the
owner; an approved leave is `busy`; a `replaced` or cancelled session and the class's own sessions
are not clashes; room session and booking; student; closed day; capacity; availability; sales
cannot override and gets `classes.clash_override_not_allowed`; owner and branch manager override
writes one entry; HR, accountant and teacher get `forbidden`; 30 sessions under 1 second), and a
Playwright test of the clash panel at 375 and 1280 px.

### Migrated: pay statement build (issue #142, `drizzle/0093_pay_statement_build.sql`)

Journal idx 77, tag `0093_pay_statement_build` (`when` 1796793000000, after
`0092_class_clash_override`, idx 76, `when` 1796792000000; snapshot `0093_snapshot.json` chained
after `0092_snapshot.json`). First numbered 0091 (idx 76, after `0090_room_bookings`, #107, which
landed first); renumbered 0093 and rechained after 0092 (#100) when that landed first, so its tag
sorts above every snapshot on main (drizzle-kit diffs against the highest-numbered snapshot file).
0091 is a retired number. The audit action list is 0092's (0090's plus `class.clash_overridden`)
plus the six actions below, and `app_audit_action_category` is 0092's (= 0089's: neither 0090 nor
0092 changes it) plus them. 0088 is held by another branch (#131; it landed as 0096): if it lands later it takes a number
above 0093, rechains after 0093 and writes the union of the audit action list and
`app_audit_action_category`. No table, column, index, policy or grant changes: 0087's
`payroll_period`, `pay_statement` and `pay_statement_line` (rows, guards, row security) are used as
they are. Defaults rows 8, 13, 33, 40, 64, 211, 212 and 226 (new, a guess: recalculation keeps
adjustments; see below).

**What it adds.**
- Audit actions in the `pay` family (`app_audit_action_category`, `AUDIT_RESTRICTED_ACTIONS`;
  `tests/db/audit-restricted.test.ts` keeps them equal): `payroll_period.created`,
  `payroll_period.status_changed`, `payroll_period.deleted` (entity type `payroll_period`, **no
  branch**: periods are center-wide; `app_can_read_audit_category` (0079) lets the owner, branch
  managers, accountants and HR holding a branch read a `pay` entry without a branch) and
  `pay_statement.built`, `pay_statement.rebuilt`, `pay_statement.discarded` (entity type
  `pay_statement`, branch = the statement's branch: the pay readers of that branch). Sales,
  teachers, the portal and jobs read none.
- `app_pay_build_statements(p_period_id uuid, p_teacher_id uuid DEFAULT NULL)` (plpgsql, `SECURITY
  INVOKER`, pinned `search_path`, `EXECUTE` to `iem_app` only): the one calculation of a period's
  draft statements. Set-based (a handful of statements whatever the number of sessions; the
  sessions are found branch by branch through `class_session_tenant_branch_starts_idx` with the
  period as a `starts_at` range, the rate by one indexed `app_pay_rate_pick` per session through
  `CROSS JOIN LATERAL`). No new index is needed.

```sql
app_pay_build_statements(p_period_id uuid, p_teacher_id uuid DEFAULT NULL)
  RETURNS TABLE (statement_id uuid, branch_id uuid, teacher_id uuid,
                 outcome text,                 -- created | rebuilt | discarded | approved
                 session_line_count integer, unpriced_line_count integer, adjustment_line_count integer,
                 unpaid_session_count integer, -- taught sessions of this teacher and branch on no line
                 total_vnd bigint,             -- sum of the lines' amount_vnd (unpriced lines count 0)
                 version integer)              -- after the build (a discarded draft: its last)
-- one row per statement of the period in scope, ordered by teacher, branch
```

**How it calculates** (as the caller; every line still passes 0087's `pay_statement_line_guard`):
1. Refuses unless the caller is a signed-in owner, accountant or HR (42501
   `pay_statement_build_role`: branch managers, teachers, sales, the portal and jobs). NULL period:
   22004. A transaction advisory lock on the period serialises builds of one period; then the period
   is read `FOR SHARE` (as the guards take it): missing or of another center → P0002
   `pay_statement_build_period_not_found`; approved → 55000 `pay_statement_period_locked`. Open and
   `in_review` periods are calculated alike (row 226).
2. **Branches:** only those where `app_can_write_pay(branch)` holds, i.e. the caller's branches. An
   HR or accountant holding some branches calculates those parts of each teacher's statement only
   (row 211: one part per branch); the other parts stay as they were until someone holding their
   branch calculates.
3. **Sessions in scope:** `class_session.status = 'taught'` (row 8; cancelled, moved and scheduled
   sessions are never paid, AC4) whose local day `(starts_at AT TIME ZONE tenant.time_zone)::date` is
   in `starts_on..ends_on`, taught by `coalesce(substitute_teacher_id, teacher_id)` (row 40), that
   teacher being `p_teacher_id` when given.
4. **Drafts in scope:** the period's drafts at those branches of the teachers in scope, plus, for a
   one-teacher build, any draft of the period there holding a line for a session in scope (its
   teacher changed since: the line moves). Locked `FOR UPDATE` in id order; a draft approved by
   another transaction meanwhile is re-read as approved and left alone. Their `session` lines are
   deleted (for another teacher's draft: only the lines of sessions in scope). **Adjustment lines
   stay** (row 226; the 0087 contract: bonuses, deductions and corrections typed by HR survive a
   recalculation).
5. **New drafts** for each (teacher, branch) with a session in scope that is on no line and no
   statement in the period yet (`ON CONFLICT DO NOTHING` on the unique key: an approved statement
   blocks a second one).
6. **Lines:** one `session` line per session in scope on no line (a session is paid once; one on an
   approved statement is left alone), on the draft of its teacher and branch, priced by
   `app_pay_rate_pick(teacher, branch, class.course_id, local day)` (row 64): `per_session` quantity
   1, amount = rate; `per_hour` quantity = whole minutes (`floor`, as the guard), amount =
   `app_round_vnd(minutes × rate, 60, app_vnd_rounding_unit(), app_vnd_rounding_mode())` (row 33;
   equal to `roundVnd(BigInt(minutes × rate), 60n, rule)`); no rate → an **unpriced** line
   (`pay_rate_id`, `unit`, `rate_vnd`, `amount_vnd` NULL, `quantity` 1), which approval refuses
   (`pay_statement_unpriced`, AC2).
7. A rebuilt draft left with **no line at all** is deleted (`discarded`); the remaining rebuilt
   drafts' `version` is raised by one, so an approval holding the old version fails as stale.
8. **Approved statements are never touched** (AC3, row 212); they come back as `approved` with
   `unpaid_session_count` = sessions in scope of their teacher and branch on no line (taught after
   the approval: paid by a correction in a later period, #143).

**Locks.** Advisory lock (per period), then the period `FOR SHARE`, then drafts `FOR UPDATE` in id
order, then lines (their guards take statement and period `FOR SHARE`: already held). An approval of
one statement (row lock, then period `FOR SHARE`) runs alongside without a cycle; a period approval
(`UPDATE payroll_period`) waits for the build. **The service must not change the period in the build
transaction** unless it locked the period `FOR UPDATE` before calling the build (0087: an upgrade
from `FOR SHARE` deadlocks two such transactions); moving a period to review is its own action.

**Contract for the builder (#142, slice C, `src/features/payroll/`).**
- Permission resource: **`teacher_pay`** (no new resource; `src/lib/permissions/map.ts`): read
  owner all, branch manager / accountant / HR their branches; write owner all, accountant / HR their
  branches; teachers `own` (and `OWN_ROWS_FORBIDDEN`, so a teacher never reaches these staff pages:
  their view is #143's, through `app_my_pay_statements`); sales nothing. Page guard: `read
  teacher_pay` on at least one of the caller's branches; actions: `write teacher_pay` on at least one
  branch (periods are center-wide; the build limits itself to the caller's branches).
- `listPayrollPeriods(deps, ctx)`: periods newest first (`starts_on`, `ends_on`, `status`,
  `version`) with, per period, the caller's readable statement counts (drafts, approved, unpriced
  lines): one grouped query, no per-period queries. Not audited.
- `createPayrollPeriod(deps, ctx, { startsOn, endsOn })`: the form proposes the calendar month after
  the latest period (row 13: monthly; the dates are stored, so a tenant setting for a different start
  day can come later without a migration). Audit `payroll_period.created` (`startsOn`, `endsOn`).
- `setPayrollPeriodStatus(deps, ctx, { periodId, version, status: "open" | "in_review" })`: `open` ↔
  `in_review` only (approval is #143); `SELECT ... FOR UPDATE` on the period first; optimistic
  `version`. Audit `payroll_period.status_changed` (`previousStatus`, `status`, days).
- `deletePayrollPeriod(deps, ctx, { periodId, version })`: an open period without statements (the
  delete policy allows `open` only; a statement blocks it through `pay_statement_period_fk`). Audit
  `payroll_period.deleted` (days).
- `calculatePayrollPeriod(deps, ctx, { periodId, teacherId? })`: one transaction: `select * from
  app_pay_build_statements($1, $2)`, then one audit entry per returned row except `approved`:
  `created` → `pay_statement.built`, `rebuilt` → `pay_statement.rebuilt`, `discarded` →
  `pay_statement.discarded` (`reason: "empty"`, `lineCount: 0`, `totalVnd: 0`). Built / rebuilt
  metadata: `periodId`, `teacherId`, `scope` (`period` | `teacher`), `taughtLineCount`
  (`session_line_count`; "session" is a forbidden metadata key token), `unpricedLineCount`,
  `adjustmentLineCount`, `unpaidTaughtCount` (`unpaid_session_count`), `totalVnd`, `version`.
  Returns the rows (by teacher, with names from `teacher`, tenant-level) so the screen can say what
  changed. Entity = the statement, branch = the statement's branch.
- `listPayStatements(deps, ctx, { periodId, branchId? })`: one row per teacher with their parts
  (branch, status, version, line counts, unpriced count, total) and the teacher's total = the sum of
  the parts' totals (no stored total, AC5; totals are sums of `amount_vnd`, already rounded per
  line, so no rounding at summing). One query grouped by statement (`pay_statement` LEFT JOIN
  `pay_statement_line`), read as the caller: a branch manager gets only their branches' parts and
  lines (AC6) and must be told the teacher may have parts elsewhere ("Chỉ hiển thị chi nhánh của
  bạn"), never another branch's figures. A teacher with an approved part shows `unpaid` sessions
  only from the build result, not stored.
- `getPayStatement(deps, ctx, { periodId, teacherId })`: the teacher's parts the caller reads, each
  with its lines by session start (session day and time, class name and branch from
  `class_session` / `class`, readable by the pay roles at their branches), adjustments last; an
  unpriced line is flagged ("Chưa có đơn giá") with a link to Teacher profile → Pay rates (#141).
- Pages: **Payroll** `/staff/payroll` (periods; "Mở kỳ lương" form), **Period**
  `/staff/payroll/[periodId]` (statements per teacher with flags, "Tính lương" for the period and per
  teacher, period status open / in review), **Statement** `/staff/payroll/[periodId]/teachers/[teacherId]`
  (parts by branch with lines). Desktop-first (office screens), usable at 375 px. Add the routes to
  the isolation page spec (`tests/e2e/isolation-pages.spec.ts`).
- Error codes (`src/lib/errors.ts` + `messages/vi.json`, builder with ux-content): 23P01
  `payroll_period_overlap` → `payroll.period_overlap` (409); 23514 `payroll_period_dates_check` →
  `payroll.period_dates_invalid` (422; also validated in the form: end on or after start, under a
  year); P0002 `pay_statement_build_period_not_found` or no row → `payroll.period_not_found` (404);
  55000 `pay_statement_period_locked` / 23514 `payroll_period_locked` → `payroll.period_locked`
  (409); 23503 `pay_statement_period_fk` on delete → `payroll.period_in_use` (409); a delete that
  hits no row because the period is not open → `payroll.period_locked`; 42501
  `pay_statement_build_role` or row security → `ForbiddenError`; a missing statement →
  `pay_statement.not_found` (404); version mismatch → `conflict.stale`. Messages never carry
  figures or names.
- Tests: `tests/db/pay-build.test.ts` (this migration). The service tests cover the audit entries
  per outcome, the error mapping and the branch manager's partial view; Playwright covers the three
  pages at 375 px and 1280 px, and that sales and teachers get 403 on them.

**Sets up #143 (review, adjust, approve).** Approval stays `UPDATE pay_statement SET status =
'approved'` per draft part the approver holds (0087 guards: unpriced, stale rate, stale session);
the screen offers "Tính lại" when they refuse. Adjustments are `INSERT` of `kind = 'adjustment'`
lines on a draft (a correction of an earlier approved line with `corrects_line_id`) and survive
recalculation; their removal is a `DELETE` on a draft. A discard by hand is `DELETE` of a draft
(`pay_statement.discarded`, `reason: "by_user"`, `lineCount`, `totalVnd`). Period approval is
`UPDATE payroll_period SET status = 'approved'` from `in_review`, locking the period `FOR UPDATE`
first if the same transaction approves statements. #143 asks the architect for its own audit
actions (statement approved, adjustment added / removed, export) in the `pay` family.

Rollback `drizzle/down/0093_pay_statement_build.sql` refuses while `audit_log` holds an entry of
the six actions, then drops `app_pay_build_statements` and restores 0092's audit action list and
`app_audit_action_category` (0089's) verbatim (periods, statements and lines stay). In tests
`ROLLBACK_0093` (`CLEAR_0093`, then the down script) and `REAPPLY_0093`
(`tests/db/rollback-0093.ts`); `ROLLBACK_0092` now runs `ROLLBACK_0093` first and `REAPPLY_0092`
(= `UP_0092` + `REAPPLY_0093`) re-applies it last, so every older chain (`ROLLBACK_0090` runs
`ROLLBACK_0092` first, `ROLLBACK_0089` runs `ROLLBACK_0090` first) does too. A test that runs an older down script on its own calls
`dropAuditRowsOutside()` with it.

### Migrated: trial lessons (issue #154, `drizzle/0094_trial_booking.sql`)

Journal idx 78, tag `0094_trial_booking` (`when` 1796794000000, after `0093_pay_statement_build`,
idx 77, `when` 1796793000000; snapshot `0094_snapshot.json` chained after `0093_snapshot.json`).
First numbered 0093 (idx 77, after 0092); renumbered 0094 and rechained after
`0093_pay_statement_build` (#142) when that landed first. The audit action list is 0093's (0092's
plus the six `payroll_period.*` / `pay_statement.*` actions) plus `trial.booked` and
`trial.cancelled`; `app_audit_action_category` stays 0093's (trial actions are not restricted).
No other object is touched by both migrations. Rollback `drizzle/down/0094_trial_booking.sql`
refuses while a `trial.*` audit entry or a `trial_confirmation` message, center template or
message setting exists, deletes the built-in `trial_confirmation` templates (the template sync
writes them again), then restores everything below verbatim (0093's audit action list, 0030's
message type CHECKs, `app_message_rules` and `app_message_type_allowed`, 0043's
`app_message_render_values` and `app_message_obsolete`, 0054's `app_message_related_holds` and
`app_class_roster`, 0051's lead policies for every role). Trial places and the stages they moved
stay. `ROLLBACK_0094` (`tests/db/rollback-0094.ts`) runs `ROLLBACK_0096` (#131, newer, which runs
`ROLLBACK_0097`, #143, first) first and `REAPPLY_0094` (= `UP_0094` + `REAPPLY_0096`) re-applies it
last; it clears those rows first; `ROLLBACK_0093`
(`tests/db/rollback-0093.ts`, #142) runs it first and `REAPPLY_0093` (= `UP_0093` +
`REAPPLY_0094`) re-applies it last, so every older chain (`ROLLBACK_0092`, `ROLLBACK_0090`, ...)
inherits it. Tests: `tests/db/trial-booking.test.ts`
(places by role, rosters, `app_trial_sync_done` by role and mark, the flag, the message, audit,
rollback and chain); definer inventory in `tests/db/portal-sign-in.test.ts`; render values in
`tests/db/message-render.test.ts`. Defaults rows 6, 24, 43, 209, 222 and 227-234.

**Decisions.**

- **A trial is a 0086 roster place, not a new table.** `class_enrolment` with `tag = 'trial'`,
  `enrolment_id` NULL, `joined_on = left_on` = the session's local day, for a student of the class's
  branch (0086 checks all of that). A lead is always a `student` (A) with a `lead` row (D), so no
  "lead without student" case exists. The place puts the lead on every roster read (rosters,
  attendance, capacity, portal, messages) with no further change, and attendance can be taken on it
  (0086). Rejected: a `trial_booking` table per lead and session. It would need its own capacity,
  roster, attendance and portal paths, or a second row in `class_enrolment` kept in step with it.
  What a table would add (who booked, cancelled bookings) is in the audit log (`trial.booked`,
  `trial.cancelled`) and the lead's history (`lead_stage_event`).
- **States are derived, not stored.** Booked = the place exists; done = attendance `present` or
  `late` on it; missed = `absent` or `excused`; the session cancelled = `class_session.status`.
  Cancelling deletes the place, refused by `attendance_class_enrolment_fk` (23503) once a mark
  exists (defaults row 233).
- **Capacity: the trial counts on its day only** (spec 03: regular, make-up and trial students all
  count; defaults rows 24 and 228). The places covering the session's local day (any tag, paused
  places too: the seat is held) plus one, against the smaller of the class maximum and the room
  capacity of the **session's** room (`class_session.room_id`, falling back to the class's). Same
  `capacityDecision` as the roster add (`classes/roster-rules.ts`): nobody passes the room; owner or
  branch manager pass the class maximum with an `OVERRIDE_REASON_CODES` reason; sales never. The
  class row is locked `FOR UPDATE` before counting, as the roster add does, so two bookings of the
  last seat queue. No database backstop (as for roster adds). Known slack: the roster add counts
  places "on or after the joined date", so a future trial also counts against a regular add whose
  joined date is before the trial day (an over-count, never an over-fill).
- **Clashes: #100's student check, nothing new.** `checkClashes` with `classId: null`,
  `studentIds: [lead]`, `excludeSessionIds: [the session]`, `kinds: ["student"]`: the lead's other
  places (another trial, or a class if the family already studies here) overlapping the session.
  `override` severity: owner and branch manager save with a `CLASH_OVERRIDE_REASON_CODES` reason
  (`class.clash_overridden`, `via: "trial_booked"`), sales are stopped (setting
  `schedule.clash_override_roles`, defaults rows 222 and 234). Capacity is not asked of
  `checkClashes` (it counts a class's roster only when `classId` is set, and then checks every
  roster student's clashes too); `placeTrial` counts it exactly.
- **Stage moves.** Booking moves the lead to `trial` through `app_lead_move` (the booker is a lead
  writer) when the center uses the trial stages (`leads.trial_stages`, defaults row 6) and the lead
  is in `enquiry`, `placement_test` or `trial_done`; a lead in `trial` stays; `enrolled` and `lost`
  leads cannot be booked (reopen first). Attendance moves `trial` to `trial_done` through
  **`app_trial_sync_done`** (below): the saver is usually the teacher, who neither reads nor writes
  leads, so a narrow definer does it. Nothing moves when the trial stages are off (the attendance
  save does not call it), on `absent` / `excused`, for a lead in any other stage, or back on a later
  correction (defaults rows 229, 230).
- **Owner-role twins of four lead policies.** 0051's `lead_read`, `lead_update`,
  `lead_stage_event_read`, `lead_stage_event_insert` were restrictive for every role, which is what
  bound the `app_lead_*` definers. They are now `TO iem_app` (same expression) plus `*_owner` twins
  `TO iem_owner` with the same expression `OR app_trial_done_writer()` (setting
  `app.trial_done_writer = 'on'` with a `user` actor). `app_trial_sync_done` turns the setting on
  around its own writes after its own checks and puts the caller's value back (0077 and 0086
  marker precedent). The setting is not the boundary, the role is: the app role's policies are
  unchanged (a teacher who sets the flag reads no lead and moves none, tested), and the other
  owner-role readers of `lead` (`app_lead_move`, `app_lead_assign`, `app_lead_assign_round_robin`,
  `lead_created_event`, `app_import_used_records`) refuse every role that is not already a lead
  reader and writer before they read. `tenant_branch_isolation` on `lead` is untouched: the function
  reaches only leads of the caller's branches. **Rule for later migrations:** a new owner-role
  function that reads `lead` must refuse non-lead roles before reading, or check
  `app_trial_done_writer()` is false.
- **Teachers: the name on the session's roster only** (AC5, defaults rows 23 and 232).
  `app_session_roster` (0054) already returns `tag` for trial places to the session's teacher.
  `app_class_roster` now leaves trial places out for a teacher (listed to the student-records roles
  only), so the teacher does not see upcoming trial leads on the class tab.
- **The confirmation is a new message type, `trial_confirmation`** (related record
  `class_session`; `MESSAGE_TYPES`, `MESSAGE_RELATED_TYPE_OF`, `MESSAGE_TYPES_BY_ROLE.sales`; the
  five CHECKs; `app_message_type_allowed`, `app_message_rules`, `app_message_related_holds`,
  `app_message_obsolete`, and `app_message_render_values`, dropped and created again as 0043 did so
  a test chain that re-applies it over 0037's row type still works). Values
  as `makeup_confirmation` without a portal link (student, class, branch, session start, center);
  no link because a lead's family rarely has a portal account (defaults row 43). Holds while the
  student has a place in the class on the session's day (a cancelled trial: `related_mismatch`);
  `cancelled` (obsolete) once the session is cancelled or has started. Built-in text in
  `catalog.ts` (draft by the architect, ux-content to review). **Consent** (AC3, defaults row
  231): the service files it only when the student's latest `messages` consent is `granted`
  (`consent_record`, 0018); otherwise nothing is filed (`confirmation: "no_consent"`). A lead
  created by the lead form has no consent until staff record it on the student profile (#33) or the
  parent gives it in the portal (#45), so most first trials send nothing; the booking dialog says
  so. The worker applies consent, settings and quiet hours again as for every type.
- **Ownership.** `class_enrolment` stays slice C's table: the trial place is written only by C's
  `src/features/classes/trial-places.ts`. Slice D's `src/features/trials/` books and cancels
  through it and owns the stage moves and the message. Slice B's attendance save calls D's
  `syncTrialDone`. No slice reads another's table directly for this.
- **Indexes.** New `class_enrolment_tenant_class_idx (tenant_id, class_id)`: 0086 made the
  `(tenant, class, enrolment)` key partial (regular places), which left no full index led by the
  class for the roster count, `app_class_roster` and `app_session_roster`. Leads by
  `lead_pkey (tenant, student)`; a lead's trial places by `class_enrolment_tenant_student_idx`;
  sessions of a branch in a date window by `class_session_tenant_branch_starts_idx` (existing).
- **Known limits.** A trial place is for a day, not a session id: a class with two sessions on one
  day puts the lead on both, and a session moved to another day leaves the trial on the old day
  (rebook; one-off moves are not built yet). The lead's history shows the teacher as the one who
  moved the lead to `trial_done` (true, and marked automatic in the audit entry).

**Database contract.**

```
class_enrolment (trial place)  INSERT (tenant_id, branch_id, class_id, enrolment_id NULL, student_id,
                               joined_on = left_on = local day, tag 'trial')
                               -- RLS: owner, branch manager, sales of the branch (app_can_plan_schedule);
                               -- 23514 class_enrolment_trial_student (student not at the class's branch);
                               -- 23505 class_enrolment_tenant_class_student_day_key (already booked that day)
                               DELETE by id -- same roles; 23503 attendance_class_enrolment_fk once marked
app_trial_sync_done(p_class_session_id uuid)
  -> (student_id uuid, branch_id uuid, class_enrolment_id uuid, event_id uuid)   -- one row per lead moved
  -- SECURITY DEFINER, EXECUTE iem_app. Callers: owner or branch manager of the session's branch, or the
  -- session's effective teacher inside the attendance window; else 42501 trial_done_role (also for a
  -- session the caller cannot see). Cancelled session: no rows. Idempotent.
app_lead_move(student, 'trial', NULL, NULL)        -- 0051, unchanged; the booker's own right
message (staff request)  message_type 'trial_confirmation', related_type 'class_session', related_id the
                         session, recipient_kind 'student' (fan-out to the family as the student chose)
```

**Contract for the builder** (slice D with C's and B's hooks; one `withTenant` per action; deps
`{ tx, request?, now?, jobs? }`; results `Result<T>`; `authorize()` before parsing and again on the
row read).

```ts
// ----- slice C: src/features/classes/trial-places.ts (the only writer of trial places) -----
export type TrialSessionOption = {
  classSessionId: string; classId: string; classCode: string; className: string;
  courseId: string; courseName: string;
  startsAt: string; endsAt: string;          // ISO UTC
  day: string;                               // local date, tenant zone
  roomName: string | null; teacherName: string | null;
  count: number;                             // places covering that day, all tags
  limit: number;                             // rosterLimit(maxStudents, session room capacity)
  full: boolean;                             // count >= limit (owner/BM may still pass the class maximum, never the room)
};
listTrialSessions(tx, ctx, raw: { branchId: string; courseId?: string; from?: string; to?: string })
  : Promise<Result<{ items: TrialSessionOption[]; more: boolean }>>
  // authorize(write, "classes", branchId). Sessions of planned or open classes at the branch, status
  // scheduled or moved, starts_at > now(), local day from..to (default today .. today + 30, at most 60
  // days, at most 200 items by startsAt). Counts in one statement (no N+1).
placeTrial(deps, ctx, input: { classSessionId: string; studentId: string; reasonCode?: OverrideReasonCode | null })
  : Promise<Result<{ placeId: string; classId: string; branchId: string; day: string; startsAt: string;
                     endsAt: string; overMaximum: boolean }>>
  // Not an action: called by bookTrial in its transaction. Reads the session and its class under row
  // security; locks the class FOR UPDATE; class planned|open (classes.class_closed); session
  // scheduled|moved and not started (trials.session_not_open); counts the day's places; capacityDecision
  // (classes.room_full | classes.class_full | classes.override_reason_required, meta { count, max, limit,
  // room }); inserts the place in a savepoint. Maps 23505 -> trials.already_booked, 23514
  // class_enrolment_trial_student -> trials.other_branch, 42501 -> auth.forbidden.
removeTrialPlace(deps, ctx, input: { placeId: string })
  : Promise<Result<{ classId: string; branchId: string; studentId: string; day: string; startsAt: string | null }>>
  // Reads the place (tag trial) under row security (not_found); attendance on it ->
  // trials.already_attended (also 23503 from the delete); deletes it.
RosterMember gains  tag: ClassEnrolmentTag   // getClassRoster: office roles see trial places with tag and day

// ----- slice D: src/features/trials/service.ts -----
export const bookTrialSchema = z.strictObject({
  studentId: z.uuid(),
  classSessionId: z.uuid(),
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),                       // past the class maximum
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
  sendConfirmation: z.boolean().default(true),
});
export type TrialBooked = {
  placeId: string; stage: LeadStage; stageMoved: boolean;
  confirmation: TrialConfirmationOutcome;    // "queued" | "no_consent" | "not_sent"
  overMaximum: boolean;
};
bookTrial(deps, ctx, raw): Promise<Result<TrialBooked>>
  // 1. authorize(write, "leads", null); parse.
  // 2. lead + student under row security (not_found); authorize(write, "leads", lead.branchId).
  // 3. stage enrolled | lost -> trials.lead_closed.
  // 4. session + class under row security (not_found); session branch <> lead branch -> trials.other_branch.
  // 5. checkClashes(tx, ctx, { branchId, sessions: [{ key: sessionId, startsAt, endsAt, teacherId: null,
  //    roomId: null }], classId: null, studentIds: [studentId], excludeSessionIds: [sessionId],
  //    kinds: ["student"] }); needsOverride without clashOverride -> trials.clashes (409, details
  //    { clashes, canOverride }); with it but !canOverride -> classes.clash_override_not_allowed (403).
  // 6. placeTrial (C).
  // 7. if leads.trial_stages and stage in (enquiry, placement_test, trial_done):
  //    app_lead_move(studentId, 'trial', null, null) + audit lead.moved { eventId, fromStage, toStage: "trial",
  //    lostReason: null, automatic: true, memoSet: false, followUpChanged: false, trialPlaceId }.
  // 8. confirmation: !sendConfirmation -> "not_sent"; latest consent_record (scope messages) of the
  //    student is granted -> enqueueMessage(tx, ctx, { type: "trial_confirmation", branchId, studentId,
  //    recipient: { kind: "student" }, relatedId: sessionId }, deps.jobs) -> "queued"; else "no_consent".
  // 9. audit trial.booked (entity class_enrolment = placeId, branch = the class's) and, when an override
  //    was used, class.clash_overridden (entity class, via "trial_booked", kinds ["student"]).
  // Lock order: class (placeTrial), then lead (app_lead_move). Never the student.
cancelTrial(deps, ctx, raw: { placeId: string }): Promise<Result<{ placeId: string }>>
  // authorize(write, "leads", null); removeTrialPlace; audit trial.cancelled. No stage change, no message
  // (defaults row 233); a confirmation still queued fails at the worker (related_mismatch).
export type LeadTrial = {
  placeId: string; classId: string; classCode: string; className: string;
  classSessionId: string | null; startsAt: string | null; day: string;
  sessionStatus: ClassSessionStatus | null;
  mark: AttendanceStatus | null;
  state: "booked" | "done" | "missed" | "session_cancelled";
  canCancel: boolean;                         // can(write, leads, branch) and no mark
};
listLeadTrials(tx, ctx, studentId): Promise<LeadTrial[]>   // lead detail; [] for roles that do not see leads
                                                           // (one statement: places of the student x sessions of the day)

// ----- slice D: src/features/trials/sync.ts (called by slice B) -----
syncTrialDone(tx, session: { sessionId: string; classId: string; branchId: string }, request?: AuditRequest)
  : Promise<{ studentId: string; eventId: string; placeId: string }[]>
  // select * from app_trial_sync_done(sessionId); one lead.moved per row { eventId, fromStage: "trial",
  // toStage: "trial_done", lostReason: null, automatic: true, memoSet: false, followUpChanged: false,
  // trialPlaceId }, entity student, branch = the row's branch_id. Errors propagate (the save rolls back).
```

Slice B, `saveAttendance` (`src/features/attendance/service.ts`): `AttendanceRow` gains `tag`
(from `app_session_roster`); in the savepoint, after `syncMakeupMarks`, when some mark was inserted
or changed status and `getTenantSetting(sp, "leads.trial_stages")` is on, call `syncTrialDone`;
`newlyAbsent` leaves out trial places (no absent notice for a trial, defaults row 232). The teacher's
session view (`src/features/teachers/timetable.ts`) shows the tag too.

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input |
| `auth.forbidden` | 403 | not a lead writer of the branch (HR, accountant, teacher, another branch); audited by the entry point |
| `not_found` | 404 | lead, session or place not visible (another center, an unheld branch) |
| `trials.lead_closed` | 409 | lead enrolled or lost |
| `trials.other_branch` | 422 | the session is at another branch than the lead |
| `trials.session_not_open` | 409 | session started, taught or cancelled |
| `classes.class_closed` | 409 | class finished or cancelled |
| `trials.already_booked` | 409 | the lead already has a trial place in that class that day |
| `classes.room_full`, `classes.class_full`, `classes.override_reason_required` | 409 / 422 | capacity (as the roster add) |
| `trials.clashes` | 409 | student clash, no override; `details { clashes, canOverride }` |
| `classes.clash_override_not_allowed` | 403 | override by a role outside `schedule.clash_override_roles` |
| `trials.already_attended` | 409 | cancel after attendance was taken |

**Audit metadata** (`src/lib/audit/metadata.ts`, keys without "lead", "note", "session", "message"):

| Action | Metadata |
|---|---|
| `trial.booked` (entity `class_enrolment`, branch = the class's) | `classId`, `studentId`, `trialOn` (local day), `startsAt` (UTC), `fromStage`, `stageMoved`, `confirmation` (`TRIAL_CONFIRMATION_OUTCOMES`), `overMaximum`, `reasonCode` (class maximum) |
| `trial.cancelled` (same entity and branch) | `classId`, `studentId`, `trialOn`, `startsAt` |
| `lead.moved` | new optional `trialPlaceId` (booking to `trial`, attendance to `trial_done`; `automatic: true`) |
| `class.clash_overridden` | `via` gains `trial_booked` |

**Builder checklist (#154).** i18n (ux-content, glossary "Học thử" / "Đã học thử", roster tag
`trial`): the book-trial dialog (course filter, sessions with places left, the consent hint, the
override pickers), the roster and attendance tag, the lead detail trial list, the error codes above
in `src/lib/errors.ts` and `messages/vi.json`; ux-content reviews the `trial_confirmation` text and
`docs/content/messages/trial-confirmation.md`. Pages: lead detail (`/staff/students/[id]`, lead
section) "Đặt lịch học thử" only when `can(write, leads, branch)`; actions in
`src/app/staff/leads/actions.ts` (`bookTrialAction`, `cancelTrialAction`, `listTrialSessionsAction`)
through `handleStaffAction`. Feature flag until the slice is complete. Tests: service tests as the app
role in `tests/db/trial-service.test.ts` (each role; other tenant's and unheld branch's ids ->
`not_found` / 403 with one `permission.denied`; capacity block and the owner's reason; two bookings of
the last seat, one wins; clash stop for sales and override for a manager; stage moves with the setting
on and off; consent yes/no; cancel before and after attendance; attendance save by the teacher moves
the lead and writes `lead.moved`), unit tests of the pure rules, and a Playwright test of booking and
the roster tag at 375 and 1280 px.

### Migrated: message log and the retry by hand (issue #131, `drizzle/0096_message_log.sql`, ADR `0011` §3e)

The owner and branch managers see every message (sent, held, skipped, failed with its reason)
with its cost, open one to read its text and related record, and retry a failed one once.
Journal idx 79, tag `0096_message_log` (`when` 1796796000000, after `0094_trial_booking`, idx
78; snapshot `0096_snapshot.json` chained after 0094's; first written as 0088 at idx 72 after
0085, renumbered 0096 when 0086-0094 merged first; 0095 was held by another branch, #143, which
landed as 0097 and rechained after this one). A migration that merges after this
one takes a `when` above 1796796000000, the next idx and a snapshot chained after
`0096_snapshot.json`; one that changes the audit action list, `app_audit_action_category`,
`message_guard` or `message_update` starts from 0096's versions. 0096 restates the audit action
list as 0094's plus `message.viewed` and `message.retried` (`app_audit_action_category` is
unchanged: 0093's, not restated), and `message_guard` / `message_update` as 0045's / 0030's plus
the retry (no migration from 0086 to 0094 touched them, nor the log indexes). Rollback
`drizzle/down/0096_message_log.sql`: refuses while a message was retried or `audit_log` holds
`message.viewed` / `message.retried`; otherwise exact (the audit list back to 0094's verbatim),
except that `recipient_phone_masked` values go with the column (display only). `ROLLBACK_0096`
(`tests/db/rollback-0096.ts`) = `CLEAR_0096` (those entries and retried rows) + the down script;
`ROLLBACK_0094` now runs it first and `REAPPLY_0094` (= `UP_0094` + `REAPPLY_0096`) re-applies it
last (and `ROLLBACK_0096` runs `ROLLBACK_0097`, #143, first; `REAPPLY_0096` = `UP_0096` +
`REAPPLY_0097`), so `ROLLBACK_0093` / `REAPPLY_0093` and every older chain inherit it. Older tests that run a
down script restoring `message_guard`, the message CHECKs or the audit list on their own (0033,
0037 and 0082 rollback tests) go through those chains (`ROLLBACK_0094` / `ROLLBACK_0089`) and call
`dropAuditRowsOutside` with the down scripts they run. Tests: `tests/db/message-log.test.ts`.

**Schema** (`message`, no new table):

| Column / object | Meaning |
|---|---|
| `recipient_phone_masked text` | `*******123` (`maskPhone()`, CHECK `message_recipient_phone_masked_check`, the `MASKED_PHONE_PATTERN` of `message_send_log`): the number of the last channel call. Set by the worker with `sending` (a delivery column: system only). NULL before any call and on older rows |
| `retried_at`, `retried_by` (FK `app_user`, index `message_tenant_retried_by_idx`), `retry_error_code` | The retry by hand: set together, once (`message_retry_check`; `retry_error_code` in `MESSAGE_RETRYABLE_ERRORS` = `MESSAGE_ERRORS` without `send_unknown`) |
| `message_tenant_created_idx (tenant_id, created_at DESC, id DESC)` | Owner's all-branches log page |
| `message_tenant_branch_created_idx`, `message_tenant_student_created_idx` | Now end in `id DESC` (keyset pages per branch and per student) |
| `message_update` (restrictive) | `system`, OR a signed-in owner or branch manager on a row that is `failed`, not retried, not `send_unknown`, making it `queued` with `retried_by` = self |
| `message_guard` | 0045's plus: `failed` -> `queued` only as that retry (send_after = retried_at = now(), retried_by = caller, retry_error_code = old code, last_error_code NULL, nothing else changes); the retry columns never change otherwise; `recipient_phone_masked` joins the delivery columns |
| Grants | `iem_app` UPDATE on the four new columns |
| Audit | `message.viewed` (metadata `source`: `log` / `student_profile`), `message.retried` (metadata `errorCode`); entity `message`, branch = the message's; not restricted (no recipient, phone, text or type) |

**Who** (defaults rows 235-238): reads are the existing `message_select` (owner, branch managers
of the branch, `system`); accountant, HR, sales and teacher read no row (tested), and get 403 from
the app before any query. No definer: everything runs as the caller (`withTenant`).

#### Contract for the builder (slice B)

1. **Permission resource** `message_log` (`src/lib/permissions/map.ts`): read and write = owner
   `all`, branch manager `branch`; nobody else. Add it to `PERMISSION_RESOURCES`, `roles.md`
   (bullet added) and `map.test.ts`. Nav: staff segment `messages` (label "Tin nhắn", ux-content
   decides; `requires: { action: "read", resource: "message_log" }`) and
   `STAFF_SECTION_PERMISSIONS`. A refused request is `authorize()`'s audited 403.
2. **Feature** `src/features/message-log/` (`service.ts` with `import "server-only"`, `types.ts`,
   `params.ts` for the URL filters with unit tests):
   - `listMessages(ctx, filters: MessageLogFilters, cursor: MessageLogCursor | null, limit = 50):
     Promise<{ rows: MessageLogRow[]; totals: { count: number; costVnd: number }; nextCursor:
     MessageLogCursor | null }>`. `MessageLogFilters = { from: string; to: string /* local
     YYYY-MM-DD, inclusive; default the last 30 days */; branchId: string | null; types:
     MessageType[]; statuses: MessageStatus[] /* empty = every status but forwarded, row 235 */;
     studentId: string | null }`. The local days become UTC bounds with the tenant's time zone
     (`created_at >= from 00:00 local`, `< to + 1 day 00:00 local`). A `branchId` outside the
     caller's branches is a 403 (`authorize` with that branch), never an empty page.
   - Row query (as the caller; RLS keeps the branch and role rules):
     `... from message m join branch b ... join student s ... left join guardian g on g.id =
     m.guardian_id left join student_guardian sg on (sg.student_id, sg.guardian_id) =
     (m.student_id, m.guardian_id) where <filters> and (m.created_at, m.id) < ($cursorAt,
     $cursorId) order by m.created_at desc nulls last, m.id desc nulls last limit $limit + 1`
     (that exact order matches the indexes; EXPLAIN shows an index scan without a sort per
     branch). Totals: `count(*)` and `coalesce(sum(cost_vnd), 0)` over the same filters without
     the cursor, one query. Never select `rendered_text` in the list.
   - `MessageLogRow = { id, createdAt, sentAt: Date | null, branchId, branchName, studentId,
     studentName, recipientKind: "guardian" | "student", recipientName, relationship:
     GuardianRelationship | null, recipientPhoneMasked: string | null, messageType, channel:
     MessageChannel | null, status: MessageStatus, errorCode: MessageError | null,
     retryErrorCode: MessageRetryableError | null, retried: boolean, costVnd: number | null }`.
     Money as integer đồng (`cost_vnd` is bigint `mode: "number"`), shown with `formatVnd`.
   - `listStudentMessages(ctx, studentId, cursor, limit = 20)`: the same rows for one student
     (index `message_tenant_student_created_idx`), every status but forwarded, no date filter.
     The student profile shows the section only when `can(session, "read", "message_log",
     student.branchId)`; for other roles it is absent (not a 403 on the profile).
   - `getMessage(ctx, id, source: MessageViewSource): Promise<MessageDetail | null>`: the row
     plus `renderedText`, `attempts`, `lastAttemptAt`, `sendAfter`, `requestedByName`,
     `retriedAt`, `retriedByName`, `related` and `canRetry` (= status `failed`, not retried, code
     not `send_unknown`, and `can(session, "write", "message_log", branchId)`). In the same
     transaction, `writeAudit(tx, { action: "message.viewed", entityType: "message", entityId: id,
     branchId, metadata: { source } })`. Null (unknown id, another branch or tenant) answers 404
     and writes nothing.
   - `related`: `{ type, id, label, href }` read as the caller: `class_session` ->
     `/staff/classes/<classId>/sessions/<id>` (class name, local date and time);
     `lesson_report` -> `/staff/classes/<classId>/sessions/<sessionId>/report`; `exercise` -> its
     session page; `enrolment` (payment, overdue and renewal reminders: the "payment" of AC3) ->
     `/staff/students/<studentId>/enrolments/<id>` (course name); `absence_report` ->
     `/staff/students/<studentId>/absences`; `student` -> `/staff/students/<id>`. A record the
     caller cannot read or that is gone: label "no longer exists", `href` null.
   - `retryMessage(ctx, id, jobs = appJobSender()): Promise<{ ok: true } | { ok: false; reason:
     "not_found" | "not_failed" | "send_unknown" | "already_retried" }>`, after `authorize(session,
     "write", "message_log", branchId)`. In one `withTenant` transaction: `select status,
     last_error_code, retried_at, branch_id from message where id = $1` (plain SELECT, not `FOR
     UPDATE`: RLS applies `message_update`'s USING to a locking read, so a sent row would look
     missing; not found -> 404); the reason checks; then exactly
     `update message set status = 'queued', send_after = now(), last_error_code = null,
     retried_at = now(), retried_by = app_current_user_id(), retry_error_code = last_error_code
     where id = $1 and status = 'failed' and retried_at is null and last_error_code <>
     'send_unknown'` (0 rows -> `already_retried`: a double click or a concurrent retry);
     `writeAudit(... "message.retried", metadata: { errorCode: <old code> })`;
     `jobs.sendDeliver(tx, deliverPayload(tenantId, id))`. Idempotent: the second call answers
     `already_retried` and writes nothing. Server action in `src/app/staff/messages/actions.ts`
     (zod-parsed id, `revalidatePath`).
3. **Worker** (`src/lib/messaging/queue/deliver.ts`): `setSending` also sets
   `recipient_phone_masked = maskPhone(phone)` (the phone of the call; import from
   `@/lib/phone`, no `server-only`). Keep `@/lib/audit/write` for any audit import there. No other
   worker change: a retried row is an ordinary due `queued` row.
4. **Routes**: `/staff/messages` (log: filters, totals line, table at 1280 px, cards at 375 px,
   "Xem thêm" keyset paging with `?before=`), `/staff/messages/[messageId]` (detail; `?from=student`
   sets `source` to `student_profile`), the student profile's "Tin nhắn" section (latest 20 with a
   link to the log filtered by the student).
5. **i18n** (`messages/vi.json`, namespace `messageLog`; glossary terms; ux-content owns wording):
   the nine statuses (`queued`, `waiting_approval`, `held_quiet_hours`, `sending`, `sent`,
   `failed`, `skipped_no_consent`, `skipped_disabled`, `cancelled`; `forwarded` only under the
   status filter), every `MESSAGE_ERRORS` reason (including `send_unknown`, `rate_limited` and
   `internal_error`, ADR 0011 §8a), the twelve message types (with 0094's `trial_confirmation`), the three channels, recipient
   relation, filter labels, totals ("{count} tin nhắn · {cost}"), retry button, confirm and
   results (`already_retried`, `send_unknown` explained), "Đã gửi lại lúc {time} bởi {name}" with
   the earlier reason, empty states.

**Tests the builder adds**: unit (filter parsing, local-day bounds, cursor, row mapping, status and
error labels complete); DB through the services: owner sees both branches, the branch manager one
(a `branchId` of the other branch is 403), accountant, HR, sales and teacher 403 from the services,
totals equal the rows' count and cost sum across pages, `getMessage` writes one `message.viewed`
and 404s for another branch or tenant, `retryMessage` once then `already_retried`, refuses
`send_unknown` and non-failed rows, writes `message.retried` and one job; the worker sets
`recipient_phone_masked`. Playwright at 375 and 1280 px: owner filters by status and sees totals,
opens a message (text and related link), retries a failed one; a sales user gets 403 on
`/staff/messages` and no Messages section on the profile.

### Migrated: pay statement review and approval (issue #143, `drizzle/0097_pay_statement_approve.sql`)

Journal idx 80, tag `0097_pay_statement_approve` (`when` 1796797000000, after
`0096_message_log` (#131), idx 79, `when` 1796796000000; snapshot `0097_snapshot.json` chained
after `0096_snapshot.json`). First numbered 0095 (chained after `0093_pay_statement_build`, idx 77,
then rechained after `0094_trial_booking`, #154, when that landed first); renumbered 0097 and
rechained after 0096 (#131) when that landed first, so its tag sorts above every snapshot on main
(drizzle-kit diffs against the highest-numbered snapshot file). 0095 is a retired number.
Drizzle-visible: the audit action list (0096's, i.e. 0094's plus `message.viewed` /
`message.retried`, plus the four actions below). Hand-written: `app_audit_action_category`
(0093's, which neither 0094 nor 0096 changes, plus the four), `pay_statement_guard` (0087's plus
one approval check) and `app_pay_approve_statements`. Neither 0094 nor 0096 touches any other
object 0097 changes. No table, column, index, policy or grant changes: adjustments, approval and the
teacher's view use 0087's rows, row security and guards. Defaults rows 13, 33, 64, 210, 211, 212,
226 and 239 (new, a guess: a negative total).

**What it adds.**
- Audit actions in the `pay` family (`app_audit_action_category`, `AUDIT_RESTRICTED_ACTIONS`;
  `tests/db/audit-restricted.test.ts` keeps them equal): `pay_statement.approved`,
  `pay_statement.adjustment_added`, `pay_statement.adjustment_removed` (entity `pay_statement` =
  the part, branch = the part's branch) and `pay_statement.exported` (period Excel: entity
  `payroll_period`, one entry per branch in the file, like `ledger.exported`; statement PDF:
  entity `pay_statement`, one entry per part in the file). Read by the owner, branch managers,
  accountants and HR of the entry's branch; never sales, teachers, the portal or jobs.
- **Approval refuses a line another rate now applies to** (the open item of #141/#142, closed
  here): `pay_statement_guard` on draft → approved also requires, for each priced session line,
  `pay_rate_id = app_pay_rate_pick(statement teacher, line branch, class.course_id, session's local
  day).id` (a more specific or backdated rate added after the draft was calculated) and, for each
  hourly line, `amount_vnd = app_round_vnd(quantity × rate, 60, current rounding unit and mode)` (a
  rounding rule changed since). Otherwise 23514 `pay_statement_rate_stale` (the same constraint as a
  changed rate: the answer is "calculate again"). In the guard, not only in the service, so a plain
  `UPDATE` cannot skip it. A rate committed by another transaction while the approval runs is not
  seen (it counts as added after the approval; corrections go on a later period, row 212).
- `app_pay_approve_statements(p_statement_ids uuid[], p_versions integer[])` (plpgsql, `SECURITY
  INVOKER`, pinned `search_path`, `EXECUTE` to `iem_app` only): approves several draft parts at
  once. **Locks every part `FOR UPDATE` in id order** (the order `app_pay_build_statements` locks
  drafts: the #142 review follow-up, so a multi-part approval and a build cannot deadlock), then
  checks status and versions, then approves each part in id order through the guard. All or
  nothing.

```sql
app_pay_approve_statements(p_statement_ids uuid[], p_versions integer[])
  RETURNS TABLE (statement_id uuid, period_id uuid, branch_id uuid, teacher_id uuid,
                 line_count integer, session_line_count integer, adjustment_line_count integer,
                 total_vnd bigint,            -- sum of amount_vnd (may be negative, row 239)
                 version integer,             -- after approval (the version given + 1)
                 approved_at timestamptz)
-- one row per approved part, ordered by statement id
```

Refusals (SQLSTATE, constraint; DETAIL = the refused part's id where marked): not a signed-in
owner, accountant or HR → 42501 `pay_statement_approve_role`; NULL arrays → 22004; empty, over 1000,
lengths differ, a NULL or a duplicate id → 22023 `pay_statement_approve_args`; a part missing, of
another center or at a branch the caller does not write pay for (the update policy) → P0002
`pay_statement_not_found` (which one is not said); an approved part → 23514 `pay_statement_locked`
(DETAIL); a version other than the one given → 40001 `pay_statement_version_stale` (DETAIL); then
the guard's own refusals, re-raised with their SQLSTATE, constraint and message plus DETAIL:
23514 `pay_statement_unpriced`, 23514 `pay_statement_rate_stale`, 23514
`pay_statement_session_stale`, 55000 `pay_statement_period_locked`.

**Who approves (#143 AC2 vs defaults row 211).** AC2 says "the teacher's home-branch HR or the
accountant approves". The per-branch design of 0087 (row 211) is kept, being the more reversible:
each branch's part is approved by the owner, an accountant or HR **of that branch**; "Duyệt" on a
teacher's statement approves every draft part the approver holds, and a part at a branch they do
not hold waits for someone who does (the screen says so). If the owner answers row 211 with "one
person approves the whole statement", a later migration adds a home-branch rule (e.g. HR of
`teacher.home_branch_id` approves all parts through a definer) without changing the rows; nothing
here has to be undone. The business question stays open in row 211.

**Locks.** `app_pay_approve_statements`: parts `FOR UPDATE` in id order → per part the guard's period
`FOR SHARE`, rates `FOR SHARE` (id order), sessions `FOR SHARE` (id order). Build: advisory lock →
period `FOR SHARE` → drafts `FOR UPDATE` in id order. Adjustments: the part `FOR UPDATE` (the version
bump) → the line guard's part and period `FOR SHARE`. Period approval: `UPDATE payroll_period`
(row lock) → reads the parts without locking. No cycle: the only shared row both sides want is the
period, always `FOR SHARE` except in a period status change, which takes no part lock. **A service
that approves parts and then the period in one transaction locks the period `FOR UPDATE` first**
(0087), and never approves parts one by one with separate `UPDATE`s in an order other than id order.

**Contract for the builder (#143, slice C, `src/features/payroll/`).**
- Permission resource **`teacher_pay`** (no new resource; exports included): read = owner all,
  branch manager / accountant / HR their branches, teacher `own` (OWN_ROWS_FORBIDDEN: teachers never
  reach the staff pages or export routes; their view is `/teacher/pay`, authorized with
  `subjectUserId: ctx.userId` like `/teacher/pay-rates`); write = owner all, accountant / HR their
  branches; sales nothing (403, `permission.denied` audited). Adjust and approve: `write
  teacher_pay` at the part's branch. Export: `read teacher_pay` on at least one branch; the rows
  come from row security, so a branch manager's file has only their branches' parts and lines
  (AC4).
- `addPayAdjustment(deps, ctx, { periodId, teacherId, branchId, statementVersion: number | null,
  kind: "bonus" | "deduction", amountVnd, note })`: `amountVnd` a whole number 1 to
  999 999 999 999 (stored signed: a deduction is negative; `PAY_ADJUSTMENT_KINDS`), `note` trimmed,
  1 to 1000 characters, required (row 64). One transaction: (1) the teacher's part at the branch in
  the period `SELECT ... FOR UPDATE`; (2) none: `statementVersion` must be null (else
  `conflict.stale`), `INSERT pay_statement (draft) ... ON CONFLICT ON CONSTRAINT
  pay_statement_tenant_period_teacher_branch_key DO NOTHING RETURNING` (no row: `conflict.stale`);
  (3) found: approved → `pay_statement.locked`; version ≠ `statementVersion` → `conflict.stale`;
  `UPDATE pay_statement SET version = version + 1` (so an approver holding the old version is
  refused); (4) `INSERT pay_statement_line (kind 'adjustment', amount_vnd, note)`; (5) audit
  `pay_statement.adjustment_added`. The branch picker offers the caller's write branches; the
  teacher must be a teacher of the center (`teacher.not_found` 404 otherwise). `corrects_line_id`
  (a correction of an earlier approved line, #116 AC5) is not on the #143 form.
- `removePayAdjustment(deps, ctx, { lineId, statementVersion })`: read the line (must be `kind =
  'adjustment'`, else `pay_statement.not_found`), lock its part `FOR UPDATE`, approved →
  `pay_statement.locked`, version check, `DELETE` the line (0 rows → `pay_statement.locked`); if the
  part has no line left, `DELETE` the part and also write `pay_statement.discarded` (`reason:
  "empty"`, `lineCount: 0`, `totalVnd: 0`), else bump its version. Audit
  `pay_statement.adjustment_removed`.
- `approvePayStatements(deps, ctx, { parts: { statementId, version }[] })`: read the parts as the
  caller to authorize `write teacher_pay` at each branch, then `select * from
  app_pay_approve_statements($ids::uuid[], $versions::integer[])`, then one `pay_statement.approved`
  per returned row, all in one transaction. The statement page sends the teacher's draft parts the
  caller can write; the period page may offer "Duyệt tất cả" with every such part of the period (a
  refusal names the part; nothing is approved).
- `setPayrollPeriodStatus` gains `approved` (from `in_review` only): `SELECT ... FOR UPDATE` on the
  period first, then the update (0087 `payroll_period_guard`); audit `payroll_period.status_changed`.
- `listMyPayStatements(deps, ctx)` / `getMyPayStatement(deps, ctx, { periodId })`: the teacher's
  own approved parts through `app_my_pay_statements()` and `app_my_pay_statement_lines(periodId)`
  (0087 definers, unchanged: own and approved only, every branch including former ones, row 210).
  Grouped by period (newest first), parts by branch with the branch name (`branch`, tenant-wide
  readable), the part totals and the period total = their sum (no stored total; no rounding at
  summing). Session lines get their day, time and class name from one query `select cs.id,
  cs.starts_at, cs.ends_at, c.name from class_session cs join class c ... where cs.id = any($1)` as
  the teacher: row security returns their own sessions at their current branches; a line of a
  former branch has no row and is shown as "Buổi dạy" with its amount only. Adjustments last, with
  their note (the teacher sees why). A period with no approved part of theirs (another teacher's,
  or a draft) → `pay_statement.not_found` (404, the same answer either way). Not a teacher (42501
  `pay_own_teacher_only`) → the "not a teacher" state as `/teacher/pay-rates`. Not audited (own
  data).
- `exportPayrollPeriodXlsx(deps, ctx, { periodId })` (route `GET
  /api/payroll/periods/[periodId]/export`) with `src/lib/xlsx/write.ts`: sheet "Tổng hợp" (one row
  per part: teacher, branch, status, taught lines, adjustments total, total; per teacher a total
  row) and "Chi tiết" (one row per line: teacher, branch, day and time in the tenant's time zone,
  class, unit, quantity, rate, amount; adjustments with kind and note). VND as integer cells
  (`#,##0`), never floats. Two set-based queries (parts with sums; lines joined to session and
  class), read as the caller; drafts included and marked "Nháp". Nothing readable → 404
  `pay_statement.not_found`, no audit. Audit `pay_statement.exported` one entry per branch in the
  file (entity `payroll_period`, branch = that branch): `format: "xlsx"`, `scope: "period"`,
  `periodId`, `teacherId: null`, `statementCount`, `lineCount` (that branch's), `includesDraft`,
  `branchCount`.
- `exportPayStatementPdf(deps, ctx, { periodId, teacherId })` (route `GET
  /api/payroll/periods/[periodId]/teachers/[teacherId]/pdf`): PDFKit with Be Vietnam Pro (ADR 0012;
  the pattern of `src/features/receipts/pdf.ts` and `src/features/commission-statements/pdf.ts`):
  the teacher's parts the caller reads, lines per branch, part totals and the total of the parts in
  the file (a branch manager's PDF lists only their branches and says so). Drafts printed with a
  "Nháp" mark. Audit one `pay_statement.exported` per part in the file (entity = the part, branch =
  its branch): `format: "pdf"`, `scope: "statement"`, `teacherId`, `statementCount: 1`,
  `lineCount`, `includesDraft` (that part is a draft), `branchCount`. File names carry the period's
  days, never a name (`phieu-luong-2026-11-01_2026-11-30.pdf`, `bang-luong-...xlsx`).
- Audit metadata allowlists (`src/lib/audit/metadata.ts`, done in this migration's PR): approved =
  `periodId`, `teacherId`, `lineCount`, `taughtLineCount`, `adjustmentLineCount`, `totalVnd`,
  `version`; adjustment_added / _removed = `periodId`, `teacherId`, `lineId`, `kind`, `amountVnd`
  (signed), `correctsLineId` (null), `statementCreated`, `statementDiscarded`, `version` (absent when
  discarded); exported as above. Never the note text ("note" is a forbidden key token), names or
  line contents.
- Error codes (`src/lib/errors.ts` + `messages/vi.json`, builder with ux-content; messages never
  carry figures or names): 42501 `pay_statement_approve_role` or row security → `ForbiddenError`;
  P0002 `pay_statement_not_found` → `pay_statement.not_found` (404); 23514 `pay_statement_locked` /
  `pay_statement_line_locked` → **`pay_statement.locked`** (409, "Bảng lương đã duyệt; điều chỉnh
  vào kỳ sau"); 40001 `pay_statement_version_stale` → `conflict.stale`; 23514
  `pay_statement_unpriced` → **`pay_statement.unpriced`** (409, meta `branchId` of the DETAIL
  part); 23514 `pay_statement_rate_stale` / `pay_statement_session_stale` →
  **`pay_statement.needs_recalculation`** (409, meta `branchId`; the screen offers "Tính lại"); 55000
  `pay_statement_period_locked` → `payroll.period_locked`; 23514 `pay_statement_line_shape_check` /
  `pay_statement_line_note_check` → **`pay_statement.adjustment_invalid`** (422; also validated in
  the form); period approval: 55000 `payroll_period_not_in_review` →
  **`payroll.period_not_in_review`** (409), 42501 `payroll_period_approve_scope` →
  **`payroll.period_approve_scope`** (403, "cần người phụ trách tất cả chi nhánh"), 55000
  `payroll_period_draft_statements` → **`payroll.period_has_drafts`** (409).
- Pages: **Statement** `/staff/payroll/[periodId]/teachers/[teacherId]` gains, per draft part,
  "Thêm thưởng / khấu trừ" (dialog: kind, amount, branch, note) and a remove action on adjustment
  lines; "Duyệt" for the teacher (confirm dialog with each part, its branch and total; disabled with
  the reason while a part is unpriced); "Tính lại" when approval is refused as stale; "Tải PDF".
  **Period** `/staff/payroll/[periodId]` gains "Tải Excel" and "Duyệt kỳ lương" (in review, approver
  holding every active branch). **Teacher** `/teacher/pay` ("Lương của tôi", periods with totals)
  and `/teacher/pay/[periodId]` (parts by branch, lines, totals), phone-first, linked from
  `/teacher/me` (the teacher bottom navigation stays at four items). Add the routes to the
  isolation page spec. Desktop-first staff pages usable at 375 px.
- Tests: `tests/db/pay-approve.test.ts` (this migration: adjustments, approval, the stale-pick and
  rounding checks, the teacher's view, audit families, rollback). The service tests cover the
  audit entries and their metadata, the error mapping (DETAIL → branch), the branch manager's export
  (only their lines), and sales / another teacher getting 403 / 404; Playwright covers the statement
  actions, both exports and the teacher's phone view at 375 px and 1280 px.

Rollback `drizzle/down/0097_pay_statement_approve.sql` refuses while `audit_log` holds an entry of the
four actions, then drops `app_pay_approve_statements` and restores 0087's `pay_statement_guard`,
0096's audit action list and 0093's `app_audit_action_category` (unchanged by 0094 and 0096)
verbatim (statements, lines and approvals stay). In tests `ROLLBACK_0097` (`CLEAR_0097`, then the
down script) and `REAPPLY_0097` (`tests/db/rollback-0097.ts`); `ROLLBACK_0096` now runs
`ROLLBACK_0097` first and `REAPPLY_0096` (= `UP_0096` + `REAPPLY_0097`) re-applies it last, so every
older chain (`ROLLBACK_0094`, which runs `ROLLBACK_0096` first, then `ROLLBACK_0093`, and so on)
does too. A test that runs `DOWN_0096` or `DOWN_0094` on its own calls `dropAuditRowsOutside()`
with it, which removes 0097's entries too.

### Migrated: pay and commission report (issue #170, `drizzle/0099_pay_commission_report.sql`)

Journal idx 81, tag `0099_pay_commission_report` (`when` 1796799000000, after
`0097_pay_statement_approve` (#143), idx 80, `when` 1796797000000; snapshot `0099_snapshot.json`
chained after `0097_snapshot.json`). 0098 is reserved for another thread and is not on main: if it
lands first, renumbering is not needed (0099 already sorts above it), but 0099 is then rechained
after 0098 (journal `when` and order, snapshot `prevId`, audit list = 0098's plus the two below, down
script restoring 0098's list) as in "Renumbering a migration". Drizzle-visible: the audit action list
(0097's plus `pay_report.exported`, `commission_report.exported`). Hand-written:
`app_audit_action_category` (0097's plus the two), `app_pay_report_months` and
`app_commission_report_months`. No table, column, index, policy or grant changes. Defaults rows 34,
239 and 240 (new, a guess: which month an amount counts in, what "provisional" covers).

**Why SQL, not plain service queries.** Row security alone is not the issue's rule: a teacher reads
their own approved pay lines and a salesperson their own commission lines, so a plain query would
give them a (small) report where the issue says 403. The two functions refuse those roles in the
database (as `app_earned_tuition_inputs` does for tuition) and keep the aggregation in one place
for A's report and, later, the owner dashboard (D). Both are `SECURITY INVOKER`: every row is read
as the caller, so branch scoping is row security's (`restricted_pay_select`,
`restricted_commission_select`), never a parameter the service could get wrong.

```sql
app_pay_report_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (branch_id uuid, month date,                 -- month = first day
                 approved_vnd bigint, approved_statement_count integer, approved_teacher_count integer,
                 approved_line_count integer,
                 draft_vnd bigint, draft_statement_count integer, draft_teacher_count integer,
                 draft_line_count integer, unpriced_line_count integer)
app_commission_report_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (branch_id uuid, month date,
                 approved_vnd bigint, approved_statement_count integer, approved_sales_count integer,
                 approved_line_count integer,
                 draft_vnd bigint, draft_statement_count integer, draft_sales_count integer,
                 draft_line_count integer,
                 unfiled_vnd bigint, unfiled_line_count integer)
-- one row per branch and month that has anything, ordered by branch id, then month
```

- **Who.** Pay: a signed-in owner, branch manager, accountant or HR, else 42501 `pay_report_role`
  (teachers, sales, the portal, jobs). Commission: a signed-in owner, branch manager or accountant,
  else 42501 `commission_report_role` (HR, teachers, sales, the portal, jobs). Branches: row
  security (owner every branch; the others their assigned branches; the accountant's commission =
  assigned branches, row 34). A branch the caller does not hold returns no row.
- **Arguments.** `p_from`, `p_to`: first days of months, `p_from <= p_to`, at most 120 months;
  `p_branch_ids` NULL = every branch the caller reads, else at most 1000 ids, no NULL. Otherwise
  22023 `pay_report_filter` / `commission_report_filter`.
- **Months (row 240).** Pay: a statement part counts in the month of its payroll period's
  `starts_on`. Commission: a statement counts in its `period_month`; a line on no statement yet
  (`statement_id IS NULL`) counts in the month of its `earned_on`; a late line filed on a later
  month's statement counts there (never twice). All are tenant calendar dates already: no time zone
  arithmetic in the report.
- **Approved vs provisional.** `approved_*`: approved parts / statements (final, locked).
  `draft_*`: draft parts / statements (provisional: rebuilt, adjusted or discarded until approved).
  `unfiled_*` (commission only): lines no statement holds yet (provisional; the month's build files
  them, and they then move to `draft_*`). Pay amounts = sum of the lines' `amount_vnd` (may be
  negative, row 239); `unpriced_line_count` = draft session lines without a rate (their amount is
  NULL and not in `draft_vnd`; approval refuses them). Commission amounts = sum of the lines'
  `amount_vnd` + `tier_bonus_vnd` per statement (0072's statement total; may be negative).
- **Indexes** (existing): `payroll_period_tenant_starts_key`, `pay_statement_tenant_branch_period_idx`,
  `pay_statement_line_tenant_statement_idx`, `commission_statement_tenant_branch_month_idx`,
  `commission_line_tenant_statement_idx`, `commission_line_tenant_branch_earned_idx`.
- **Audit actions.** `pay_report.exported` in `pay` (read by the owner, branch managers,
  accountants and HR of the entry's branch) and `commission_report.exported` in `commission` (owner,
  branch managers, accountants of the branch; never HR). Not `finance_report.exported`: that one is
  `tuition`, which HR does not read and sales do. One action per section so that an HR export is
  visible to the pay readers and a commission export never to HR.

**Contract for the builder (#170, slice A, `src/features/finance-reports/`).**
- **Permissions** (`src/lib/permissions/map.ts`, done in this PR): `pay_report` read = owner all,
  branch manager / accountant / HR their branches; `commission_report` read = owner all, branch
  manager / accountant their branches; nobody writes either. Sales and teachers: neither (403,
  `permission.denied` audited). `finance_reports` (tuition) is unchanged: HR still gets 403 on
  earned-outstanding and cash-collected. Every `commission_report` reader reads `pay_report` at the
  same branches (`map.test.ts`), so **the page's permission is `read pay_report`** ("some section is
  readable") and the commission section is shown iff `can(ctx, "read", "commission_report")`.
  Add `"reports/pay-commission": { action: "read", resource: "pay_report" }` to
  `STAFF_SECTION_PERMISSIONS`, the nav entry under Reports (after "Cash collected",
  `requires: { action: "read", resource: "pay_report" }`; extend the `requires` resource union), and
  `/staff/reports/pay-commission` to `tests/e2e/isolation-pages.spec.ts`.
- **Params.** The cash report's month range: `parseCashParams(raw, currentMonth)` / `cashQuery`
  (`cash-params.ts`; `?from=YYYY-MM&to=YYYY-MM&branch=<uuid>`, default the current month and the five
  before, months from `reportMonths`, a reversed range swapped, a malformed branch ignored on the page
  with a notice and refused by the export with `validation.invalid`). Reuse them (rename to a shared
  `monthRangeParams` if you like); do not copy them. Current month from `todayIn(tenantTimeZone)`.
- **Branches.** `payCommissionBranchIds(ctx, branchParam, scopeBranchIds)` = like
  `financeBranchIds` but with `allowedBranchIdsFor(ctx, "read", "pay_report")`. A named branch is
  first `authorize(ctx, "read", "pay_report", branchId)` (403 `branch`); "all branches" = the
  header's branch scope filtered to the allowed ones. Commission uses the same list (its readers
  hold the same branches for both resources).
- **Service** `getPayCommissionReport(tx, ctx, { branchIds, from, to }): Promise<PayCommissionReport>`
  (`pay-commission-service.ts`, `server-only`): (1) `authorize(ctx, "read", "pay_report")` with no
  branch, before anything (an empty branch list never turns a refusal into an empty report); (2)
  `authorize` each branch id; (3) `showCommission = can(ctx, "read", "commission_report")`; (4) branch
  names (`branch`, one query, sorted `localeCompare(..., "vi")` then id); (5) `select ... from
  app_pay_report_months($ids::uuid[], $from-01, $to-01)` and, only when `showCommission`,
  `app_commission_report_months(...)`, amounts selected `::text` and turned into `number` (VND
  integers; never floats in SQL); (6) a pure model (`pay-commission-model.ts`, unit-tested) fills
  every month × branch of the range with zeros, adds per-month totals over branches and the range
  total. Empty `branchIds` → the empty report without calling the functions. 42501
  `pay_report_role` / `commission_report_role` from the database → `ForbiddenError` (cannot happen
  after step 1); 22023 `*_report_filter` → `validation.invalid`.

```ts
type PayCell = { approvedVnd: number; approvedStatementCount: number; approvedTeacherCount: number;
  draftVnd: number; draftStatementCount: number; draftTeacherCount: number; unpricedLineCount: number;
  provisional: boolean /* draftStatementCount > 0 */ };
type CommissionCell = { approvedVnd: number; approvedStatementCount: number; approvedSalesCount: number;
  draftVnd: number; draftStatementCount: number; unfiledVnd: number; unfiledLineCount: number;
  provisionalVnd: number /* draftVnd + unfiledVnd */; provisional: boolean /* draftStatementCount > 0 || unfiledLineCount > 0 */ };
type PayCommissionReport = {
  from: string; to: string; months: string[];              // YYYY-MM, oldest first
  zone: string; branchIds: string[]; branches: { id: string; name: string }[];
  pay: { rows: ({ branchId: string; month: string } & PayCell)[]; byMonth: Record<string, PayCell>; total: PayCell };
  commission: { rows: ({ branchId: string; month: string } & CommissionCell)[]; byMonth: Record<string, CommissionCell>; total: CommissionCell } | null;
};
```
  `commission: null` = not visible: the page renders no commission section and the RSC payload,
  the export and any error carry no commission figure (AC2, AC4). No person-level rows (teachers,
  salespeople) in this report: counts only; the statements screens have the detail.
- **Page** `/staff/reports/pay-commission` (Reports → Finance → "Lương và hoa hồng"; titles and
  labels from ux-content in a `payCommissionReport` namespace of `messages/vi.json`; desktop-first,
  usable at 375 px). Filters: from / to month, branch (GET form, as the cash report). Section "Lương
  giáo viên": per month, per branch, approved amount and counts, and the provisional (draft) amount
  in its own column marked "Tạm tính" (never added into the approved total), with a warning count of
  unpriced lines. Section "Hoa hồng" (only when visible): approved, draft, not yet on a statement, and
  provisional = draft + not filed, same marking. Per-month total rows and a range total. Links to
  `/staff/payroll` and `/staff/commission/statements` only for those who can read them. No view
  audit (aggregates, no personal data, like the cash report).
- **Export** `GET /api/reports/pay-commission/export?from=&to=&branch=` (`handleStaffRoute`, private
  no-store as the cash export): `authorize(read, pay_report)` first, then params (malformed branch →
  `validation.invalid`), then `authorize(read, pay_report, branch)`, then one `withTenant`
  transaction: `buildPayCommissionFile(tx, ctx, q, labels, request)` = `getPayCommissionReport` +
  `recordPayCommissionExport` + `writeXlsx` (`src/lib/xlsx/write.ts`). **One sheet per visible
  section**: "Lương giáo viên" always; "Hoa hồng" only when `report.commission` is not null (HR's file
  has the pay sheet only). Rows: month, branch, then the cells above (VND as `{ vnd }` cells, counts
  as numbers, provisional amounts in their own columns with a "Tạm tính" header), a total row per
  month when more than one branch, a range total last. File name
  `luong-hoa-hong-<from>_<to>-<today>.xlsx` (no names).
- **Audit** (`recordPayCommissionExport`, same transaction as the read: no file without its
  entries): for each branch of the file, one `pay_report.exported` and, when the commission sheet
  is in the file, one `commission_report.exported`; entity `branch`, `branchId` = it; metadata
  (allowlist in `src/lib/audit/metadata.ts`, done in this PR) `month` = from, `toMonth` = to,
  `rows` = months of that branch with any figure in that section, `includesDraft` = a provisional
  amount of that branch is in that sheet, `branchCount`. Never amounts, names or people's ids.
- **Tests.** DB: `tests/db/pay-commission-report.test.ts` (this migration: role agreement with the
  map for all six roles and jobs, figures against the seed, branch scoping for HR, accountants with
  one branch (row 34) and branch managers, drafts and not-filed commission as provisional through
  build and approval, filters, audit families and readers, rollback). Builder: model unit tests
  (zero-filled grid, totals, provisional flags, negative totals), service DB tests (HR report has
  `commission: null` and the commission function is never called; branch manager only their
  branch; sales and teacher `ForbiddenError` before any read; export sheets per role and its audit
  entries and metadata), Playwright (owner, HR and branch manager at 375 px and 1280 px; sales and
  teacher 403 on the page and the export).

Rollback `drizzle/down/0099_pay_commission_report.sql` refuses while `audit_log` holds a
`pay_report.exported` or `commission_report.exported` entry, then drops both functions and restores
0097's audit action list and `app_audit_action_category` verbatim. In tests `ROLLBACK_0099`
(`CLEAR_0099`, then the down script) and `REAPPLY_0099` (`tests/db/rollback-0099.ts`);
`ROLLBACK_0097` now runs `ROLLBACK_0099` first and `REAPPLY_0097` (= `UP_0097` + `REAPPLY_0099`)
re-applies it last, so every older chain does too. A test that runs an older down script on its own
calls `dropAuditRowsOutside()` with it, which removes 0099's entries too.

### Migrated: earned tuition for several month ends (issue #323, `drizzle/0103_earned_tuition_months.sql`)

Journal idx 82, tag `0103_earned_tuition_months` (`when` 1796803000000, after
`0099_pay_commission_report`, idx 81; snapshot `0103_snapshot.json` chained after
`0099_snapshot.json`, schema unchanged). 0100 to 0102 are reserved for other threads and are not on
main; one landing later is rechained before or after 0103 as in "Renumbering a migration". No table,
column, index, policy, grant on a table or audit action changes. Hand-written:
`app_earned_tuition_inputs_months`.

**Decision (#323).** The earned and outstanding trend (six month ends by default) uses one query for
the whole range (reports.md §10), not a stored snapshot and not fewer months. Measured at pilot size
(3,036 enrolments, 9,004 payments, 115,190 attendance marks, owner over two branches, app role with
row security, local PostgreSQL 16): `app_earned_tuition_inputs` takes about 0.85 s per month, almost
all of it the row-security filters of `attendance` and `class_session` on every mark up to the month
end (the plan uses the tenant/enrolment indexes; no index is missing). Six calls took about 5 s; the
new function takes about 1.0 to 1.2 s for six months and 1.15 s for twelve, and replaces the page's
single call (the chosen month is the last month of the range). A snapshot was not chosen: it needs
invalidation for late payments, voids, refunds, transfers, corrected marks and expired credits, and
the as-of rule already gives the right figures without it.

```sql
app_earned_tuition_inputs_months(p_branch_ids uuid[], p_from date, p_to date)  -- invoker, STABLE; EXECUTE for iem_app
  RETURNS TABLE (month_from date, month_to date, <the columns of app_earned_tuition_inputs>)
-- for each month p_from..p_to (first days of months, at most 24), exactly the rows
-- app_earned_tuition_inputs(p_branch_ids, month_from, month_to) returns; ordered by month, branch, enrolment
```

- **Who and arguments.** As `app_earned_tuition_inputs`: 42501 `earned_tuition_role` unless a
  signed-in owner, branch manager or accountant; branches through `app_can_read_finance` and row
  security as the caller. 22023 `earned_tuition_filter` when a date is not a first day, the months
  are out of order or more than 24, or the branch list has a NULL or more than 1000 ids.
- **How.** Attendance and expired make-up credits are counted once per enrolment and tenant-calendar
  month, then summed up to each month end; payments, refunds and transfer amounts are summed per
  month end with the same as-of dates. Price, pauses and the end event are not dated, as before.
- **Keep the two together.** A change to the earned-tuition inputs changes both functions in the
  same migration; `tests/db/earned-tuition-months.test.ts` compares them month by month (owner,
  branch manager, accountants; sessions across midnight UTC, excused and cancelled sessions, pause,
  ending refund, transfer, payment before the start, expired credit) and must keep passing.
- **Service.** `getEarnedTuitionMonths(tx, ctx, { branchIds, month, months = 6 })` in
  `src/modules/records/earned-tuition.ts` returns one `EarnedTuitionReport` per month, oldest first,
  each equal to `getEarnedTuition` for that month (same authorization, rounding and pause setting).
- **Scaling note.** The cost grows with the tenant's attendance history (every mark up to the last
  month end is read once). If a tenant's history makes the page miss its time target, the next step
  is a lower bound on the attendance read (marks before the first open day counted from a stored
  per-enrolment total), decided then with measurements, not a month-end snapshot of money.

Rollback `drizzle/down/0103_earned_tuition_months.sql` drops the function. In tests `ROLLBACK_0103`
and `REAPPLY_0103` (`tests/db/rollback-0103.ts`); `ROLLBACK_0099` now runs `ROLLBACK_0103` first and
`REAPPLY_0099` (= `UP_0099` + `REAPPLY_0103`) re-applies it last, so every older chain does too.

### Migrated: one-off session changes (issue #101, `drizzle/0104_schedule_change.sql`)

Journal idx 83, tag `0104_schedule_change` (`when` 1796804000000, after `0103_earned_tuition_months`,
idx 82; snapshot `0104_snapshot.json` chained after `0103_snapshot.json`). 0100 to 0102 are held by
other threads: whichever lands later rechains after the newest snapshot on main and, if it changes
the audit action list, writes the union. Rollback `drizzle/down/0104_schedule_change.sql` refuses
while a `class_session.moved` / `.cancelled` / `.added` entry exists, then drops the table and its
two trigger functions and restores 0099's action list verbatim. `ROLLBACK_0104`
(`tests/db/rollback-0104.ts`) clears those entries first; `ROLLBACK_0103` runs it first and
`REAPPLY_0103` (= `UP_0103` + `REAPPLY_0104`) re-applies it last, so every older chain inherits it.
0105 (#103) is newer: `ROLLBACK_0104` runs `ROLLBACK_0105` first and `REAPPLY_0104` re-applies it
last. Tests: `tests/db/schedule-change.test.ts` (as `iem_app`: the guard's cases, roles, branches,
tenants, append-only, the kept history, audit actions, rollback chain). Seed: one `added` row per
branch describing an existing session as it is (tenancy and branch-isolation suites; no session
changes).

**What already existed and is reused, unchanged.** `class_session.status` has `scheduled`, `moved`,
`cancelled`, `taught` since `0005`. `class_session_busy_sync` (`0008`) drops a cancelled session's
busy slot and moves a moved one. `app_room_clash_check` (`0086`) refuses a double-booked room on the
session write (23P01 `room_double_booking`). `class_session_guard` (`0015`): teacher and substitute
teach at the branch, sales never touch a taught session. `app_relink_class_lessons` (`0026`) gives
lessons in date order (cancelled: none). `app_session_roster` (`0054`) is by date (places covering
the session's local date, paused places out), so a moved or added session lists the students whose
place covers its new day without any roster write. `checkClashes` (#100) has `excludeSessionIds`
for one-off moves.

**New table `schedule_change`** (slice C; branch-scoped, forced RLS; `S I` for `iem_app`, never
`U`/`D`):

| Column | Meaning |
|---|---|
| `class_id`, `branch_id` | the class (key `(tenant, class, branch)` → `class`, cascade: the log goes with its class) |
| `class_session_id` | the session (key `(tenant, session, class, branch)` → `class_session`, `ON DELETE SET NULL (class_session_id)`: a regeneration (defaults row 87) deletes untaught sessions, the history stays). Required on insert (guard) |
| `kind` | `moved`, `cancelled`, `added` (one-off extra session), `replacement` (added for a cancelled one); `substitute` from 0115 (#106: substitute assigned, changed or removed; below) |
| `previous_starts_at`, `previous_ends_at`, `previous_room_id`, `previous_teacher_id` | before (`moved`, `cancelled`); NULL for `added` / `replacement` |
| `starts_at`, `ends_at`, `room_id`, `teacher_id` | after (`moved`, `added`, `replacement`); NULL for `cancelled` |
| `reason_code` | `SCHEDULE_CHANGE_REASON_CODES`: `teacher_unavailable`, `room_unavailable`, `center_closed`, `family_request`, `low_attendance`, `other`; **required for `cancelled`**, optional otherwise (defaults row 242) |
| `reason_note` | optional free text, trimmed, ≤ 500 (`SCHEDULE_NOTE_MAX`); never in the audit log |
| `replaces_change_id` | `replacement` only (CHECK): the `cancelled` row it makes up for; unique (one replacement per cancel) |
| `changed_by`, `changed_at` | stamped by `schedule_change_stamp` (BEFORE INSERT): `app_current_user_id()`, `now()` (UTC) |

Room and teacher columns are snapshots without foreign keys, so the log never blocks deleting a
room (rooms service maps only the session, class and booking keys to `rooms.in_use`). Indexes:
`(tenant, class, changed_at)`, `(tenant, branch, changed_at)` (#139's read), `(tenant,
class_session_id)` partial, `(tenant, replaces_change_id)` unique partial, `(tenant, changed_by)`
partial.

**Row security.** `tenant_branch_isolation` (tenant and allowed branches, every command);
restrictive `schedule_change_teacher_select` (a teacher reads only rows whose `teacher_id` or
`previous_teacher_id` is theirs); restrictive `schedule_change_plan_insert`
(`app_can_plan_schedule()`: owner, branch manager, sales; defaults row 41). HR and accountants read
the log of their branches (they read the sessions too) and cannot write it.

**`schedule_change_guard`** (AFTER INSERT, so row security refuses first; SECURITY INVOKER; 23514
`schedule_change_session_check` / `schedule_change_replaces_check`): the session is read under the
caller's row security (not visible: refused) and must be described as it now is: `moved` = status
`moved`, the new times, room and teacher equal the session's and differ from the previous ones;
`cancelled` = status `cancelled`; `added` / `replacement` = status `scheduled` with the new values;
a `replacement` names a `cancelled` row of the same class. So **write the session first, then the
log row**, in the same transaction. The log can never describe a taught session (AC4 backstop).

**No definer, no change to `class_session`.** Sequence numbers and lesson links are the service's
(below); the existing triggers do the rest.

**Service contract** (`src/features/classes/session-changes.ts`, slice C; permission
`authorize(ctx, "write", "classes", branchId)`: owner, branch manager and sales of the class's
branch; HR, accountant, teacher → `forbidden` 403 (AC6). Times are UTC ISO strings on the wire; the
editor converts from the tenant's zone. Behind the feature flag until #101 is done):

```ts
// Reason codes: SCHEDULE_CHANGE_REASON_CODES (src/db/schema.ts); labels in the i18n files.
type ClashOverrideInput = { reasonCode: ClashOverrideReasonCode } | null;   // as #100

moveSession(deps: ClassDeps, ctx, raw: {
  id: string; version: number;
  startsAt: string; endsAt: string; roomId: string | null; teacherId: string | null;
  reasonCode?: ScheduleChangeReasonCode | null; reasonNote?: string | null; clashOverride?: ClashOverrideInput;
}): Promise<Result<SessionChangeSaved>>

cancelSession(deps: ClassDeps, ctx, raw: {
  id: string; version: number;
  reasonCode: ScheduleChangeReasonCode; reasonNote?: string | null;
  addReplacement?: boolean;                 // default true (AC2); the editor shows it ticked
  clashOverride?: ClashOverrideInput;       // for the replacement's clashes
}): Promise<Result<SessionChangeSaved & { replacement: SessionRef | null }>>

addSession(deps: ClassDeps, ctx, raw: {
  classId: string; startsAt: string; endsAt: string;
  roomId?: string | null; teacherId?: string | null;   // default: the class's room and teacher
  reasonCode?: ScheduleChangeReasonCode | null; reasonNote?: string | null; clashOverride?: ClashOverrideInput;
}): Promise<Result<SessionChangeSaved>>

previewSessionChange(tx, ctx, raw: ({ action: "move" } & MoveInput) | ({ action: "cancel"; id: string; addReplacement: boolean })
  | ({ action: "add" } & AddInput)): Promise<Result<ClashReport & { replacement: { startsAt: string; endsAt: string } | null }>>
  // read only; the editor calls it (debounced) as #100's preview

listScheduleChanges(tx, ctx, q: { branchIds: string[]; from: string; to: string; classId?: string }): Promise<ScheduleChangeView[]>
  // read "classes" at the branches; ordered by changed_at (a replacement after its cancellation), id; for the class detail history and #139
  // kind `substitute` (#106, 0115): previous and next carry the session's (unchanged) times and room; teacherId is the
  // substitute before (previous) and after (next), null = none; the class teacher is not in the row

type SessionRef = { id: string; sequenceNo: number; startsAt: string; endsAt: string };
type SessionChangeSaved = SessionRef & { version: number; changeId: string; status: "moved" | "cancelled" | "scheduled";
  clashWarnings: Clash[]; plannedEndDate: string | null };
type ScheduleChangeView = { id: string; classId: string; classSessionId: string | null; kind: ScheduleChangeKind;
  previous: { startsAt: string; endsAt: string; roomId: string | null; teacherId: string | null } | null;
  next: { startsAt: string; endsAt: string; roomId: string | null; teacherId: string | null } | null;
  reasonCode: ScheduleChangeReasonCode | null; reasonNote: string | null; replacesChangeId: string | null;
  changedBy: string | null; changedAt: string };
```

**Order of one save** (one `withTenant`; lock order as #99: class row, then its sessions):

1. Validate (zod): end after start, at most 24 h; note trimmed, empty = NULL, ≤ 500; reason code
   in the list (required for cancel).
2. Read the session's class id, then `SELECT ... FOR UPDATE` the class (RLS: another branch or
   tenant → `not_found` 404), then the session `FOR UPDATE`; `authorize` at the class's branch.
3. Refuse (409): `class_sessions.taught` (status `taught`, AC4), `class_sessions.has_attendance`
   (attendance recorded, as regeneration keeps such sessions, defaults row 87),
   `class_sessions.cancelled` (moving or cancelling a cancelled session), `classes.class_closed`
   (class finished or cancelled), `conflict.stale` (version). A move that changes nothing:
   `validation.invalid`. A new start before now: `class_sessions.in_past` for sales; the owner and
   branch managers may (they also mark sessions taught late; defaults row 242).
4. Clash check (#100) on the session the save creates or changes: `checkClashes(tx, ctx, { branchId,
   classId, sessions: [{ key: <session id or "replacement" / "new">, startsAt, endsAt, teacherId:
   <substitute ?? teacher>, roomId }], excludeSessionIds: [<moved session id>], maxStudents:
   class.max_students })`, every kind. Answers exactly as #100's table (`classes.clashes` 409 with
   `details: { clashes, canOverride }`; `classes.clash_override_not_allowed` 403; with an allowed
   override, `class.clash_overridden` with `via: "session_moved"` or `"session_added"` (replacement
   included) after the change's own entry). A cancel without replacement checks nothing.
5. Write the session:
   - **move:** `status = 'moved'`, new times, room, teacher; when the new teacher is the session's
     substitute, clear `substitute_teacher_id` (CHECK `class_session_substitute_check`); `version + 1`;
     keep `sequence_no`.
   - **cancel:** `status = 'cancelled'`, `version + 1`; nothing else changes.
   - **add / replacement:** insert `status = 'scheduled'`, `sequence_no = max(sequence_no) + 1` of the
     class (read under the class lock, so two adds cannot take the same number; existing numbers,
     taught ones included, never change: AC3 "the next sequence"). Replacement slot: the class's
     first weekly-pattern slot strictly after its last session that is not cancelled, skipping days
     closed for the center or the branch (as generation, defaults rows 20 and 28), with the class's
     current teacher and room. A pure helper next to `planSessions` in `plan.ts`, unit-tested.
   - 23P01 `room_double_booking` → `class.room_double_booked` with `details.clashes` (as #100);
     23514 teacher not at the branch → `classes.teacher_not_at_branch`; inactive room or teacher →
     `classes.room_inactive` / `classes.teacher_inactive`.
6. Insert the `schedule_change` row(s) (after the session write; the guard checks them):
   `moved` with previous and new values; `cancelled` with previous values and the reason; then the
   replacement's row (`replacement`, `replaces_change_id` = the cancel row); `added` for a one-off.
7. `relinkClassLessons(tx, classId)` (#99): the lessons follow the new date order; a cancelled
   session loses its lesson; an added or replacement session gets the next lesson (AC3).
8. `class.planned_end_date` = local date of the class's last session that is not cancelled (a
   derived date, no `class.version` bump, as `regenerate`).
9. Audit, same transaction (entity `class_session`, branch = the class's): `class_session.moved`,
   `class_session.cancelled` (`replacementId` when one was added), `class_session.added`
   (`kind: "one_off" | "replacement"`, `replacesId`). Metadata in `src/lib/audit/metadata.ts`:
   ids, UTC instants, the reason code, `fields` of a move; never the note, a class or person name.

**Reads.** The class detail lists sessions by `starts_at` (then `sequence_no`); moved and cancelled
sessions stay in the list with their status, and the shown number is the stored `sequence_no`, so a
one-off added between sessions keeps the next number (defaults row 242). Portal and timetables are
unchanged (they already show `moved` and `cancelled`). No parent message in #101: #139 reads
`listScheduleChanges` by branch and `changed_at` (it may add its own "notified" table then; this
log stays append-only).

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input, or a move that changes nothing |
| `forbidden` | 403 | HR, accountant, teacher; a branch the user does not have (as `authorize`) |
| `not_found` | 404 | session or class not visible |
| `conflict.stale` | 409 | session `version` differs |
| `class_sessions.taught` | 409 | the session is taught (AC4) |
| `class_sessions.has_attendance` | 409 | attendance already recorded for it |
| `class_sessions.cancelled` | 409 | move or cancel of a cancelled session |
| `class_sessions.in_past` | 409 | sales: the new start is not after now |
| `classes.class_closed` | 409 | class finished or cancelled |
| `classes.clashes`, `classes.clash_override_not_allowed`, `class.room_double_booked` | 409 / 403 / 409 | as #100 |

**Builder checklist (#101).** Errors in `src/lib/errors.ts` and i18n (ux-content, glossary): the
four `class_sessions.*` codes, the reason codes, the editor; tests: unit (replacement slot helper,
closed days, pattern with two slots a week), `tests/db/session-changes-service.test.ts` as the app
role (each AC; taught and attended sessions refused; owner, branch manager and sales of the branch
allowed, HR, accountant and teacher 403, sales at the other branch 403/404; one log row and one
audit entry per change, two for cancel with replacement; lessons relinked; `teacher_busy_slot`
follows; roster of a moved and an added session; room double booking; override by role), Playwright
at 375 and 1280 px.

### Migrated: teacher weekly availability (issue #103, `drizzle/0105_teacher_availability.sql`)

Journal idx 84, tag `0105_teacher_availability` (`when` 1796805000000, after
`0104_schedule_change`, idx 83, #101; snapshot `0105_snapshot.json` chained after
`0104_snapshot.json`; only the audit action list changed: 0104's list plus `availability.saved`).
Slice C, on 0086's (#76) `teacher_availability`:
table, branch policy, column grants and `app_can_write_availability()` are **unchanged** (they
already give AC1, AC3 and AC5: per-branch rows per ISO weekday, `available` ranges or a whole-day
`day_off`, `valid_from`/`valid_to`; written by the teacher (own), the owner, HR and branch managers
at branches they hold; read by every staff role of the branch, a teacher only their own). What was
missing, and is all 0105 adds:

1. **Audit action `availability.saved`** (CHECK `audit_log_action_check`; not restricted, so
   `app_audit_action_category` is untouched). TypeScript: `AUDIT_ACTIONS` and its metadata shape
   are in this commit.
2. **`app_teacher_availability_elsewhere(p_teacher_id uuid, p_branch_id uuid, p_from date)`**,
   `SECURITY DEFINER`, pinned `search_path`, `EXECUTE` to `iem_app` only. AC2 needs the teacher's
   ranges at the *other* branches, which a branch-1 manager or HR cannot read under the branch
   policy. Returns `(branch_id, weekday, start_time, end_time, valid_from, valid_to)` for the
   teacher's `available` rows at branches other than `p_branch_id` with `valid_to` NULL or `>=
   p_from`; `branch_id` is NULL unless the caller holds that branch (owner and the teacher get it).
   Never kind, id, version or anything else. Refusals: 42501 `availability_elsewhere_role` unless a
   signed-in user with `app_can_write_availability(p_teacher_id, p_branch_id)` (sales, accountant,
   another branch, another teacher, portal, jobs); 23514 `availability_teacher_branch` when the
   teacher does not teach at `p_branch_id`; 22023 `availability_elsewhere_from` for a NULL date.
3. **Policy `teacher_availability_reader`** (`FOR SELECT TO iem_owner`, `tenant_id =
   app_current_tenant_id() AND current_setting('app.availability_reader', true) = 'on'`): the 0086
   `leave_request_part_reader` pattern. The definer sets the marker for its one query and puts the
   caller's value back; the policy never applies to `iem_app`. Listed in
   `BRANCHLESS_PERMISSIVE_POLICIES` (`tests/db/catalog.ts`) and the definer inventory
   (`tests/db/portal-sign-in.test.ts`).

Rollback `drizzle/down/0105_teacher_availability.sql` refuses while an `availability.saved` entry
exists, then drops the function and the policy and restores 0104's audit action list verbatim (no
table change; availability rows stay). `ROLLBACK_0105` / `REAPPLY_0105`
(`tests/db/rollback-0105.ts`) clear those entries first; `ROLLBACK_0104` now runs `ROLLBACK_0105`
first and `REAPPLY_0104` (= `UP_0104` + `REAPPLY_0105`) re-applies it last, so every older chain
(`ROLLBACK_0103`, `ROLLBACK_0099`, ...) does too. Tests: `tests/db/teacher-availability.test.ts` (as `iem_app`: branch hidden from a
branch-1 manager and HR, shown to the owner and the teacher; day-off and ended rows left out; every
refused caller incl. another tenant's owner; the marker neither widens the app role's reads nor
leaks out of the call; definer shape and grants; the action in the CHECK and unrestricted;
rollback refuses with an entry, then down (0104's list stays), up and the 0103 chain).

**Decisions.**

- **Saving replaces the week from a date; history stays.** A save is the whole week of one teacher
  at one branch from `validFrom` (default today in the tenant zone; never earlier than today,
  defaults row 243). In one transaction: rows of that teacher and branch with `valid_from >=
  validFrom` are deleted (a later planned week is replaced; the screen says so beforehand), rows
  that started earlier and are still valid on `validFrom` get `valid_to = validFrom - 1`, then the
  new rows are inserted with `valid_to` NULL. Rows never change teacher or branch (column grants).
  An empty week is allowed (the teacher clears their hours; the clash check then gives no warning,
  defaults row 225). A weekday with no row while the week has some `available` row is "not
  available" (the clash checker's `outside_hours`, #100).
- **Day off** is a `day_off` row with no times (the editor never writes partial-day `day_off`
  rows; the schema allows them and `availabilityProblem` handles them). A weekday cannot have both
  a `day_off` and `available` ranges at the same branch (validation). Per branch (defaults row 243);
  "all my branches" in the editor is one save per branch the caller may write, each its own
  transaction and audit entry.
- **Cross-branch overlap and travel buffer (AC2, defaults rows 12 and 244).** Refused (never
  overridable) when a new `available` range and a range from `app_teacher_availability_elsewhere`
  share the weekday, their validity dates intersect (`[valid_from, coalesce(valid_to, ∞)]`, new
  rows `[validFrom, ∞)`), and the gap between the time ranges is **less than**
  `schedule.travel_buffer_minutes` (overlap counts as a negative gap; exactly the buffer is
  allowed; one center-wide value, read with `getTenantSettings`, the same setting as #100). Ranges
  at the same branch must not overlap (back to back is fine): validation. The check reuses the
  semantics of `teacherConflict` in `src/features/clashes/rules.ts` on local times; a pure
  `rangeConflict` lives in `src/features/availability/rules.ts`.
- **No database backstop for AC2; the service serialises per teacher.** Before reading, the save
  takes `pg_advisory_xact_lock(hashtextextended('availability:' || tenant || ':' || teacher, 0))`
  (plain Postgres, held to commit), so two saves for one teacher at two branches run one after the
  other and the second (READ COMMITTED) sees the first's rows through the definer. A database
  trigger was rejected: it would read a tenant setting and other branches' rows on every write and
  duplicate the rule; every writer is this service (the seed and tests write directly on purpose).
- **Conflicting sessions are a warning, never a change (AC4).** After writing (same transaction),
  the service lists the teacher's sessions at **that branch** from `max(validFrom start, now)` that
  are not cancelled, where the teacher is the effective teacher (`teacher_id` with no substitute, or
  `substitute_teacher_id`), and that `availabilityProblem` (`src/features/clashes/rules.ts`, the
  #100 rule, on the session's local date, weekday and times) flags against the **new** rows (the
  week just saved plus earlier rows still valid on those dates). Read under the caller's row
  security (planners of the branch; a teacher reads sessions they teach or cover). At most 50
  listed by start, with the total count; one statement. `previewAvailability` runs the same
  validation, AC2 check and conflict list without writing, so the screen can warn before saving.
- **Week grid (AC3).** One branch, one week (Monday, tenant zone). Rows: the active teachers linked
  to the branch (`teacher_branch`), at most 200. Per teacher and day: `available` ranges and `off`
  from that branch's rows valid on that date, and `busy` intervals from `app_teacher_timetable`
  (one statement: `unnest(teacher ids) CROSS JOIN LATERAL app_teacher_timetable(id, weekStart,
  weekEnd)`), **every** item reduced to `busy` with local times only (no class, room, branch or
  kind; cancelled sessions and `replaced` ones are dropped first). An approved leave shows as busy
  for the whole day (0086's known limit). Statements: teachers (1), availability (1), busy (1),
  zone (1); indexes `teacher_availability_tenant_branch_idx`, `teacher_branch` key and the 0086
  timetable indexes. No N+1.
- **Permissions.** New resource `teacher_availability` in `src/lib/permissions/map.ts`
  (builder): `read: { owner: "all", branch_manager: "branch", hr: "branch", accountant: "branch",
  sales: "branch", teacher: "own" }`, `write: { owner: "all", branch_manager: "branch", hr:
  "branch", teacher: "own" }`; same as `app_can_write_availability()` and the 0086 read policy.
  Update `docs/specs/roles.md` row "Availability" with the resource name. A teacher's `own`: the
  service resolves `app_current_teacher_id()` (or `getOwnTeacher`) and refuses another `teacherId`
  with `ForbiddenError` before any query; row security refuses it too.

**Module and contract** (`src/features/availability/`, slice C: `types.ts`, `rules.ts` (pure,
unit-tested), `service.ts`, `actions.ts`; pages `src/app/teacher/availability/` (phone editor, the
teacher's own branches) and `src/app/staff/teachers/availability/` (desktop grid; a teacher's editor
reached from a grid row)):

```ts
// types.ts
export const AVAILABILITY_KINDS = ["available", "day_off"] as const;   // = TEACHER_AVAILABILITY_KINDS
export const MAX_RANGES_PER_DAY = 6;
export const MAX_CONFLICTS_LISTED = 50;
export const MAX_GRID_TEACHERS = 200;
export type LocalTime = string;                 // "HH:MM", 00:00-23:59, minutes only
export type AvailabilityDay =
  | { weekday: 1|2|3|4|5|6|7; kind: "available"; ranges: { start: LocalTime; end: LocalTime }[] } // 1..MAX_RANGES_PER_DAY, end > start, no overlap
  | { weekday: 1|2|3|4|5|6|7; kind: "day_off" };
export type AvailabilityWeekInput = {
  teacherId: string; branchId: string;
  validFrom: string;                            // YYYY-MM-DD, >= today (tenant zone), <= today + 366
  days: AvailabilityDay[];                      // weekdays unique; a missing weekday = not available
  revision: string | null;                      // from getAvailability; null when none existed
};
export type AvailabilityPlan = { validFrom: string; validTo: string | null; days: AvailabilityDay[] };
export type TeacherAvailability = {
  teacherId: string; branchId: string;
  current: AvailabilityPlan | null;             // valid today
  upcoming: AvailabilityPlan[];                 // valid_from > today, by date
  revision: string;                             // `${rowCount}:${max(updated_at, created_at) ISO}` of the teacher-branch rows
  travelBufferMinutes: number;
};
export type AvailabilityConflict = {            // AC4, sessions at the branch only
  classSessionId: string; classId: string; classCode: string; className: string;
  startsAt: string; endsAt: string;             // ISO UTC
  date: string;                                 // local date
  reason: "day_off" | "outside_hours";
};
export type AvailabilitySaved = {
  revision: string;
  conflicts: AvailabilityConflict[];            // <= MAX_CONFLICTS_LISTED, by startsAt
  conflictTotal: number;
};
export type OtherBranchClash = {                // AC2 refusal detail
  weekday: number; start: LocalTime; end: LocalTime;  // the new range
  other: { branchId: string | null; start: LocalTime; end: LocalTime; validFrom: string; validTo: string | null };
  travel: boolean;                              // no overlap, gap < buffer
};
export type ElsewhereRow = { branchId: string | null; weekday: number; startTime: LocalTime; endTime: LocalTime;
                              validFrom: string; validTo: string | null };   // app_teacher_availability_elsewhere
export type GridCell = { date: string; off: boolean; available: { start: LocalTime; end: LocalTime }[];
                         busy: { start: LocalTime; end: LocalTime }[] };   // busy clipped to the day; no detail
export type AvailabilityGrid = {
  branchId: string; weekStart: string; days: string[];   // 7 local dates
  teachers: { teacherId: string; fullName: string; hasAvailability: boolean; cells: GridCell[] }[];
  travelBufferMinutes: number;
};

// rules.ts (pure; unit tests next to it)
validateWeek(days: AvailabilityDay[]): null | { field: string; code: "availability.ranges_overlap" | "availability.day_conflict" | "validation.invalid" }
rangeConflict(a: { start: LocalTime; end: LocalTime }, b: { start: LocalTime; end: LocalTime },
              bufferMinutes: number): null | { travel: boolean }      // exactly bufferMinutes apart: null
datesIntersect(aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean
otherBranchClashes(days: AvailabilityDay[], validFrom: string, elsewhere: ElsewhereRow[], bufferMinutes: number): OtherBranchClash[]
toRows(days: AvailabilityDay[]): { weekday: number; kind: "available" | "day_off"; startTime: string | null; endTime: string | null }[]
// conflicts reuse availabilityProblem() from src/features/clashes/rules.ts (same slice; do not copy it)

// service.ts (every function: one withTenant by the caller; Result<T> errors from src/lib/errors.ts)
getAvailability(tx: Tx, ctx: PermissionContext, raw: { teacherId: string; branchId: string })
  : Promise<Result<TeacherAvailability>>
  // authorize(ctx, "read", "teacher_availability", branchId, { entity: { type: "teacher", id }, ownRows: true })
  // + own-teacher check for the teacher role; the teacher must teach at the branch (else not_found)
previewAvailability(tx, ctx, raw: AvailabilityWeekInput)
  : Promise<Result<{ otherBranch: OtherBranchClash[]; conflicts: AvailabilityConflict[]; conflictTotal: number }>>
  // write authorization as below; reads only, no lock, no audit
saveAvailabilityWeek(deps: { tx: Tx; request?: AuditRequest; now?: () => Date }, ctx, raw: AvailabilityWeekInput)
  : Promise<Result<AvailabilitySaved>>
  // 1. parse (zod), validateWeek; 2. authorize(ctx, "write", "teacher_availability", branchId,
  //    { entity: { type: "teacher", id: teacherId }, ownRows: true }) + own-teacher check;
  // 3. teacher active and linked to the branch; 4. advisory lock (above); 5. revision check (409
  //    availability.stale); 6. app_teacher_availability_elsewhere(teacherId, branchId, validFrom) +
  //    otherBranchClashes → 409 availability.other_branch_clash with details.clashes; 7. delete /
  //    end / insert (above); 8. conflicts; 9. audit availability.saved in the same transaction.
getAvailabilityGrid(tx, ctx, raw: { branchId: string; week?: string })   // week: any date in it; default this week
  : Promise<Result<AvailabilityGrid>>
  // authorize(ctx, "read", "teacher_availability", branchId) WITHOUT ownRows: teachers get 403
  // (their own week is the editor and the timetable); sales and accountant read (AC5)
```

**Audit metadata** (`availability.saved`, entity `teacher` = the teacher, branch = the saved
branch; in `src/lib/audit/metadata.ts`): `validFrom`, `rangeCount`, `dayOffWeekdays` (1-7),
`endedCount` (earlier rows closed), `replacedCount` (rows from `validFrom` on deleted),
`conflictCount` (the total, AC4). Never times of another branch, names or free text. Reads are not
audited (no personal data beyond a staff member's working hours).

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input (time format, weekday twice, `validFrom` in the past or too far, more than `MAX_RANGES_PER_DAY`) |
| `availability.ranges_overlap` | 400 | two ranges of one weekday at the branch overlap (field `days.<i>.ranges`) |
| `availability.day_conflict` | 400 | a weekday is both a day off and available |
| `forbidden` | 403 | not a writer (sales, accountant; another teacher; a branch not held); the grid for a teacher |
| `not_found` | 404 | the teacher is unknown, inactive or not at the branch (23514 `availability_teacher_branch` maps here) |
| `availability.other_branch_clash` | 409 | AC2; `details: { clashes: OtherBranchClash[]; travelBufferMinutes }` (branch id NULL when not held: "another branch") |
| `availability.stale` | 409 | `revision` does not match (someone saved meanwhile); reload |

**Builder checklist (#103).** Registry: `usedBy: [100, 103]` on `schedule.travel_buffer_minutes`;
the `teacher_availability` permission resource and `roles.md`; errors and i18n (editor, grid legend
available / busy / off, the warning list, the two refusals; glossary terms via `ux-content`).
Tests: `src/features/availability/rules.test.ts` (overlap; buffer at 29, 30 and 31 minutes; same
branch back to back allowed; date windows that do not intersect; day off plus ranges refused),
`tests/db/availability-service.test.ts` as the app role (teacher own at both branches and refused
for another teacher; branch-1 manager and HR edit teacher 1 at branch 1 and are refused at branch 2;
sales and accountant read the grid and get `forbidden` on save; a branch-1 manager's AC2 refusal
names no branch while the owner's names it; history: earlier row ended, later plan replaced;
conflicts listed and sessions unchanged; one audit entry per save with no times; the grid shows
another branch's session only as busy; two concurrent saves at two branches: the second is
refused), and Playwright at 375 px (editor) and 1280 px (grid).

### Migrated: teacher leave requests (issue #104, `drizzle/0106_leave_requests.sql`)

Journal idx 85, tag `0106_leave_requests` (`when` 1796905000000, after
`0105_teacher_availability`, idx 84, #103; snapshot `0106_snapshot.json` chained after
`0105_snapshot.json`; audit action list = 0105's plus `leave.requested`, `leave.withdrawn`).
Slice C, on 0086's (#76) leave schema: `leave_request`, `leave_request_part`, their policies,
guards, the decision/withdrawal lock, the busy-slot projection (`busy`, nothing more: defaults row
35) and `app_leave_request_parts()` are **unchanged** and already give AC2 (one pending part per
affected branch), AC3 (one part at the home branch when nothing is affected, defaults row 54), AC5
(HR of the home branch and the owner read every part through `app_leave_request_parts`), AC6
(other branches see an approved leave only as `busy`, a pending one not at all, defaults row 207)
and the denial of sales and accountants (`leave_request_part_read`). What was missing, and is all
0106 adds:

1. **Part days (AC1).** `leave_request.starts_time` (local time the leave starts on `starts_on`)
   and `ends_time` (local time it ends on `ends_on`), `time`, NULL = the whole day
   (`leave_request_times_check`: `ends_time` is never `00:00`, use NULL for "to the end of the
   day"; on a one-day leave `ends_time > starts_time`; over several days any times). The leave covers
   `[starts_on + starts_time, ends_on + ends_time)` in the tenant zone:
   `app_leave_bounds(date, date, time, time)` (new overload; 0086's two-argument form stays).
   `leave_request_part_busy_sync` is redefined to use it, so an approved part day makes the teacher
   busy for those hours only (defaults row 245; this also narrows 0086's known limit for part days).
   Neither column is writable by the app (no grant), like the dates.
2. **In-app notifications (AC2, AC3).** New table `notification` (Platform, tenant-level, no
   `branch_id`): `recipient_user_id` (→ `app_user`, cascade), `kind` (`leave.requested`,
   `leave.withdrawn`; CHECK `notification_kind_check`), `entity_type` (`leave_request_part`; CHECK)
   and `entity_id`, `read_at`, `created_at`. **No text and no personal data**: the screen reads the
   entity under that entity's own policies. Policies: `tenant_isolation`; restrictive
   `notification_recipient_read` (SELECT) and `notification_recipient_update` (UPDATE):
   `recipient_user_id = app_current_user_id()`. Grants: `SELECT`, `UPDATE (read_at)`; no INSERT,
   no DELETE. Rows are written only by owner-role definers through the internal
   `app_notify_branch_managers(branch, kind, entity_type, entity_id)` (not executable by the app):
   one row per **active branch manager holding the branch** (`user_branch`); when the branch has no
   active manager, one per **active owner**; the caller (`app_current_user_id()`) is never notified
   of their own act, and there is no owner fallback when the only manager is the caller (defaults
   row 246). Indexes: `(tenant, recipient, created_at)`, unread partial `(tenant, recipient) WHERE
   read_at IS NULL`, `(tenant, entity_type, entity_id)`. Removed with the recipient's login. No
   retention job yet (§5).
3. **Preview and submit (AC1-AC3).** `app_leave_request_sessions(teacher, starts_on, ends_on,
   starts_time, ends_time)` → `(class_session_id, branch_id, starts_at, ends_at)` by start: the
   sessions the teacher teaches or covers that overlap the leave (busy slots of source
   `class_session`: not cancelled; a session handed to a substitute is the substitute's; back to back
   is not an overlap). `app_leave_request_submit` now takes the two times (0086's four-argument form
   is **dropped**; the seed and tests call the six-argument form) and, for each part it creates,
   calls `app_notify_branch_managers(branch, 'leave.requested', 'leave_request_part', part)`. Both
   use the same internal query (`app_leave_sessions`) and the same checks
   (`app_leave_request_check`), so **the preview lists exactly the sessions whose branches get a
   part**. Both `SECURITY DEFINER`, pinned `search_path`, `EXECUTE` to `iem_app`.
4. **Withdrawal (AC4).** Who may withdraw is unchanged (`leave_request_withdraw`: the teacher, or the
   owner or HR holding the home branch; the guard allows only `active → withdrawn`). New trigger
   `leave_request_withdraw_notify` (AFTER UPDATE OF status, `SECURITY DEFINER`): the managers of the
   branch of every part that is **pending or approved** get `leave.withdrawn` for that part (a
   declined part needs nothing); parts are read through `leave_request_part_reader` (marker on for
   that query, put back), as `leave_request_busy_sync` does. **Parts keep their status**; a part of a
   withdrawn request is shown as withdrawn (derived, below), and the part guard already refuses any
   decision on it (`leave_request_part_withdrawn`). The 0086 trigger frees the approved busy slots.
5. **Audit actions** `leave.requested` and `leave.withdrawn` (not restricted;
   `app_audit_action_category` untouched). TypeScript: `AUDIT_ACTIONS` and metadata shapes are in
   this commit.

Rollback `drizzle/down/0106_leave_requests.sql` refuses while `audit_log` holds a `leave.*` entry or
a part-day request exists (it would silently become whole days), then drops the trigger and new
functions, restores 0086's `app_leave_request_submit` and `leave_request_part_busy_sync` verbatim,
drops `app_leave_bounds(date, date, time, time)`, the `notification` table **with its rows** and the
two columns, and restores 0105's audit action list verbatim. `ROLLBACK_0106`
(`tests/db/rollback-0106.ts`) clears those first; `ROLLBACK_0105` runs it first and `REAPPLY_0105`
(= `UP_0105` + `REAPPLY_0106`) re-applies it last. Tests: `tests/db/leave-requests.test.ts` (as
`iem_app`: bounds, preview = parts, part-day boundaries, busy hours, refusals, who may preview,
notification recipients and fallbacks, recipient-only reads and writes, withdrawal notices, audit
actions; rollback as the owner role); definer inventory in `tests/db/portal-sign-in.test.ts`; the
seeded leave is now submitted by the teacher's login, so the branch-1 manager and the owner
(branch 2 has no manager) have seeded notifications for the tenancy suite.

**Database contract.**

```
app_leave_request_sessions(p_teacher_id uuid, p_starts_on date, p_ends_on date,
                           p_starts_time time, p_ends_time time)
  -> (class_session_id uuid, branch_id uuid, starts_at timestamptz, ends_at timestamptz)
app_leave_request_submit(p_teacher_id uuid, p_starts_on date, p_ends_on date,
                         p_starts_time time, p_ends_time time, p_reason text)
  -> (leave_request_id uuid, leave_request_part_id uuid, branch_id uuid)   -- one row per part, by branch
  both: caller the teacher (active profile of the login) or app_can_manage_teacher(home branch),
        `user` actor only; else 42501 leave_submit_role. Unknown or inactive teacher: 23514
        leave_submit_teacher. Days missing, reversed or >= 366 apart, ends_time 00:00, or on one day
        ends_time <= starts_time: 22023 leave_submit_dates. Reason trimmed, empty = NULL (<= 1000).
app_leave_bounds(p_starts_on date, p_ends_on date, p_starts_time time, p_ends_time time)
  -> (starts_at, ends_at)
app_leave_request_parts(p_leave_request_id uuid)   -- 0086, unchanged
```

App writes (one `withTenant`): `UPDATE leave_request SET status = 'withdrawn', version = version + 1
WHERE id = $1 AND version = $2` (withdraw); `UPDATE notification SET read_at = now() WHERE id = ANY($1)
AND read_at IS NULL` (mark read; the policy limits it to the caller's rows). Nothing else.

**Module and contract** (`src/features/leave/`, slice C: `types.ts`, `rules.ts` (pure,
unit-tested), `service.ts`, `actions.ts`, `flag.ts` (`FEATURE_LEAVE_REQUESTS`, `off` by default,
like `FEATURE_TEACHER_AVAILABILITY`); pages `src/app/teacher/leave/new/` (phone form, AC1, AC7) and
`src/app/teacher/leave/` ("My leave" list and detail, with cancel). Notifications: `src/features/notifications/`
(Platform module, built in #104: `types.ts`, `service.ts`, `actions.ts`; a bell with the unread count
in the staff shell header and a list page `src/app/staff/notifications/`; behind the same flag
until #105 gives the items a target page).

```ts
// src/features/leave/types.ts
export type LocalTime = string;                       // "HH:MM", minutes only (same as availability)
export type LeaveRange = {
  startsOn: string; endsOn: string;                   // YYYY-MM-DD, local; endsOn >= startsOn, < startsOn + 366
  startsTime: LocalTime | null;                       // null = from the start of the first day
  endsTime: LocalTime | null;                         // null = to the end of the last day; never "00:00"
};                                                    // one day with both times: endsTime > startsTime
export const MAX_PREVIEW_SESSIONS = 200;
export const LEAVE_PART_VIEW_STATUSES = ["pending", "approved", "declined", "withdrawn"] as const;
export const LEAVE_OVERALL_STATUSES = ["pending", "approved", "partly_approved", "declined", "withdrawn"] as const;
export type LeavePreview = {
  branches: { branchId: string; branchName: string;
              sessions: { classSessionId: string; startsAt: string; endsAt: string;      // ISO UTC
                          classCode: string | null; className: string | null }[] }[];  // null: class not readable by the caller
  sessionTotal: number;                               // all sessions; at most MAX_PREVIEW_SESSIONS listed
  homeBranchOnly: boolean;                            // no session: the request will go to the home branch (AC3)
  overlapping: { leaveRequestId: string; startsOn: string; endsOn: string }[];   // the teacher's other active requests (warning)
};
export type LeavePartView = {
  id: string; branchId: string; branchName: string;
  status: (typeof LEAVE_PART_VIEW_STATUSES)[number];  // "withdrawn" when the request is withdrawn
  decidedAt: string | null; note: string | null;      // note: the manager's note (#105), shown to the teacher
};
export type LeaveRequestView = LeaveRange & {
  id: string; teacherId: string; reason: string | null;
  overall: (typeof LEAVE_OVERALL_STATUSES)[number];
  createdAt: string; withdrawnAt: string | null; version: number;
  parts: LeavePartView[];                             // app_leave_request_parts: every part for the teacher, owner, home HR
  canWithdraw: boolean;                               // withdrawLeaveRequest's rule for this caller, now
};

// src/features/leave/rules.ts (pure; unit tests next to it)
validateLeaveRange(r: LeaveRange, today: string): null | { field: keyof LeaveRange; code: "validation.invalid" }
  // also: startsOn >= today - 30 days (a late sick note), endsOn <= startsOn + 365
leaveOverallStatus(requestStatus: "active" | "withdrawn", parts: ("pending" | "approved" | "declined")[])
  : (typeof LEAVE_OVERALL_STATUSES)[number]
  // withdrawn if the request is; else pending if any part is pending; approved if all approved;
  // declined if all declined; otherwise partly_approved (#105 AC5 uses the same function)
partViewStatus(requestStatus, partStatus): (typeof LEAVE_PART_VIEW_STATUSES)[number]
leaveHasStarted(r: LeaveRange, now: Date, timeZone: string): boolean   // the start instant <= now

// src/features/leave/service.ts (every function inside one withTenant by the caller; Result<T>)
previewLeaveSessions(tx: Tx, ctx: PermissionContext, raw: LeaveRange & { teacherId?: string })
  : Promise<Result<LeavePreview>>
  // authorize(ctx, "write", "leave_requests", homeBranch, { ownRows: true }); teacherId defaults to
  // the caller's own profile (app_current_teacher_id(); none -> forbidden). Statements: 1
  // app_leave_request_sessions; 2 class code/name for those ids (class_session join class, caller's
  // RLS; one query with = ANY); 3 branch names; 4 overlapping active requests of the teacher
  // (leave_request, the teacher's own rows; compare app_leave_bounds instants). No writes, no audit.
submitLeaveRequest(deps: { tx: Tx; request?: AuditRequest }, ctx: PermissionContext,
                   raw: LeaveRange & { teacherId?: string; reason: string | null })   // reason <= 1000, trimmed
  : Promise<Result<{ leaveRequestId: string; parts: { id: string; branchId: string }[] }>>
  // 1 parse + validateLeaveRange; 2 authorize as above; 3 pg_advisory_xact_lock(hashtextextended(
  //   'leave_submit:' || tenant || ':' || teacher, 0)); 4 an active request of the teacher with the
  //   same four values -> 409 leave.duplicate (double tap); 5 count of app_leave_request_sessions
  //   (for the audit); 6 app_leave_request_submit (it writes the parts and notifications);
  //   7 writeAudit leave.requested (entity leave_request, branch = home branch) in the same transaction.
listMyLeaveRequests(tx, ctx, raw: { teacherId?: string; before?: string; limit?: number })   // limit <= 20
  : Promise<Result<{ items: LeaveRequestView[]; nextBefore: string | null }>>
  // authorize read own; one statement for the page of requests (leave_request where teacher_id = $1
  // order by starts_on desc, id) and ONE for their parts:
  //   select r.id, p.* from unnest($ids::uuid[]) r(id) cross join lateral app_leave_request_parts(r.id) p
  // (no per-request round trip). Reason included (the teacher's own).
getLeaveRequest(tx, ctx, raw: { id: string }): Promise<Result<LeaveRequestView>>
  // authorize read; the request under RLS (not readable -> not_found), parts via app_leave_request_parts.
withdrawLeaveRequest(deps: { tx: Tx; request?: AuditRequest; now?: () => Date }, ctx,
                     raw: { id: string; version: number })
  : Promise<Result<{ version: number }>>
  // authorize(ctx, "write", "leave_requests", homeBranch, { ownRows: true }); read the request (RLS;
  // none -> not_found); withdrawn -> 409 leave.not_active; a teacher once the leave has started
  // (leaveHasStarted, tenant zone) -> 409 leave.started (defaults row 247; the owner and HR of the
  // home branch may still withdraw, no UI in #104); part counts from app_leave_request_parts; the
  // UPDATE above (0 rows -> 409 leave.stale); the database notifies the managers; writeAudit
  // leave.withdrawn in the same transaction. Map 23514 leave_request_withdraw_only -> leave.not_active.

// src/features/notifications/service.ts (Platform; every signed-in staff role, own rows only)
listMyNotifications(tx, ctx, raw: { before?: string; limit?: number })   // limit <= 50, newest first
  : Promise<Result<{ items: NotificationItem[]; nextBefore: string | null }>>
  // ONE statement: notification left join leave_request_part p (entity_type = 'leave_request_part')
  // left join leave_request r left join teacher t, all under the caller's RLS; a row whose part the
  // caller can no longer read keeps `leave: null` ("no longer available"). Never the reason.
countUnreadNotifications(tx, ctx): Promise<Result<number>>   // the partial unread index
markNotificationsRead(tx, ctx, raw: { ids: string[] } | { all: true }): Promise<Result<{ updated: number }>>
export type NotificationItem = {
  id: string; kind: "leave.requested" | "leave.withdrawn"; createdAt: string; readAt: string | null;
  leave: { partId: string; branchId: string; teacherId: string; teacherName: string;
           startsOn: string; endsOn: string; startsTime: string | null; endsTime: string | null } | null;
};
```

**Permissions.** New resource `leave_requests` in `src/lib/permissions/map.ts` (builder) and
`docs/specs/roles.md`: `read: { owner: "all", hr: "branch", branch_manager: "branch", teacher:
"own" }`, `write: { teacher: "own" }` for #104 (submit and cancel own; the database also lets the
owner, HR and the home-branch manager submit for a teacher and the owner and HR withdraw, with no
screen yet). Sales and accountants: none (403 on every function, before any query). `branch` for
read checks the request's home branch; which parts are shown is the database's
(`app_leave_request_parts`). #105 adds `leave_decisions` (`write: { owner: "all", branch_manager:
"branch" }`). Notifications need no resource: every signed-in staff user reads and marks their
own; the policy is the guard (a portal or system context is refused by the service).

**Audit metadata** (`src/lib/audit/metadata.ts`): `leave.requested` (entity `leave_request`, branch
= home branch): `teacherId`, `startsOn`, `endsOn`, `partDay` (a time was given), `partCount`,
`branchIds`, `lessonCount` (sessions covered; 0 = home-branch record part). `leave.withdrawn`:
`teacherId`, `startsOn`, `endsOn`, `pendingCount`, `decidedCount`. Never the reason, a note or a
time of day. Notification reads and marks are not audited (ids only, the caller's own).

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input: dates or times (field), reason too long; 22023 `leave_submit_dates` maps here |
| `forbidden` | 403 | sales and accountants on any function; another teacher's request; submit or cancel by anyone but the teacher (no screen in #104); 42501 `leave_submit_role` maps here |
| `not_found` | 404 | the teacher has no active profile (23514 `leave_submit_teacher`), or the request is not readable |
| `leave.duplicate` | 409 | an active request of the teacher with the same days and times exists |
| `leave.not_active` | 409 | cancelling a request already withdrawn |
| `leave.started` | 409 | a teacher cancels after the leave started (row 247) |
| `leave.stale` | 409 | `version` does not match; reload |

**Builder checklist (#104).** `FEATURE_LEAVE_REQUESTS` in `src/lib/env.ts`, `.env.example` and the
Playwright config (as #103 did); `leave_requests` in the permission map, its test and `roles.md`;
error codes in `src/lib/errors.ts`; i18n (form, whole/part day, the session list grouped by branch,
"goes to the home branch" note, statuses pending / approved / partly approved / declined /
withdrawn, the two notification texts, cancel confirmation; glossary terms via `ux-content`).
Display times in the tenant zone; store and send local dates and `HH:MM` only. Tests:
`src/features/leave/rules.test.ts` (one-day end after start; end `00:00` refused; overall status
for every mix; part status when withdrawn; started at the exact start instant);
`tests/db/leave-service.test.ts` as the app role (preview equals the parts' branches; a part day
that misses every session goes to the home branch; the teacher of another profile, sales and
accountant get `forbidden` with no row written; duplicate refused; manager of branch 1 and the owner
(branch 2) see one notification each and the teacher none; list and detail show every part to the
teacher, the owner and HR of the home branch and only branch 2's part to an HR user holding branch 2
only; cancel withdraws (parts read `withdrawn`, approved slot gone, managers notified), refused
after the start for the teacher, `leave.stale` on an old version; one audit entry per submit and
cancel with no reason or time); Playwright at 375 px (form one-handed: date and time pickers, the
preview list, submit, my list, cancel) and 1280 px (a manager's bell and list).

### Migrated: leave decisions (issue #105, `drizzle/0113_leave_decisions.sql`)

Journal idx 88, tag `0113_leave_decisions` (`when` 1796909000000, after `0112_staff_message`,
idx 87, #178; snapshot `0113_snapshot.json` chained after `0112_snapshot.json`; 0111 is an unused
number; audit action list = 0112's (= 0110's, 0112 left it unchanged) plus `leave.decided`;
notification kinds = 0112's (= 0106's, 0110 and 0112 left them unchanged) plus `leave.approved`,
`leave.declined`).
Slice C. 0086 and 0106 already give most of #105: the decision is the plain app `UPDATE` 0086
planned (`leave_request_part_decide` = `app_can_decide_leave(branch)`: the owner, or a branch
manager holding the part's branch; HR, sales, accountants and teachers change no row, AC4), the
guard stamps `decided_by`/`decided_at`, refuses a way back to pending and any decision once the
request is withdrawn, and serialises a decision with a withdrawal (advisory lock); an approved part
becomes a `busy` slot for the leave's hours; `app_leave_request_parts` gives the teacher, the owner
and HR of the home branch every decision with its note (AC4 "HR and the teacher see every
decision"); `leaveOverallStatus` (#104, `rules.ts`) is AC5. What was missing, and is all 0113 adds:

1. **Audit action `leave.decided`** (AC6; entity `leave_request_part`, branch = the part's branch;
   not restricted, `app_audit_action_category` unchanged).
2. **The teacher is told of each decision** (AC3; also on approval, defaults row 248). Notification
   kinds `leave.approved` and `leave.declined` (CHECK `notification_kind_check`). Trigger
   `leave_request_part_decision_notify` (AFTER UPDATE OF status on `leave_request_part`, `SECURITY
   DEFINER`, pinned `search_path`, not executable by the app): when a part's status changes to
   approved or declined, one row (kind `'leave.' || status`, entity type `leave_request_part`, entity
   the part) to the login linked to the part's teacher (`teacher.app_user_id`), only when the profile
   and the login are active and the login is not the decider's. A teacher without a login gets
   nothing and nobody is told instead. The row holds ids only; the note is read from the part
   under the teacher's own policies (`leave_request_part_read`: the teacher's own parts).
3. **"Needs substitute" is derived, not stored** (AC2; 0086's decision kept). A session **needs a
   substitute** while: an **approved** part of an **active** request is at the session's branch; the
   leave (`app_leave_bounds`, part days included) overlaps the session; the session is neither
   `cancelled` nor `taught`; and the leave's teacher is still its **effective teacher**
   (`coalesce(substitute_teacher_id, teacher_id)`). So assigning a substitute (#106) takes it off the
   list, clearing the substitute puts it back, withdrawing the request or moving the session out of
   the leave removes it, and a session moved into the leave is added, with nothing to keep in step
   and no flag column on `class_session` (which slice C's other writers would have to maintain).
   Two `SECURITY INVOKER` readers (`STABLE`, pinned `search_path`, `EXECUTE` to `iem_app`) state the
   rule once; every table is read under the caller's own policies, so they show nothing the caller
   could not query directly:
   - `app_leave_part_sessions(part)` → `(class_session_id, starts_at, ends_at, status,
     substitute_teacher_id, needs_substitute)` by start: the sessions at the part's branch that overlap
     the leave, not cancelled, where the leave's teacher is the class teacher or the substitute. A
     session already handed to someone else is listed with that substitute and `needs_substitute`
     false ("covered"). Pending or declined part, or withdrawn request: every flag false. No rows when
     the caller cannot read the part.
   - `app_leave_needs_substitute(branch_ids uuid[], from timestamptz, to timestamptz)` →
     `(class_session_id, branch_id, leave_request_part_id, leave_request_id, teacher_id, starts_at,
     ends_at)` by start: the sessions of those branches overlapping `[from, to)` that need a
     substitute. Reads approved parts through `leave_request_part_tenant_branch_status_idx`, filters
     requests by day before the session join, then the session indexes by branch.

Rollback `drizzle/down/0113_leave_decisions.sql` refuses while `audit_log` holds a `leave.decided`
entry, deletes the `leave.approved` / `leave.declined` notifications (in-app notices only; the parts
keep their decisions and notes), drops the trigger and the two readers, and restores 0112's audit
action list and notification kind list verbatim. `ROLLBACK_0113` (`tests/db/rollback-0113.ts`)
clears the entries first; `ROLLBACK_0112` runs it first and `REAPPLY_0112` (= `UP_0112` +
`REAPPLY_0113`) re-applies it last, and `ROLLBACK_0110` / `REAPPLY_0110` and `ROLLBACK_0106` /
`REAPPLY_0106` go through those. 0114 (#179) is newer: `ROLLBACK_0113` runs `ROLLBACK_0114` first
and `REAPPLY_0113` (= `UP_0113` + `REAPPLY_0114`) re-applies it last.
Tests: `tests/db/leave-decisions.test.ts` (as `iem_app`: who changes a part and who does not, decided
once with the pending filter, notices to the teacher only with the note readable, none for a teacher
without a login, no app INSERT on `notification`; part sessions and the needs-substitute list before
and after approval, per branch and window, covered by a substitute, withdrawn, declined; sales and
accountants get nothing; the audit action; rollback as the owner role); the 0106 rollback test now
rolls 0113, 0112 and 0110 back first; definer inventory in `tests/db/portal-sign-in.test.ts`.

**Database contract.**

```
app_leave_part_sessions(p_leave_request_part_id uuid)
  -> (class_session_id uuid, starts_at timestamptz, ends_at timestamptz, status text,
      substitute_teacher_id uuid, needs_substitute boolean)                 -- SECURITY INVOKER
app_leave_needs_substitute(p_branch_ids uuid[], p_from timestamptz, p_to timestamptz)
  -> (class_session_id uuid, branch_id uuid, leave_request_part_id uuid, leave_request_id uuid,
      teacher_id uuid, starts_at timestamptz, ends_at timestamptz)          -- SECURITY INVOKER
leave_request_part_decision_notify()   -- trigger only; writes leave.approved / leave.declined
```

App writes (one `withTenant`, READ COMMITTED): the decision `UPDATE leave_request_part SET status =
$decision, note = $note, version = version + 1 WHERE id = $id AND version = $v AND status = 'pending'
RETURNING version, decided_at` (the guard stamps `decided_by`/`decided_at`; the trigger writes the
teacher's notice); the `leave.decided` audit entry in the same transaction. Nothing else. The
`status = 'pending'` filter makes a decision final in the app (defaults row 249) and settles two
managers deciding at once (the second updates no row); the database itself would allow approved ↔
declined (no screen; a later "change a decision" story would add one and the trigger would tell
the teacher again).

**Status transitions.** Part: `pending → approved | declined` (once; the service refuses anything
else). Request: `active → withdrawn` (#104). Shown part status: `partViewStatus` (withdrawn when the
request is). Overall (AC5): `leaveOverallStatus(request.status, parts)` over **every** part, so it is
shown only to callers who read every part (`app_leave_request_parts`: the teacher, the owner, HR of
the home branch); a manager sees their own part's status and no overall (the other branches'
decisions stay with those branches, defaults row 35).

**Module and contract** (`src/features/leave/`, slice C; behind `FEATURE_LEAVE_REQUESTS`). New
file `src/features/leave/decisions.ts` (service) with its types in `types.ts`, server actions in
`actions.ts`; pages `src/app/staff/leave/` (inbox: pending first, then decided; desktop-first,
usable at 375 px), `src/app/staff/leave/parts/[partId]/` (one part: teacher, dates, reason, the
branch's sessions, approve / decline with an optional note) and `src/app/staff/leave/cover/`
(the branch's to-do list "needs substitute", read-only in #105; #106 adds the picker to each row).
The existing `src/app/staff/leave/[leaveRequestId]/` (whole request for HR and the owner) links each
part to its page.

```ts
// src/features/leave/types.ts (additions)
export const LEAVE_DECISIONS = ["approved", "declined"] as const;
export type LeaveDecision = (typeof LEAVE_DECISIONS)[number];
export const LEAVE_NOTE_MAX = 500;                     // leave_request_part_note_check
export const LEAVE_INBOX_FILTERS = ["pending", "decided"] as const;
export const MAX_COVER_DAYS = 92;                      // widest needs-substitute window
export type LeavePartSession = {
  classSessionId: string; startsAt: string; endsAt: string;          // ISO UTC
  classId: string; classCode: string; className: string;
  status: "scheduled" | "moved" | "taught";
  substituteTeacherId: string | null; substituteName: string | null; // set = covered
  needsSubstitute: boolean;
};
export type LeaveInboxItem = LeaveRange & {
  partId: string; leaveRequestId: string; branchId: string; branchName: string;
  teacherId: string; teacherName: string;
  status: LeavePartViewStatus;                         // partViewStatus(request, part)
  lessonCount: number;                                 // rows of app_leave_part_sessions
  needsSubstituteCount: number;                        // of those, needs_substitute
  requestedAt: string; decidedAt: string | null; version: number;
  canDecide: boolean;                                  // pending, request active, caller may decide this branch
};
export type LeavePartDetail = LeaveInboxItem & {
  reason: string | null;                               // the request's reason (the reader already reads it)
  note: string | null; decidedByName: string | null;
  sessions: LeavePartSession[];
  overall: LeaveOverallStatus | null;                  // only for callers who read every part (above)
};
export type NeedsSubstituteItem = {
  classSessionId: string; startsAt: string; endsAt: string;
  branchId: string; branchName: string; classId: string; classCode: string; className: string;
  teacherId: string; teacherName: string;              // the teacher on leave
  leaveRequestPartId: string; leaveRequestId: string;
};

// src/features/leave/decisions.ts (every function inside one withTenant by the caller; Result<T>)
listLeaveInbox(tx, ctx, raw: { filter: "pending" | "decided"; branchId?: string; before?: string; limit?: number })
  : Promise<Result<{ items: LeaveInboxItem[]; nextBefore: string | null }>>      // limit <= 50
  // authorize(ctx, "read", "leave_requests", branchId ?? null); a teacher is refused (403; they use
  // My leave). ONE statement under the caller's RLS: leave_request_part p join leave_request r join
  // teacher t join branch b, cross join lateral (select count(*), count(*) filter (where
  // needs_substitute) from app_leave_part_sessions(p.id)); pending = p.status 'pending' and
  // r.status 'active', ordered by r.starts_on, p.id (cursor "<starts_on>|<id>"); decided = the rest,
  // ordered by coalesce(p.decided_at, r.withdrawn_at) desc, p.id. Optional branch filter (must be in
  // ctx.branchIds for non-owners). HR sees their branches' parts read-only (canDecide false). No audit.
getLeavePart(tx, ctx, raw: { id: string }): Promise<Result<LeavePartDetail>>
  // authorize(ctx, "read", "leave_requests") (teacher refused as above). Statements: 1 the part with
  // its request, teacher, branch and decider name (RLS); none -> throw the forbidden error (403,
  // audited permission.denied, entity leave_request_part: unknown id and another branch's part look
  // the same, AC4); 2 app_leave_part_sessions(id) joined to class_session/class and the substitute's
  // teacher row (one query); 3 for the teacher-owner-home-HR group only, app_leave_request_parts for
  // `overall`. No audit (reading leave is not audited, as in #104).
decideLeavePart(deps: { tx: Tx; request?: AuditRequest; now?: () => Date }, ctx,
                raw: { id: string; version: number; decision: LeaveDecision; note: string | null })
  : Promise<Result<{ version: number; status: LeaveDecision; needsSubstituteCount: number }>>
  // 1 parse (note trimmed, empty -> null, <= LEAVE_NOTE_MAX); 2 authorize(ctx, "write",
  //   "leave_decisions") before any query (HR, sales, accountants, teachers: 403); 3 read the part and
  //   request (RLS; none -> forbidden, 403, audited); 4 authorize(ctx, "write", "leave_decisions",
  //   part.branch_id, { entity: { type: "leave_request_part", id } }); 5 request withdrawn -> 409
  //   leave.not_active; part not pending -> 409 leave.already_decided; version differs -> 409
  //   leave.stale; 6 lessonCount = count of app_leave_part_sessions(id); 7 the UPDATE above in a
  //   savepoint (0 rows -> re-read: not pending -> leave.already_decided, else leave.stale; 23514
  //   leave_request_part_withdrawn -> leave.not_active, the withdrawal won the lock); 8 writeAudit
  //   leave.decided; 9 needsSubstituteCount = count(needs_substitute) of app_leave_part_sessions(id)
  //   (0 when declined). The busy slot and the teacher's notice come from the database triggers.
listNeedsSubstitute(tx, ctx, raw: { branchId?: string; from?: string; to?: string })   // ISO instants
  : Promise<Result<{ items: NeedsSubstituteItem[] }>>
  // authorize(ctx, "read", "leave_decisions", branchId ?? null); branches = [branchId] or every branch
  // of ctx.branchIds (owner: all); from defaults to now, to to from + 28 days, at most MAX_COVER_DAYS
  // (else validation.invalid). ONE statement: app_leave_needs_substitute($branches, $from, $to) n
  // join class_session cs join class c join teacher t join branch b (caller's RLS), by start. No
  // audit. #106 reads the same function for its list and refreshes it after each assignment.
```

**Permissions.** New resource `leave_decisions` in `src/lib/permissions/map.ts` and `roles.md`:
`read: { owner: "all", branch_manager: "branch" }` (the needs-substitute list), `write: { owner:
"all", branch_manager: "branch" }` (decide). HR keeps `leave_requests` read (inbox and parts of
their branches, view only); sales and accountants: none on either. The database is the second
guard (`leave_request_part_decide`; the readers run under the caller's policies).

**Audit metadata** (`src/lib/audit/metadata.ts`, in this commit): `leave.decided` (entity
`leave_request_part`, branch = the part's): `teacherId`, `leaveRequestId`, `decision`
(`approved`/`declined`), `startsOn`, `endsOn`, `lessonCount`, `explained` (a note was written).
Never the reason, the note or a time of day. `AUDIT_ENTITY_TYPES` gains `leave_request_part`.

**Notifications** (`src/features/notifications/`). `NotificationItem.kind` gains `leave.approved`
and `leave.declined` (`NOTIFICATION_KINDS`, this commit); `leave` gains `partStatus:
LeavePartViewStatus` (every kind; a manager's `leave.requested` row then shows "approved" once
decided) and `note: string | null` (the part's note, filled for the two decision kinds only); still
one statement (two more columns of the same join). Item texts: approved / declined at
`<branch>` for `<range>`, the note under it. Targets: a manager's or owner's row opens
`/staff/leave/parts/<partId>`; a teacher's row opens their request in `/teacher/leave`.
**Teachers get their own page** (#353): `src/app/teacher/notifications/page.tsx` in the teacher shell
(phone-first, same service and mark-read action); the bell links teachers there and staff to
`/staff/notifications`. **Known limit** (§5 "Teacher branches vs `user_branch`"): a teacher whose
login does not hold a part's branch cannot read that part, so the row shows "no longer available";
their My leave page still shows every decision (`app_leave_request_parts`).

**Withdrawal by the owner or HR** (#353, no new schema). `leave_requests.write` gains `owner: "all"`
and `hr: "branch"`; `withdrawLeaveRequest` accepts the teacher (own, until the leave starts, row 247)
or the owner or HR holding the home branch (any time, also after the start; the database's
`leave_request_withdraw` already allows exactly these). `canWithdrawNow` follows the same rule and
the staff request page (`/staff/leave/[leaveRequestId]`) shows "Withdraw" with a confirmation. A
branch manager still cannot withdraw. Submitting for a teacher stays without a screen.

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad id, version, decision, note longer than 500, window wider than 92 days or reversed |
| `auth.forbidden` | 403 | HR, sales, accountants, teachers deciding; sales, accountants and teachers on the inbox or list; a part the caller cannot read (unknown or another branch's, AC4); audited `permission.denied` |
| `leave.not_active` | 409 | the request was withdrawn (also 23514 `leave_request_part_withdrawn`) |
| `leave.already_decided` | 409 | **new**: the part was already approved or declined (also another manager first) |
| `leave.stale` | 409 | `version` differs; reload |

**Builder checklist (#105).** `leave_decisions` in the permission map, its test and `roles.md`
(already described there by this commit); `leave_requests.write` for owner and HR plus
`withdrawLeaveRequest` / `canWithdrawNow` and their tests; error code `leave.already_decided` in
`src/lib/errors.ts`; i18n in `messages/vi.json` (inbox tabs, approve, decline, note field and
counter, "needs substitute", "covered by", the to-do list, the two notification texts, overall
statuses; glossary terms via `ux-content`); the notification service columns and both pages;
display times in the tenant zone. Tests: `rules.test.ts` if new pure helpers (e.g. the cover window);
`tests/db/leave-decision-service.test.ts` as the app role: the branch-1 manager approves branch 1's
part (busy slot, sessions flagged, on the list, one `leave.decided` entry without the note, the
teacher has one `leave.approved` notice) and gets 403 on branch 2's part with nothing written; the
owner declines branch 2's part with a note (teacher reads the note; sessions not flagged); HR,
sales, accountant and teacher get 403 on decide (HR still reads the inbox); a second decision is
`leave.already_decided`; an old version is `leave.stale`; a decision after a withdrawal is
`leave.not_active`; the list per branch and window; the owner and HR withdraw after the start; the
teacher still cannot. Playwright at 1280 px (manager: bell → part → approve with note → to-do list)
and 375 px (the same on a phone; teacher sees the decline and the note in their notifications).
Screenshots at both widths in the PR.

### Migrated: substitutes (issue #106, `drizzle/0115_substitutes.sql`)

Journal idx 90, tag `0115_substitutes` (`when` 1796911000000, after `0114_password_reset`, idx 89,
#179; snapshot `0115_snapshot.json` chained after `0114_snapshot.json`; whichever migration lands
later rechains after the newest snapshot on main and, if it changes the audit action list, writes
the union). Audit action list = 0114's plus
`substitute.assigned` and `substitute.removed` (not restricted: `app_audit_action_category`
unchanged). Slice C, behind a new flag `FEATURE_SUBSTITUTES` (with `FEATURE_LEAVE_REQUESTS`: the
picker opens from the cover list).

**What already existed and is reused unchanged** (so most of AC2, AC3 and AC4 need no schema):
`class_session.substitute_teacher_id` stays the single source of who covers a session (0005, 0086:
pay basis, attendance, lesson reports, timetable, busy slot). `class_session_guard` (0015) refuses a
substitute who does not teach at the session's branch (`teacher_branch`) or is inactive, and the
CHECK `class_session_substitute_check` a substitute equal to the class teacher.
`class_session_substitution_log` (0086) writes the `substitution` row (who and when) on every
change. The class_session, attendance and lesson_report policies give the substitute the session,
its roster (`app_session_roster`), the syllabus lesson (tenant-readable) and the report form, and the
attendance / report write (effective teacher) inside the window; the class teacher keeps read access
only (`teacher_id` still theirs; defaults row 40); a previous substitute loses all of it the moment
the column changes (AC2, AC3). `class_session_busy_sync` (0008) moves the busy slot to the
substitute. `app_teacher_timetable` (0086) shows the session to the substitute's own branch only
as `busy` with branch and times (AC4); `substitution`, `schedule_change` and the audit entry carry
the session's branch, so a manager of the substitute's branch reads none of them.
`app_leave_needs_substitute` (0113) drops a covered session from the to-do list and puts it back when
the substitute is removed. Teacher levels already exist: `teacher.levels` (text[], free tags,
edited on the teacher profile, #36) compared with `course.level` (defaults row 55: a teacher with
no levels teaches every level).

**What 0115 adds.**

1. **`schedule_change` kind `substitute`** (AC5; #139 reads the log for parent messages). One row
   per assignment, change or removal: `previous_teacher_id` = the substitute before, `teacher_id` =
   the substitute after (NULL = none: the class teacher teaches again), `starts_at`/`ends_at`/
   `room_id` = the session as it is, no `previous_*` times or room, optional `reason_code` (the
   picker sends `teacher_unavailable` when opened from the cover list) and `reason_note`. CHECK
   `schedule_change_shape_check`: before and after differ (so not both NULL). `schedule_change_guard`
   (redefined): the session is `scheduled` or `moved`, times and room are the session's, and
   `teacher_id` is its `substitute_teacher_id` now (write the session first, then the row, as #101).
   Row security unchanged: written by `app_can_plan_schedule()` roles of the branch (the service
   allows only the owner and branch managers); a teacher reads rows naming them before or after, so
   the substitute sees "assigned" and "removed" about themselves.
2. **`app_substitute_availability(p_class_session_id uuid, p_teacher_ids uuid[])`**, `SECURITY
   DEFINER`, pinned `search_path`, `EXECUTE` to `iem_app` only. Returns `(teacher_id,
   at_session_branch boolean, weekday, kind, start_time, end_time, valid_from, valid_to)`: every
   availability row (`available` and `day_off`) of those teachers at **any** branch valid on the
   session's local date (all weekdays: `availabilityProblem` also needs "has any available row"). A
   manager of branch 1 cannot read a teacher's branch-2 rows under the branch policy (0086, 0105); the
   definer reads them through 0105's `teacher_availability_reader` marker policy and returns a
   same-branch flag instead of the branch (defaults row 244: "another branch", not which). Refusals:
   42501 `substitute_availability_role` unless a signed-in owner or branch manager who reads the
   session under their own row security and holds its branch (HR, accountant, sales, teacher,
   another branch, another tenant, portal, jobs, unknown session: all the same answer); 22023
   `substitute_availability_teachers` for NULL or more than 500 ids.

Rollback `drizzle/down/0115_substitutes.sql` refuses while `audit_log` holds a `substitute.*` entry
or `schedule_change` a `substitute` row, then drops the function and restores 0104's guard and
CHECKs and 0114's audit action list verbatim (substitutes on sessions stay: the column predates
0115). `ROLLBACK_0115` / `REAPPLY_0115` (`tests/db/rollback-0115.ts`) clear both first;
`ROLLBACK_0114` runs `ROLLBACK_0115` first and `REAPPLY_0114` (= `UP_0114` + `REAPPLY_0115`)
re-applies it last, so `ROLLBACK_0113` and every older chain do too. 0116 (#173) and 0117 (#102) are
newer: `ROLLBACK_0115` runs `ROLLBACK_0116` (which runs `ROLLBACK_0117`) first and `REAPPLY_0115`
(= `UP_0115` + `REAPPLY_0116`) re-applies them last. Tests: `tests/db/substitutes.test.ts` (as
`iem_app`: the kind's guard and shape, who writes the log; the substitute sees session, roster,
lesson and report and the previous one loses them, the class teacher keeps read only; the
substitute's own branch manager sees `busy` only and no log; the definer's rows, flags, refusals,
marker and grants; the actions; rollback and chain); definer inventory in
`tests/db/portal-sign-in.test.ts`; marker policy reason in `tests/db/catalog.ts`.

**Decisions.**

- **Who is suggested (AC1, defaults row 250, a guess).** Candidates: active teachers of the
  **tenant** (every branch) except the session's class teacher, at most `MAX_CANDIDATES` (200) by
  name. A candidate is *suggested* when all hold:
  - **free**: no item of `app_teacher_timetable(candidate, start - buffer, end + buffer)` (drop
    `replaced`, `cancelled` and this session itself) conflicts by `teacherConflict` (#100 rule,
    `schedule.travel_buffer_minutes`, defaults row 12: overlap anywhere, or less than the buffer
    apart at another branch; exactly the buffer is fine). Leave and bookings are busy slots;
  - **available**: `candidateAvailability` over the definer's rows: the rows at the session's
    branch when the candidate has any valid there, otherwise all their rows; no rows at all is
    `not_recorded` (counts as available, defaults row 225); then `availabilityProblem` (#100, on the
    session's local date, ISO weekday and local times) → `available` / `day_off` /
    `outside_hours`;
  - **level**: `levelMatch(course.level, teacher.levels)` compares trimmed, NFC, case-insensitive
    tags: `match`; `any_level` (the teacher has no levels, row 55); `no_course_level` (the course has
    none); else `mismatch`;
  - **assignable**: teaches at the session's branch, or the caller may add the branch (below).
  The others are returned too, with their reasons, so the manager can still pick one (a clash then
  needs an override as on a class; unavailable or another level is a warning).
- **Labels and privacy (AC1, AC4, defaults rows 35, 244).** `otherBranch`: the candidate's home
  branch is not the session's. `homeBranchName` only when the caller holds that branch (owner: all),
  else NULL ("another branch"). A clash is `{ otherBranch, travel }` only: never the other class,
  room, booking purpose, times or that it is leave. Availability is a verdict, never the hours.
  The picker shows names and level tags of every active teacher of the center to a branch
  manager, which the teacher list does not (#36 shows teachers of their branches): accepted for
  AC1 (names are staff directory data, not restricted); row 250 asks.
- **Ranking** (`rankCandidates`, pure): suggested first, then the rest. Within each: teachers whose
  home is the session's branch, then teachers who teach there with another home, then teachers who
  need the branch added; then `match` before `any_level` / `no_course_level` before `mismatch`;
  then `available` before `not_recorded` before `outside_hours` before `day_off`; then fewer
  clashes; then name (`localeCompare(…, "vi")`).
- **A teacher not at the session's branch** (the 0015 guard stays). Assigning one needs `addBranch:
  true` and `app_can_manage_teacher` on **both** the session's branch and the teacher's home branch
  (the 0015 `teacher_branch_manage_insert` rule: the owner, or HR / a manager holding both; HR never
  reaches this service). The service then adds the branch through the teachers module (new
  `addTeacherBranch`, same transaction: the `teacher_branch` row plus the linked login's
  `user_branch` row, as `updateTeacher` does, audited `teacher.updated` with `fields:
  ["branchIds"]`), so the substitute's login sees the session. Otherwise 409
  `substitutes.not_at_branch` (`details.canAddBranch`). The link stays after the lesson (removing
  it is a profile edit, refused while the teacher has future sessions there: #36's
  `teachers.branch_in_use`). Pay: the substitute needs a pay rate at that branch (HR's pay rate
  screen); the pay build already pays by session branch and effective teacher.
- **When (defaults row 251, a guess).** Set, change or remove while the session is `scheduled` or
  `moved`, `now < ends_at`, no attendance mark and no lesson report saved for it, and the class is
  not finished or cancelled. Not limited to sessions on the needs-substitute list (a teacher can be
  sick without a leave request).
- **Concurrency.** Lock order as #101: the class `FOR UPDATE`, then the session `FOR UPDATE`, then
  `pg_advisory_xact_lock(hashtextextended('substitute:' || tenant || ':' || substitute, 0))`
  before the clash check, so two managers handing the same free teacher two overlapping lessons
  (the likely race on the cover lists) run one after the other and the second (READ COMMITTED)
  sees the first's busy slot. Class edits and #101 moves do not take this lock: as #100, teacher
  clashes have no database backstop (accepted). Optimistic `version` on the session.
- **No parent message and no notice to the substitute** in #106 (out of scope; week 4's #139 reads
  the `substitute` rows; row 251 asks about an in-app notice).

**Module and contract** (`src/features/substitutes/`, slice C: `types.ts`, `rules.ts` (pure,
unit-tested), `service.ts`, `actions.ts`, `flag.ts` (`substitutesEnabled()`: `FEATURE_SUBSTITUTES
=== "on"`; add the variable to `src/lib/env.ts`, `.env.example`, the CI and demo workflows and
`playwright.config.ts` like `FEATURE_LEAVE_REQUESTS`). Page `src/app/staff/leave/cover/[sessionId]/`
(the picker; desktop-first, usable at 375 px) opened from each row of `/staff/leave/cover` (row
action "Chọn giáo viên dạy thay"); the class detail's session rows may link to it later (not in
#106). Teachers' screens need no change: `/teacher/timetable` and `/teacher/sessions/[sessionId]`
(attendance, report) already serve a substitute; the builder verifies them as the substitute.

```ts
// types.ts
export const MAX_CANDIDATES = 200;
export type LevelMatch = "match" | "any_level" | "no_course_level" | "mismatch";
export type CandidateAvailability = "available" | "not_recorded" | "outside_hours" | "day_off";
export type SubstituteCandidate = {
  teacherId: string; fullName: string; levels: string[];
  levelMatch: LevelMatch;
  availability: CandidateAvailability;
  clashes: { otherBranch: boolean; travel: boolean }[];   // no detail, ever
  atBranch: boolean;                // teaches at the session's branch (teacher_branch)
  otherBranch: boolean;             // home branch is not the session's branch (the AC1 label)
  homeBranchName: string | null;    // only when the caller holds the home branch
  needsBranch: boolean;             // !atBranch: assigning adds the branch
  canAssign: boolean;               // atBranch || caller may add the branch
  current: boolean;                 // the session's substitute now
  suggested: boolean;               // no clash, availability available|not_recorded, levelMatch <> mismatch, canAssign
};
export type SubstituteSession = {
  id: string; version: number; branchId: string; branchName: string;
  classId: string; classCode: string; className: string; courseLevel: string | null;
  startsAt: string; endsAt: string;  // ISO UTC; shown in the tenant zone
  status: "scheduled" | "moved";
  teacherId: string; teacherName: string;
  substituteTeacherId: string | null; substituteName: string | null;
  leavePartId: string | null;        // the approved part that puts it on the needs-substitute list, if any
  editable: boolean;                 // the "when" rule above holds
};
export type SubstitutePicker = {
  session: SubstituteSession;
  suggested: SubstituteCandidate[];  // ranked
  others: SubstituteCandidate[];     // ranked, with their reasons
  travelBufferMinutes: number;
  canOverride: boolean;              // ctx.role in schedule.clash_override_roles
};
export type SubstituteSaved = { version: number; substituteTeacherId: string | null; changeId: string;
  clashWarnings: Clash[]; branchAdded: boolean };
export type TimetableItem = {      // a row of app_teacher_timetable, as read in step 4 below
  teacherId: string; kind: "teacher" | "substitute" | "replaced" | "busy";
  startsAt: Date; endsAt: Date; branchId: string; classSessionId: string | null; status: string | null };

// rules.ts (pure; unit tests next to it)
levelMatch(courseLevel: string | null, teacherLevels: readonly string[]): LevelMatch
candidateAvailability(rows: readonly (AvailabilityRow & { atSessionBranch: boolean })[],
                      s: { date: string; weekday: number; startTime: string; endTime: string }): CandidateAvailability
  // uses availabilityProblem from src/features/clashes/rules.ts (do not copy it)
candidateClashes(session: { id: string; startsAt: Date; endsAt: Date; branchId: string },
                 items: TimetableItem[], bufferMinutes: number): { otherBranch: boolean; travel: boolean }[]
  // drops kind "replaced", status "cancelled" and the session itself; teacherConflict from clashes/rules.ts
isSuggested(c: Omit<SubstituteCandidate, "suggested">): boolean
rankCandidates(cs: SubstituteCandidate[]): { suggested: SubstituteCandidate[]; others: SubstituteCandidate[] }
substituteEditable(s: { status: string; endsAt: Date; hasRecords: boolean; classStatus: string }, now: Date): boolean

// service.ts (each call inside one withTenant by the caller; Result<T>, errors in src/lib/errors.ts)
getSubstitutePicker(tx: Tx, ctx: PermissionContext, raw: { sessionId: string }): Promise<Result<SubstitutePicker>>
  // authorize(ctx, "read", "substitutes") before any query (HR, accountant, sales, teacher: 403,
  // audited permission.denied); then a fixed number of statements, whatever the number of teachers:
  // 1 the session with class, course level, branch, teacher and substitute names, has-records
  //   (exists attendance / lesson_report) under the caller's RLS; none -> not_found (404);
  //   authorize(ctx, "read", "substitutes", branchId, { entity: { type: "class_session", id } });
  // 2 settings (travel buffer, override roles) and the tenant zone (getTenantSettings);
  // 3 candidates: teacher t (is_active, id <> class teacher) with exists(teacher_branch at the branch),
  //   home_branch_id, home branch name, levels; order by lower(full_name) limit MAX_CANDIDATES;
  // 4 select ... from unnest($ids::uuid[]) id cross join lateral app_teacher_timetable(id, $start - buffer, $end + buffer);
  // 5 app_substitute_availability($sessionId, $ids);
  // 6 app_leave_needs_substitute(array[$branch], $start, $end) filtered to the session (leavePartId);
  // 7 when some candidate is not at the branch: app_can_manage_teacher(branch) for the session's
  //   branch and each distinct home branch (one select over unnest) -> canAssign.
  // Indexes used, all existing: class_session_tenant_teacher_starts_idx, _substitute_starts_idx,
  // teacher_busy_slot_tenant_teacher_starts_idx, teacher_availability_tenant_teacher_idx,
  // teacher_branch_pkey, teacher_tenant_name_idx. No audit (reads of staff schedules are not audited).
assignSubstitute(deps: { tx: Tx; request?: AuditRequest; now?: () => Date }, ctx,
                 raw: { sessionId: string; version: number; substituteTeacherId: string; addBranch?: boolean;
                        reasonCode?: ScheduleChangeReasonCode | null; reasonNote?: string | null;
                        clashOverride?: { reasonCode: ClashOverrideReasonCode } | null })
  : Promise<Result<SubstituteSaved>>
removeSubstitute(deps, ctx, raw: { sessionId: string; version: number;
                 reasonCode?: ScheduleChangeReasonCode | null; reasonNote?: string | null })
  : Promise<Result<SubstituteSaved>>
```

**Order of `assignSubstitute`** (one transaction, READ COMMITTED):

1. Parse (zod; note trimmed, empty = NULL, ≤ `SCHEDULE_NOTE_MAX`). `authorize(ctx, "write",
   "substitutes")` before any query (403 for HR, accountant, sales, teacher; AC6).
2. Read the session's class id; `SELECT … FOR UPDATE` the class, then the session (RLS: another
   branch or tenant → `not_found` 404); `authorize(ctx, "write", "substitutes", branchId, { entity:
   { type: "class_session", id } })`.
3. Refuse: `conflict.stale` (version); `class_sessions.taught`, `class_sessions.cancelled`,
   `classes.class_closed` (as #101); `substitutes.session_over` (`now >= ends_at`);
   `substitutes.session_recorded` (attendance or lesson report saved); `validation.invalid` when the
   candidate is the class teacher or already the substitute (field `substituteTeacherId`).
4. Candidate: active teacher of the tenant, else `classes.teacher_inactive` (422, the existing code). Not at the
   branch: without `addBranch` → `substitutes.not_at_branch` (409, `details.canAddBranch`); with it
   but not allowed → `substitutes.branch_not_allowed` (403); allowed → `addTeacherBranch` (above).
5. `pg_advisory_xact_lock` on the candidate (above).
6. `checkClashes(tx, ctx, { branchId, sessions: [{ key: sessionId, startsAt, endsAt, teacherId:
   candidate, roomId: null }], excludeSessionIds: [sessionId], kinds: ["teacher",
   "teacher_unavailable"] })`. Answers as #100's table: `classes.clashes` (409, `details: {
   clashes, canOverride }`) when an override is needed and not given;
   `classes.clash_override_not_allowed` (403) when given by a role outside
   `schedule.clash_override_roles`; with an allowed override `class.clash_overridden` (`via:
   "substitute_assigned"`, entity the class) after the assignment's entry. Warnings go back as
   `clashWarnings`.
7. `UPDATE class_session SET substitute_teacher_id = $candidate, version = version + 1 WHERE id = $id
   AND version = $v RETURNING version` (0 rows → `conflict.stale`; 23514 "substitute does not teach
   at this branch" → `substitutes.not_at_branch`; "not active" → `classes.teacher_inactive`).
8. `INSERT INTO schedule_change` kind `substitute` (`previous_teacher_id` = the old substitute,
   `teacher_id` = the new, the session's times and room, reason) `RETURNING id`.
9. Audit `substitute.assigned` (entity `class_session`, branch = the session's; metadata in
   `src/lib/audit/metadata.ts`: `teacherId` (class teacher), `substituteId`,
   `previousSubstituteId`, `changeId`, `startsAt`, `leavePartId`, `otherBranch`, `branchAdded`,
   `unsuggested` (a clash, a warning or a level mismatch)); then `class.clash_overridden` if any.

`removeSubstitute`: steps 1-3 (no substitute → `validation.invalid`), then `UPDATE … SET
substitute_teacher_id = NULL`, the `substitute` row (`previous_teacher_id` = the old one,
`teacher_id` NULL), audit `substitute.removed` (`teacherId`, `previousSubstituteId`, `changeId`,
`startsAt`, `leavePartId`). A session of a teacher on approved leave goes back on the cover list by
itself. "Change" is `assignSubstitute` on a session that has one.

**Permissions.** New resource `substitutes` in `src/lib/permissions/map.ts` (builder) and
`roles.md` (this commit): `read: { owner: "all", branch_manager: "branch" }`, `write: { owner:
"all", branch_manager: "branch" }`. HR, accountants, sales and teachers: none (403, AC6). The
database is the second guard (`app_substitute_availability`; the session and log policies).

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input; the class teacher or the current substitute picked; remove without a substitute |
| `auth.forbidden` | 403 | HR, accountant, sales, teacher (AC6); audited `permission.denied` |
| `not_found` | 404 | session not visible (another branch or tenant, unknown) |
| `conflict.stale` | 409 | session `version` differs |
| `class_sessions.taught`, `class_sessions.cancelled`, `classes.class_closed` | 409 | as #101 |
| `substitutes.session_over` | 409 | **new**: the lesson has ended |
| `substitutes.session_recorded` | 409 | **new**: attendance or a lesson report is saved |
| `classes.teacher_inactive` | 422 | the picked teacher is inactive or unknown (existing code) |
| `substitutes.not_at_branch` | 409 | **new**: the teacher does not teach at the branch; `details.canAddBranch` |
| `substitutes.branch_not_allowed` | 403 | **new**: `addBranch` by someone who does not manage both branches |
| `classes.clashes`, `classes.clash_override_not_allowed` | 409 / 403 | as #100 |

**Builder checklist (#106).** Permission resource `substitutes` and its map test; the four
`substitutes.*` codes in `src/lib/errors.ts`; `addTeacherBranch` in the teachers module with a test;
the flag; i18n in `messages/vi.json` via `ux-content` (glossary `substituteTeacher`,
`needsSubstitute`; picker headings "Gợi ý", "Giáo viên khác", labels "Chi nhánh khác", "Dạy mọi
trình độ", "Chưa khai báo lịch rảnh", "Trùng lịch", "Không kịp di chuyển", "Ngoài giờ rảnh",
"Nghỉ", "Khác trình độ", "Thêm chi nhánh cho giáo viên", assign / change / remove and their
confirmations); times in the tenant zone. Tests: `src/features/substitutes/rules.test.ts`
(levelMatch incl. no levels and no course level; availability at the session's branch vs.
elsewhere vs. none; buffer at 29, 30 and 31 minutes at another branch, back to back at the same
branch; replaced and cancelled items dropped; ranking; editable); `tests/db/substitute-service.test.ts`
as the app role: suggestions for teacher 1's leave session (a branch-2 teacher labelled, a busy
one not suggested, a travel-buffer one not suggested, levels filter, no-levels teacher suggested,
a branch-1 manager never gets another branch's name, class, or hours); assign (session column,
one `substitute` log row, one audit entry, the session off the cover list, the substitute's login
sees session, roster and report form), change (previous substitute loses the session), remove
(back on the list); a clash without override → `classes.clashes`, with override → saved and
`class.clash_overridden`; not at branch → `substitutes.not_at_branch`, the owner with `addBranch`
→ linked and assigned; attendance saved → `substitutes.session_recorded`; HR, accountant, sales
and teacher 403; a manager of the other branch 404; the statement count is fixed for 3 and 30
teachers. Playwright at 1280 px (manager: cover list → picker → assign → the row leaves the list)
and 375 px (the substitute's timetable shows the lesson and opens attendance). **Look and feel
(`ux-content`):** add `/staff/leave/cover/[sessionId]` (fake session) to
`scripts/design/demo-routes.mts`, before/after screenshots of the cover list and the picker at 375
and 1280 px in the PR, refresh the visual guide image in `docs/design/` for the cover list
(`scripts/design/capture-screens.mts`). Mention defaults rows 250 and 251 in the PR. Keep #105's
cover list as it is: 28-day default window, `MAX_COVER_DAYS` 92 (#359).

### Migrated: class test sheets and scores (issue #173, `drizzle/0116_class_assessments.sql`)

Journal idx 91, tag `0116_class_assessments` (`when` 1796912000000, after `0115_substitutes`,
idx 90, #106; snapshot `0116_snapshot.json` chained after `0115_snapshot.json`), rechained after
0114 and then 0115 merged. Audit action list = 0115's (0114's plus `substitute.assigned` and
`substitute.removed`) plus the four `class_assessment.*` actions.
Slice B. 0063 (#115) already gives the per-student result (`assessment`: kind, class, day, score /
max score / scale label, level, comment; readers, writers, `entered_by`; score outside 0..max refused
by `assessment_score_check`, AC2). What #173 and #174 still needed, and is all 0116 adds:

1. **The sheet: `class_assessment`** (AC1). One test of a class: `kind` (`mid_course` |
   `end_of_course`, CHECK list `CLASS_ASSESSMENT_KINDS`; a new kind or placement-as-sheet is one
   migration), `assessed_on` (local date), `max_score numeric(6,2) > 0` and a required free label
   `scale` (1-50 characters; defaults row 73's default "a numeric score with a free scale label").
   Results are 0063's `assessment` rows with the new nullable `class_assessment_id`; NULL for
   placements and class results entered before sheets. **The result copies its sheet** through
   `assessment_class_assessment_fk (tenant_id, class_assessment_id, class_id, branch_id, kind,
   assessed_on, max_score, scale)` → `class_assessment_result_key`, `ON UPDATE CASCADE`, `ON DELETE
   NO ACTION`. `assessment_class_assessment_check` makes those columns non-NULL on a linked row (MATCH
   SIMPLE would skip a NULL). So:
   - every reader of `assessment` (profile, portal, #165) reads one self-contained row, no join;
   - changing a sheet's kind, day or scale changes every result in the same statement (referential
     actions bypass row security, so a teacher's sheet change also moves an owner-entered result);
     a max score below a stored score fails with `assessment_score_check` (23514);
   - a result cannot drift from its sheet (changing `max_score` etc. on a linked row: 23503);
   - a sheet with results cannot be deleted (23503); remove results first (each under its own
     policy), then the sheet;
   - one result per student and sheet (`assessment_tenant_sheet_student_key`, partial unique).
   Score type: `numeric(6,2)`, as 0063 chose: scores are not money (ADR 0005's integer rule is for
   amounts) and need exact halves and quarters (6.5, 7.25) up to 9999.99. Drizzle returns strings;
   the service parses with a decimal-safe helper and never with float arithmetic for storage.
   Level stays free text (0063; 1-50 characters): a tenant list would be a setting validated by the
   service later, no migration (reversible).
2. **Who** (AC3, AC4; roles.md "Teacher ... scores"; defaults rows 23, 160). Sheets: read =
   `app_can_read_class_assessment(class)` (student-records roles of the branch, or a teacher of the
   class = `app_teacher_teaches_class`: class teacher, or teacher or substitute of one of its
   sessions); insert = `app_can_write_class_assessment(class)` (owner, branch managers, a teacher of
   the class; signed-in users only); update / delete = `app_can_change_class_assessment(class,
   created_by)` (owner and branch managers any; a teacher only a sheet they created). Branch by
   `tenant_branch_isolation`. HR, the accountant (read only), sales (read only), the portal and jobs
   write nothing; HR reads nothing. Results keep 0063's rules unchanged. `class_assessment_stamp`
   stamps `created_by`. App grants: `SELECT, INSERT, DELETE`, `UPDATE (kind, assessed_on, max_score,
   scale, version, updated_at)`.
3. **Score sheet reader** `app_class_assessment_sheet(sheet)` (definer, read-only): one row per
   student holding a non-trial place in the class on the test day, plus any student with a result
   on the sheet (`on_roster` false), with code, name, the result and `can_write` (may change that
   result, or add one). Empty for a caller who cannot read the sheet (the page answers 404).
4. **Portal read path** (#174; ADR 0010, as 0031 / 0085): `assessment_select` narrowed `TO iem_app`
   (rule unchanged), `assessment_owner_select` (restrictive, `TO iem_owner`: the rule or the anonymous
   actor), `assessment_portal_read` (permissive, `TO iem_owner`, current tenant and anonymous actor;
   listed in `tests/db/catalog.ts`). The only anonymous reader is
   `app_portal_student_assessments(account, student)`: class tests only (never a placement, defaults
   row 252), never `entered_by`; empty for a student not linked to the account (404).
5. **Audit**: `class_assessment.created`, `.updated` (`fields`), `.deleted`, `.results_saved`
   (`addedCount`, `changedCount`, `removedCount`): entity `class_assessment`, branch the class's;
   metadata `classId`, `kind`, `assessedOn`, `maxScore` only. Never a score, level, comment, scale
   label or student id (minors' results stay on their rows). Not restricted. No audit entry on reads
   (results are not a sensitive record; the profile's `student.viewed` already logs the profile).

Rollback `drizzle/down/0116_class_assessments.sql` refuses while `audit_log` holds a
`class_assessment.*` entry, drops the two definers and the two portal policies (`assessment_select`
back to every role, as 0063), the link (results stay as unlinked class results with their own class,
day, max score and scale; only the grouping is lost), `class_assessment` and its helpers, and
restores 0115's audit action list. `ROLLBACK_0115` now runs `ROLLBACK_0116` first and `REAPPLY_0115`
ends with `REAPPLY_0116` (`ROLLBACK_0114` and every older chain go through 0115's). 0117 (#102)
is newer: `ROLLBACK_0116` runs `ROLLBACK_0117` first and `REAPPLY_0116` (= `UP_0116` +
`REAPPLY_0117`) re-applies it last. Seed: each tenant's branch mid-course result now sits on a sheet. Tests:
`tests/db/class-assessments.test.ts` (as `iem_app`: teacher of the class adds a sheet and scores,
duplicate, out of range, wrong scale, kind / max / label checks, another class 42501, another
branch; owner and branch manager write, HR, accountant, sales and the system cannot; reads per role
with HR none, another teacher's sheet invisible and unchangeable, branch and tenant isolation, the
anonymous actor reads nothing directly; cascades and the refused shrink and delete; a teacher
changes only their own sheet and never another's result; the sheet reader; the portal reader for
own child, another family, another tenant and a staff caller; rollback as the owner role).

**Database contract.**

```
class_assessment (id, tenant_id, branch_id, class_id, kind 'mid_course'|'end_of_course',
                  assessed_on date, max_score numeric(6,2), scale text, created_by, version, ...)
assessment.class_assessment_id uuid NULL   -- set on insert only; copies the sheet's columns
app_can_read_class_assessment(class uuid) / app_can_write_class_assessment(class uuid)
app_can_change_class_assessment(class uuid, created_by uuid)      -- SECURITY INVOKER, policies
app_class_assessment_sheet(p_class_assessment_id uuid)
  -> (student_id uuid, student_code text, full_name text, on_roster boolean, assessment_id uuid,
      score numeric, level text, teacher_comment text, version integer, entered_by_me boolean,
      can_write boolean)                                            -- SECURITY DEFINER, by name
app_portal_student_assessments(p_portal_account_id uuid, p_student_id uuid)
  -> (assessment_id uuid, kind text, assessed_on date, class_id uuid, class_code text,
      class_name text, score numeric, max_score numeric, scale text, level text,
      teacher_comment text)                                         -- SECURITY DEFINER, newest first
```

App writes (one `withTenant` per save, READ COMMITTED; `src/features/assessments`, #173):
- Add a sheet: `INSERT INTO class_assessment (tenant_id, branch_id, class_id, kind, assessed_on,
  max_score, scale)` with the class's branch (read the class under row security first: not found =
  404); audit `class_assessment.created`.
- Save scores (the phone/desktop sheet, AC1): for each row of the form, insert `assessment` with
  `kind`, `class_id`, `branch_id`, `assessed_on`, `max_score`, `scale` copied from the sheet and
  `class_assessment_id`, or `UPDATE assessment SET score, level, teacher_comment, version = version
  + 1 WHERE id = $id AND version = $v`, or `DELETE` a cleared row (score, level and comment all
  empty: `assessment_result_check` refuses an empty row anyway); one
  `class_assessment.results_saved` entry with the counts. Map 23514 `assessment_score_check` to a
  field error (AC2), 23505 to "already entered" (reload), 42501 / 0 rows to 403 or stale.
- Change a sheet: `UPDATE class_assessment SET kind, assessed_on, max_score, scale, version =
  version + 1 WHERE id AND version` (results follow); 23514 = "a score is above the new maximum".
- Delete a sheet: only when it has no result (23503 otherwise: tell the user to clear scores).
- Student profile (AC3): `SELECT ... FROM assessment WHERE student_id = $s ORDER BY assessed_on DESC`
  under row security (HR and other branches get nothing), joined to `class` for the class code.
- Portal (#174): `app_portal_student_assessments(account, student)` in the anonymous context only.

### Migrated: closure re-plan (issue #102, `drizzle/0117_closure_replan.sql`)

Journal idx 92, tag `0117_closure_replan` (`when` 1796913000000, after `0116_class_assessments`,
idx 91, #173; snapshot `0117_snapshot.json` chained after `0116_snapshot.json`), rechained after
#173 merged. Audit action list = 0116's (0115's plus the four `class_assessment.*` actions) plus
the three below. The whole migration is generated from
`src/db/schema.ts` (no hand-written SQL). Rollback `drizzle/down/0117_closure_replan.sql` refuses
while a `holiday.sessions_replanned` / `holiday.sessions_restored` / `class_session.flag_cleared`
entry, a `closure_removed` log row, a flagged session, or two sessions of one class at one start
exist; then restores 0015's full unique constraint, 0104's reason list and 0116's action list
verbatim and drops the column. `ROLLBACK_0117` (`tests/db/rollback-0117.ts`) clears those first;
`ROLLBACK_0116` runs it first and `REAPPLY_0116` (= `UP_0116` + `REAPPLY_0117`) re-applies it last,
so every older chain (`ROLLBACK_0115`, `ROLLBACK_0114`, ...) inherits it (0015's rollback test runs `ROLLBACK_0117` first: its down cannot
drop the partial index). Tests: `tests/db/closure-replan.test.ts` (as `iem_app`: put-back next to a
cancelled original allowed, next to a live one and un-cancelling refused; the flag written by
planners, not by a teacher, HR, an accountant or another branch; the teacher still marks a flagged
session taught; the reason code; the three audit actions; rollback refusals, down/up, chain).
Slice C, behind a new flag `FEATURE_CLOSURE_REPLAN` (the holiday screen keeps today's "sessions are
not moved" note while it is off). Defaults rows 20, 28, 253 and 254.

**What already existed and is reused unchanged.** #101's cancel with replacement (session status
`cancelled`, `schedule_change` rows `cancelled` with reason `center_closed` and `replacement` with
`replaces_change_id`, `class_session.cancelled` / `.added` entries), `replacementSlot` (`plan.ts`:
the class's first weekly slot strictly after its last session that is not cancelled, skipping days
closed for the center or the branch; month-based courses the same, row 28), #101's move (`moved`
row), `schedule_change_guard` (write the session first, then the log row), `app_room_clash_check`
(cancelled sessions never clash; 23P01 `room_double_booking`), `class_session_busy_sync`,
`relinkClassLessons`, `checkClashes` (#100), the holiday table, its policies and the
`holidays` / `center_holidays` permissions (row 20). No new table, definer, policy or permission
resource.

**Schema (0117).**

- `class_session.clash_flagged_at timestamptz NULL`, the "needs fixing" flag of AC3: set (`now()`) by
  this service on a replacement or put-back session it writes although the check found a problem
  (below); cleared (`NULL`) by #101's `moveSession` and `cancelSession` on that session (both set it
  to NULL in their UPDATE: a move passes #100's gate, a cancelled session needs nothing) and by
  `clearSessionFlag`. Regeneration deletes untaught sessions, flags with them. Written under the
  existing class_session policies: planners of the branch (`app_can_plan_schedule`); a teacher's
  update may change only the status (`class_session_guard` compares the whole row), so a teacher
  cannot clear it and still marks a flagged session taught (the flag stays; readers ignore it on
  taught and cancelled sessions). Partial index `class_session_tenant_flagged_idx (tenant_id,
  class_id) WHERE clash_flagged_at IS NOT NULL`.
- `class_session_tenant_class_starts_key` is now a partial UNIQUE INDEX `WHERE status <>
  'cancelled'` (same name: #101's 23505 mapping is unchanged). A session can stand at the start of a
  cancelled one of its class (the restore, AC4; also a one-off move into a cancelled slot), never at
  the start of a live one, and a cancelled session cannot come back next to a live one (23505).
- Reason code `closure_removed` (`SCHEDULE_CHANGE_REASON_CODES`, CHECK
  `schedule_change_reason_code_check`): the restore's `moved` / `added` rows only. Planners never pick
  it: the #101 editor, `session-changes.ts` and `substitutes/service.ts` validate against
  `MANUAL_SCHEDULE_CHANGE_REASON_CODES` (the six of #101).
- Audit actions `holiday.sessions_replanned`, `holiday.sessions_restored` (entity `holiday`,
  branch = the closure's, NULL = center-wide; a restore uses the removed or changed closure's id) and
  `class_session.flag_cleared` (entity `class_session`, branch = its branch). Not restricted.
  Metadata (`src/lib/audit/metadata.ts`, codes, dates, counts, ids only; never a closure or class
  name): replanned `startDate`, `endDate`, `scope`, `classCount`, `cancelledCount`,
  `replacementCount`, `flaggedCount`, `noSlotCount`, `skippedCount`; restored `startDate`, `endDate`,
  `scope` (the closure before the change), `classCount`, `movedBackCount`, `addedCount`,
  `flaggedCount`, `skippedCount`; flag_cleared `classId`, `startsAt`, `flaggedAt`, `problems`
  (`SESSION_FLAG_PROBLEMS`: the #100 clash kinds plus `no_room`, `no_teacher`). The per-session
  entries gain optional keys: `class_session.cancelled.holidayId`; `class_session.added` and
  `class_session.moved` `holidayId`, `flagged`, `problems`. `CLASH_OVERRIDE_VIA` gains
  `session_flag_cleared`. Labels in `messages/vi.json` (`auditLog.action.*`,
  `classes.sessionEditor.reasons.closure_removed`): ux-content may reword.

**Module** `src/features/holidays/replan.ts` (slice C; types in `replan-types.ts`). It owns the
batch flows and calls the classes module of the same slice; other slices do not call it. #101's
write steps are **extracted, not copied**: move the bodies of `cancelSession`'s and `moveSession`'s
savepoints and `addSession`'s insert into exported helpers of `session-changes.ts` that take an
already locked class and session (`writeCancel(sp, ctx, cls, session, { reasonCode, holidayId? })`,
`writeAddedSession(sp, ctx, cls, values, { kind: "added" | "replacement", replacesChangeId?,
reasonCode?, holidayId?, flaggedAt? })`, `writeMove(sp, ctx, cls, session, values, { reasonCode,
holidayId?, flaggedAt? })`), each writing session, log row and its audit entry exactly as today;
`relinkClassLessons` and `updatePlannedEnd` stay with the caller (once per class in a batch). The
single-session saves keep their behaviour and tests.

```ts
// replan-types.ts
export const MAX_REPLAN_BATCH = 200;          // sessions per confirm (preview lists the same first 200)
type SkipReason = "not_affected" | "taught" | "has_attendance" | "cancelled" | "class_closed"
  | "in_past" | "still_closed" | "already_back";
type ProposedSlot = { startsAt: string; endsAt: string; problems: SessionFlagProblem[] };  // UTC ISO
export const FLAGGING_PROBLEMS = ["teacher", "room", "student", "capacity", "no_room", "no_teacher"] as const;
export function needsFlag(problems: readonly string[]): boolean;  // some problem is a flagging one
export type ClosureReplanPreview = {
  holidayId: string; holidayVersion: number; scope: "center" | "branch"; branchId: string | null;
  startDate: string; endDate: string; timeZone: string;
  total: number;                              // affected sessions in all (may exceed the batch)
  classes: {
    classId: string; classCode: string; className: string; branchId: string;
    plannedEndDate: { from: string | null; to: string | null };
    sessions: { id: string; sequenceNo: number; startsAt: string; endsAt: string; status: "scheduled" | "moved";
                inPast: boolean; replacement: ProposedSlot | null }[];   // null: no slot within MAX_PLAN_DAYS
    kept: { id: string; startsAt: string; reason: "taught" | "has_attendance" }[];  // on the closed days, untouched
  }[];                                        // by class code, sessions by start; at most MAX_REPLAN_BATCH sessions
};
export type ClosureReplanResult = {
  cancelled: number; replaced: number; flagged: number; noSlot: number;
  skipped: { id: string; reason: SkipReason }[];
  classes: { classId: string; plannedEndDate: string | null; flaggedSessionIds: string[] }[];
  remaining: number;                          // affected sessions still on the closure after this batch
};
export type ClosureRestorePreview = {
  timeZone: string; total: number;
  classes: { classId: string; classCode: string; className: string; branchId: string;
    sessions: { cancelledId: string; sequenceNo: number; startsAt: string; endsAt: string;
                how: "move_back" | "add"; replacementId: string | null; problems: SessionFlagProblem[] }[] }[];
};
export type ClosureRestoreResult = {
  movedBack: number; added: number; flagged: number; skipped: { id: string; reason: SkipReason }[];
  classes: { classId: string; plannedEndDate: string | null; flaggedSessionIds: string[] }[];
};

// replan.ts
previewClosureReplan(tx, ctx, raw: { holidayId: string }): Promise<Result<ClosureReplanPreview>>
confirmClosureReplan(deps: ClassDeps, ctx, raw: { holidayId: string; version: number; sessionIds: string[] })
  : Promise<Result<ClosureReplanResult>>      // sessionIds: 1..MAX_REPLAN_BATCH, from the preview
previewClosureRestore(tx, ctx, raw: { branchId: string | null; startDate: string; endDate: string;
  ignoreHolidayId?: string })                 // the closure before the change; ignore = treat it as gone (delete dialog)
  : Promise<Result<ClosureRestorePreview>>
confirmClosureRestore(deps: ClassDeps, ctx, raw: { holidayId: string; branchId: string | null; startDate: string;
  endDate: string; cancelledSessionIds: string[] }): Promise<Result<ClosureRestoreResult>>   // 1..MAX_REPLAN_BATCH
clearSessionFlag(deps: ClassDeps, ctx, raw: { id: string; version: number; clashOverride?: ClashOverrideInput })
  : Promise<Result<{ id: string; version: number }>>
// HolidayView (listHolidays) gains `pendingCount: number | null`: affected sessions still on the closure
// (null when !canEdit); one grouped statement for the whole list, not one per closure.
// ClassView (listClasses) gains `flaggedSessionCount`; ClassDetail sessions gain `clashFlagged: boolean`
// (both: clash_flagged_at IS NOT NULL and status in ('scheduled','moved'); one grouped statement).
```

**Permissions.** Replan and restore: `canWriteHoliday(ctx, scopeBranchId)` (center-wide: the owner,
`center_holidays`; a branch: the owner or a branch manager of it, `holidays`), checked with
`authorize` (403 and a `permission.denied` entry), **and** `authorize(ctx, "write", "classes",
cls.branchId)` per class (owner and managers hold it). A center-wide closure touches every branch;
only the owner writes one, and the owner holds every branch. HR, accountant, sales, teacher: 403.
Previews need the same rights (they show what a confirm would write). `clearSessionFlag`: `write
classes` at the session's branch (owner, branch manager, sales, row 41); override clashes need
`schedule.clash_override_roles` (#100). Another tenant's or a hidden holiday, class or session: 404
(row security).

**Which sessions** ("affected", AC1, row 253). Sessions of classes with status `planned` or `open`,
status `scheduled` or `moved`, whose local date (tenant zone, `starts_at`) lies in the closure's
`[startDate, endDate]`, at the closure's branch or, center-wide, at any branch; past ones included
(`inPast`). Not affected but listed as `kept`: `taught`, or with attendance (#101's refusals). One
statement for the list (`class_session` join `class`, `NOT EXISTS attendance`, index
`class_session_tenant_branch_starts_idx` on the UTC bounds of the local range), one for the kept
ones, one each for patterns, closures and every session of the listed classes (for `replacementSlot`);
never a query per class or per session.

**Preview** (read only, AC1). The client calls it right after `createHolidayAction` /
`updateHolidayAction` succeeds (and from a "Dời buổi học" button on a closure with `pendingCount >
0`). It lists the first `MAX_REPLAN_BATCH` affected sessions by class code then start, with each
class's replacements computed in memory: for each session in start order, `replacementSlot({ after:
<latest start among the class's sessions that are not cancelled and not in this batch, and its
replacements so far>, slots, branchId, closures (this one
included), taken: <every session start of the class plus replacements so far> })`. Then one
`checkClashes` per class with all its replacements (`classId`, `excludeSessionIds` = its affected
ids, the class's teacher and room, `maxStudents`), giving `problems` per slot: every clash kind
except a `capacity` warning, plus `no_room` / `no_teacher` when the class has none. **Which problems
flag** (decided on the builder's question, AC3): only `FLAGGING_PROBLEMS` = `teacher`, `room`,
`student`, `capacity` (a block: more students than the room holds), `no_room`, `no_teacher`, i.e.
the block and override kinds and a missing room or teacher (`needsFlag(problems)` in
`replan-types.ts`). The warnings `teacher_unavailable` (outside the teacher's recorded hours or a
day off, advisory per row 225) and `closed_day` are listed in the preview (muted badge) and in the
`problems` of the audit entry, but never set `clash_flagged_at` on their own: with the hours most
teachers record, nearly every replacement at the end of a course would otherwise be flagged, and the
"cần xử lý" count would stop meaning "something must be fixed". Preview checks
per class do not see each other's replacements (the confirm does); the panel says the final check
runs on confirm.

**Confirm** (AC2, AC3, AC5), one `withTenant` transaction:

1. Validate (zod: uuids, 1..200 distinct ids); `authorize` scope; `SELECT ... FOR UPDATE` the holiday
   row (not visible: 404; `version` differs: `conflict.stale`, re-preview). This lock serialises two
   confirms of one closure, and edits of it, with this batch.
2. Read the given sessions with their classes; lock the classes `SELECT ... FOR UPDATE ... ORDER BY
   id` in one statement, then the sessions `FOR UPDATE ORDER BY id` (lock order as #99/#101: class,
   then sessions; one global order across classes so two batches cannot deadlock). Re-check each
   session against "affected" under the locks; others go to `skipped` with a reason (a double
   confirm skips everything and writes nothing: idempotent).
3. Per class, in class id order, sessions in start order: compute the replacements as the preview
   does (from the locked rows), run one `checkClashes` for them (after the classes before it were
   written, so it sees their replacements), then in one savepoint per class: `writeCancel` (reason
   `center_closed`, `holidayId`) for each session; for each replacement `writeAddedSession(kind
   "replacement", replacesChangeId, holidayId)` with the class's teacher and room, `clash_flagged_at
   = now()` when `needsFlag(problems)` (a warning alone writes the session unflagged; the
   `class_session.added` entry still lists it in `problems`, with `flagged: false`). Each replacement insert runs in its own savepoint: a 23P01
   `room_double_booking` (a concurrent writer took the room after the check) retries it once with
   room NULL and `no_room`; a 23514 teacher not at the branch or inactive (`guardFailure`) retries
   with teacher NULL and `no_teacher`; an inactive room likewise with room NULL. No `classes.clashes`
   refusal and no override entry in this flow: the flag is the record (AC3). No slot: the session is
   cancelled without a replacement (`noSlot`).
4. Per class: `relinkClassLessons`, `updatePlannedEnd` (once, not per session).
5. One `holiday.sessions_replanned` entry with the counts when anything changed; the per-session
   `class_session.cancelled` / `.added` entries come from the helpers. `remaining` = affected count
   after the writes. The client repeats confirm with the next preview until `remaining` is 0.

**Restore** (AC4). Removing or shortening a closure never changes sessions. After
`deleteHolidayAction` / `updateHolidayAction` succeeds, the client calls `previewClosureRestore`
with the closure's values **before** the change (the delete dialog may call it first with
`ignoreHolidayId` to say how many could come back). Candidates: sessions with status `cancelled`
whose `cancelled` log row has reason `center_closed`, at a branch in the scope, original local date
in the range and **not closed now** (no remaining center or branch closure covers it, ignoring
`ignoreHolidayId`), original start after now, class `planned` or `open`, and no live session of the
class at that start (else `already_back`). The range is the closure's whole range before the
change (also when it was only shortened): days it still covers, or another closure covers, come out
as `still_closed`, so the client needs no date arithmetic. When several reasons apply, the first of
`class_closed`, `still_closed`, `in_past`, `already_back` is reported (the replan confirm likewise:
`cancelled`, `taught`, `has_attendance`, `class_closed`, `not_affected`). `how`: `move_back` when the replacement (the
`replacement` row with `replaces_change_id` = that cancel row, its `class_session_id`) is `scheduled`
or `moved`, not taught, without attendance; else `add`. Confirm (1..200 ids, nothing preselected or
all preselected is a ux-content call): same locking as the replan without a holiday row (classes
then sessions, by id; the class lock makes a double confirm skip with `already_back`), per class one
`checkClashes` on the restored slots (`excludeSessionIds` = the replacements being moved), then
`writeMove` of the replacement to the cancelled session's start, end, room and teacher (reason
`closure_removed`; substitute cleared when it equals the teacher, as #101) or `writeAddedSession(kind
"added", reason `closure_removed`)`, flagged as in the replan; relink and planned end per class; one
`holiday.sessions_restored` entry. The cancelled session and its history stay; the put-back session
keeps its own number (#101: numbers never change).

**Clearing a flag** (`clearSessionFlag`, AC3). Lock class then session; `version` check
(`conflict.stale`); not flagged, cancelled or taught: ok, nothing written (idempotent). Run
`checkClashes` on the session as it is (effective teacher = substitute or teacher, its room,
`classId`, `excludeSessionIds: [id]`) through `gateClashes`: blocked (room double booking, room
capacity) → `classes.clashes`; a teacher or student clash needs `clashOverride` from an allowed role
(`classes.clash_override_not_allowed` otherwise; with it `class.clash_overridden` via
`session_flag_cleared`). Then `clash_flagged_at = NULL`, `version + 1` and `class_session.flag_cleared`
with the problems still found (`no_room` / `no_teacher` included: the planner accepts them). No
schedule_change row (nothing about the session changed).

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input, 0 or more than 200 ids, duplicates |
| `forbidden` | 403 | not allowed for the closure's scope or a class's branch (HR, accountant, sales, teacher; a manager of another branch) |
| `not_found` | 404 | holiday, session or class not visible |
| `conflict.stale` | 409 | holiday `version` (confirm) or session `version` (`clearSessionFlag`) differs |
| `classes.clashes`, `classes.clash_override_not_allowed` | 409 / 403 | `clearSessionFlag` only, as #100 |

Nothing else is refused per session: sessions that no longer qualify are reported in `skipped`.

**Screens** (desktop-first, works at 375 px; strings in `messages/vi.json`, glossary terms
`holiday` "Ngày nghỉ", `replacementSession` "Buổi học thêm vào cuối lịch"): the holiday calendar
opens an impact dialog after a save (classes, sessions with old date → new date, kept ones, problems,
"Xác nhận dời n buổi"), a pending badge per closure, a restore dialog after a delete or a shortening;
the class list shows a "cần xử lý" count, the class detail marks flagged sessions with the problems
(one `checkClashes` per class for its flagged sessions, ≤ 400) and a "Đã xử lý" action. No parent
message (#139 reads the log; week 4).

**Builder checklist (#102).** Flag `FEATURE_CLOSURE_REPLAN` (`.env.example`, `src/lib/env.ts` +
test, `.github/workflows/demo.yml` and `playwright.config.ts` as #106 did); extract #101's write
helpers without changing its behaviour (its tests pass unchanged) and add the flag clearing to
`moveSession` / `cancelSession`; errors none new; i18n (ux-content, glossary) for the dialogs,
badges, problems and the reason label. Tests: unit (`replan` slot sequence for 1, 2 and 3 sessions of
a class with a two-slot week, a closure inside the walk, a month-based class, no slot;
problems mapping), `tests/db/closure-replan-service.test.ts` as the app role: preview lists only
affected sessions at the scope (a branch closure leaves the other branch alone; center-wide covers
both), kept taught / attended ones; confirm cancels and replaces (one `cancelled` + one
`replacement` log row and two entries per session, one summary entry), lessons relinked, planned end
moved, `teacher_busy_slot` follows; a teacher clash and a room taken → created, flagged, `no_room`;
double confirm writes nothing; stale version; 200-id limit; restore moves the replacement back
(`moved`, `closure_removed`), adds when the replacement was taught, skips a day still closed by
another closure and a past one, double restore skips; clearSessionFlag with a room clash refused,
with a teacher clash needs a manager's override, sales without it 403, then clears and writes the
entry; owner center-wide allowed, branch manager for their branch allowed and for center-wide or
another branch 403, HR, accountant, sales, teacher 403; another tenant 404; fixed statement count
for 3 and 30 classes (no N+1); 200 sessions confirm under 5 s locally. Playwright at 1280 px
(manager adds a branch closure → dialog → confirm → class shows the replacement and the "cần xử lý"
badge) and 375 px (dialog usable). **Look and feel (`ux-content`):** add the impact and restore
dialogs (fake data) to `scripts/design/demo-routes.mts`, before/after screenshots of the holiday
calendar and the class detail at 375 and 1280 px in the PR, refresh the holiday calendar image in
`docs/design/` (`scripts/design/capture-screens.mts`). Mention defaults rows 253 and 254 in the PR.

### Migrated: portal payments page (issue #132, `drizzle/0119_portal_payments.sql`)

Journal idx 94, tag `0119_portal_payments` (`when` 1796915000000, runs after
`0118_staff_invitations`; snapshot `0119_snapshot.json` chained after `0118_snapshot.json`, same
shape: no table, column, index or CHECK change, so no `schema.ts` change). Rollback
`drizzle/down/0119_portal_payments.sql` restores `0050`'s two readers verbatim and drops the two new
functions; it refuses nothing (portal downloads are `receipt.downloaded` entries, an action of
`0039`). Chain: `tests/db/rollback-0119.ts`, run first by `ROLLBACK_0118`
(it runs `ROLLBACK_0120` first, #144). Tested as `iem_app` in
`tests/db/portal-payments.test.ts`. Defaults rows 31 and 121; ADR `0006` §2 (portal variants),
ADR `0012` (receipt PDF).

**Design decisions.**

- **Reuse the `0050` portal tuition readers** (#114): they already apply the rule (anonymous actor
  of the tenant, the account's own eligible child, a student account only while
  `portal.students_see_payments` is on, else no rows) and return no staff names, notes or reasons.
  `0119` adds what the page lacks: the overdue figures per enrolment and the receipt id of each
  payment. Both are dropped and created again (new return columns; same arguments).
- **Overdue = the staff figure.** `overdue_vnd`, `overdue_since`, `days_overdue` come from
  `app_tuition_overdue_rows(ids, NULL)` (as of the center's today, `payments.overdue_grace_days`,
  active enrolments only), the function behind `getTuitionOverdue` and the overdue list. Not
  overdue: `overdue_vnd = 0`, the other two NULL.
- **Receipt for the portal: a definer twin of `app_receipt_detail`** with the same 30 columns, so
  `src/features/receipts/pdf.ts` renders the staff layout from one row shape. Zero rows unless the
  receipt is the tenant's, its payment is **not voided** (a voided payment is not in the portal's
  list either), and its student is the account's own child the account may see tuition for.
  Always NULL: `recorded_by`, `recorded_by_name`, `voided_at`, `void_reason`, `voided_by_name`
  (row 121: no staff names or reasons). The balance as at issue is derived exactly as for staff.
  An imported payment has no `receipt` row (only the file's number): no download.
- **One visibility rule for the app**: `app_portal_tuition_visible(account, student)`, a definer
  wrapper of the internal `app_portal_tuition_allowed`, so the page, its navigation entry and the
  receipt route answer 404 by the same rule as the readers (AC3: hidden from a student account =
  404, not an empty page).
- **Audit (AC2)**: the existing action `receipt.downloaded`, actor `anonymous`, entity `receipt`,
  branch = the receipt's branch, written in the PDF route's transaction. Restricted as tuition:
  read by the owner, branch managers, accountants and sales of the branch only (the portal and
  teachers read none). No audit CHECK change.
- **Not added**: no page-view entry for opening the payments page (the issue asks for downloads
  only), no new tenant setting (`portal.students_see_payments`, `0050`, registry row 31 exists).

```sql
-- All four: SECURITY DEFINER, STABLE, search_path pinned, EXECUTE for iem_app; the anonymous
-- actor of a tenant only (42501 `insufficient_privilege` for any staff, system or platform
-- context, from app_portal_account_student_ids). Another family's child, another tenant, an
-- ineligible account or a hidden student account: false / no rows (never an error).
app_portal_tuition_visible(p_portal_account_id uuid, p_student_id uuid) RETURNS boolean

app_portal_student_tuition(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (enrolment_id uuid, course_name text, branch_name text, enrolment_status text,
                 start_date date, end_date date, agreed_price_vnd bigint, released_vnd bigint,
                 due_vnd bigint, paid_vnd bigint, balance_vnd bigint,
                 status text,          -- 'no_price' | 'paid' | 'partly_paid' | 'unpaid'
                 next_due_date date, next_due_vnd bigint,
                 overdue_vnd bigint,   -- 0 when not overdue   (new in 0119)
                 overdue_since date,   -- NULL when not overdue (new in 0119)
                 days_overdue integer) -- NULL when not overdue (new in 0119)
  -- newest start first

app_portal_student_instalments(p_portal_account_id uuid, p_student_id uuid)   -- unchanged (0050)
  RETURNS TABLE (enrolment_id uuid, sequence smallint, due_date date, amount_vnd bigint,
                 paid_vnd bigint, released_vnd bigint, status text)  -- 'paid' | 'partly_paid' | 'unpaid'

app_portal_student_payments(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (entry_id uuid, kind text,  -- 'payment' | 'refund' | 'transfer_in' | 'transfer_out'
                 enrolment_id uuid, amount_vnd bigint, method text, paid_at timestamptz,
                 occurred_on date, receipt_number text,
                 receipt_id uuid)           -- new in 0119: our receipt; NULL for imported payments, refunds, transfers
  -- newest first; voided payments and unapproved refunds never listed

app_portal_receipt_detail(p_portal_account_id uuid, p_receipt_id uuid)
  RETURNS TABLE (...)  -- the columns of app_receipt_detail (0039), staff names and void fields NULL
```

**TypeScript contract for the builder (slice B, `src/features/portal-payments/`).** All portal
code runs in `withTenant(anonymousContext(tenantId))` after the portal session check, like
`src/features/portal-absence`. Money stays whole VND (`Number()` of the bigint strings, all far
below 2^53), dates are `YYYY-MM-DD` of the center; format with the glossary helpers.

```ts
export type PortalTuitionStatus = "no_price" | "paid" | "partly_paid" | "unpaid";
export type PortalEnrolmentTuition = {
  enrolmentId: string; courseName: string; branchName: string; enrolmentStatus: string;
  startDate: string; endDate: string | null;
  agreedPriceVnd: number | null; releasedVnd: number; dueVnd: number | null; paidVnd: number;
  balanceVnd: number | null; status: PortalTuitionStatus;
  nextDue: { date: string; amountVnd: number } | null;
  overdue: { amountVnd: number; since: string; days: number } | null;   // null when overdue_vnd = 0
  instalments: { sequence: number; dueDate: string; amountVnd: number; paidVnd: number;
                 releasedVnd: number; status: "paid" | "partly_paid" | "unpaid" }[];
};
export type PortalMoneyEntry = {
  id: string; kind: "payment" | "refund" | "transfer_in" | "transfer_out"; enrolmentId: string;
  amountVnd: number; method: PaymentMethod | null; paidAt: Date | null; occurredOn: string;
  receiptNumber: string | null; receiptId: string | null;   // download link only when receiptId
};
export type PortalPayments = { enrolments: PortalEnrolmentTuition[]; entries: PortalMoneyEntry[] };

/** null = 404 (not the account's child, hidden from a student account, other tenant). */
getPortalPayments(tx, account, studentId): Promise<PortalPayments | null>
  // app_portal_tuition_visible first; then the three readers (3 queries, no per-enrolment loop)
canSeePortalPayments(tx, account, studentId): Promise<boolean>   // the nav entry "Học phí"
/** null = 404. Maps the row to ReceiptView (widen recordedBy.id to string | null; fullName null, voided null). */
getPortalReceipt(tx, account, receiptId): Promise<ReceiptView | null>
recordPortalReceiptDownload(tx, account, view, request?): Promise<void>
```

- **Receipt route** `GET /portal/payments/receipts/[receiptId]/pdf` (child from the receipt, not
  from the query string): non-UUID or `null` from `getPortalReceipt` = 404 (the same response as
  another family's receipt); otherwise render with `renderReceiptPdf` and, in the same
  transaction before returning the bytes, `writeAudit` `receipt.downloaded` with
  `actor: { type: "anonymous" }`, `entityId` = receipt id, `branchId` = the receipt's branch and
  metadata `{ paymentId, enrolmentId, voided: false, source: "portal", portalAccountId }`. The
  builder adds the two optional keys to the `receipt.downloaded` allowlist in
  `src/lib/audit/metadata.ts` (`source: z.enum(["portal"]).optional()`,
  `portalAccountId: z.uuid().optional()`); no migration needed. `Cache-Control: private, no-store`.
- The PDF's "recorded by" line shows no name (row 121); leave the line out of the portal
  variant (an option of `receiptDisplay` in `src/features/receipts/display.ts`) rather than printing "—".
- **Page** Portal → Học phí (`/portal/payments`, child switcher as the other portal pages):
  `getPortalPayments` `null` = 404 for the selected child; the nav entry is hidden when
  `canSeePortalPayments` is false. Registry: set `usedBy: [132]` on
  `portal.students_see_payments` (it is declared with `usedBy: []`, so the settings screen shows
  "not applied yet" until then).
- **Errors**: 42501 from these functions means a staff session reached portal code: a bug, map to
  500 (never shown as a permission message). No new error codes.
- **Tests the builder adds** (DB-level isolation is in `tests/db/portal-payments.test.ts`):
  service tests as `iem_app` (parent own child, other family 404, student hidden 404, receipt route
  404 for a voided or other-family receipt, the audit entry written with the metadata above),
  Playwright at 375 px and 1280 px.

### Migrated: moving a student to another class (issue #144, `drizzle/0120_class_move.sql`)

Journal idx 95, tag `0120_class_move` (`when` 1796916000000, after `0119_portal_payments`, idx
94, #132; snapshot `0120_snapshot.json` chained after `0119_snapshot.json`). 0119 adds no audit
action, so the list = 0118's plus `class.student_moved` (not restricted; `AUDIT_RESTRICTED_ACTIONS` unchanged). Rollback
`drizzle/down/0120_class_move.sql` refuses while a `class.student_moved` entry exists, then drops the
guard and the column (roster rows stay; only the link goes) and restores 0118's action list
verbatim (0119 changed none). `ROLLBACK_0120` (`tests/db/rollback-0120.ts`) clears those entries
first; `ROLLBACK_0119` now runs it first and `REAPPLY_0119` (= `UP_0119` + `REAPPLY_0120`)
re-applies it last, so every older chain inherits it. Tests: `tests/db/class-move.test.ts`.

**No new table.** A move = the old regular place's `left_on` set to the day before `movedOn`, plus a
new regular place in the target class with `joined_on = movedOn` and `moved_from_id` = the old
place, in one transaction. Same course and branch follow from the same enrolment
(`class_enrolment_course_guard`, `class_enrolment_enrolment_fk`). The per-session `schedule_change`
log (0104) is not used: it describes sessions that changed, not one student's place. Who and when:
the `class.student_moved` audit entry. Lessons skipped or repeated are derived at read time from
the sessions' syllabus links; the figure shown and confirmed is kept only in the audit entry.

| Object | Rule |
|---|---|
| `class_enrolment.moved_from_id` | nullable; key `(tenant_id, moved_from_id)` to `class_enrolment (tenant_id, id)`, `ON DELETE SET NULL (moved_from_id)`; the app role has no UPDATE grant on it (written on INSERT only) |
| `class_enrolment_tenant_moved_from_key` | partial unique: a place is moved out of at most once; also the "moved to" lookup from the old place |
| `class_enrolment_moved_from_check` | only a `regular` place carries a link, never to itself |
| `class_enrolment_move_guard` | AFTER INSERT, SECURITY INVOKER (caller's row security), 23514 `class_enrolment_move_check`: the linked place is a regular place the caller sees, of the same enrolment and student, in another class, with `left_on = joined_on - 1`. The link records the move as made: a later earlier left date (#39) leaves a gap, the link stays |

No definer, no policy change: `class_enrolment_plan_insert` / `_update` (owner, branch manager,
sales; defaults row 41) govern the writes. Permission resource `classes` write (HR, accountant,
teacher: 403 from `authorize`, before any read).

**Service contract** (`src/features/classes/move.ts`; pure rules in `move-rules.ts`, shared with the
dialog; feature flag `FEATURE_STUDENT_MOVE`, `src/features/classes/move-flag.ts`, as
`session-changes-flag.ts`):

```ts
// Input of preview and save. movedOn = first day in the new class (tenant local date).
export const moveStudentSchema = z.strictObject({
  classId: z.uuid(),            // the class the student is in now
  classEnrolmentId: z.uuid(),   // their regular place in it (make-up and trial places: not_found)
  toClassId: z.uuid(),
  movedOn: z.iso.date(),
  lessonGapConfirmed: z.boolean().default(false),
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),   // past the class maximum (owner, BM; row 24)
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
});
export type LessonRef = { sequenceNo: number; title: string };
export type LessonGap = { offset: number | null; skipped: LessonRef[]; repeated: LessonRef[] };
export type MoveTarget = { classId: string; code: string; name: string; status: ClassStatus;
  patternSummary: string; teacherName: string | null; roomName: string | null;
  count: number; maxStudents: number; roomCapacity: number | null;
  slots: { weekday: number; startTime: string; endTime: string }[]; startDate: string;
  movedOnMin: string; movedOnMax: string; defaultMovedOn: string };   // bounds per target and role

listMoveTargets(tx, ctx, { classId, classEnrolmentId }, now?): Promise<Result<{
  targets: MoveTarget[]; defaultMovedOn: string; movedOnMin: string; movedOnMax: string }>>
previewStudentMove(tx, ctx, raw, now?): Promise<Result<{ movedOn: string; lastDayInOld: string;
  firstSession: { id: string; startsAt: string } | null; lessonGap: LessonGap;
  capacity: { count: number; maxStudents: number; roomCapacity: number | null; overMaximum: boolean; blockedBy: "room" | "class" | null };
  clashes: ClashReport; sessionCount: number; timeZone: string }>>   // writes nothing
moveStudentToClass(deps: RosterDeps, ctx, raw): Promise<Result<{ classEnrolmentId: string;
  movedOn: string; overMaximum: boolean; lessonGap: number | null }>>
```

Rules (defaults rows 256-260):
- Targets: classes of the same branch and course, status `planned` or `open`, not the current one,
  without a regular place of this enrolment (the #39 key allows one per class ever, row 257).
- `movedOn`: default the later of today and the target's start date; at least the day after the old
  place's `joined_on` (`classes.move_before_joined`), after the last day with attendance in the old
  class (`classes.left_before_attendance`, meta date), within the target's `joinedDateBounds` by role
  (`classes.joined_before_start` / `joined_in_past` / `joined_too_late`; sales not before today).
  An old place whose `left_on` is before `movedOn - 1` has nothing to move
  (`classes.student_already_left`). The enrolment must be active (`classes.student_not_eligible`).
- Capacity: `capacityDecision` of #39 on the target, counting places with `left_on` null or
  `>= movedOn` (room capacity hard; class maximum: owner / branch manager with `reasonCode`).
- Clashes: `gateClashes` (from `service.ts`) with a draft of the target's non-cancelled sessions
  from `movedOn` (at most 400, `kinds: ["student"]`, `studentIds: [student]`, no `classId`:
  with it the check would also report the target's current students' own clashes, which are not this move's)
  and `excludeSessionIds` = the old class's sessions from `movedOn` (the student leaves them), so
  nothing needs writing before the check. Override with `clashOverride` by
  `schedule.clash_override_roles`; `auditClashOverride(..., via "student_moved")` (add to its `via`
  union; `CLASH_OVERRIDE_VIA` already has it).
- Lesson gap: last non-cancelled session of the old class before `movedOn` (its lesson's
  `sequence_no` = L, none: 0) and first non-cancelled session of the target from `movedOn` (N).
  `offset = N - (L + 1)`: > 0 lessons L+1..N-1 skipped, < 0 lessons N..L repeated; `null` when either
  session has no lesson link or the target has no session (nothing to compare). The save refuses
  `offset != 0` without `lessonGapConfirmed` (`classes.move_lesson_gap_unconfirmed`, 409, details
  `{ lessonGap }`); the warning never blocks otherwise.

**Lock order** (same as #39's add and remove, so they queue): both class rows `FOR UPDATE` in
ascending id order (each through the planner check: 404 not visible, 403 role); then the old place
`FOR UPDATE`; reads (attendance, counts, sessions, clashes, lessons); then, in savepoints, UPDATE
old `left_on` (and `version`), INSERT the new place with `moved_from_id`; then the audit entries.
Database refusals map as `rosterGuardFailure` does, plus 23514 `class_enrolment_move_check` →
`conflict.stale` (someone changed the old place in between).

**Audit:** one `class.student_moved` (entity = the new place; metadata `fromClassId`, `toClassId`,
`fromClassEnrolmentId`, `enrolmentId`, `studentId`, `movedOn`, `lessonGap`, `overMaximum`,
`reasonCode` when over the maximum); no separate `class.student_removed` / `class.student_added`.
Plus `class.clash_overridden` when a clash was overridden.

**Errors** (new, `src/lib/errors.ts` + i18n): `classes.move_same_class` 422,
`classes.move_other_course` 422 (target at another branch or of another course),
`classes.move_before_joined` 422 (meta `date` = earliest move date),
`classes.move_lesson_gap_unconfirmed` 409. Reused: `validation.invalid`, `not_found`, 403,
`classes.class_closed`, `classes.student_already_left`, `classes.student_in_class`,
`classes.student_not_eligible`, `classes.left_before_attendance`, `classes.joined_*`,
`classes.room_full`, `classes.class_full`, `classes.override_reason_required`, `classes.clashes`,
`classes.clash_override_not_allowed`, `conflict.stale`.

**Reads by others.** Roster tab: a current place with a link shows "moved from class X on D"; a
past place that is some place's `moved_from_id` shows "moved to class Y from D" (one join on the
unique index, no N+1). Attendance, session rosters, make-up credits, earned tuition and the portal
need no change: they follow `class_enrolment` dates per class and enrolment.

**Parent message (AC3): follow-up.** Built in #378 with the new roster place as the related record, not a session: see "Migrated: class change message (#378)" below, which supersedes the rest of this paragraph. No message type fits: `schedule_change` (catalog) describes one
session moved to another time and its render values (`previous_starts_at`) are not filled until
#139. The follow-up adds message type `class_change` (related record: the first non-cancelled
session of the new class from `movedOn` on which the enrolment is not paused; recipient kind
`student`; params student, old class (read through `moved_from_id`), new class, first session time
and date, branch, portal link): the five message CHECK lists, `MESSAGE_TYPES_BY_ROLE` and
`app_message_type_allowed` (owner, branch manager, sales), `app_message_rules`,
`app_message_related_holds`, `app_message_obsolete` (first session cancelled) and
`app_message_render_values` (new column `previous_class_name`) in one architect migration; catalog
copy from `ux-content`; worker values from `integrations-ai`; `moveStudentToClass` then calls
`enqueueMessage` in its transaction when the target has such a session (none: nothing queued).
`FEATURE_STUDENT_MOVE` stays off in production until it lands.

**Screens** (desktop-first office screen, usable at 375 px; strings in `messages/vi.json`, glossary
`classTransfer` "Chuyển lớp"): Class detail → Roster → row action "Chuyển lớp" (when `canEdit`) →
dialog: target class (list with schedule, teacher, room, places left), move date (bounds from
`listMoveTargets`), then the preview: last day in the old class, first session in the new one,
places, student clashes (the #100 clash panel), lessons skipped or repeated with a required tick,
override reasons when needed. Roster lines show the "moved from / to" notes. Add the dialog to
`scripts/design/demo-routes.mts`; screenshots at 375 and 1280 px in the PR.

**Builder checklist (#144).** Flag `FEATURE_STUDENT_MOVE` (`.env.example`, `src/lib/env.ts` + test,
`.github/workflows/demo.yml`, `playwright.config.ts`); errors and i18n; unit tests for
`move-rules.ts` (bounds by role, lesson gap: skipped, repeated, equal, unlinked, no target session);
`tests/db/class-move-service.test.ts` as the app role: move happy path (old left the day before, new
on `app_session_roster` from `movedOn`, not before; audit), owner / branch manager / sales allowed,
HR / accountant / teacher 403, another branch's manager 404, another tenant 404, target of another
course or branch 422, same class 422, closed target 409, full target (sales refused, manager with
reason), room full for everyone, student clash needs override (sales without the role refused),
attendance in the old class on or after the date refused, lesson gap unconfirmed 409 then
confirmed, a second move of the same place (old place now left) refused, concurrent move and add on
the target cannot pass the limit, fixed statement count for targets (no N+1). Playwright at 1280 px
(manager moves a student, roster shows both notes) and 375 px (dialog usable).

### Migrated: class change message (issue #378, `drizzle/0135_class_change_message.sql`)

Follow-up of #144 AC3 (the parent is told about a move). Journal idx 104, tag
`0135_class_change_message` (`when` 1796930000000, after `0133_schedule_notices`, idx 103, #139;
snapshot `0135_snapshot.json` chained after `0133_snapshot.json`). 0134 is claimed by another
branch: whichever merges second rechains after the other. No table, policy or audit action.
Rollback `drizzle/down/0135_class_change_message.sql` refuses while a `class_change` message,
center template or message setting exists, deletes the built-in `class_change` templates (the
template sync writes them again after the next migrate) and restores 0133's (render values, obsolete,
related holds), 0030's (`app_message_related_belongs`) and 0094's (`app_message_rules`,
`app_message_type_allowed`) functions and 0133's message CHECKs verbatim. `ROLLBACK_0135`
(`tests/db/rollback-0135.ts`) clears those rows first; `ROLLBACK_0133` now runs it first and
`REAPPLY_0133` (= `UP_0133` + `REAPPLY_0135`) re-applies it last. Tests:
`tests/db/class-change-message.test.ts`.

**What the message is about: the new roster place, not a session.** Type `class_change`, related
type `class_enrolment` (new in `message_related_type_check`), related id = the place the move
inserted (`moved_from_id` set). This replaces the "first session" design sketched in the #144
section: the old class is one join away through `moved_from_id`; the first session is derived when
the worker renders, so a session cancelled or moved between the move and the send neither fails
nor misleads the message; one move gives one message (the idempotency key holds the place id).

| Object | Rule |
|---|---|
| Six message CHECKs | `class_change` in the four type lists; `class_enrolment` related type; pair `class_change:class_enrolment` (generated from `MESSAGE_TYPES`, `MESSAGE_RELATED_TYPES`, `MESSAGE_RELATED_TYPE_OF`) |
| `app_message_type_allowed` | owner, branch manager (every type) and **sales** (+ `class_change`); never teacher, accountant, HR. `MESSAGE_TYPES_BY_ROLE.sales` matches (the #144 movers, defaults row 41) |
| `app_message_rules` | knows the type; a center may switch it off or put it on staff approval through `message_setting` like any type |
| `app_class_change_first_session(place uuid, at timestamptz)` → `(class_session_id, starts_at, room_id)` | invoker SQL, **granted to the app**: the first session of the place's class, not cancelled, starting after `at`, on a local day within the place's `joined_on .. left_on`, on which its enrolment is not paused; nothing for a place without `moved_from_id`, or one the caller cannot see. "After `at`", not "from the move date": a move dated in the past names the next session to come |
| `app_message_related_belongs` (staff enqueue check) | + `class_enrolment`: the student's place in the message's branch, with `moved_from_id` set |
| `app_message_related_holds` | + the same `class_enrolment` case. Place deleted (move undone) before pickup → `failed` / `related_mismatch`, like a cancelled trial |
| `app_message_obsolete` | `class_change` is `cancelled` at pickup when the place was moved out of again (the later move files its own message) or `app_class_change_first_session(place, now())` returns nothing |
| `app_message_render_values` | new last column **`previous_class_name`** (NULL for other types). For `class_change`: `student_name`, `class_name` = new class, `previous_class_name` = old class, `session_starts_at` + `room_name` = first session to come (room NULL when the session has none), `branch_name` = message branch, `portal_account_id` as for `schedule_change` (link types). Never a teacher, figure, enrolment or lesson offset |

**Center rule (owner question, defaults row 321).** New tenant setting
**`messaging.class_change_enabled`**: boolean, default **true**, group `messages`, `defaultsRow: 321`,
scope `center`, `managerVisible: true`, `usedBy: [378]`, `db: null` (read by TypeScript only). On
by default because #144 AC3 is the accepted story and the move stays behind `FEATURE_STUDENT_MOVE`
until the owner turns it on; switching it off later is one click on Center rules and the dialog's
tick box covers "the front desk tells them in person" for a single move. `message_setting.enabled`
still applies on top (a filed message then ends `skipped_disabled`); the setting decides whether a
message is filed at all, so nothing shows in the message log when the center does not use it.

**Service contract** (slice C, `src/features/classes/move.ts`; builder):

```ts
// moveStudentSchema gains one field (strictObject):
notifyFamily: z.boolean().default(true),   // the dialog's tick box "Gửi tin nhắn cho gia đình"

export type ClassChangeMessageOutcome =
  | "queued"       // a class_change request was filed
  | "not_sent"     // staff unticked it
  | "disabled"     // messaging.class_change_enabled is off
  | "no_consent"   // the student's latest `messages` consent is not granted
  | "no_session";  // the new class has no session to come for this place
// previewStudentMove result gains:
familyMessage: { enabled: boolean; consent: boolean };  // tick box shown when enabled; consent=false shows why it will not be sent
// moveStudentToClass result (StudentMoved) gains:
message: ClassChangeMessageOutcome;
```

In `moveStudentToClass`, after the new place is inserted (the enqueue check needs it) and after the
`class.student_moved` audit and `markWaitingPlaced`, in the **same transaction** (`deps.tx`, the
mover's context, so the message commits or rolls back with the move):

1. `enabled = (await getTenantSettings(tx, ["messaging.class_change_enabled"]))["messaging.class_change_enabled"]`;
   off → `"disabled"`. `!input.notifyFamily` → `"not_sent"`.
2. `messagesConsentGranted(tx, ctx, place.studentId)` (move it out of `features/trials/service.ts`
   into a shared module, e.g. `src/features/students/consent.ts`, keeping the trials and make-up
   imports working) false → `"no_consent"`.
3. `select 1 from app_class_change_first_session(newId, now())` (pass `deps.now?.()` when set)
   empty → `"no_session"` (nothing is filed: the worker would only cancel it).
4. Else `await enqueueMessage(tx, { ...ctx, branchIds: [...ctx.branchIds] }, { type: "class_change",
   branchId: to.branchId, studentId: place.studentId, recipient: { kind: "student" }, relatedId: newId },
   deps.jobs)` → `"queued"`. Staff request: no `params`, no `occasion`. Recipient kind `student`:
   the worker fans it out to the family as the student chose, re-checks consent, quiet hours and
   `message_setting` (ADR 0011 §3a).

Add `familyNotice` (the outcome) to the `class.student_moved` audit metadata allowlist
(`src/lib/audit/metadata.ts`; not `message`: the sanitiser drops keys containing "message"). `RosterDeps` gains `jobs?: JobSender` if it lacks it. Tests (builder,
`tests/db/class-move-service.test.ts`): each outcome; sales files it (allowed by the database);
the message row is rolled back with a refused move; one message per move.

**Worker and copy (integrations-ai, ux-content):** `deliver.ts` selects `previous_class_name`;
`RenderValues.previousClassName`; a new template parameter for the old class (e.g. `ten_lop_cu`,
with `maxLength` as `ten_lop`) in `params.ts` and `templateValues`; `ngay` / `gio` already come from
`session_starts_at` (no `change_kind`). Portal link: add `class_change` to
`PORTAL_LINK_MESSAGE_TYPES` / `PORTAL_LINK_TARGET_PATHS` with the timetable path used by
`schedule_change`, or leave `{lien_ket}` out of the text. Catalog entry (`catalog.ts`, Zalo and SMS,
related type `class_enrolment`): student, old class, new class, first session date and time, branch;
`{phong}` only if every session has a room (otherwise the worker fails `value_missing` when the
first session has none). Message-log label `type.class_change` in `messages/vi.json`; settings
label and help for `messaging.class_change_enabled`; `queue.test.ts` values for `class_change`
(placeholder case added with the migration) and `params.test.ts` type count.

### Migrated: active-student usage counts (issue #182, `drizzle/0121_usage_counts.sql`)

Journal idx 96, tag `0121_usage_counts` (`when` 1796917000000, runs after `0120_class_move`, idx
95, #144; snapshot `0121_snapshot.json` chained after `0120_snapshot.json`). The audit action list =
0120's plus `usage.recalculated`. Rollback `drizzle/down/0121_usage_counts.sql` refuses while
`usage.recalculated` entries exist, then drops the function and the table (derived data, rebuilt by
recalculating) and restores `0120`'s audit action list verbatim. Chain: `tests/db/rollback-0121.ts`,
run first by `ROLLBACK_0120` (`tests/db/rollback-0120.ts`), whose `REAPPLY_0120` (= `UP_0120` +
`REAPPLY_0121`) re-applies it last, so every older chain inherits it. Tested as `iem_app` in
`tests/db/usage-counts.test.ts`. Defaults rows 261 (counting rule) and 262 (schedule, readers,
platform read); ADR `0006` amendment of 2026-12-10.

**Design decisions.**

- **One platform-owned table**, `active_student_count (tenant_id, branch_id, month, student_count,
  calculated_at)`, one row per center, branch and tenant-calendar month (`month` = first day,
  CHECK), unique `(tenant_id, branch_id, month)`, index `(tenant_id, month)`. Counts only: no student
  ids, names or money. Branch-scoped (`tenant_branch_isolation`), like every per-branch figure.
- **Readers: the owner and the `system` actor**, by a restrictive SELECT policy. Branch managers,
  accountants, sales, HR, teachers, the portal and the `platform` placeholder read nothing (#182
  roles denied). Not a restricted family of `roles.md` (no money); it is simply owner-only.
- **Writer: `app_usage_recalculate_month(p_month date)` only** (SECURITY DEFINER, pinned
  `search_path`, EXECUTE for `iem_app`). The app role has SELECT only; the owner-role INSERT/UPDATE
  policies admit `current_user = 'iem_owner'` with the `system` actor; DELETE is `false` (only the
  tenant cascade removes rows). The function refuses (42501) any actor but `system`, and a context
  that lacks one of the center's branches (it would undercount); (22023) a date that is not the
  first of a month, and a month that has not started in the center's time zone
  (`app_tenant_today()`). The current month is allowed and is provisional.
- **Counting rule (defaults row 261)**: per branch, `count(DISTINCT student_id)` over the branch's
  enrolments that are not `cancelled`, with `start_date <= last day` and last day `>= first day`,
  where the last day is `end_date`, or open for an `active` enrolment without one, or `start_date`
  for a `finished` one without one. Pauses are ignored. A branch transfer (old enrolment ends the day
  before, new one starts at the other branch) counts the student at both branches in the transfer
  month. The center's total is the **sum of its branches** (a student counted at two branches counts
  twice), so the screen's total is never a figure the branch rows do not add up to. Enrolment dates
  are already tenant-calendar dates, so no time-zone conversion happens in the count.
- **Idempotent upsert**: one advisory lock per center and month, then `INSERT ... ON CONFLICT DO
  UPDATE` of every branch that counts somebody or already had a row (a branch that falls to 0 keeps
  its row with 0, so a correction is visible). Re-running a month stores the same counts; only
  `calculated_at` (and `updated_at`) move. Returns `(branch_id, previous_count, student_count)` per
  branch written: `previous_count` is NULL for a new row.
- **No cross-tenant read path** (ADR `0003`, `0006` §4 unchanged). No platform-admin concept exists
  (`PlatformContext` is a placeholder that `withTenant` refuses; #185 is undecided), so the platform
  reads per center as that center's `system` actor, through a script run by whoever operates the
  platform (database access through the deploy environment). No new role, no `BYPASSRLS`, no
  cross-tenant definer. When #185 lands, its migration adds the `platform` actor to
  `active_student_count_select`; nothing else changes.
- **Audit**: one action, `usage.recalculated` (actor `system`, entity type `tenant`, entity id the
  tenant, branch NULL), metadata `{ month: "YYYY-MM", trigger: "schedule" | "manual",
  changedBranchCount }`, never a count. Written when a recalculation changed a stored count of a
  month that has **ended** (a billing figure moved), and for every manual recalculation (even with no
  change). The daily refresh of the current month is not audited. The owner reads these entries in
  the audit log screen like other tenant-level entries.

```sql
CREATE TABLE active_student_count (id uuid PK, tenant_id, branch_id, month date, student_count integer,
  calculated_at timestamptz, created_at, updated_at,
  UNIQUE (tenant_id, branch_id, month), FK (tenant_id, branch_id) -> branch,
  CHECK (month = date_trunc('month', month)::date), CHECK (student_count >= 0));
app_usage_recalculate_month(p_month date)
  RETURNS TABLE (branch_id uuid, previous_count integer, student_count integer)  -- system actor only
```

**Contract for the builder (platform-engineer or fullstack-builder).**

- **Jobs** (constants in `src/lib/messaging/queue/queues.ts` with the others, handlers in
  `src/jobs/usage-count.ts`, registered in `src/jobs/message-worker.ts`; queues created by
  `scripts/db/pgboss.mts` from `QUEUES`):
  - `USAGE_COUNT_QUEUE = "usage.count"`, scheduled daily, `USAGE_COUNT_CRON = "15 1 * * *"`,
    `USAGE_COUNT_TZ = "Asia/Ho_Chi_Minh"` (only when the job fires; each center's months come from
    its own time zone in SQL). No job data. Options like `renewal.sync` (`singleton`, `retryLimit 1`,
    `retryDelay 300`, `expireInSeconds 1800`). For each id of `listActiveTenantIds()`, one
    `withSystemActor` transaction per month: **the previous local month, then the current one**
    (`date_trunc('month', app_tenant_today())`). A failing tenant is logged (class name only) and the
    next one runs (`syncRenewalTenants` pattern); `TenantNotActiveError` = skip.
  - `USAGE_RECALCULATE_QUEUE = "usage.recalculate"`, manual, payload strictly
    `{ month: "YYYY-MM", tenantId: uuid | null }` (zod `.strict()`, ids and a month only;
    `null` = every active center). `retryLimit 0` (re-run by hand). A month that has not started is
    refused by the function (22023): log it and drop the job.
  - Service `recalculateUsageMonth(tx, month: "YYYY-MM", trigger: "schedule" | "manual")` in
    `src/features/usage/recalculate.ts`: calls the function in the caller's `withSystemActor`
    transaction, returns `{ month, rows: { branchId, previousCount, studentCount }[],
    changedBranchCount }` (changed = `previous_count IS DISTINCT FROM student_count`), and writes
    `usage.recalculated` in the same transaction by the rule above (`writeAudit` with
    `actor: { type: "system" }`).
- **Platform script** (the platform admin's view until #185): `scripts/usage.mts`, `pnpm usage
  report --months 12` (for each active center, as its `system` actor: tenant id, subdomain from
  `app_tenant_subdomain()`, branch code, month, count, and the center's monthly total; CSV to
  stdout) and `pnpm usage recalculate --month YYYY-MM [--tenant <uuid>]` (enqueues
  `usage.recalculate`; no direct writes). Reads through `listPlatformUsage(months)` in
  `src/features/usage/platform.ts`, which may import `@/db/platform` (extend the ESLint allowance for
  that one file, or put it in `src/jobs/`). Same figures as the owner sees (#182 AC2, AC4).
- **Owner read**: `getUsageSummary(tx, ctx, { months: 12 })` in `src/features/usage/summary.ts`,
  inside the owner's `withTenant`. Permission key `usage.view`, owner only (`src/lib/permissions/map.ts`);
  every other role gets 403 with `permission.denied` before any query (the policy also returns no
  rows). Reads `active_student_count` for the last 12 months up to the current local month and
  `listBranches` for names; a missing row is 0. Returns `{ currentMonth, months: string[],
  branches: { id, code, name }[], cells: { month, branchId, count }[], totals: { month, count }[]
  (sum of branches), current: { count, previous, change } , lastCalculatedAt }`. The current month is
  provisional (`Tháng hiện tại chưa kết thúc`, reports.md §7).
- **Screen** Settings → Usage (`/staff/settings/usage`), chart-first per `docs/specs/reports.md`:
  card = current month total and change against last month; `GroupedBars` of the 12 months, one
  series per branch (branch comparison only when more than one branch), current month marked
  provisional; folded table of month × branch counts. Counts, not money: no compact money labels.
  Series registry `src/features/usage/series.ts`. Wording from ux-content (glossary).
- **Tests the builder adds**: the job and service against the DB as `iem_app` (schedule: previous +
  current month, audit only for an ended month that changed; manual: always audited; a suspended
  center skipped; payload refused when it carries any other key), permission tests (owner 200, each
  other role 403), Playwright at 375 px and 1280 px.

### Planned: owner money overview (issue #156, no migration)

Slice D's first section of Owner → Business performance (spec `07-owner-dashboard.md`, chart-first
per `reports.md`). **No migration**: every figure comes from slice A functions that already exist or
are thin read functions added to slice A in this PR (one shared aggregate each, so the finance
reports and the overview cannot drift). Defaults rows 71, 129, 281-283.

**Decision.** No new SQL function and no snapshot. The heavy part is earned tuition at 13 month
ends; `app_earned_tuition_inputs_months` (0103) was measured at about 1.15 s for twelve month ends at
pilot size (3,036 enrolments, 115,190 attendance marks), so thirteen fit the 2 s target if it is the
only slow call and runs in parallel with the rest. Cash, refunds and discounts are grouped
aggregates on indexed `(tenant_id, branch_id, paid_at | created_at)` paths; overdue reads the stored
overdue state (0073). If the measurement in the PR misses the target, the next step is the attendance
lower bound in 0103's scaling note (an architect migration), not a per-page cache.

**Route and sections.** `/staff/overview` is the business performance hub; each issue adds a section
page with its own permission and time budget: `/staff/overview/money` (#156), later
`/staff/overview/students` (#157), `/staff/overview/teaching` (#158), `/staff/overview/costs` (#159);
#160's comparison works inside each section. `/staff/overview` redirects to the first section the
user may read (for now: money for finance roles; anyone else gets the audited 403 of the money page).
A tab bar of the sections the user may read appears only when there is more than one. Nav item
`overview` (label key `businessOverview`, after `dashboard`), `requires: { action: "read", resource:
"finance_reports" }` (#157 widens it when it adds a section other roles read). `/staff` (the staff
home) is unchanged. No feature flag: the money section is complete on its own.

**Permission.** The existing resource `finance_reports` (owner all; branch managers and accountants
their branches; sales, HR and teachers none). No new resource: every figure is a finance-report
figure, and the functions behind it already call `authorize(read, finance_reports)` (and
`app_earned_tuition_inputs*` raises 42501 `earned_tuition_role`). The page calls
`checkPageAccess(session, "read", "finance_reports", params.branchId)` before any lookup, so a
refused role or a branch outside the user's finance branches is a 403 with `permission.denied`
audited. Teacher pay and commission are not in this section (#159). **Page views are not audited**
(totals only, like the finance reports; row 283); no export is added.

**URL state** (plain GET form, `src/features/owner-overview/money-params.ts`, pure): `branch`
(UUID, one of the user's finance branches; absent = every finance branch in the switcher scope, via
`financeBranchIds`), `month` (`YYYY-MM`, one of the 12 months ending with the current local month,
default the current month; anything else falls back silently as in `parseFinanceParams`), `hide`
(legend toggles, per chart). The months of the page: `months = [month-12 .. month]` (13, oldest
first); trend = the last 12; last month = `month-1`; same month last year = `month-12`.

**Figures** (one registry entry each in `src/features/owner-overview/money-series.ts`; card label,
short label, colour, pattern, value getter, drill kind). Per month and per branch, and combined
(combined = the request's branches together, never more than the user's finance branches):

| Key | Glossary | Definition and source | Drill-down (same month and branch; branch omitted when combined) |
|---|---|---|---|
| `earned` | Doanh thu đã ghi nhận (`earnedRevenue`) | earned in the month (`earnedInPeriodVnd`) from `getEarnedTuitionMonths` (A, 0103), as the earned report | `/staff/reports/earned-outstanding` + `earnedQuery({ branchId, month })` |
| `collected` | Tiền đã thu (`cashCollected`) | payments not voided by local `paid_at` month, from `getCashMonths` (A, below) = `CashFigures.collectedVnd` | `/staff/reports/cash-collected` + `cashQuery({ branchId, from: m, to: m })` |
| `receivedNotEarned` | Học phí thu trước (`unearnedTuition`) | at the month end, per enrolment never below 0, `getEarnedTuitionMonths` (`receivedNotEarnedVnd`) | earned report, as `earned` |
| `outstanding` | Công nợ (`outstanding`) | at the month end, per enrolment never below 0 (`earnedNotPaidVnd`), same call | earned report, as `earned` |
| `refund` | Hoàn học phí (`refund`) | approved refunds by local `paid_at` month, `getCashMonths` (`refundVnd`) | `cashDrillHref("refunds", value, …, m, branchId)` (the refunds list of that month) |
| `discount` | wording from ux-content (open) | `getDiscountMonths` (A, below), row 282 | none until #166 builds the list: plain text, never a dead link |
| `overdue` | Quá hạn by age | **as of today only**, `listOverdueFigures` + `overdueByAge` (A, #118/#168), grouped per branch by filtering the figures | total: `/staff/tuition/overdue` + `overdueQuery({ branchId })`; bucket: `overdueBucketHref(row, branchId)` |

The current local month is provisional for every figure except overdue (row 281): `provisional:
true` on its cells and cards, label `Tạm tính` plus the note `Tháng hiện tại chưa kết thúc`. Cards
show the chosen month's value, the change against last month and the change against the same month
last year (`periodChange` / `changeText` from `src/components/charts/figures.ts`, twice; previous zero
→ `Kỳ trước: 0`-style text from ux-content, never a percentage). The overdue card shows today's total
and no change. An enrolment without a price is left out of earned figures, as in the earned report;
the page repeats its `noPriceCount` note when above 0.

**Functions added to slice A in this PR** (A owns the tables; D only calls them). Each authorises
first (`authorize(ctx, "read", "finance_reports")`, then each branch), reads as the caller under row
security, and makes one query for the whole range (reports.md §10):

```ts
// src/features/finance-reports/cash-service.ts: cashScope + cashModel unchanged, getCashTotals becomes a wrapper.
getCashMonths(tx, ctx, q: { branchIds: string[]; from: string; to: string }): Promise<{ from: string; to: string; rows: CashRow[]; total: CashFigures }>
// rows: one per month and branch, plus the combined row per month when there is more than one branch (cash-model's buildCashReport);
// equal to getCashReport(tx, ctx, q).rows by construction (same cashModel). No detail lists.

// src/modules/records/discounts.ts, exported from src/modules/records/index.ts
getDiscountMonths(tx, ctx, q: { branchIds: string[]; from: string; to: string }): Promise<DiscountMonths>
// DiscountMonths = { from, to, cells: { month: string; branchId: string; lineCount: number; discountVnd: number }[] }
// One grouped query: enrolment_discount d joined to the enrolment's current revision
// (d.price_revision = (select max(revision) from enrolment_price p where p.tenant_id = d.tenant_id and p.enrolment_id = d.enrolment_id)),
// month = to_char(d.created_at at time zone <tenant zone>, 'YYYY-MM') within [from-01, to+1-01) in the tenant's calendar
// (same edges as cashScope), d.branch_id = any(branchIds). Missing cells are 0. #166 reuses it and adds a type split.
```

Paths used: `enrolment_discount_tenant_branch_created_idx`, `enrolment_price_tenant_enrolment_revision_key`,
the payment and refund `(tenant_id, branch_id, paid_at)` indexes, `enrolment_overdue_state`. No new
index.

**Slice D service** (`src/features/owner-overview/money-service.ts`, server-only):

```ts
export const OVERVIEW_TREND_MONTHS = 12;          // trend; plus one month for "same month last year"
getOverviewEarned(tx, ctx, q: { branchIds: string[]; month: string }): Promise<EarnedTuitionReport[]>
  // = getEarnedTuitionMonths(tx, ctx, { branchIds, month, months: 13 })
getOverviewFlows(tx, ctx, q: { branchIds: string[]; month: string }): Promise<{ cash: CashMonthsResult; discounts: DiscountMonths; overdue: OverdueFigure[] }>
  // authorize first; getCashMonths and getDiscountMonths for month-12..month, listOverdueFigures(branchIds)
buildMoneyOverview(input: { month; currentMonth; branches: { id; name }[]; earned; flows }): OwnerMoneyOverview   // pure, money-model.ts
// OwnerMoneyOverview = {
//   month, currentMonth, branches,
//   months: { month: string; provisional: boolean; total: MoneyFigures; byBranch: Record<string, MoneyFigures> }[],  // 13, oldest first
//   overdue: { total: OverdueByAge; byBranch: Record<string, OverdueByAge> },
//   noPriceCount: number }
// MoneyFigures = { earnedVnd, collectedVnd, receivedNotEarnedVnd, outstandingVnd, refundVnd, discountVnd }  (VND integers)
```

The page runs `getOverviewEarned` and `getOverviewFlows` in **two parallel `withTenant` calls** (one
connection each, same `ctx`), plus `listAllowedBranches`; total query count is fixed whatever the
number of months or branches (no N+1, no per-month or per-branch loop over a service). Combined
figures come from the functions' own totals (earned `totals`, the cash combined row of each month, or the only branch's row when there is one), per branch from
`byBranch` / branch rows; the model never recomputes a money rule.

**Screen** (`src/app/staff/overview/money/page.tsx`; desktop-first, works at 375 px), in reports.md
§1 order: title, branch and month filters; cards (7 figures, overdue last); trend charts as
`GroupedBars` over the 12 months, one unit per chart and never stacked: (1) earned and cash
collected, two labelled series; (2) refunds and discounts; (3) received-not-earned and outstanding at
month ends; current month bar provisional (`provisional: true`, group `note`), money `valueText` from
`compactVnd`, full amount in every `ariaLabel`; overdue by age as a `BarList` (as of today, the date
printed); branch comparison (only when the request covers more than one finance branch) as
`GroupedBars` one group per branch for the chosen month with earned, cash collected, refunds and
discounts; folded table (`Xem bảng số liệu`): month × figure for the combined scope, then per branch,
full amounts, provisional marked. Figure cards: when this is the second screen needing one, move the
cash report's card markup to `src/components/charts/figure-card.tsx` with tests (reports.md §6) and
use it here; otherwise keep it local. Strings in `messages/vi.json` under `ownerOverview.money`; all
terms from the glossary; the discount label, page title, "Tháng trước" / "Cùng kỳ năm trước" wording
come from ux-content before the PR is ready.

**Tests.**
- Unit: params (month list, fallback, branch UUID), `buildMoneyOverview` (13 months, provisional only
  on the current month, last month and same-month-last-year indices, combined vs per branch, zero
  months, negative values never drawn), drill hrefs (null for 0, branch omitted when combined, no link
  for discounts), series registry added to `src/components/charts/series-patterns.test.ts`.
- DB (`tests/db/owner-money-overview.test.ts`, as `iem_app`, two branches, two tenants): for each of
  the 13 months the overview's earned, received-not-earned and outstanding equal
  `getEarnedTuition(month)` totals and `byBranch`; cash collected and refunds equal
  `getCashReport({ from: m, to: m })` rows to the đồng; overdue equals `getEarnedOutstandingReport`'s
  `overdue`; `getCashMonths(range).rows` equal `getCashReport(range).rows`; `getDiscountMonths`:
  superseded revision not counted, cancelled enrolment counted, a line saved at 23:30 local on the last
  day of a month counts in that month, other tenant's lines absent. Permissions: owner both branches;
  branch manager and accountant of branch A get only A and a `ForbiddenError` for B's id; HR, sales and
  teacher get `ForbiddenError` before any query (and 42501 from the database if called directly).
- Playwright (`tests/e2e/owner-money-overview.spec.ts`): owner sees the seven cards, three trends,
  overdue buckets, branch comparison and folded table whose figures equal the cards; a card and a bar
  open the earned, cash or overdue page with the same month and branch; branch manager's HTML has no
  other branch name or amount and no branch comparison when they hold one branch; HR, sales and teacher
  get the 403 page; the current month shows the provisional pattern and label; 375 px and 1280 px.
- Performance (AC5): the PR states the server time of `/staff/overview/money` for the owner over two
  branches at pilot size (the 0103 data set: about 3,000 enrolments, 9,000 payments, 115,000
  attendance marks, 13 months), measured locally; target under 2 s at 1280 px. Not a CI assertion.

**Docs to update with the PR:** ownership map (A: `getCashMonths`, `getDiscountMonths`; D: the
overview reads them), `roles.md` "In code" (owner overview = `finance_reports`), `reports.md` "Where
each report stands", `scripts/design/demo-routes.mts`.

### Migrated: waiting list and class opening (issue #145, `drizzle/0122_waiting_list_opening.sql`)

Journal idx 97, tag `0122_waiting_list_opening` (`when` 1796918000000, after `0121_usage_counts`,
idx 96, #182; snapshot `0122_snapshot.json` chained after `0121_snapshot.json`). The audit action
list = 0121's plus the six below. Serves #145 (spec 03 "Opening
new classes", release-plan cut line item 3). Defaults rows 24, 41, 213 and 275-280.

**No new table.** The waiting list is 0087's `waiting_list_entry` (branch-scoped student records:
`tenant_branch_isolation` + `app_can_see_student_records()` / `app_can_write_student_records()`;
policies unchanged). A lead is a `student` with status `lead`, so "leads or students" (AC1) are the
same `student_id`.

| Object | Rule |
|---|---|
| `waiting_list_entry.offered_at`, `offered_by` | "Offered enrolment" (AC3). Nullable; `waiting_list_entry_offered_check`: both or neither; `offered_by` keyed to `app_user` (index `waiting_list_entry_tenant_offered_by_idx`). The app has `UPDATE (offered_at)` only: any non-NULL value it sets is stamped `now()` with `offered_by` = the context's user; setting it again keeps the first stamp; NULL clears both (the mark is reversible). Only while the entry is and stays `waiting` (23514 `waiting_list_entry_offer_not_waiting`); a placed or withdrawn entry keeps its stamp as history. An insert never carries one |
| `waiting_list_entry_guard` (replaced) | 0087's rules plus: the status moves only from `waiting` to `placed` or `withdrawn` (23514 `waiting_list_entry_status_change`); adding the student again makes a new entry at the end of the queue. `added_at` is stamped with `clock_timestamp()` (0087: `now()`), so the queue (`added_at`, `id`) keeps the insertion order inside a batch (the order of `studentIds`) and inside one transaction |
| `waiting_list_entry_minimum_notify` | AFTER INSERT FOR EACH STATEMENT (transition table), SECURITY DEFINER (the app has no INSERT on `notification`), not executable by the app. Per class of the inserted rows (class order): advisory lock `waiting_list:<tenant>:<class>`; for a `planned` class with `min_students`, counts its `waiting` entries; when the count is `>= min` and was `< min` without this statement's rows, one `notification` (kind `waiting_list.minimum_reached`, entity `class`) per active branch manager and sales holding the class's branch (`user_branch`), plus every active owner when the branch has no active branch manager; never the adding user (row 276). Exactly once per crossing, also for a batch and for concurrent adds (tested with two connections); a fall below and a new crossing alerts again |
| `notification` | kind list + `waiting_list.minimum_reached`, entity type list + `class` (0113's lists otherwise) |
| `app_import_used_records` | students imports: a created student with any waiting entry is `('student', id, id, 'waiting_list')` (closes the §5 item "Import undo and waiting lists"); `UNDO_BLOCK_REASONS` + `waiting_list`, label in `messages/vi.json` |
| audit actions | `waiting_list.added`, `.withdrawn`, `.offered`, `.offer_cleared`, `.placed` (entity `waiting_list_entry`, new in `AUDIT_ENTITY_TYPES`) and `class.opening_confirmed` (entity `class`); metadata schemas in `src/lib/audit/metadata.ts` (ids, statuses, dates, counts; never names or the note). Not restricted; `AUDIT_RESTRICTED_ACTIONS` and `app_audit_action_category` unchanged. `class.created` metadata gains `scheduleLater` |

Rollback `drizzle/down/0122_waiting_list_opening.sql` refuses while an entry of the six actions
exists (every offer has one), deletes the `waiting_list.minimum_reached` notifications, drops the
trigger, the column grant and the two columns (entries stay), and restores 0087's guard, 0063's
`app_import_used_records`, 0113's notification lists and 0121's audit list verbatim.
`ROLLBACK_0122` (`tests/db/rollback-0122.ts`) runs `ROLLBACK_0124` (#361, idx 98; which runs
`ROLLBACK_0125`, #146, idx 99, first, which runs `ROLLBACK_0129`, #196, idx 100, first, which runs `ROLLBACK_0130`, #370, idx 101, first, which runs `ROLLBACK_0132`, #126, idx 102, first, which runs `ROLLBACK_0133`, #139, idx 103, first) first, then clears the entries; `REAPPLY_0122` = `UP_0122` +
`REAPPLY_0124`. `ROLLBACK_0121`
(`tests/db/rollback-0121.ts`) now runs it first and `REAPPLY_0121` (= `UP_0121` + `REAPPLY_0122`)
re-applies it last, so every older chain (`ROLLBACK_0120` and before) inherits it through 0121. Tests: `tests/db/waiting-list-opening.test.ts` (offer stamping, final statuses, alert
recipients at a branch with and without a manager, batch, open class, no minimum, re-crossing,
concurrency, rollback), `tests/db/import-undo-service.test.ts` (reason), the definer inventory.

**Permissions** (`src/lib/permissions/map.ts`, new resources; `roles.md`):
- `waiting_lists`: read and write `{ owner: "all", branch_manager: "branch", sales: "branch" }`.
  HR, accountant and teacher: 403 on the tab, the page data and every action (AC4, row 275). The
  database still lets the accountant read entries (student records, 0087): the app is narrower,
  not wider. The tab is not rendered without `can(read)`.
- `class_opening`: write `{ owner: "all", branch_manager: "branch" }`, read `{}` (row 279: the
  manager confirms; sales plan classes, row 41, but do not confirm an opening). Generation itself
  still runs under `app_can_plan_schedule()`.

**Feature flag** `FEATURE_WAITING_LISTS` (`src/features/waiting-list/flag.ts`, as `move-flag.ts`;
`.env.example`, `src/lib/env.ts` + test, `.github/workflows/demo.yml`, `playwright.config.ts`).
Off: no tab, no "schedule later" option, no opening dialog; the actions answer `not_found`. The
bell: `notificationsEnabled()` becomes `leaveRequestsEnabled() || waitingListsEnabled()`.

**Unscheduled planned class (AC1 "no sessions yet", row 278).** Today `createClass` always
generates sessions. #145 adds a mode, in `src/features/classes/service.ts`:
- `classInputSchema` gains `scheduleLater: z.boolean().default(false)`. With `true`: status
  `planned`; `teacherId` and `roomId` are optional (`""`/null → NULL; when given, `references`
  checks them as today); `slots`, `startDate` (the planned start), `maxStudents`, `minStudents` as
  today; **no** `gateClashes`, **no** `regenerate`; audit `class.created` with `scheduleLater: true`.
- A class is *unscheduled* when `status = 'planned'` and it has no `class_session` row (derived, no
  column). `updateClass` on an unscheduled class accepts null teacher and room, never regenerates
  and runs no clash gate (nothing is booked); `status` cannot become `open` while unscheduled
  (`validation.invalid` on `status`). Everything else as today. `getClassDetail` exposes
  `unscheduled: boolean`; lists show "Chưa xếp lịch" for a null teacher or room.

**Service contract** (`src/features/waiting-list/service.ts`, types in `types.ts`, pure rules in
`rules.ts`; slice C). All take `(tx | deps: { tx; request?; now? }, ctx, raw)` and return `Result`.

```ts
export type WaitingEntry = {
  id: string; version: number; studentId: string; studentCode: string; fullName: string;
  studentStatus: "lead" | "enrolled" | "left"; // at read time (a student may leave after being added)
  note: string | null; addedAt: string; offeredAt: string | null;   // ISO UTC
  offeredByName: string | null;            // the staff login that marked the offer
  status: WaitingListStatus;
  /** An active enrolment of this student in the class's course and branch (for "Xếp lớp" via #39). */
  enrolmentId: string | null;
  position: number | null;                 // 1-based among waiting entries, by added_at, id
};
export type WaitingList = {
  class: { id: string; status: ClassStatus; courseId: string; startDate: string;
           minStudents: number | null; maxStudents: number; unscheduled: boolean };
  waiting: WaitingEntry[];                 // by added_at, id
  past: WaitingEntry[];                    // placed / withdrawn, newest status change first, at most 50
  waitingCount: number; minimumReached: boolean;
  rosterCount: number;                     // open roster places today (free places = max - rosterCount)
  canEdit: boolean;                        // can(write, waiting_lists, branch) and class planned
  canConfirm: boolean;                     // can(write, class_opening, branch) and unscheduled
};
getWaitingList(tx, ctx, { classId }): Promise<Result<WaitingList>>
searchWaitingCandidates(tx, ctx, { classId, q }): Promise<Result<{ candidates:
  { studentId: string; studentCode: string; fullName: string; status: "lead" | "enrolled" }[]; more: boolean }>>
  // students of the class's branch, status lead or enrolled, not waiting for this class, not on its
  // roster (open place); name (app_fold_text) or code; at most 50
addToWaitingList(deps, ctx, { classId, studentIds: uuid[1..20] distinct, note?: string ≤ 500 }):
  Promise<Result<{ added: number; waitingCount: number; minimumReached: boolean }>>
withdrawFromWaitingList(deps, ctx, { classId, entryId, version }): Promise<Result<{ id: string }>>
setWaitingOffer(deps, ctx, { classId, entryIds: uuid[1..50], offered: boolean }):
  Promise<Result<{ changed: number }>>     // by hand: mark or clear (reversible)
confirmClassOpening(deps: ClassDeps, ctx, { classId, version, startDate, teacherId, roomId,
  offerEntryIds: uuid[0..100], clashOverride? }): Promise<Result<{ classId: string; sessions: number;
  plannedEndDate: string | null; offered: number; clashWarnings: Clash[]; overRoomCapacity: boolean }>>
/** Called by #39 addStudentsToClass and #144 moveStudentToClass after their insert, same transaction. */
markWaitingPlaced(tx, ctx, { classId, placed: { studentId: string; classEnrolmentId: string }[], request? }): Promise<number>
```

Rules:
- Every function `authorize`s `waiting_lists` (read for the two readers, write otherwise;
  `confirmClassOpening`: `class_opening` write) before any read, then per branch after reading the
  class. A class (or entry) the caller cannot see is `not_found` (404); another tenant's ids too.
- Writers lock the class row first: `select ... from class where id = $1 for update` (RLS: a
  planner of the branch; none → `not_found`). Adds and offers need `status = 'planned'`
  (`waiting_list.class_not_planned`, 409); withdraw works on any status.
- Add: each student readable (else `not_found`), of the class's branch
  (`waiting_list.student_other_branch`, 422), status `lead` or `enrolled`
  (`waiting_list.student_left`, 422), not already waiting (`waiting_list.already_waiting`, 409;
  also the 23505 `waiting_list_entry_tenant_class_student_waiting_key`), not on the class roster
  with an open place (`waiting_list.already_in_class`, 409). One INSERT for the batch (one
  statement, so the alert sees the batch). `minimumReached` in the answer = the count crossed the
  minimum with this add (same rule as the trigger) so the screen can say so to the adder.
- Withdraw: `version` must match (`conflict.stale`); entry not `waiting` →
  `waiting_list.entry_not_waiting` (409; also 23514 `waiting_list_entry_status_change`).
- Offer: entries of this class, all `waiting` (`waiting_list.entry_not_waiting`; 23514
  `waiting_list_entry_offer_not_waiting`); `offered: true` sets `offered_at = now()` on those not yet
  offered, `false` sets NULL on those offered. The mark does not bump the entry's `version` (it is
  independent of withdraw; the class row lock serialises them). At the opening, an entry ticked that
  was already offered keeps its first stamp but gets its own `waiting_list.offered` (`via "opening"`)
  audit entry: the manager's choice at the opening is recorded.
- `confirmClassOpening` (AC3): lock the class; `version` (`conflict.stale`); `status = 'planned'`
  (`waiting_list.class_not_planned`) and unscheduled (`class_opening.already_scheduled`, 409);
  the class's pattern (unchanged here; edit the class to change it); `references` and
  `sessionReadiness` for teacher and room (`classes.teacher_not_at_branch`, `teacher_inactive`,
  `room_inactive`); `createProposal` with the new values + `gateClashes(clashOverride)`
  (`classes.clashes`, `classes.clash_override_not_allowed`); `offerEntryIds` all `waiting` entries
  of this class (`not_found` / `waiting_list.entry_not_waiting`). Then in one savepoint: UPDATE class
  (teacher, room, start date, `version + 1`), `regenerate(reason "created")`, UPDATE the offered
  entries, audit `class.opening_confirmed` (`teacherId`, `roomId`, `startDate`, `created` = sessions generated, `plannedEndDate`, `offered`) (+ `class.clash_overridden` via `"opening_confirmed"`:
  in `CLASH_OVERRIDE_VIA` since 0122's PR; add it to `auditClashOverride`'s `via` union) and one `waiting_list.offered` (`via
  "opening"`) per entry. Refusals inside map as `updateClass` (room taken, `guardFailure`). The
  class stays `planned` (row 279); a confirmation below the minimum is allowed (the dialog warns).
  Default selection in the dialog: the first `maxStudents - roster count` waiting entries by queue.
- `markWaitingPlaced`: `update waiting_list_entry set status = 'placed' where class_id = $1 and
  student_id = any($2) and status = 'waiting' returning id, student_id`; one `waiting_list.placed`
  audit per row. Not behind the flag (no screen); a trial place (#154) never marks.
- Audit: `waiting_list.added` per entry (`classId`, `studentId`, `status` (the student's: lead or enrolled), `waitingCount`
  after, `minimumReached`); `.withdrawn`, `.offered` (`via "manual"`), `.offer_cleared`.
- **Lock order** (one for every path): class row `FOR UPDATE` → `class_session` rows (regenerate) →
  `class_enrolment` (#39 / #144) → `waiting_list_entry` rows → advisory `waiting_list:` lock
  (trigger) → `notification` rows. No path takes them the other way round.
- Reads in one statement each (no N+1): entries joined to `student`, with `exists` subqueries for
  the active enrolment and the open roster place.

**Errors** (new, `src/lib/errors.ts` + i18n): `waiting_list.class_not_planned` 409,
`waiting_list.student_other_branch` 422, `waiting_list.student_left` 422,
`waiting_list.already_waiting` 409, `waiting_list.already_in_class` 409,
`waiting_list.entry_not_waiting` 409, `class_opening.already_scheduled` 409. Reused:
`validation.invalid`, `not_found`, `auth.forbidden` (403), `conflict.stale`, `classes.*` above,
`class.room_double_booked`.

**Notifications (AC2).** `listMyNotifications` adds `left join class c on n.entity_type = 'class'
and c.id = n.entity_id` (+ `branch`) under the caller's policies; `NotificationItem` gains
`waitingList: { classId; classCode; className; branchName; minStudents: number | null } | null`
(null: the class is no longer readable or was deleted). The bell and list render the kind as
"Lớp {code} đã đủ sĩ số tối thiểu để mở" linking to `/staff/classes/{id}?tab=waiting`. No Zalo or
email (row 276).

**Offered enrolment (AC3; row 280).** Automatic enrolment is out of scope. An offered entry shows
"Đã mời ghi danh" (who, when) and a link to `/staff/students/{studentId}/enrol?courseId=&startDate=`
(slice A's enrol page reads the two optional search params, validated, only to prefill; nothing
else changes there). When the student already has an active enrolment in the course the row
offers "Xếp lớp" (opens #39's add dialog with that enrolment). Placing through #39 or #144 marks
the entry `placed` (`markWaitingPlaced`).

**Screens** (desktop-first office screen, usable at 375 px; strings in `messages/vi.json`, glossary
`waitingList` "Danh sách chờ", `minimumToOpen`): class form → "Xếp lịch sau" option (teacher and room
optional); Class detail → tab "Danh sách chờ" (count vs minimum, "đã đủ sĩ số tối thiểu" badge,
queue with position, lead/enrolled tag, note, offered mark, row actions Rút khỏi danh sách / Mời ghi
danh / Bỏ đánh dấu / Ghi danh link / Xếp lớp; add dialog with search); "Xác nhận mở lớp" dialog
(start date, teacher, room, the #100 clash panel, tick list of waiting students pre-selected up to
the free places, warning below the minimum) for `canConfirm`. Notification bell item. Add the tab
and dialog to `scripts/design/demo-routes.mts`; screenshots at 375 and 1280 px in the PR.

**Builder checklist (#145).** Flag and env; the two permission resources (+ `roles.md` already
updated) and their map test; errors and i18n; `scheduleLater` in create/update class and the form;
waiting-list service; `markWaitingPlaced` calls in `roster.ts` and `move.ts`; notifications item;
unit tests for `rules.ts` (minimum crossing, default offer selection, candidate eligibility);
`tests/db/waiting-list-service.test.ts` as the app role: add (lead and enrolled), owner / BM / sales
allowed, HR / accountant / teacher 403 on every function, other branch's manager 404, other tenant
404, other-branch student 422, left student 422, duplicate 409, already on roster 409, open class
409, withdraw and stale version, offer and clear, confirm: sessions generated with teacher and room,
offered marks, already scheduled 409, sales 403 on confirm, clash needs override; the BM's bell shows
the alert after sales' add reaches the minimum; roster add marks the entry placed; no N+1 (fixed
statement count). Playwright at 1280 px (sales adds three leads to a planned class with minimum 3;
the manager sees the bell item, confirms the opening, offers two; the sessions tab lists sessions)
and 375 px (tab and dialog usable); HR gets 403 on the tab.

### Migrated: next-level proposal (issue #146, `drizzle/0125_next_level_proposal.sql`)

Journal idx 99, tag `0125_next_level_proposal` (`when` 1796921000000, after
`0124_signin_hardening`, idx 98, #361; snapshot `0125_snapshot.json` chained after
`0124_snapshot.json`). Number 0123 belongs to other open work: whichever merges later rechains
(idx, `when`, snapshot `prevId`, the audit action list = the union, the rollback chain).
Serves #146 (spec 03 "Next level", release-plan cut line item 3). Defaults rows 70 and 290-295.

**Decision: computed on read, the confirmed proposal is a #145 planned class.** Nothing is stored
for a proposal and no job runs at "4 weeks before": the proposal is worked out when the class page
or the class list asks for it, from the class, its sessions, the renewal rule of its course at its
branch and the setting. Confirming it creates a planned class (scheduled at once when a teacher
and room are given, else "schedule later", opened later through #145's `confirmClassOpening`) whose
waiting list holds the confirmed students, offered enrolment. A job (or a stored proposal) was
rejected: it adds a table, a writer, a rollback of stored rows and alert rules for a cut-line item,
and a proposal that nobody confirms would need clean-up. A bell alert can be added later (row 294).

| Object | Rule |
|---|---|
| `class.preceding_class_id` | The class this one continues as its next level. Composite key `class_preceding_class_fk` `(tenant_id, preceding_class_id, branch_id)` → `class` (same tenant and branch; ON DELETE NO ACTION); `class_preceding_class_check` (not itself); unique partial index `class_tenant_preceding_class_key (tenant_id, preceding_class_id) WHERE preceding_class_id IS NOT NULL AND status <> 'cancelled'` (one live next-level class per class; also the "has a successor" lookup; 23505 → `next_level.already_confirmed`). Set on insert only, by `confirmNextLevel`; `class_preceding_guard` (BEFORE UPDATE OF preceding_class_id) refuses any change (23514 `class_preceding_immutable`). No grant change (class has a table-level UPDATE grant) |
| `renewal_due_reason_check` | + `next_level`: a renewal opened early by a next-level confirmation (`RENEWAL_DUE_REASONS`; label "Lên trình độ", `renewals.dueReason.next_level`) |
| `app_renewal_open_next_level(p_enrolment_ids uuid[], p_next_course_id uuid) → (renewal_id, follow_up_task_id, enrolment_id, branch_id, change)` | SECURITY DEFINER, the second INSERT path of `renewal` (the first is `app_renewal_sync`). Signed-in owner or branch manager only (42501 `renewal_next_level_role`; sales, accountant, HR, teacher and the system actor refused). 1..100 distinct ids and a course (22023 `renewal_next_level_input`). Takes the sync's advisory lock (`renewal_sync:<tenant>`). Every id must be an `active` enrolment, not transferred away, at a branch where `app_can_write_renewal` (23514 `renewal_next_level_enrolment`: also another tenant's or an unknown id); the course must be offered at each enrolment's branch (23514 `renewal_next_course_branch`). For each enrolment **without** a renewal: inserts one due today (tenant zone), `due_reason = 'next_level'`, `next_course_id = p_next_course_id`, credited salesperson = the enrolment's, `renewed` at once when the student already has a later manual enrolment in that course (sync step 3's match, restricted to that course) → change `created` / `renewed`. Then every open renewal of those enrolments without an open or done renewal task gets one (sync step 5: the credited salesperson if `app_renewal_assignable`, else the first active branch manager of the branch; due today) → change `task`. **An existing renewal is never changed** (its next course, status and task stay). Idempotent. Bound by the renewal and task policies in the caller's context; ids only. On the definer inventory |
| audit action | `class.next_level_confirmed` (entity `class` = the new class; metadata `precedingClassId`, `courseId`, `created`, `scheduleLater`, `confirmed`, `renewalsOpened`, `tasksCreated`; counts and ids only, not restricted; `app_audit_action_category` unchanged). `waiting_list.offered.via` gains `next_level`; `CLASH_OVERRIDE_VIA` gains `next_level_confirmed` (code only) |

Rollback `drizzle/down/0125_next_level_proposal.sql` refuses while a `class.next_level_confirmed`
entry or a `next_level` renewal exists (every confirmed proposal has the entry; renewals and their
tasks are never deleted by a rollback), then drops the function, the guard and the column with its
key, index and CHECK and restores 0063's due reason list and 0122's audit action list verbatim.
`ROLLBACK_0125` (`tests/db/rollback-0125.ts`) clears the entries, the `next_level` renewals and their
tasks first (after `ROLLBACK_0129`, #196, idx 100, which is newer and itself runs `ROLLBACK_0130`,
#370, idx 101, first, which in turn runs `ROLLBACK_0132`, #126, idx 102, first, which in turn runs `ROLLBACK_0133`, #139, idx 103, first; `REAPPLY_0125` = `UP_0125` + `REAPPLY_0129`); `ROLLBACK_0124` now runs it first and `REAPPLY_0124` (= `UP_0124` + `REAPPLY_0125`)
re-applies it last, so every older chain inherits it through 0124 and 0122. Tests:
`tests/db/next-level-proposal-schema.test.ts` (link rules, guard, function: roles, other branch and
tenant, cancelled, course not offered, input, existing renewal untouched, renewed at once, task
assignee, idempotent, definer properties; rollback), the definer inventory, the 0122 rollback test.

**Setting** (`src/lib/settings/registry.ts`, ADR 0013; label and help in `messages/vi.json`
`centerRules.schedule.next_level_lead_days.*`): `schedule.next_level_lead_days`, kind `integer`,
unit `days`, min 7, max 120, `nullable: true` (empty = no proposals), default 28, group `schedule`,
`defaultsRow: 290`, `managerVisible: true`, `usedBy: [146]`, `db: null`. Read with
`getTenantSettings`; SQL never reads it.

**Permissions** (`src/lib/permissions/map.ts`, new resource `next_level`; `roles.md`):
read `{ owner: "all", branch_manager: "branch", sales: "branch" }`, write `{ owner: "all",
branch_manager: "branch" }`. The story's "Sales (view)" is read as view only (row 291). Accountant,
HR and teacher: 403 (audited `permission.denied`) on the tab, the list count and every action; the
tab is not rendered without `can(read)`. Confirming also passes the existing checks of what it
calls (`classes` write for the class, `waiting_lists` write for the entries; owner and branch
managers hold both) and the database's (`app_can_plan_schedule`, waiting list policies,
`app_renewal_open_next_level`'s role check).

**Feature flag** `FEATURE_NEXT_LEVEL` (`src/features/next-level/flag.ts`, as #145's; `.env.example`,
`src/lib/env.ts` + test, `.github/workflows/demo.yml`, `playwright.config.ts`). On only when
`FEATURE_WAITING_LISTS` is on too (the confirmed proposal lives on the waiting list). Off: no tab,
no list count or filter; the functions answer `not_found`.

**Cross-slice reads.** `renewal_rule` and `renewal` are slice B's. C reads them only through two
functions the #146 builder adds to B's module `src/features/renewals/next-level.ts` (row security
applies; readers are the renewal readers, so sales read them, HR and teachers never reach them):
`nextCourseRule(tx, ctx, { courseId, branchId }) → { nextCourseId, nextCourseName } | null` (the
rule's next course when it is offered at the branch, `course_branch`) and
`renewalsForEnrolments(tx, ctx, enrolmentIds) → Map<enrolmentId, { id, status, dueReason,
nextCourseId }>` (one statement), and writes them only through `app_renewal_open_next_level` +
`auditRenewalSync` (`src/features/renewals/sync.ts`, unchanged).

**Service contract** (slice C, `src/features/next-level/`: `service.ts`, pure `rules.ts`,
`types.ts`, `flag.ts`; server actions in `src/app/staff/classes/[id]/next-level/actions.ts`, the
`run()` pattern). All take `(tx | deps, ctx, raw)`, zod `strictObject` inputs, return `Result`.

```ts
export type NextLevelState =
  | "none"       // no rule with a next course offered here, setting empty, class finished/cancelled, or no session
  | "not_yet"    // today < availableFrom
  | "due"        // a proposal can be confirmed
  | "confirmed"; // a live next-level class exists (preceding_class_id = this class, not cancelled)
export type NextLevelStudent = {
  studentId: string; studentCode: string; fullName: string;
  enrolmentId: string;                  // the place's enrolment (class_enrolment.enrolment_id)
  renewal: { id: string; status: RenewalStatus; dueReason: RenewalDueReason } | null;
  nextEnrolmentId: string | null;       // an active enrolment in the next course at the branch
  waiting: { entryId: string; status: WaitingListStatus; offeredAt: string | null } | null; // in the successor
  placed: boolean;                      // an open place in the successor
  defaultTicked: boolean;               // rules.ts: renewal not lost and not already waiting/placed
};
export type NextLevelView = {
  class: { id: string; code: string; name: string; branchId: string; courseId: string; courseName: string;
           status: ClassStatus; lastSessionDate: string | null };
  state: NextLevelState;
  leadDays: number | null; availableFrom: string | null;    // lastSessionDate - leadDays
  nextCourse: { id: string; name: string } | null;
  proposal: {                                              // state "due" only
    courseId: string; startDate: string; slots: Slot[];
    teacherId: string | null; roomId: string | null;       // null: the current one is not free (or none)
    teacherBusy: boolean; roomBusy: boolean;
    maxStudents: number; minStudents: number | null; code: string; name: string;
    preview: ClassClashPreview | null;                     // #100 report for the proposal + default-ticked students
  } | null;
  successor: { id: string; code: string; name: string; status: ClassStatus; unscheduled: boolean;
               waitingCount: number } | null;
  students: NextLevelStudent[];                            // by full name, student code
  canConfirm: boolean;                                     // can(write, next_level, branch) and state due|confirmed
};
getNextLevelProposal(tx, ctx, { classId }, now?): Promise<Result<NextLevelView>>
listNextLevelDue(tx, ctx, { branchId?: uuid }, now?): Promise<Result<{ items: { classId: string; code: string;
  name: string; branchId: string; lastSessionDate: string; nextCourseName: string }[]; count: number }>>
previewNextLevel(tx, ctx, { classId, startDate, slots, teacherId, roomId, maxStudents, studentIds: uuid[0..50] }):
  Promise<Result<ClassClashPreview>>   // previewClassClashes' create path + draft.studentIds
confirmNextLevel(deps: ClassDeps, ctx, { classId, code, name, startDate, slots, teacherId: uuid | null,
  roomId: uuid | null, maxStudents, minStudents: number | null, studentIds: uuid[1..100] distinct,
  clashOverride? }): Promise<Result<{ classId: string; scheduled: boolean; sessions: number;
  plannedEndDate: string | null; confirmed: number; renewalsOpened: number; tasksCreated: number;
  clashWarnings: Clash[]; overRoomCapacity: boolean }>>
confirmMoreNextLevelStudents(deps, ctx, { classId, studentIds: uuid[1..100] distinct }):
  Promise<Result<{ confirmed: number; renewalsOpened: number; tasksCreated: number }>>  // state "confirmed"
```

Rules:
- Every function `authorize`s `next_level` (read for `get`/`list`/`preview`, write otherwise) before
  any read, then per branch after reading the class. A class the caller cannot see (another
  branch, another tenant) is `not_found` (404).
- **The proposal (rules.ts, pure, unit-tested).** `lastSessionDate` = the latest local date (tenant
  zone) of the class's sessions that are not cancelled; `availableFrom = lastSessionDate - leadDays`.
  State `none` when the class is `finished` or `cancelled`, has no such session, the setting is
  empty, or `nextCourseRule` returns null; `confirmed` when a live successor exists; `not_yet`
  before `availableFrom`; else `due` (also after the last session, while the class is open or
  planned). `startDate` = the first day after `lastSessionDate` whose ISO weekday is in the pattern;
  `slots` = the class's pattern; `maxStudents`/`minStudents` = the class's; `code` = the class code
  with `-2` (or `-3`, ... the first free at the branch, at most 30 characters); `name` = the next
  course's name + " – " + the class name, cut to 120. Teacher: the class's teacher when it passes
  `sessionReadiness` and `checkClashes` on the proposed sessions (kinds `teacher`,
  `teacher_unavailable` ignored as warnings) finds no `teacher` clash; room: the class's room when
  active and no `room` clash; else null with `teacherBusy`/`roomBusy`. Students: the class's places
  open on `lastSessionDate` (`joined_on <= d` and (`left_on` null or `>= d`)) with `tag = 'regular'`
  (no trial or make-up places).
- `listNextLevelDue`: one statement for the caller's branches (`allowedBranchIdsFor(ctx, "read",
  "next_level")`): classes `open`/`planned` with a `renewal_rule` naming a next course offered at
  the branch, `max(local date)` of their sessions not cancelled `- leadDays <= today`, and no live
  successor (`class_tenant_preceding_class_key`). Order by last date, id; at most 200. The class list
  shows `count` and a filter "Cần đề xuất lớp kế tiếp".
- **`confirmNextLevel` (AC2, AC3).** Lock the current class (`select ... for update`; none →
  `not_found`); recompute the view: state `confirmed` → `next_level.already_confirmed` (409), `none`
  or `not_yet` → `next_level.not_due` (409); `studentIds` ⊆ the view's students
  (`next_level.student_not_in_class`, 422). Then, in one transaction, in this order:
  1. `createClass(deps, ctx, { branchId, courseId: nextCourse.id, code, name, startDate, slots,
     teacherId, roomId, maxStudents, minStudents, scheduleLater: teacherId === null || roomId === null,
     clashOverride }, { precedingClassId })` (a new internal option, never from the client; it puts
     the column in the insert). Its clash gate covers teacher, room, closed days and capacity of the
     new sessions; **student clashes are not gated** (no `studentIds` in the draft: nobody is placed
     yet; they are shown by `previewNextLevel` and checked by #39 when the student is placed). Its
     failures pass through (`classes.clashes`, `classes.clash_override_not_allowed`,
     `class.room_double_booked`, field errors); 23505 `class_tenant_preceding_class_key` →
     `next_level.already_confirmed`. `class.clash_overridden` via `next_level_confirmed`.
  2. The waiting entries: one INSERT for the batch through a helper exported from the waiting-list
     service (`insertWaitingEntries(sp, ctx, cls, studentIds, { offer: true, via: "next_level" })`,
     the same student checks as `addToWaitingList`), then `offered_at` set on them; audits
     `waiting_list.added` and `waiting_list.offered` (`via "next_level"`) per entry.
  3. `app_renewal_open_next_level(enrolmentIds of the confirmed students, nextCourse.id)` →
     `auditRenewalSync(tx, changes, { request })` (writes `renewal.created` / `.renewed` /
     `follow_up_task.created`). 23514 `renewal_next_level_enrolment` (an enrolment cancelled or
     transferred meanwhile) → `conflict.stale`.
  4. Audit `class.next_level_confirmed` (`created: true`).
- `confirmMoreNextLevelStudents`: state `confirmed`; lock the current class, then the successor;
  the successor must be `planned` (`waiting_list.class_not_planned`); students ⊆ the view's students
  not already waiting or placed in the successor; steps 2-4 (`created: false`).
- **Joining once enrolled (row 293).** No automatic placement. A student with `nextEnrolmentId`
  and no `placed` gets "Xếp lớp" in the tab (and "Xếp lớp tất cả học viên đã ghi danh"), which calls
  #39's `addStudentsToClass({ classId: successor.id, enrolmentIds: [nextEnrolmentId...], joinedOn:
  max(today, successor start) })`; #39 marks the waiting entry placed (`markWaitingPlaced`). The
  offered entry's "Ghi danh" link (#145) opens the enrol form with the next course and the
  successor's start date.
- **Lock order** (same as #145, extended): current class row `FOR UPDATE` → (successor class row) →
  new class insert, `class_session` rows → `waiting_list_entry` rows → advisory `waiting_list:` lock
  → `notification` rows → advisory `renewal_sync:` lock → `renewal` → `follow_up_task`. Enrolment
  saves take `renewal_sync:` at commit (deferred `enrolment_renewal_match`) after any class or
  roster lock, so the order holds. **Do not** insert an enrolment in the confirm transaction
  (§ "#127 UI: no renewal or task write and enrolment insert in one transaction").
- Reads: `getNextLevelProposal` uses a fixed number of statements (class, pattern, last date,
  rule, students with renewal and next enrolment and successor entry in one statement, one clash
  check); no N+1.

**Errors** (new, `src/lib/errors.ts` + i18n): `next_level.not_due` 409, `next_level.already_confirmed`
409, `next_level.student_not_in_class` 422. Reused: `validation.invalid`, `not_found`,
`auth.forbidden`, `conflict.stale`, `classes.*`, `class.room_double_booked`, `waiting_list.*`.

**Renewal list and reminders.** The renewal list shows `next_level` renewals like any other (reason
"Lên trình độ"). For #128 (not built): the family reminder of a `next_level` renewal does not start
before the course's own rule would have made the enrolment due (row 295); the reminder job reads
the rule for that, not `due_on`.

**Screens** (desktop-first office screen, usable at 375 px; strings in `messages/vi.json`, glossary
`nextLevel` "Lên trình độ"): Class detail → tab "Lên trình độ" (`/staff/classes/{id}?tab=next-level`)
for readers: state `not_yet` shows "Đề xuất từ ngày …"; `due` shows the proposal form (next course
read-only; start date, days and times, teacher, room, code, name, maximum, minimum), the #100 clash
panel (refreshed by `previewNextLevel`, student clashes included as information), the student list
with tick boxes (renewal status tag, "Đã ghi danh khóa tiếp" tag) and "Xác nhận đề xuất" (writers
only; sales see the form read-only, no button); `confirmed` shows the next-level class (link, status,
"Chưa xếp lịch"), each student's waiting status, renewal status and "Xếp lớp" when enrolled, and
"Xác nhận thêm học viên". Class list: count badge and filter "Cần đề xuất lớp kế tiếp". Add the tab
and dialog to `scripts/design/demo-routes.mts`; screenshots at 375 and 1280 px in the PR.

**Builder checklist (#146).** Flag and env; setting in the registry + labels; resource `next_level` in
the map + map test + `roles.md` (done here); errors and i18n; `createClass` option
`precedingClassId`; `insertWaitingEntries` helper (refactor of `addToWaitingList`, same behaviour);
`src/features/renewals/next-level.ts` (two readers); the service; tab, list count and filter. Unit
tests for `rules.ts` (state boundaries at `availableFrom` and after the last session, cancelled last
session ignored, start date on the next pattern day across a week, code suggestion, default ticks).
`tests/db/next-level-service.test.ts` as the app role: owner and BM confirm; sales read but 403 on
confirm; accountant, HR, teacher 403 on every function; another branch's BM 404; another tenant 404;
`not_yet` and `already_confirmed` 409; a student not in the class 422; confirm with free teacher and
room generates sessions and offers the students; with a busy room creates an unscheduled class;
teacher clash needs override; renewals opened with tasks for students without one, an existing
renewal untouched, a student already enrolled in the next course shown as ready and placed through
#39 (entry becomes placed); confirming more students later; a cancelled successor allows a new
proposal; fixed statement count for `get` and `list`. Playwright at 1280 px (BM opens a class ending
in 3 weeks, sees the proposal and a clash, changes the room, ticks 3 of 4, confirms; the renewal list
shows 3 "Lên trình độ" renewals with tasks; after enrolling one, "Xếp lớp" places them) and 375 px
(tab usable); sales see no confirm button; HR gets 403 on the tab.

### Migrated: make-up scheduling (issue #126, `drizzle/0132_makeup_scheduling.sql`)

Journal idx 102, tag `0132_makeup_scheduling` (`when` 1796927000000, after `0130_staff_users_followups`,
idx 101, #370; snapshot `0132_snapshot.json` chained after `0130_snapshot.json`; renumbered from 0128
so the newest migration carries the highest number). 0130 changes only login, reset-link and
user-branch functions and two token policies, none of which 0132 touches. 0133 (#139, schedule messages,
PR 397) landed later and is rechained after 0132 (idx 103). 0132 deliberately leaves the message CHECKs and the
worker's functions (`app_message_related_holds`, `app_message_obsolete`,
`app_message_render_values`, all redefined by 0133) alone. 0129 touches none of the functions 0132
replaces; its `enrolment_roster_closed` trigger counts a one-day make-up place as open only when its
day is after the enrolment's end date, and `app_enrolment_end` (refunds, transfers) deletes such
places, so ending an enrolment with booked make-ups is not refused. The audit action list is 0125's plus four;
`app_audit_action_category` is 0099's plus the same four (tuition family). Rollback
`drizzle/down/0132_makeup_scheduling.sql` refuses while a #126 audit entry exists, a credit is booked
into a room booking or a make-up place names a credit, then restores verbatim 0082's
`app_makeup_credit_transition_ok` and `makeup_credit_guard`, 0063's `makeup_credit_scheduled_check`,
`app_enrolment_sessions_left` and `app_earned_tuition_inputs`, 0103's
`app_earned_tuition_inputs_months`, 0099's category function and 0125's audit list.
`ROLLBACK_0132` (`tests/db/rollback-0132.ts`) runs `ROLLBACK_0133` (#139, idx 103) first, then clears
those rows; `REAPPLY_0132` = `UP_0132` + `REAPPLY_0133`. `ROLLBACK_0130` runs it first
and `REAPPLY_0130` (= `UP_0130` + `REAPPLY_0132`) re-applies it last, so every older chain
(`ROLLBACK_0129` and before) inherits it once. Tests: `tests/db/makeup-scheduling.test.ts` (places, the sync by role and mark, the booking path
by role, releases, sessions used, rollback and chain); definer inventory in
`tests/db/portal-sign-in.test.ts`; `tests/db/next-level-proposal-schema.test.ts` (chain). Defaults
rows 5, 196, 209, 219, 310-318.

| Change | Detail |
|---|---|
| `class_enrolment.makeup_credit_id` | The credit a `makeup` place spends, kept for good. Key `(tenant_id, makeup_credit_id, enrolment_id, student_id)` -> `makeup_credit` (new unique `makeup_credit_tenant_id_id_enrolment_student_key`): same enrolment and student. `class_enrolment_makeup_credit_check`: only on `makeup` places. `class_enrolment_makeup_credit_guard` (BEFORE INSERT OR UPDATE OF it, invoker): the credit is `available` or `scheduled` (23514 `class_enrolment_makeup_credit`), never changed (23514 `class_enrolment_makeup_credit_fixed`; the app has no UPDATE grant anyway). Index `class_enrolment_tenant_makeup_credit_idx`. Set on INSERT through the table-level grant |
| `makeup_credit.scheduled_room_booking_id` | A separate make-up session. Key `(tenant_id, scheduled_room_booking_id, branch_id)` -> `room_booking` (same branch). `makeup_credit_scheduled_check`: `scheduled`/`used` = exactly one of `scheduled_class_session_id` and `scheduled_room_booking_id`; `scheduled_at` with either. Index `makeup_credit_tenant_scheduled_booking_idx`. App UPDATE grant on the column |
| Lifecycle | `used -> available` added, for the system actor inside a definer only (a make-up mark corrected to absent or excused). `makeup_credit_guard`: the booking column is cleared on insert and for available / expired / cancelled, kept when used; booking into a room booking needs it `booked`, purpose `makeup`, with a teacher (23514 `makeup_credit_booking`). Everyone else still meets `makeup_credit_final` on a used credit |
| `app_makeup_credit_sync_places` | AC4, below |
| `app_makeup_booking_roster`, `app_makeup_booking_mark` | AC3 / AC4 for separate make-up sessions, below |
| `class_session_makeup_release`, `room_booking_makeup_release` | Releases, below |
| Sessions used | `app_enrolment_sessions_left`, `app_earned_tuition_inputs`, `app_earned_tuition_inputs_months`: same signatures, new rule below |

**Decisions.**

- **"Same course and level" = the same course.** Level is a property of the course
  (`course.level`, free text) and a make-up place must be a place of an active enrolment **of the
  class's course** at its branch (0086, `class_enrolment_course_guard`). So the list offers classes
  of the credit's enrolment's course only; another course with the same level text is not offered
  (that would need a different place rule; defaults row 310 asks).
- **A make-up in another class is a 0086 one-day `makeup` place that names its credit.** The place
  puts the student on that day's roster, attendance sheet, capacity count, portal timetable (0086
  `is_makeup`) and message holds with no further change, exactly as trial places do (#154). The new
  column ties the place to the credit for good, so attendance on the place can move the credit and a
  corrected mark finds it again even after the credit went back to available. Booking order (one
  transaction): insert the place, then set the credit `scheduled` into the session (the guard checks
  the session is not cancelled; the FK keeps it at the credit's branch, which is AC1's "student's
  branch"). Unbooking: credit to `available`, then delete the place (refused by
  `attendance_class_enrolment_fk` once marked). Moving = unbook + book.
- **A separate make-up session is a room booking** (spec 03 "Rooms", AC3): purpose `makeup`, one
  teacher (defaults row 219), a free room (0086/0090: `room_booking_guard`, `app_room_clash_check`,
  capacity), `people_count` >= the credits booked into it (service check). The credit points at it
  (`scheduled_room_booking_id`). No roster place and no attendance row: there is no class. The
  booking's teacher sees who is booked through `app_makeup_booking_roster` and records the outcome
  through `app_makeup_booking_mark`; the credit is the record (`used` or back to `available`).
  Rejected: a "make-up class" per course (a `class` row per make-up would show up in class lists,
  pay, waiting lists, next-level proposals, moves and the closure re-plan; 30+ readers to filter).
- **Attendance moves the credit (AC4), in the attendance save's savepoint.** `saveAttendance` calls
  `app_makeup_credit_sync_places` right after `app_makeup_credit_sync_marks`, always (no flag needed:
  without make-up places it returns nothing). Present or late -> `used`; absent or excused ->
  `available` (also from `used`, when the mark is corrected). A credit rebooked elsewhere after an
  absent mark refuses a correction of the old place to present (23514
  `makeup_place_credit_moved`, mapped to `attendance.makeup_moved`).
- **Sessions used count a make-up through its credit** (the three counting functions, same rule):
  marks present, late or absent on the enrolment's places **except make-up places that name a
  credit**, plus credits **expired or used** whose missed session is still marked excused and not
  cancelled. Earned tuition dates a used credit by `used_at` (like `expired_at`) and adds it to
  `attended_open` / `attended_close`; `expired_credits_*` are unchanged. Why: the 0063 rule counted the
  make-up's own mark, which (a) charged a session for a make-up the student missed although AC4 gives
  the credit back, (b) cannot see a separate make-up session (no mark), (c) charged an exception's
  make-up on top of the absence it replaces (defaults row 162), and (d) missed a make-up taken at
  another branch for a home-branch-only finance user (0063 §8b's note). Each missed lesson still
  counts at most once. Make-up places without a credit (none are made by the app) count their marks
  as before. `app_message_render_values`' own sessions-left figure for the renewal reminder (0094,
  marks only, no credits) is not changed here (0126 redefines that function); it was already blind to
  expired credits and is now also blind to used ones: a follow-up when 0126 has landed.
- **A changed session or booking releases its make-ups.** `class_session_makeup_release` (AFTER UPDATE
  OF status, starts_at; BEFORE DELETE; invoker): when a session is cancelled, moved to another local
  day or deleted (a class's new plan), its `scheduled` credits go back to `available` and their make-up
  places on the old day are removed when unmarked. A move within the same day keeps everything.
  `room_booking_makeup_release` (AFTER UPDATE OF status, purpose; invoker): a cancelled booking
  releases its `scheduled` credits; a booking holding make-ups keeps its purpose (23514
  `room_booking_makeup_purpose`); moving a booking keeps its make-ups. Invoker is safe: only planners
  (owner, branch manager, sales) cancel, move or delete sessions and bookings, and exactly they may
  unbook a credit and delete a place; credit, place, session and booking share the branch. Queued
  make-up messages about a released session fail at the worker (`related_mismatch`: the student is no
  longer on that day's roster), so no reminder goes out for a lesson that will not happen. The release
  writes no audit entry (the session or booking change is audited by its own service) and tells no
  family (defaults row 316).
- **Definers check the caller first** (0063's rule for readers of `makeup_credit`): all three refuse or
  return nothing for anyone but their callers before reading a credit, then switch the context to the
  system actor of the branch for their reads and writes and put it back (0082 pattern). The roster
  returns names only (no phone, guardian or figure).
- **Messages (AC5): only for a make-up in another class.** `makeup_confirmation` and `makeup_reminder`
  exist (0030/0033: related `class_session`; render values student, class, branch, session start,
  portal link for the confirmation; staff roles owner, branch manager, sales may file them, defaults
  row 95). The service files them about the make-up session with `recipient: { kind: "student" }`
  (fan-out to the family as the student chose); the reminder with `sendAfter` = start minus
  `messaging.makeup_reminder_hours_before` (defaults row 317). Holds: the student has a place in the
  session's class on its day, so an unbooked, moved or cancelled make-up fails cleanly. Consent,
  sending mode and quiet hours are the worker's (ADR 0011). A separate make-up session (room booking)
  sends nothing yet: the message types are tied to `class_session` and the related-type CHECKs and
  worker functions are being changed by 0126. Follow-up issue: `makeup_confirmation:room_booking` and
  `makeup_reminder:room_booking` after 0126 lands (defaults row 317).
- **Permissions.** New resources: `makeup_scheduling` (read and write: owner all, branch manager and
  sales their branches; HR, accountant, teacher 403, audited) and `makeup_booking_marks` (read and
  write: owner all, branch manager branch, teacher `own` = bookings they lead). The database agrees:
  `makeup_credit_update` (owner, branch manager, sales, system), `class_enrolment_plan_*` and
  `room_booking` writes (`app_can_plan_schedule`), the definers' own checks. The accountant keeps
  reading credits (#125) but cannot schedule.
- **Known limits.** A make-up place is for a day, not a session id (as trials): a class with two
  sessions that day lists the student on both. A credit marked "not attended" on a separate session
  leaves that booking's roster; to correct it, staff book it into the booking again and mark it. A
  teacher who leads a separate make-up is not paid for it automatically (pay lines come from taught
  class sessions; defaults row 314). `checkClashes` does not know separate make-up sessions: the
  scheduling service checks the student's other booked separate make-ups itself.

**Database contract.**

```
class_enrolment (make-up place)  INSERT (tenant_id, branch_id, class_id, enrolment_id, student_id,
                                 joined_on = left_on = the session's local day, tag 'makeup', makeup_credit_id)
                                 -- RLS: app_can_plan_schedule (owner, branch manager, sales of the branch)
                                 -- 23514 class_enrolment_makeup_credit (credit not available/booked or not visible)
                                 -- 23503 class_enrolment_makeup_credit_fk (another enrolment's or student's credit)
                                 -- 23505 class_enrolment_tenant_class_student_day_key (already a make-up/trial there that day)
                                 -- class_enrolment_course_guard (0086): enrolment active, of the class's course, at its branch
                                 DELETE by id -- same roles; 23503 attendance_class_enrolment_fk once marked
makeup_credit  UPDATE SET status = 'scheduled', scheduled_class_session_id = :session | scheduled_room_booking_id = :booking,
                          version = version + 1 WHERE id = :id AND version = :v
               -- owner, branch manager, sales; 23514 makeup_credit_session_cancelled, makeup_credit_booking,
               -- makeup_credit_scheduled_check (both set), makeup_credit_transition, makeup_credit_final
               UPDATE SET status = 'available', version = version + 1 ...   -- unbook (scheduled only for staff)
app_makeup_credit_sync_places(p_class_session_id uuid, p_student_ids uuid[])
  -> (student_id, enrolment_id, credit_id, class_enrolment_id, outcome 'used'|'released', kind, mark)
  -- SECURITY DEFINER; callers as app_makeup_credit_sync_marks (owner / branch manager of the branch, the
  -- session's teacher in the window; else 42501 makeup_credit_sync_role). Cancelled session: no rows.
  -- 23514 makeup_place_credit_moved.
app_makeup_booking_roster(p_room_booking_id uuid)
  -> (credit_id, student_id, student_name, enrolment_id, status 'scheduled'|'used', version)
  -- SECURITY DEFINER; the booking's teacher or the student-records roles of its branch; else no rows.
app_makeup_booking_mark(p_room_booking_id uuid, p_credit_id uuid, p_attended boolean)
  -> (credit_id, enrolment_id, student_id, branch_id, kind, outcome 'used'|'unchanged'|'released')
  -- SECURITY DEFINER; the booking's teacher inside app_attendance_window(starts_at), the owner or a branch
  -- manager of its branch; else 42501 makeup_booking_mark_role. 23514 makeup_booking_not_open (not booked,
  -- not a make-up, or not started), makeup_booking_credit (credit not booked or used there).
room_booking  -- unchanged writes (#107 service); 23514 room_booking_makeup_purpose
app_enrolment_sessions_left / app_earned_tuition_inputs / app_earned_tuition_inputs_months
              -- unchanged signatures; the sessions-used rule above
```

**Contract for the builder** (slice B owns the flow, C owns places and bookings; one `withTenant` per
action; deps `{ tx, request?, now?, jobs? }`; results `Result<T>`; `authorize()` before parsing and
again on the row read; times are UTC ISO on the wire, days are tenant-local `YYYY-MM-DD`).

```ts
// ----- slice C: src/features/classes/makeup-places.ts (the only writer of make-up places) -----
export type MakeupSessionOption = {
  classSessionId: string; classId: string; classCode: string; className: string;
  startsAt: string; endsAt: string; day: string;
  roomName: string | null; teacherName: string | null;     // effective teacher (substitute first)
  lessonNo: number | null; lessonTitle: string | null;       // the session's syllabus lesson
  sameLesson: boolean;                                       // = the missed session's syllabus_lesson_id
  count: number; limit: number;                              // places that day (all tags) / rosterLimit(max, session room)
};
listMakeupSessions(tx, ctx, q: { branchId: string; courseId: string; studentId: string; enrolmentId: string;
                                 missedLessonId: string | null; from: string; to: string })
  : Promise<{ items: MakeupSessionOption[]; more: boolean }>
  // Not an action (B calls it after its own authorize). Classes planned|open of courseId at branchId; sessions
  // scheduled|moved, starts_at > now, local day from..to; count < limit only (AC1 "free capacity"); leaves out
  // days on which the student already has any place in that class, and days the enrolment is paused
  // (app_enrolment_paused_on). Order: sameLesson desc, startsAt. At most 100. Counts in one statement (no N+1).
placeMakeup(deps, ctx, input: { classSessionId: string; creditId: string; enrolmentId: string; studentId: string;
                                reasonCode?: OverrideReasonCode | null })
  : Promise<Result<{ placeId: string; classId: string; branchId: string; day: string; startsAt: string; endsAt: string;
                     overMaximum: boolean; sameLesson: boolean }>>
  // As placeTrial (#154): session + class under row security; locks the class FOR UPDATE; class planned|open
  // (classes.class_closed); session scheduled|moved and not started (makeup.session_not_open); capacityDecision
  // (classes.room_full | classes.class_full | classes.override_reason_required: owner and branch manager pass
  // the class maximum with a reason, never the room; sales never); inserts the place in a savepoint. Maps 23505 ->
  // makeup.already_on_roster, 23514 class_enrolment_makeup_credit -> makeup.credit_not_available, the 0086
  // course guard -> makeup.not_eligible, 42501 -> auth.forbidden.
removeMakeupPlace(deps, ctx, input: { placeId: string }): Promise<Result<{ classId: string; day: string }>>
  // tag makeup only; a mark on it -> makeup.already_marked (also 23503 from the delete).
// Room bookings: reuse createRoomBooking (purpose "makeup", teacherId required, peopleCount 1) and findRoomUse
// from src/features/room-bookings/service.ts in the same transaction; the booking's own audit entry stays.

// ----- slice B: src/features/makeup-credits/scheduling.ts -----
export type MakeupOptions = {
  credit: { id: string; version: number; enrolmentId: string; studentId: string; branchId: string;
            courseId: string; courseName: string; missedOn: string; validUntil: string | null;
            status: "available" | "scheduled"; scheduled: MakeupBooked | null };
  window: { from: string; to: string };                       // today .. today + makeup.search_days - 1
  sessions: MakeupSessionOption[]; more: boolean;
  separate: { sessionMinutes: number };                       // course.session_minutes, the default length
};
export type MakeupBooked =
  | { kind: "session"; classSessionId: string; classId: string; classCode: string; className: string;
      startsAt: string; endsAt: string; day: string; placeId: string }
  | { kind: "separate"; roomBookingId: string; roomName: string; teacherName: string | null;
      startsAt: string; endsAt: string; day: string };
getMakeupOptions(tx, ctx, raw: { creditId: string }): Promise<Result<MakeupOptions>>
  // authorize(read, "makeup_scheduling", null), credit under row security (not_found), authorize(write,
  // "makeup_scheduling", credit.branchId); status available or scheduled (makeup.credit_not_available).
export type SeparateOptions = {
  rooms: { id: string; name: string; capacity: number }[];                       // active, no findRoomUse items
  teachers: { id: string; name: string; teachesLevel: boolean; busy: boolean; unavailable: boolean }[];
};
getSeparateMakeupOptions(tx, ctx, raw: { creditId: string; startsAt: string; endsAt: string })
  : Promise<Result<SeparateOptions>>
  // Same checks. Teachers of the branch (teacher_branch, active); busy from teacher_busy_slot (granted columns),
  // unavailable from teacher_availability (#103 rules); teachesLevel = course.level in teacher.levels. Free first.
export const scheduleMakeupSchema = z.strictObject({
  creditId: z.uuid(),
  version: z.number().int().positive(),
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("session"), classSessionId: z.uuid(),
                     reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish() }),
    z.strictObject({ kind: z.literal("separate"), roomId: z.uuid(), teacherId: z.uuid(),
                     startsAt: z.iso.datetime(), endsAt: z.iso.datetime(), note: z.string().max(500).nullish() }),
  ]),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
  sendConfirmation: z.boolean().default(true),
});
export type MakeupScheduled = {
  creditId: string; version: number; booked: MakeupBooked; moved: boolean; overMaximum: boolean;
  confirmation: "queued" | "no_consent" | "not_sent"; reminderQueued: boolean; warnings: string[];
};
scheduleMakeup(deps, ctx, raw): Promise<Result<MakeupScheduled>>
  // 1. authorize(write, "makeup_scheduling", null); parse.
  // 2. credit under row security, FOR UPDATE (not_found); authorize(write, "makeup_scheduling", credit.branchId);
  //    version (conflict.stale); status available or scheduled (makeup.credit_not_available); a credit past its
  //    expires_at is refused (makeup.credit_expired; the daily job may not have run yet; row 196 honours bookings
  //    made before expiry).
  // 3. target session: session + class under row security (not_found); class.course_id = the enrolment's course
  //    and session.branch_id = credit.branch_id (makeup.not_eligible); starts in the future. Target separate:
  //    startsAt > now, endsAt - startsAt between 15 minutes and 4 hours (validation.invalid), room and teacher
  //    at credit.branchId (findRoomUse empty, else room_bookings.clash with details).
  // 4. clashes: checkClashes(tx, ctx, { branchId, sessions: [{ key: "makeup", startsAt, endsAt, teacherId: null,
  //    roomId: null }], classId: null, studentIds: [studentId], excludeSessionIds: target session ? [id] : [],
  //    kinds: ["student"] }) plus the student's other credits scheduled into booked room bookings overlapping the
  //    time (same severity as a student clash). needsOverride without clashOverride -> makeup.clashes (409,
  //    details { clashes, canOverride }); with it but !canOverride -> classes.clash_override_not_allowed (403).
  // 5. a scheduled credit (a move): unscheduleInTx (below) first; moved = true.
  // 6. target session: placeMakeup (C) then UPDATE makeup_credit SET status 'scheduled', scheduled_class_session_id.
  //    target separate: createRoomBooking (C: purpose makeup, peopleCount 1, teacherId) then UPDATE makeup_credit
  //    SET status 'scheduled', scheduled_room_booking_id. Map 23514 makeup_credit_booking -> makeup.booking_invalid.
  // 7. messages (target session only): confirmation: !sendConfirmation -> "not_sent"; the student's latest
  //    consent_record (scope messages) granted -> enqueueMessage(tx, ctx, { type: "makeup_confirmation",
  //    branchId, studentId, recipient: { kind: "student" }, relatedId: classSessionId }, deps.jobs) -> "queued";
  //    else "no_consent". Reminder: when the confirmation is queued and startsAt - H > now + 1 hour, with
  //    H = messaging.makeup_reminder_hours_before: enqueueMessage({ type: "makeup_reminder", ..., sendAfter:
  //    startsAt - H }) -> reminderQueued. (A duplicate after a rebooking into the same session files nothing:
  //    the message key is (related, type, recipient, occasion).)
  // 8. audit makeup_credit.scheduled (entity makeup_credit, branch = credit's; clashReason when a student clash
  //    was overridden) and, for a class session target with an override, class.clash_overridden (entity the
  //    make-up's class, via "makeup_scheduled"). Lock order: credit, then class (placeMakeup).
unscheduleMakeup(deps, ctx, raw: { creditId: string; version: number }): Promise<Result<{ creditId: string; version: number }>>
  // authorize as above; status scheduled (makeup.not_scheduled); the make-up has not started
  // (makeup.already_started); UPDATE status 'available' (version), then removeMakeupPlace (session) or, for a
  // separate session holding only this credit, cancelRoomBooking (C) (else leave the booking); audit
  // makeup_credit.unscheduled. Queued messages fail at the worker (no place = related_mismatch).
listMakeupBookingRoster(tx, ctx, raw: { roomBookingId: string })
  : Promise<Result<{ booking: RoomBookingView; students: { creditId: string; studentId: string; name: string;
                     status: "scheduled" | "used"; version: number }[]; canMark: boolean }>>
  // authorize(read, "makeup_booking_marks", booking.branchId, own = booking.teacherId is the caller's profile);
  // app_makeup_booking_roster. canMark: teacher inside the window, or owner / branch manager after the start.
markMakeupBooking(deps, ctx, raw: { roomBookingId: string; creditId: string; attended: boolean })
  : Promise<Result<{ outcome: "used" | "unchanged" | "released" }>>
  // authorize(write, "makeup_booking_marks", ...); app_makeup_booking_mark; maps 42501 -> auth.forbidden,
  // makeup_booking_not_open -> makeup.booking_not_open, makeup_booking_credit -> not_found; audit
  // makeup_credit.used / makeup_credit.released (mark "not_attended"); nothing for "unchanged".

// ----- slice B: src/features/makeup-credits/sync.ts (called by saveAttendance) -----
syncMakeupPlaces(tx, session: MakeupSyncSession, studentIds: readonly string[], request?: AuditRequest)
  : Promise<{ studentId: string; creditId: string; outcome: "used" | "released" }[]>
  // select * from app_makeup_credit_sync_places(sessionId, ids); one makeup_credit.used / .released entry
  // per row (target "place", classId, makeupOn = the session's local day, mark). Errors propagate.
```

`saveAttendance` (`src/features/attendance/service.ts`): in the savepoint, after `syncMakeupMarks`
(same student list), call `syncMakeupPlaces`; map 23514 `makeup_place_credit_moved` to
`attendance.makeup_moved` (409). The attendance sheet and the teacher's session view already get
`tag` from `app_session_roster`: show the "Học bù" chip for `makeup`.

| Error code | HTTP | When |
|---|---|---|
| `validation.invalid` | 400 | bad input (times, lengths) |
| `auth.forbidden` | 403 | not a make-up scheduler of the branch (HR, accountant, teacher, another branch) or not the booking's teacher; audited by the entry point |
| `not_found` | 404 | credit, session, booking or room not visible (another center, an unheld branch) |
| `conflict.stale` | 409 | credit version changed |
| `makeup.credit_not_available` | 409 | credit used, expired or cancelled (or the place guard refused it) |
| `makeup.credit_expired` | 409 | past its expiry date, not yet expired by the job |
| `makeup.not_eligible` | 422 | session of another course or branch, or the enrolment is not active |
| `makeup.session_not_open` | 409 | session started, taught or cancelled |
| `classes.class_closed` | 409 | class finished or cancelled |
| `makeup.already_on_roster` | 409 | the student already has a make-up or trial place in that class that day |
| `classes.room_full`, `classes.class_full`, `classes.override_reason_required` | 409 / 422 | capacity, as the roster add |
| `makeup.clashes` | 409 | student clash, no override; `details { clashes, canOverride }` |
| `classes.clash_override_not_allowed` | 403 | override by a role outside `schedule.clash_override_roles` |
| `room_bookings.clash`, `room_bookings.room_inactive`, `room_bookings.teacher_unavailable` | 409 | separate session (from `createRoomBooking`) |
| `makeup.booking_invalid` | 409 | the booking is not a booked make-up with a teacher |
| `makeup.not_scheduled` | 409 | unbook of a credit that is not booked |
| `makeup.already_started` | 409 | unbook after the make-up started |
| `makeup.already_marked` | 409 | the make-up place has a mark |
| `makeup.booking_not_open` | 409 | mark before the separate session started, or it was cancelled |
| `attendance.makeup_moved` | 409 | attendance correction on a make-up place whose credit was rebooked elsewhere |

**Audit metadata** (`src/lib/audit/metadata.ts`, done in this migration's PR; tuition family, like
`makeup_credit.*`; keys avoid "session" and "note"): `makeup_credit.scheduled` { enrolmentId,
studentId, kind, target `place`|`booking`, classId, placeId, roomBookingId, makeupOn, startsAt, moved,
sameLesson, overMaximum, reasonCode, clashReason, confirmation, reminderQueued }; `makeup_credit.unscheduled`
{ enrolmentId, studentId, target, classId, roomBookingId, makeupOn, startsAt };
`makeup_credit.used` { enrolmentId, studentId, kind, target, classId, roomBookingId, makeupOn };
`makeup_credit.released` { ..., mark `absent`|`excused`|`not_attended` }. `class.clash_overridden`:
`via` gains `makeup_scheduled` (builder adds it to `CLASH_OVERRIDE_VIA`).

**Settings** (`src/lib/settings/registry.ts`, `db: "app"`; labels in `messages/vi.json`):
`makeup.search_days` (whole number 7-90, default 28; AC1's "next 4 weeks"; defaults row 311) and
`messaging.makeup_reminder_hours_before` (whole number 1-72, default 24; defaults row 317).

**Flag.** `FEATURE_MAKEUP_SCHEDULING` (`on`/`off`, default `off`; `src/lib/env.ts`, `.env.example`,
`src/features/makeup-credits/scheduling-flag.ts`): hides the schedule, unbook and booking-mark
actions and the teacher's separate make-up sheet. The attendance save's `syncMakeupPlaces` call is
not behind the flag (it does nothing without make-up places).

**Screens.** Student profile, "Học bù" section (#125): each available credit gets "Xếp lịch học bù",
a booked one shows its make-up (date, time, class or "Buổi học bù riêng", room) with "Đổi lịch" and
"Hủy lịch", only when `can(write, makeup_scheduling, branch)` and the flag is on. The schedule dialog
(desktop modal at 1280 px, full-screen sheet at 375 px): tab "Buổi học cùng khóa" lists the options
by day with a "Cùng bài" badge, class, time, room, teacher and "Còn N chỗ"; picking one shows the
clash and capacity panels (override pickers for managers only), "Gửi xác nhận cho phụ huynh"
(default on, with the no-consent hint) and Confirm. Empty list or tab "Buổi học bù riêng": date,
start time, length (default the course's), free rooms and teachers (busy ones marked, warning only).
Rosters (class roster, attendance sheet, teacher session view) show the "Học bù" chip. Teacher
(phone-first): the separate make-up booking in their timetable opens "Điểm danh học bù" (students
with "Có mặt" / "Vắng"). Copy from the glossary through ux-content; error codes in
`src/lib/errors.ts` and `messages/vi.json`; routes in `scripts/design/demo-routes.mts`; screenshots
at 375 and 1280 px in the PR.

**Builder checklist (#126).** Flag and env; the two settings; resources `makeup_scheduling` and
`makeup_booking_marks` in the permission map + map test + `roles.md` (done here); errors and i18n;
C's `makeup-places.ts`; B's `scheduling.ts` and `syncMakeupPlaces`; `saveAttendance` hook; dialog,
profile rows, roster chip, teacher sheet. Unit tests for the pure rules (ordering, reminder time,
lengths). `tests/db/makeup-scheduling-service.test.ts` as the app role: owner, BM and sales schedule
at their branch; HR, accountant and teacher 403 with one `permission.denied`; another branch 403 or
404, another tenant 404; listing (same course only, same lesson first, full sessions, paused days and
days already on the roster left out, the window setting); capacity block and the manager's reason;
two bookings of the last seat, one wins; student clash stop for sales and override for a manager
(including another separate make-up); separate session with a busy room refused, busy teacher
warned; confirmation and reminder filed with consent, none without, none for a separate session;
reminder skipped when too close; move and unbook (place removed, queued message fails at the worker);
attendance save present/absent/correction by the teacher writes `makeup_credit.used` / `.released`
and changes sessions left; session cancelled releases the credit. Playwright at 1280 px (sales books a
make-up into the same-lesson session, roster shows "Học bù", the teacher marks present, the profile
shows "Đã học bù") and 375 px (dialog usable; teacher marks a separate make-up).

### Migrated: sign-in hardening (issue #361, `drizzle/0124_signin_hardening.sql`, ADR `0017`)

Follow-ups from the #179 review. Database part (done in 0124):

- **AC1, per-IP limits across centers (ADR `0017`).** Platform table `signed_out_ip_hit`
  (no `tenant_id`; RLS enabled and forced; **no privilege for the app role**), fixed-window
  counters per `(endpoint, ip_key, window_start)`. Two definers (pinned `search_path`, EXECUTE for
  `iem_app` only):
  `app_signed_out_ip_hit(p_endpoint text, p_ip_key bytea, p_max integer, p_window_seconds integer) → boolean`
  (anonymous actor of a center only, else 42501; 22023 for an endpoint not in
  `SIGNED_OUT_ENDPOINTS`, a key that is not 32 bytes, `p_max` outside 1..100000 or a window outside
  60..86400 s; `true` = admitted and counted, `false` = refused and not counted; exactly `p_max`
  admitted per window under any concurrency, summed over every center) and
  `app_signed_out_ip_cleanup() → integer` (system actor **without** a tenant only, else 42501;
  deletes windows that started over 24 hours ago). Tenant tables and policies are not touched.
- **AC2, queued reset emails.** `app_password_reset_redeem` (same signature and results as 0114)
  now also sets every `password_reset` staff message of the login still `queued` (not sent yet,
  or waiting for a retry) to `cancelled`, in the redeem's transaction. `staff_message_select` and
  `staff_message_update` gain one clause for that update only (anonymous actor inside a definer,
  `current_user = 'iem_owner'`, `password_reset`, `queued` → `cancelled`; PostgreSQL also checks
  the new row against the SELECT policy, hence `cancelled` there). The app role gains nothing.
  `app_staff_message_recipient` (now `SECURITY DEFINER`, still system actor of a tenant only, to
  read `password_reset_token`) admits a `password_reset` email only while no reset link of the
  login was used at or after the email's `created_at`: a message that was `sending` during the
  redeem and came back to `queued` for a retry is failed by the worker as `recipient_not_allowed`
  instead of minting a new working link. The worker code needs no change (a `cancelled` row is
  `not_pending`).
- **AC3.** The 0114 throttle was not racy (advisory locks before the counts; READ COMMITTED
  takes each count's snapshot after the lock); `tests/db/signin-hardening.test.ts` proves it with
  ten parallel connections per email HMAC and per IP bucket (exactly five counted), and the same
  for `app_signed_out_ip_hit` (10 → 5 and 30 → 12, from two centers).
- No audit action added (the list stays 0122's).

Rollback (`drizzle/down/0124_signin_hardening.sql`) drops the table and the two limiter
functions and restores 0114's `app_password_reset_redeem`, 0118's `app_staff_message_recipient`
(invoker) and 0112's `staff_message_select` / `staff_message_update` verbatim; nothing to
refuse (no audit action, counters only, cancelled emails stay cancelled). Journal idx 98, `when`
1796919000000, snapshot `0124_snapshot.json` chained after `0122_snapshot.json`. `ROLLBACK_0124`
(`tests/db/rollback-0124.ts`; 0125, #146, is newer: it runs `ROLLBACK_0125` first, then the down
script, and `REAPPLY_0124` = `UP_0124` + `REAPPLY_0125`; 0129, #196, 0130, #370, 0132, #126, and 0133, #139, are
reached only through 0125); `ROLLBACK_0122` runs it first and `REAPPLY_0122` (= `UP_0122` + `REAPPLY_0124`) re-applies
it last (`ROLLBACK_0121` and older reach it through 0122). Seed: nothing.

**Lock order and deadlocks.** `app_password_reset_redeem` locks the `password_reset_token` row and
then updates `staff_message`; the worker locks the `staff_message` row (claim) and then mints a
token. Opposite orders can deadlock; PostgreSQL aborts one (40P01) and either losing is safe (the
user retries the redeem; the worker retries the email, which is then `cancelled` or its link is
refused). `SKIP LOCKED` must not be used on either side. The cleanup DELETE has a plain
`window_start <= now() - 86400 s` condition so it uses the `window_start` index.

#### Contract for the builder (platform-engineer, #361)

**AC1: the cross-center limiter in the signed-out services.** Not in `src/proxy.ts` (ADR `0017`
option 2: the proxy cannot tell which Server Action a POST calls and must not query the database
on every request); `proxy.ts` stays unchanged.

- Schema exports (done): `SIGNED_OUT_ENDPOINTS`, `SignedOutEndpoint`, `signedOutIpHit` (the table
  is never queried by app code; only the two functions are called).
- Pure helper in `src/lib/auth/rate-limit.ts`:
  `signedOutIpKey(bucket: string, key: string): Buffer` =
  `createHmac("sha256", key).update("iem:signed-out-ip:" + bucket, "utf8").digest()` (32 bytes;
  `bucket` exactly as `ipRateLimitBucket()` spells it; `key` = `AUTH_EMAIL_HMAC_KEY`).
- Environment (`src/lib/env.ts`, `.env.example`, the deploy docs), defaults from `defaults.md`
  row 284: `SIGNED_OUT_IP_LIMITS` (`on` | `off`, default `on`);
  `SIGNED_OUT_IP_MAX_STAFF_SIGN_IN` (60), `SIGNED_OUT_IP_MAX_PORTAL_CODE_REQUEST` (30),
  `SIGNED_OUT_IP_MAX_PORTAL_CODE_CHECK` (60), `SIGNED_OUT_IP_MAX_PORTAL_LINK` (60),
  `SIGNED_OUT_IP_MAX_PASSWORD_RESET_REQUEST` (20), each an integer 1..100000; and
  `SIGNED_OUT_IP_WINDOW_MINUTES_<same suffix>` (15, 15, 15, 15, 60), each 1..1440.
- New server-only module `src/lib/auth/signed-out-limit.ts`:

  ```ts
  export type SignedOutIpLimit = { max: number; windowMinutes: number };
  export type SignedOutIpLimits = { enabled: boolean; endpoints: Record<SignedOutEndpoint, SignedOutIpLimit> };
  export function signedOutIpLimitsFromEnv(): SignedOutIpLimits;
  /**
   * true = go on. Counts one request of this client IP for `endpoint` across every center, in its
   * own short transaction (anonymous context of `tenantId`), committed before the caller's work:
   *   select app_signed_out_ip_hit(${endpoint}, ${signedOutIpKey(bucket, key)}, ${max}, ${windowMinutes * 60})
   * true without a query when the limits are off or the IP is unknown (ipRateLimitBucket() null).
   * Errors propagate to the caller's existing error handling; never log the IP, bucket or key.
   */
  export async function admitSignedOutRequest(
    input: { tenantId: string; endpoint: SignedOutEndpoint; ip: string | null },
    options?: { db?: DbOption; limits?: SignedOutIpLimits; hmacKey?: string },
  ): Promise<boolean>;
  ```

- Call sites: each service calls it after its input checks that need no query and **before its
  first transaction**, with the already normalised IP. A refusal returns the service's existing
  limited result and writes **none** of the endpoint's own rows (`login_attempt`, `one_time_code`,
  `code_check_failure`, `password_reset_request`, portal link rows), so the per-center counts are
  not inflated by refused requests. Audit as the endpoint's existing limited branch, with one new
  optional metadata key `allCenters: true` (add it to the zod schemas in
  `src/lib/audit/metadata.ts` for the three actions below; app-side only, no migration):

  | Endpoint | Service | Refused result | Audit |
  |---|---|---|---|
  | `staff_sign_in` | `signInWithPassword` (`src/lib/auth/sign-in.ts`) | `{ ok: false, error: "rate_limited" }` | `auth.sign_in_failed`, reason `rate_limited`, method `password`, entity id null (no lookup) |
  | `portal_code_request` | `requestPortalCode` (`src/lib/auth/portal/service.ts`), after the phone and route checks | `{ ok: false, error: "rate_limited" }` | `portal.sign_in_failed` as its `isOverSendLimit` branch |
  | `portal_code_check` | `verifyPortalCode` | `{ ok: false, error: "rate_limited" }` | none (as its per-IP `isOverCheckLimit` branch) |
  | `portal_link` | `redeemPortalLink` (`src/lib/auth/portal/link.ts`), after the token-shape check, inside its `try` | `{ outcome: "rate_limited" }` | none beyond today's `rate_limited` branch |
  | `password_reset_request` | `requestPasswordReset` (`src/lib/auth/password-reset/service.ts`), only when the address is looked up (`lookUp`) | `{ outcome: "throttled" }` (the page still answers "sent") | `auth.password_reset_requested`, outcome `throttled` |

- Cleanup: `cleanSignedOutIpHits(db = getDb()): Promise<number>` in `src/db/platform.ts` (same
  shape as `listActiveTenantIds`: system actor, empty tenant, then
  `select app_signed_out_ip_cleanup() as n`), scheduled by the worker as a new cron queue
  `auth.signed_out_cleanup` every hour (`17 * * * *`); `platform.ts` stays importable from
  `src/jobs/` only.
- Tests: unit (`signedOutIpKey` 32 bytes, stable, different per bucket and per key; env parsing
  and bounds; `admitSignedOutRequest` makes no query when off or when the IP is unknown). DB
  (`tests/db/`): for each of the five services, a low limit admits `max` requests and then
  refuses, counting requests made at center A against a request at center B; a refused request
  writes none of the endpoint's own rows; an unknown IP is never refused by this layer.
  `tests/db/signin-hardening.test.ts` already covers the functions.

**AC2:** no app change needed. Optional, for the audit entry of `auth.password_reset`: nothing;
the cancelled messages are visible to the owner in the staff message records only.

**AC3:** done (`tests/db/signin-hardening.test.ts`).

**AC4: a distinct code for an over-long password.**

- `RedeemResult` (`src/lib/auth/password-reset/service.ts`) gains `{ outcome: "too_long" }`;
  `redeemPasswordReset` returns it when `[...password].length > PASSWORD_MAX_LENGTH` (code points,
  as `isAcceptablePassword`), checked before `too_short`, before hashing and before any query.
- `ResetPasswordState` (`src/app/login/reset/[token]/actions.ts`) gains `"too_long"`; the UTF-16
  guard `password.length > PASSWORD_MAX_LENGTH * 4` returns `{ error: "too_long" }`, and the
  switch maps `too_long`. The link is not used up.
- `reset-form.tsx` maps it to a new key `errors.tooLong` in `messages/vi.json` (wording by
  `ux-content`, with `{max}`; for example "Mật khẩu quá dài, tối đa {max} ký tự.").
- The staff invitation accept action (`src/app/login/invite/[token]/actions.ts`, #77) has the
  same pattern; apply the same change there in this PR (same form component pattern, same key)
  unless the orchestrator splits it out.
- Tests: unit for both actions' state codes; the service returns `too_long` without a query.
  Defaults row 286.

### Migrated: staff users follow-ups (issue #370, `drizzle/0130_staff_users_followups.sql`)

Follow-ups from the #77 review. Database part (done in 0130, AC2 and AC3):

- **AC2, `user_branch` exception narrowed.** `app_user_branch_write_allowed` (0118) keeps the
  owner unchanged; the HR / branch-manager exception now needs a `teacher` login **linked to a
  teacher profile** (`teacher.app_user_id` = the login; index `teacher_tenant_app_user_key`) at a
  branch the caller holds. Unlinked teacher logins, other roles' logins and other branches are
  the owner's alone (42501 on INSERT, 0 rows on DELETE). The teacher service already writes the
  profile's link before the login's `user_branch` rows in the same transaction (#36, #106), so
  it is unaffected; unlinking a profile takes the exception away for that login.
- **AC3, an email change ends live reset links.** In the database: `app_user_status_effects`
  (0118's AFTER UPDATE OF status, email trigger, `SECURITY DEFINER`) also ends every live
  `password_reset_token` of the login as `email_changed` (new value in
  `PASSWORD_RESET_TOKEN_END_REASONS`) when the email changes, whatever the status.
  `password_reset_token_select` / `_update` gain one clause each for exactly that: the owner
  actor inside a definer (`current_user = 'iem_owner'`), ending as `email_changed` only; the app
  role still has no privilege beyond `SELECT (tenant_id)`. `app_password_reset_check` answers
  `expired` for every unused ended link (the redeem already did). The delivery race (address read,
  then an email change, then the minted link committed) is closed in
  `app_staff_message_recipient`, now `VOLATILE` and `FOR SHARE OF` the login's row: an email change
  waits for the delivery transaction and then ends the link it minted, or the delivery waits and
  reads the new address (invitations benefit the same way). A reset email requested before the
  change and not yet sent goes to the **new** address (defaults row 301). No audit action: the
  owner's `user.updated` (`fields: ["email"]`) is written in the same transaction by `updateUser`.
  No app change is needed for AC3.
- Journal idx 101, `when` 1796926000000, snapshot `0130_snapshot.json` chained after
  `0129_snapshot.json` (0129_db_rule_hardening, #196, idx 100); 0123, 0126, 0127 and 0128 are
  reserved by other open work and whichever merges later rechains (idx, `when`, prevId, rollback
  chain). 0129's restrictive `teacher_not_anonymous` does not touch it: the narrowed
  `app_user_branch_write_allowed` reads `teacher` only for a `user` actor, and the changed definers
  run as the owner role and do not read `teacher`. Rollback
  (`drizzle/down/0130_staff_users_followups.sql`) restores 0118's two functions, 0114's check and
  token policies and 0124's recipient read verbatim, and rewrites links ended as `email_changed`
  to `replaced` (still ended; both answer `expired`). `ROLLBACK_0130` (`tests/db/rollback-0130.ts`);
  `ROLLBACK_0129` (`tests/db/rollback-0129.ts`) runs it first and `REAPPLY_0129` (= `UP_0129` +
  `REAPPLY_0130`) re-applies it last; `ROLLBACK_0125` and `ROLLBACK_0124` reach it through
  `ROLLBACK_0129`. 0132 (make-up scheduling, #126, idx 102) is newer: `ROLLBACK_0130` runs
  `ROLLBACK_0132` first and `REAPPLY_0130` (= `UP_0130` + `REAPPLY_0132`) re-applies it last.
  0133 (schedule change messages, #139, idx 103) is newer still and is reached only through 0132:
  `ROLLBACK_0132` runs `ROLLBACK_0133` first and `REAPPLY_0132` (= `UP_0132` + `REAPPLY_0133`)
  re-applies it last.
  Tests: `tests/db/staff-users-followups.test.ts`.

#### Contract: AC1, the edit dialog for a login linked to a teacher profile (no migration)

Builder: `platform-engineer` (user administration, #77). Defaults row 300.

- **Cross-slice read (slice C owns `teacher`, `teacher_branch`).** New documented function in
  `src/features/teachers/service.ts`:

  ```ts
  /** Logins linked to a teacher profile, with the profile's branches. One query; no pay data. */
  export async function linkedTeacherProfiles(
    tx: Tx,
    tenantId: string,
  ): Promise<Map<string, { teacherId: string; branchIds: string[] }>>; // key: app_user id
  ```

  One query (`teacher` left join `teacher_branch` on `(tenant_id, teacher_id)`, `app_user_id is
  not null`), grouped in code; no N+1. Readable for the owner (both tables are tenant-wide reads
  for staff). `src/features/users` imports this function only, never the tables.
- **`UserItem`** (`src/features/users/service.ts`) gains
  `teacherProfile: { teacherId: string; branchIds: string[] } | null`, filled by `listUsers` from
  `linkedTeacherProfiles` (null for every non-teacher login and every unlinked teacher login).
- **Dialog (`UserFormDialog`, edit mode only, `user.teacherProfile` not null):**
  1. A note under the role field, always shown: the login is linked to a teacher profile; its
     role stays `teacher` while linked (the role select is disabled; the server keeps answering
     `users.teacher_linked` if it is sent anyway); branches added or removed on the teacher
     profile are applied to the login automatically. Key `users.form.teacherLinkedNote`.
  2. A warning under the branches fieldset, shown live while the selection drops one or more
     branches that are in `teacherProfile.branchIds`: names those branches and says the teacher
     will not see their classes there; the profile keeps the branch. Key
     `users.form.teacherBranchRemovedWarning` with `{branches}` (comma-separated names). It does
     **not** block saving (defaults row 300). `role="status"` / `aria-live="polite"`, linked from
     the fieldset's `aria-describedby`; warning colour from the design tokens, not an error.
  3. Saving is unchanged: `updateUser` keeps its rules and audit (`user.branches_changed` holds old
     and new ids). No new server-side refusal.
- Copy by `ux-content` from the glossary (`hồ sơ giáo viên`, `chi nhánh`); no hard-coded strings.
- Tests: unit for the "removed branches still on the profile" helper (pure function in
  `src/features/users/form.ts`, e.g. `branchesStillOnProfile(selected, profileBranchIds)`); DB
  test that `listUsers` returns `teacherProfile` for the seed teacher login and null for others,
  with one query regardless of the number of logins; Playwright: open the seed teacher login,
  see the note, untick a profile branch, see the warning, save succeeds.

#### Contract: AC4, the users table at 1280 px (no migration)

- At 1280 px (`lg` and up, the table view) every email shows on one line and the row actions
  never wrap. Chosen layout: **row action menu**. The actions column holds one icon button
  (`DropdownMenu` from `src/components/ui/dropdown-menu.tsx`, trigger `aria-label`
  "{actions.menu}: {fullName}", `data-testid="user-actions"`) whose items are the existing
  actions with their existing `data-testid`s (`user-edit`, `user-resend`, `user-deactivate`,
  `user-reactivate`) and the same visibility rules; the last-owner hint stays on the disabled
  deactivate item. The email cell is `whitespace-nowrap` (no `break-all` at this width); name and
  branches may wrap. The phone cards keep their buttons as today (no menu at 375 px).
- Acceptance check (Playwright, 1280 px, seed data plus one generated login with a 40-character
  fake email): each `user-row`'s email cell height equals one line, and the actions cell's height
  equals one button; no horizontal scroll of the page.
- Screenshots at 375 px and 1280 px in the PR (route `/staff/settings/users` is already in
  `scripts/design/demo-routes.mts`); refresh its image in `docs/design/`.

## 5. Open items

- **Platform reads of usage counts** (`0121`, #182): until the platform admin (#185) exists, the
  platform reads active-student counts per center as that center's `system` actor through
  `scripts/usage.mts` (no cross-tenant path). Suspended or closed centers are skipped by
  `withSystemActor`; if their last months must be billed, #185 (or an owner decision) adds a read for
  them. When #185 lands, add the `platform` actor to `active_student_count_select`.
- **Notification retention** (`0106`, #104): `notification` rows are kept until the recipient's
  login is removed. A clean-up job (for example read rows older than 90 days) is a platform story;
  the rows hold ids only, so this is housekeeping, not personal-data retention.
- **Lead lost reasons** (`0051`, defaults row 124): a fixed `CHECK` list, while the glossary says
  the reason list is a tenant setting. If the owner wants per-center reasons, a migration turns it
  into rows like `lead_source` (codes kept as built-in keys).
- **Renewal leaving reasons** (`0063`, #127): a fixed `CHECK` list (`renewal_lost_check`), while
  the glossary says the reasons are a tenant setting. Same fix as lead lost reasons if the owner
  wants per-center reasons.
- **Price decisions with promotions** (`0051`, #111): done in `0084` (§ "Migrated: price
  decisions with promotions"). Still open: itemised discounts on the registration form
  (`app_registration_form_detail`), and portal reads of discount lines.
- **Draft promotions' branch rows** (`0051`): accountants and sales read every `promotion_branch`
  row, drafts' included (promotion id, branch, time; never a name or value). Hiding a draft's
  rows from sales needs the promotion's status in that policy, and a `promotion_branch` policy
  reading `promotion` recurses (promotion's policy reads `promotion_branch` through
  `app_can_read_promotion`). Closing it means copying `status` onto `promotion_branch` (kept in
  step by a trigger), if the owner treats a draft's existence as sensitive.
- **Branch transfer moves the lead** (`0051`, for the week-4 transfer story, slice A): the
  transfer updates `student.branch_id`, then `lead.branch_id` in the same transaction (the app
  has UPDATE on `lead.branch_id`; `lead_student_branch` requires the lead at the student's
  branch). Unassign first (`app_lead_assign(student, null)`) when the salesperson does not work
  at the new branch (`lead_assignee` is re-checked on a branch change). History rows have no
  branch and follow the lead. Nothing forces the lead to move with the student: the transfer
  contract must include this step and its test. Implemented in `transferEnrolment`
  (`src/modules/records/transfers.ts`, #122; #277): a salesperson who passes
  `app_lead_assignee_ok` at the new branch keeps the lead; otherwise the lead becomes unassigned
  at the new branch, not shared out in turn (defaults row 157), with its history row, a
  `lead.assigned` entry (`mode` `transfer`, at the new branch) and `enquiryUnassigned: true` on
  both `enrolment.transferred` entries. A direct call of `app_transfer_enrolment()` (the seed)
  does not move a lead: the seed moves only students without one.

- **Absence reports follow the student's home branch** (`0022`): after a transfer, staff limited to
  the old class's branch do not see the excused pre-fill (the `system` actor does). Revisit with the
  transfer flow (week 4). (Staff inserting `source='portal'` rows: closed by `0037`.) Whether
  viewing an absence reason (possibly health details of a minor) is audited is for slice B (#96).
- **v1 schema gaps** (`0005`, issue #49): closed in `0004_schema_v2_records` (updated_at
  trigger, `version`, `tenant_setting.created_at` and its `updated_by` index).
- **`course.fee_changed` has no branch** (`0034`, #227): a branch manager or salesperson of one
  branch reads list-price changes of courses offered only at other branches through the audit
  log (list prices are not personal data, but `course_fee` is branch-scoped). To close it, slice A
  writes one entry per branch whose fee changed (then the branch rule applies unchanged).
- **Commission helpers accept `system`**: done in `0055` (§ "Migrated: referrals, vouchers,
  discount requests, targets and commission"). Helpers that name `system`: these two and
  `app_can_read_commission_rule`. A new helper that should must say so in its migration.
- **Commission follow-ups of `0055`** (#117): split credit between salespeople is out of scope
  (one salesperson per enrolment). Sales see their running lines at once but their statements
  only once approved (row 140 asks whether that is right). Sales do not read the branch target
  (it is not their own row): #150's service shows it through a definer or the setting decides.
  Branch managers read the commission rules of their branches, read-only (decided with `0057`, #151;
  defaults row 36). Commission on transfers
  (row 120) is still not queued. A referral reward by the job (#149) is a service on the published tables;
  the statement build and tier bonus (#153) are `app_commission_build_statements` (0072).
- **New sign-in tables use the `anonymous` actor**, never `app_current_user_id() IS NULL` or
  `app_current_role() IS NULL`, for their pre-sign-in clause (a system job has no user
  either). `login_attempt` (staff sign-in, #5) landed with tenant-only policies in
  `0006_auth_sessions`; `0008` adds the restrictive `login_attempt_anonymous_only` policy
  (attempts are written and counted before sign-in only). The 30-day cleanup
  (`deleteExpiredSessionsAndAttempts`) therefore runs in `anonymousContext(tenantId)`, like the
  expired-session cleanup; when the pg-boss worker schedules it, the job calls that function
  per tenant rather than doing the deletes under `withSystemActor`.
- **Portal code must not reuse the anonymous shape after sign-in.** `anonymous` is the sign-in
  context: it reads every credential, session, one-time code and portal account of the
  center. A signed-in parent or student running with it would see other families' rows.
  Sign-in landed with #43 (ADR `0010`); after sign-in, portal code uses `anonymousContext()`
  only for the session lookup and `app_portal_account_student_ids()`. Pages that show family
  data wait for the portal context (below).
- **Portal accounts screen** (permissions #6): detached accounts (`portal_account.phone IS
  NULL`, `0010`) and remaining `phone_conflict` cases (a guardian and a student sharing a
  phone, the student holding the account) are for staff to see there; the conflict needs a
  staff decision (correct a phone, or remove the student's account).
- **Platform support context** (`0006` §5): `actorType: "platform"` exists as a placeholder
  (`platformAdminId`); `withTenant` refuses it until the platform-admin issue designs its id
  column in `audit_log`, read-only grants and time box.
- **Portal context** (with the portal story, slice B; `0006` §2): parents and students are not
  staff. They need a context with `portal_account_id` and allowed student ids, and portal
  variants of the tuition read helper ("own children only"; students "own, unless the center
  hides it" as a tenant setting). No portal code reads restricted tables until this lands.
- **Teacher branches vs `user_branch`** (#26): a teacher context sees sessions only at
  branches in its `user_branch` rows, while classes need `teacher_branch`. Decide with the
  user administration story (#5 follow-up) whether `teacher_branch` drives a teacher's
  `branchIds`, or slice C keeps both in one transaction (current rule).
- **Student care in the portal** (#73, `0022`): `app_portal_student_syllabus` serves the
  syllabus content; lesson reports, exercises and syllabus progress landed with `0031` (#95,
  §4 "Migrated: portal lessons"); the portal absence
  form (#97) landed with `0037` (§4 "Migrated: portal absence form"). Automatic
  absence reports from Zalo or email (week 4) run as the `system` actor, which has no role:
  `absence_report` writes then need a clause naming `system`.
- **HR and attendance** (defaults row 42 vs `0015`): row 42 says HR sees no attendance, but
  `0015` (#41 AC7) lets HR read attendance and session rosters. `0022` keeps HR out of lesson
  and absence reports as row 42 says; whether HR keeps attendance reads is for the owner.
- **A taught session set back after its report** (`0027`): the owner or a branch manager may
  set a taught session back to scheduled; its report stays and the 0026 walk then ignores its
  coverage until it is taught again, and nothing re-links on that status change. Decide with
  session cancel/move (slice C) whether a session with a report may leave `taught`.
- **Follow-ups of `0086`** (#76):
  - **Make-up attendance and credits (#126)**: `app_makeup_credit_sync_marks` (0082) would give a
    new credit for an excused mark on a **make-up** place; #126 decides (likely: no credit, the
    booked credit goes back to `available`) and marks the credit used when the make-up place is
    attended. A make-up in a separate session is a `room_booking` (purpose `makeup`), which has no
    roster or attendance: #126 either creates a one-off `class_session` for it or records the
    make-up another way. `transferEnrolment` reads places of an enrolment covering the transfer day:
    it should ignore `makeup` places.
  - **Clash mapping (#100)**: class create and edit map `23P01 room_double_booking` to
    `class.room_double_booked` with `details.clashes` and check every clash before writing
    (§4 "Migrated: clash checks"); one-off session moves adopt the same contract when they ship.
  - **Teacher branches vs `user_branch`** (below) now also decide which leave parts a teacher sees
    in the table (`app_leave_request_parts` returns all of them regardless).
- **Own statements from former branches** (`0006` §2): decided for pay by `0087` (#116, defaults row
  210): a teacher reads their own approved statements and lines of every branch through
  `app_my_pay_statements` / `app_my_pay_statement_lines` (owner-role own-rows policies; the app role's
  policies stay branch-scoped). Sales still see their own commission statements only for branches
  in their list; the same pattern applies if the owner wants it for commission.
- **Follow-ups of `0087`** (#116):
  - **Audit actions for pay** (#143 AC2): done: rates by `0089` (#141, `pay_rate.*`), periods and
    builds by `0093` (#142), approval, adjustments and exports by `0097` (#143; first numbered 0095).
  - **A rate added after a draft was built** (#142, #143): done by `0097`: approval also refuses a
    line whose rate is no longer the one `app_pay_rate_pick` chooses, or an hourly amount the
    current rounding rule would not give (`pay_statement_rate_stale`: calculate again). A rate
    committed while the approval runs is not seen.
  - **Approval by home-branch HR** (#143 AC2, defaults row 211, open business question): built per
    branch part (see the 0097 contract); a home-branch rule can be added without undoing anything.
  - **A teacher's session details from a former branch** (#143, row 210): `app_my_pay_statement_lines`
    returns the session id only, and the teacher reads sessions at their current branches only, so a
    line from a former branch shows without day and class. If the owner wants them, extend the
    definer to return `starts_at` and the class name (an owner-role read of exactly those sessions)
    in a later migration.
  - **Who relinks a teacher profile sees its pay**: `app_current_teacher_id()` follows
    `teacher.app_user_id`, which the owner, HR and the home branch's managers may change (`0005`).
    Relinking a profile to another teacher login gives that login the profile's own approved pay,
    at every branch through the definers. Same trust as editing the profile; the teacher-profile
    audit (`teacher.updated`) records the change.
  - **A paid session set back from `taught`**: nothing stops the owner or a branch manager from
    setting a session whose pay line is approved back to `scheduled`, or cancelling it; the approved
    line stays (history), and deleting the session is refused (`pay_statement_line_class_session_fk`).
    Decide with session cancel/move (slice C) whether that should be refused or produce a deduction.
    The same holds for **changing a paid session's teacher or substitute** (or moving it to another
    period's day) after approval: it still succeeds and the approved line stays with the teacher it
    paid. Before approval the change is caught: approval re-checks every session line
    (`pay_statement_session_stale`). Not guarded on `class_session` here: an invoker trigger there
    cannot see pay lines for sales or teachers (row security), and the owner-role definer route
    is still branch-scoped by forced RLS, so a guard needs its own design with that decision.
  - **Session lock on approval for accountants and HR**: the approval's `FOR SHARE` on the sessions
    is filtered by the `class_session` UPDATE policy (planners only), so for an accountant or HR
    approver a session change committed while the approval runs is not blocked and counts as a
    change after approval (item above). The owner's approval does lock them.
  - **Drafts at a closed branch**: period approval needs every *active* branch; a draft left at a
    closed branch the approver does not hold is not seen by `payroll_period_draft_statements` and
    stays a draft in an approved period (it takes no new lines and cannot be approved,
    `pay_statement_period_locked`; it can be discarded and its pay moves to a later period as an
    adjustment). **The branch-closing flow must approve or discard the branch's drafts first**
    (follow-up issue to be filed for the branch-closing story).
  - **Import undo and waiting lists**: closed by `0122` (#145): a created student with a waiting
    entry is reported as `waiting_list` and the undo is refused cleanly.
  - **Substitution link** (#76, #142): see the 0087 contract.
- **Message approval and retry** (ADR `0011`): `waiting_approval` messages need an UPDATE path
  for owners and branch managers (week 4, with the template editor and log screen), and a manual
  retry of a `failed` message needs `message_guard` relaxed for that transition. The log screen
  also decides whether other roles read messages (#74 denies them in week 3). The weekly owner
  summary (week 5) needs a staff recipient kind. A staff "resend" needs its own path (staff rows
  have `occasion = ''`). Teacher-triggered guardian messages are settled: the worker fans out
  student requests (`0033`, ADR `0011` §3a).
- **Values the worker cannot render yet** (`0033`): payment and overdue reminders. `0032` added
  `payment_schedule`, but a reminder still cannot be filled safely: (1) the message names the
  enrolment, not the instalment (defaults row 96 wants one reminder per instalment; `occasion`
  is the timing, e.g. `d7`), so the function cannot tell which instalment's amount and date to
  show; (2) "payments applied to it" is undefined for payments recorded without
  `payment_schedule_id`; (3) the `system` actor reads no tuition row by design (`0032`, same
  open question as #117). Proposed follow-up (with the reminder scheduler, slice A week 4):
  related type `payment_schedule` for these two types (or the instalment sequence in
  `occasion`), an allocation rule, and owner-role-only `system` read policies on
  `payment_schedule` and `payment` like `lesson_report_owner_select`; that migration fills
  `amount_due_vnd`, `payment_due_date`, `course_name` and `student_name` (same signature). A
  schedule change needs the session's previous start (slice C records moves); renewal
  reminders of courses sold by months need their own wording (defaults row 96). Until then the
  worker records `value_missing`.
- **Payments follow-ups** (`0032`, #72): the commission job reads payment amounts as the
  `system` actor through its definer (done in `0055`, #117);
  portal tuition reads and refunds, transfers, pauses and overdue (landed with `0050`, #114); a
  generic idempotency store for other commands (ADR `0007`). The payment-history import (#87)
  landed with `0048` (sibling definer `app_import_payment()`, undone with its import). For #117:
  imported payments have no `payment_recorded` request, so a `payment_voided` request for a payment
  without an earlier `payment_recorded` one must be a no-op; whether a correction of an imported
  payment earns commission is defaults row 110.
- **Week-4 follow-ups of `0050`** (#114):
  - **Pause effect on rosters** (#123, defaults row 117): done in `0054` (§ "Migrated: pause
    effects"). Still open there: slice B's staff absence form (`sessionsInRange`) and the
    `makeup_credit` migration must adopt the rule.
  - **The receipt's "balance after this payment"** (`app_receipt_detail`, `0039`) still counts
    payments only. With refunds or transfers on the enrolment, it can differ from the money
    rule. Align it with `app_enrolment_money_rows` when #121 shows receipts next to refunds.
  - **Voiding a payment after an approved refund** can leave `paid_vnd` negative. This is
    allowed: the family owes the money back, and the balance shows it. Whether the void should
    be refused instead is a question for #121.
  - **Commission on transfers** (defaults row 120, #117): a transfer queues no request today.
  - **The `system` owner-role twin** (`restricted_tuition_owner_select`). Any SECURITY DEFINER
    function running as `system` can now read tuition rows of its tenant. Today only
    `app_follow_up_overdue_sync` does, and it returns no amounts. A new system definer that
    reads tuition must say so in its migration, and the definer inventory test lists it.
    `tests/db/tuition-definers.test.ts` enforces this from the catalog for system and portal
    definers alike (allowlist).
- **Follow-ups of `0063`** (#115):
  - **Assessments follow the student's branch at entry**: after a branch transfer, staff of the
    old branch only no longer see older assessments, and those of the new branch do not see them
    either unless they hold both. Decide with the assessment screen (#173) whether results move.
  - **Transfer targets and branch-only users**: `app_enrolment_is_transfer_target` checks the
    `transfer` row (old branch) and the `in` money row (tuition roles). A salesperson of the new
    branch only sees neither, so linking a transfer's new enrolment by hand is not refused for
    them. The trigger path is safe (the owner or a manager of both branches runs transfers).
  - **The `renewal_reminder` render** (`0033`) still computes sessions left as purchased minus
    attendance; it should read `app_enrolment_sessions_left` (expired credits, cancelled
    sessions) when #127's reminders ship.
  - **#126 needs a definer**: marking a credit used when the make-up is attended (teachers have no
    write path on `makeup_credit`; follow `app_makeup_credit_sync_marks`, 0082, which switches to
    the system actor for its writes), plus make-up roster places (`class_enrolment.tag`) and the
    home-branch counting rule (8b in the migration). #125's part (credits from saved attendance)
    landed with `0082`. #126 also decides what happens to a `scheduled` credit whose make-up is
    cancelled after its expiry date (back to `available`, then expired by the next job run).
  - **#135 needs a definer to match guardians** by phone or Zalo id (the `system` actor reads no
    guardian row today), and the system cannot check that the student it proposes for a
    conversation is the guardian's (staff resolution does).
  - **Session regeneration**: a scheduled credit references `class_session` without cascade, so
    regenerating or deleting that session is refused until the credit is unbooked. Slice C's
    regeneration must unbook (back to `available`) first.

- **Roles as a tenant setting** (`defaults.md` #32): roles are a fixed `CHECK` list today. If
  centers need their own roles, roles become rows with permission keys and the RLS helpers
  check keys instead of role names.

Closed: `tenant_domain` enumeration (issue #4): the app's table grant was revoked and replaced
by `resolve_tenant()` in `drizzle/0002_resolve_tenant.sql`.
Closed: attendance window in the database (defaults row 22) and the read side of the portal
timetable (issue #44), in `drizzle/0015_schedule_chain.sql`.
Closed: portal sign-in (issue #43) in `drizzle/0009_portal_sign_in.sql` and ADR `0010`.
Closed: portal phone handed to another holder, phone-move audit and per-IP check storage
(issue #64) in `drizzle/0010_portal_sign_in_hardening.sql` and ADR `0010`.
Closed: `system` actor in `RequestContext` (issue #50) and busy-slot / taught-session
hardening (issue #56), in `drizzle/0008_job_context_and_schedule_hardening.sql`, which also
narrows the `message_send_log` INSERT policy of `0007_message_send_log` to `anonymous` and
`system`.
Closed: lesson links after a teacher's report (#92): the `lesson_report_relink` triggers of
`drizzle/0027_lesson_report_save.sql` re-link the class whenever a report's coverage changes.
Closed: make-up and trial roster tags (#76): `makeup` and `trial` one-day places, trial without an
enrolment, in `drizzle/0086_availability_leave_rooms.sql` (§4 "Migrated: availability, leave
requests, substitutions and room bookings").

### Migrated: schedule change messages (issue #139, `drizzle/0133_schedule_notices.sql`)

Journal idx 103, tag `0133_schedule_notices` (`when` 1796928000000, after
`0132_makeup_scheduling`, idx 102, #126; snapshot `0133_snapshot.json` chained after
`0132_snapshot.json`; renumbered from 0126, then from 0131 when 0132 landed on main first, so the
newest migration carries the highest number: drizzle-kit takes the last snapshot by file name). It touches no object 0122, 0124, 0125, 0129, 0130 or 0132 redefined
(0132 changes make-up credit, place, booking, sessions-used and audit-category functions and the
audit action list, and leaves the message CHECKs and message functions alone; its make-up messages
keep the existing `makeup_confirmation` / `makeup_reminder` types about a `class_session`, which
0133's CHECKs keep) (0130 changes only login, reset-link
and user-branch functions and two token policies) (0129's anonymous-actor policies are `TO
iem_app` and do not reach the definer `app_portal_session_changes`, which reads no `teacher` row) (0133 changes only
`message` CHECKs and message functions) and adds no audit action, so the audit list stays 0132's (0125's plus four). Rollback `drizzle/down/0133_schedule_notices.sql` refuses while a message about a
`schedule_notice` exists, then drops the functions, the portal policy and the two tables and
restores 0094's `app_message_render_values`, `app_message_obsolete`, `app_message_related_holds` and
message CHECKs verbatim (0132 changed none of them). `ROLLBACK_0133` (`tests/db/rollback-0133.ts`)
deletes those messages first; `ROLLBACK_0132` (`tests/db/rollback-0132.ts`) runs it first and
`REAPPLY_0132` (= `UP_0132` + `REAPPLY_0133`) re-applies it last, so every older chain
(`ROLLBACK_0130` and before) inherits it through 0132 (no second copy). Tests: `tests/db/schedule-notices.test.ts`. Slice C (the job and
the portal marks) with integrations (worker values, template). Defaults rows 60, 269-274; ADR `0011`
§3f. Flag `FEATURE_SCHEDULE_MESSAGES` (the job does nothing and the portal shows no new marks while
it is off).

**Design.** The change log (`schedule_change`, #101, #106, #102) is the only input: every writer
(move, cancel, add, replacement, substitute, closure re-plan and restore) already logs, so no writer
changes. A system job gathers the log into **notices**: the changes one staff member made at one
branch from their first change not yet gathered up to the window later (`[first, first + window)`,
setting `messaging.schedule_change_window_minutes`, default 10), once that window has closed. One
`schedule_change` message per affected student and notice (`related_type = 'schedule_notice'`, the
idempotency key gives one per student). What a message says is computed by the database **when
the worker picks it up**, so undoing a change before sending cancels it (AC3) and a later notice
carries an unsent earlier one (one message, not two).

| Object | Rule |
|---|---|
| `schedule_notice` | `branch_id`, `changed_by` (FK `app_user`, SET NULL), `window_starts_at`, `window_ends_at` (CHECK end > start), `formed_at` (`clock_timestamp()` under the tenant's lock; `(formed_at, id)` is the "later notice" order). Index `(tenant, branch, formed_at)` |
| `schedule_notice_change` | PK `(tenant, schedule_change_id)`: a change is in at most one notice; FK to the notice `(tenant, notice, branch)` and to the change, both cascade. Index `(tenant, notice_id)`. `schedule_change` stays append-only and unchanged |
| Row security (both) | `tenant_branch_isolation`; restrictive SELECT: `system`, or owner and branch managers (who read messages); INSERT only `current_user = 'iem_owner'` with the `system` actor (the definer below); UPDATE and DELETE `false`. App role: SELECT only |
| `schedule_change_portal_read` | `ON schedule_change FOR SELECT TO iem_owner USING (tenant = current AND actor = 'anonymous')`, the `class_session_portal_read` shape (listed in `BRANCHLESS_PERMISSIVE_POLICIES`); only `app_portal_session_changes` uses it |
| Message CHECKs | `MESSAGE_RELATED_TYPES` + `schedule_notice`; `MESSAGE_RELATED_TYPE_OF.schedule_change = "schedule_notice"` (was `class_session`; no such message existed). `MESSAGE_TYPES_BY_ROLE` unchanged: `app_message_related_belongs` has no `schedule_notice` case, so **staff can never file this type** (42501); only the job does |

**The items rule** (`app_schedule_notice_student_items(notice, student, at)`, invoker, no app grant;
defaults rows 269-272). One row per session whose state differs between what the family was last
told and the newest gathered change:

- *Sessions*: those of the notice's changes, plus those of earlier notices of the branch (formed
  within the horizon) addressed to this student whose message is still pending (`queued`,
  `waiting_approval`, `held_quiet_hours`) or `cancelled`.
- *Told*: a notice whose message to the student (any recipient row) is `sending` or `sent`. A
  session's chain = its gathered changes after the newest change of a told notice; *before* = state
  before the chain's first change, *after* = state after its last change (changes not yet gathered
  wait for the next notice). Changes are ordered by `changed_at`, then id: two changes of one
  session in one transaction have no order (no service writes that).
- *Kind*: `cancelled` (existed, now cancelled), `added` (added or replacement session that did not
  exist), `moved` (start or end differs; room and teacher may differ too), `room` (same times),
  `teacher` (same times and room; `coalesce(substitute, teacher)` differs). Nothing when before =
  after (an undo). A `cancelled` and an `added` session of the same class at exactly the same times
  cancel out (closure removed and the session put back, #102).
- *Roster*: a place of the student in the session's class on the session's local day (after, or
  before for a cancelled one), enrolment not paused that day (0054). Trial and make-up places count.
- *Horizon* (AC2): the later of before/after starts after `at`, the earlier is at most
  `messaging.schedule_change_horizon_days` (default 60) days after `at`.

`app_schedule_notice_obsolete(notice, student, at)` (invoker): a later notice of the branch has a
message for the student, or no item is left. `app_message_obsolete` returns it for
`schedule_change`, so the worker's existing §3c path sets `cancelled` (AC3).

**Functions** (definers: pinned `search_path`, `iem_owner`, EXECUTE to `iem_app` only):

```sql
app_schedule_notice_collect(p_at timestamptz DEFAULT now())
  RETURNS TABLE (notice_id uuid, branch_id uuid, student_id uuid)
  -- VOLATILE. system actor with every branch (42501), advisory lock per tenant. Loops: the
  -- (branch, changed_by) whose oldest ungathered change (changed_at in (p_at - 1 day, p_at],
  -- session not deleted) is oldest, if oldest + window <= p_at: insert the notice and link its
  -- changes; return the students with a place in one of its classes (any dates) who have an item
  -- and pass app_message_recipient_in_branch. Changes older than a day are never messaged (job or
  -- flag off). Ids only.
app_schedule_notice_message_items(p_message_id uuid)
  RETURNS TABLE (class_session_id uuid, class_name text, kind text,
                 previous_starts_at timestamptz, previous_ends_at timestamptz, previous_room_name text,
                 starts_at timestamptz, ends_at timestamptz, room_name text)
  -- STABLE. system actor (42501); a non-final schedule_change message whose notice holds; every
  -- item ordered by the earlier start; no teacher, reason or note.
app_message_render_values(p_message_id uuid)   -- re-created: + change_kind text, change_count integer, room_name text
  -- schedule_change: student_name, portal_account_id, cancelled (obsolete), and the FIRST item:
  -- class_name, previous_starts_at (before; NULL for added), session_starts_at (after; NULL for
  -- cancelled), room_name (after, for moved and room), change_kind; change_count = items.
  -- Other types: the three new columns NULL, everything else as 0094.
app_portal_session_changes(p_portal_account_id uuid, p_student_id uuid, p_session_ids uuid[])
  RETURNS TABLE (class_session_id uuid, original_starts_at timestamptz, original_ends_at timestamptz,
                 added_as text, room_changed boolean, substitute boolean, last_changed_at timestamptz)
  -- STABLE. anonymous portal actor (42501 via app_portal_account_student_ids); <= 50 ids (54000).
  -- Only sessions the student may see (a place in the class on its day, or a booked make-up) that
  -- have a log row; compared with the FIRST log row (the plan), not with what was told.
  -- original_*: set only when the times differ now; added_as: 'added' | 'replacement' | NULL.
```

`app_message_related_holds`: pair `schedule_change:schedule_notice` (replaces
`schedule_change:class_session`); a `schedule_notice` holds while it exists in the message's branch
(a student no longer concerned gets `cancelled`, not `related_mismatch`).

**Contract for the builder (slice C) and integrations-ai** (behind `FEATURE_SCHEDULE_MESSAGES`):

1. **Job** `schedule.notices` (`src/jobs/schedule-notices.ts`, registered in `message-worker.ts`,
   queue constants in `queues.ts`): every minute, per active tenant, `withSystemActor(tenantId)`:
   `select * from app_schedule_notice_collect(now())`, then for each row `enqueueMessage(tx, ctx,
   { type: "schedule_change", branchId, studentId, recipient: { kind: "student" }, relatedId:
   noticeId })` in the same transaction (one transaction per tenant; jobs sent after commit as
   `enqueueMessage` does). Skips the tenant when the flag is off. A tenant's failure does not stop
   the next (as `makeup-expiry.ts`). Unit test the loop; DB test that a run files one request per
   student and a second run none. Never a message from the session-change services themselves.
2. **Worker** (`deliver.ts`, `values.ts`): select the three new columns; `RenderValues` gains
   `changeKind`, `changeCount`, `roomName`. The existing §3c path cancels obsolete messages; nothing
   else changes in the rules (enabled, approval, consent, quiet hours, rate, fan-out all apply,
   AC5). New template params (declare in `params.ts`, fill in `templateValues`): `thay_doi` (one
   short phrase for the first item by kind, from i18n, e.g. moved: "dời sang {gio_moi} {ngay_moi}",
   cancelled: "tạm nghỉ", added: "học thêm", room: "đổi sang phòng {phong}", teacher: "có giáo viên
   dạy thay"), `phong` (room name), `so_thay_doi_khac` (`changeCount - 1`). If the template lists
   every item instead, read `app_schedule_notice_message_items` (one query per message). `ngay_cu`
   / `gio_cu` = before of the first item (NULL for `added`), `ngay_moi` / `gio_moi` = after (NULL
   for `cancelled`): the template must not use them unconditionally (`value_missing`).
3. **Template copy** (ux-content, `catalog.ts`, glossary): one Zalo and one SMS text for all kinds
   (ZNS: fixed parameters, no conditionals), e.g. "Lịch học của học viên {ten_hoc_vien} thay đổi:
   buổi {ten_lop} ngày {ngay_cu} {thay_doi}{va_khac}. Xem lịch học: {lien_ket}". Replace the current
   moved-only text and its notes; `relatedType` is already `schedule_notice`.
4. **Portal timetable** (`src/features/portal-timetable/service.ts`, `format.ts`): after
   `app_portal_student_sessions`, one call to `app_portal_session_changes(account, child,
   <the listed ids>)`; `PortalSessionView` gains `originalDate`, `originalStartTime` (formatted in
   the tenant zone, null when unchanged), `added: "added" | "replacement" | null`, `roomChanged`,
   `substitute`. Marks (copy from ux-content): moved "Dời từ HH:mm dd/MM", added "Buổi học thêm" /
   "Buổi học bù", room "Đổi phòng", substitute "Giáo viên dạy thay"; cancelled stays as today.
   Shown with the flag on only. Playwright at 375 and 1280 px.
5. **Tests**: `tests/db/schedule-notices.test.ts` covers the database rules; the builder adds the
   job's DB test, unit tests for `templateValues` per kind, and the portal service with marks.

### Migrated: staff messages (issue #178, `drizzle/0112_staff_message.sql`)

Emails to staff logins (invitation #77, password reset #179; the weekly owner summary #162 adds
its type later) are rows of the tenant-level table `staff_message`, not `message` (ADR `0011` §9).
Access is in the table above. The row holds ids, status and delivery facts only: the worker
(`system`) reads the address, the login's status, whether that status admits the type and the
center's name with `app_staff_message_recipient(id)` (invoker, system only, 42501 otherwise),
renders the text from `messages/vi.json` and mints the link's single-use token in the
transaction that sets `sending`; the consumer's token table (#77, #179) keeps only its hash and
references `staff_message(tenant_id, id)`. Rollback (`drizzle/down/0112_staff_message.sql`)
refuses while a row is `queued` or `sending`. Seed: one delivered password reset per tenant.

### Migrated: staff password reset (issue #179, `drizzle/0114_password_reset.sql`)

ADR `0004` §9. Two tables reached only through five `SECURITY DEFINER` functions:
`app_password_reset_request` (anonymous; throttle per email HMAC and per IP bucket, a request row
whatever the email, a queued `password_reset` staff message for an active login only),
`app_password_reset_mint` (system; the `password_reset` link minter of the staff email worker, one
live link per login, 60 minutes), `app_password_reset_check` and `app_password_reset_redeem`
(anonymous; single use, credential set, every session of the login deleted) and
`app_password_reset_cleanup` (anonymous; 30 days). `staff_message_insert` gains a clause for the
anonymous actor inside a definer only. Audit actions `auth.password_reset_requested` and
`auth.password_reset`. Rollback (`drizzle/down/0114_password_reset.sql`) refuses while those
audit entries exist, and restores 0112's `staff_message_insert` policy (unchanged by 0113) and
0113's audit action list. Journal idx 89, `when` 1796910000000, after `0113_leave_decisions` (idx 88,
#105); snapshot `0114_snapshot.json` chained after `0113_snapshot.json`. `ROLLBACK_0114`
(`tests/db/rollback-0114.ts`) clears the entries first; `ROLLBACK_0113` runs it first and
`REAPPLY_0113` re-applies it last. 0115 (#106) is newer: `ROLLBACK_0114` runs `ROLLBACK_0115` first
and `REAPPLY_0114` (= `UP_0114` + `REAPPLY_0115`) re-applies it last. Seed: one minted (unusable) link and one request row per tenant.

### Migrated: staff invitations and user administration (issue #77, `drizzle/0118_staff_invitations.sql`)

ADR `0004` §10. Owner-only user administration (defaults row 59, open: the check lives in
`users` = `OWNER_ONLY` in `src/lib/permissions/map.ts` for the app and in the `app_user_*`
policies for the database). Access is in the tables above.

- `app_user`: the app role writes it only as the owner (INSERT, UPDATE, DELETE), except that the
  anonymous sign-in context stamps `last_login_at` (`app_user_guard`). At least one active owner
  per center, always (`app_user_last_owner_guard`, every role, serialised per center; a center
  being deleted, or one that never had an active owner, is not blocked). A status change away
  from `active` deletes the login's sessions in the same statement (`app_user_status_effects`);
  role and branch changes need nothing (every request re-reads them, `validateSessionToken`).
  Email uniqueness per center is the existing `app_user_tenant_email_key` on the trimmed,
  lower-case email (`app_user_email_lower_check`); the same email in another center is allowed.
- `user_branch`: the owner, or HR / a branch manager for a `teacher` login at a branch they hold
  (the teacher service's login sync; since 0130 the login must be linked to a teacher profile,
  #370); never updated.
- `staff_invitation_token`: one live set-password link per login, 72 hours, hash only. Minted by
  the worker (`app_staff_invitation_mint`, system; the newest queued invitation to an `invited`
  login only); checked and redeemed by the anonymous actor (`app_staff_invitation_check`,
  `app_staff_invitation_redeem`: credential set, `invited` -> `active`, sessions deleted, single
  use); cleaned after 30 days (`app_staff_invitation_cleanup`). Filing a new invitation ends the
  live link at once (`staff_message_invitation_resent`, `resent`); deactivation or an email change
  ends it (`revoked`); `app_staff_message_recipient` admits only the login's newest invitation.
- Audit actions `user.invited`, `user.invitation_resent`, `user.invitation_accepted`,
  `user.updated`, `user.role_changed`, `user.branches_changed`, `user.deactivated`,
  `user.reactivated` (entity `app_user`, branch null; roles, branch ids, statuses, field names and
  counts only).

Rollback (`drizzle/down/0118_staff_invitations.sql`) refuses while user.* audit entries exist,
drops the table, definers, policies and triggers, restores the app role's UPDATE grant on
`user_branch`, 0112's `app_staff_message_recipient` and 0117's audit action list. Journal idx 93,
`when` 1796914000000, after `0117_closure_replan` (idx 92, #102); snapshot
`0118_snapshot.json` chained after `0117_snapshot.json` (rechained after #102 merged first).
`ROLLBACK_0118` (`tests/db/rollback-0118.ts`) clears the entries first; `ROLLBACK_0117`
runs it first and `REAPPLY_0117` (= `UP_0117` + `REAPPLY_0118`) re-applies it last, so every
older chain (`ROLLBACK_0116`, `ROLLBACK_0115`, ...) inherits it. Seed: one invited accountant
login per tenant (no credential, one branch) with a delivered invitation and its minted
(unusable) link.
