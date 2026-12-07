# 0006 – RLS policy templates, restricted data, background jobs and platform access

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical decisions.

## Context

`0003` decided the mechanism (forced RLS, `iem_owner`/`iem_app`, `withTenant`, composite
foreign keys) and `architecture.md` §1–3 documents the request context, branch scoping and
migration checklist. Not yet decided:

- the exact SQL a migration adds for each kind of new table;
- how tuition, teacher pay and commission (`roles.md`) are restricted **in the database**;
- how data that must be seen across branches (teacher clash checks) is read, given that
  forced RLS also applies to `SECURITY DEFINER` functions owned by `iem_owner`;
- how pg-boss jobs get tenant context;
- how platform support staff reach a center's data;
- what each PR must add to the tenant-isolation suite.

## Options

For restricted figures:

1. Hide columns in the UI and in TypeScript only.
2. Column grants. Not workable: every staff role uses the same database role (`iem_app`).
3. Views that filter by `app_current_role()`. Views run as their owner unless created with
   `security_invoker`, so they are easy to get wrong.
4. **Separate tables for restricted figures, with policies that also check the role.**

For cross-branch reads: widen the branch policy / `SECURITY DEFINER` function (does not work:
`iem_owner` is subject to forced RLS) / **a narrow tenant-level projection table**.

## Decision

### 1. Policy templates

Every migration that creates a tenant-owned table adds this block (and the reverse in
`drizzle/down/<tag>.sql`: `DROP POLICY`, `REVOKE`, then `DROP TABLE` in the generated down).

**Tenant-level table** (visible to every staff role in the center):

```sql
ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <t> FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON <t>
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON <t> TO iem_app;  -- only the verbs the slice needs
```

**Branch-scoped table:** the same, with the `tenant_branch_isolation` policy from
`architecture.md` §2 (`tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id)`
in both `USING` and `WITH CHECK`).

Rules:

- One policy per table where possible. A table may have several **permissive** policies
  only when they serve different commands (`FOR SELECT`, `FOR INSERT`, as on `audit_log`);
  `RESTRICTIVE` policies are used to add the role conditions below, so they can never widen
  access.
- Grant only the verbs the slice uses. Append-only tables get `SELECT, INSERT` and no
  `UPDATE`/`DELETE` policy (the `audit_log` pattern). Money tables are append-only (`0005`).
- Moving a row to another branch must pass `WITH CHECK` for the new branch, so only a user
  with access to both branches (or an owner) can transfer it.

### 2. Restricted figures: separate tables plus role policies

- Restricted figures live **only** in tables whose every row is restricted. If a
  non-restricted entity has a restricted figure, the figure moves to a 1:1 side table. Teachers
  read class rosters from slice C's `class_enrolment`, which carries no price, so `enrolment`,
  `payment` and friends can be restricted as whole tables.
- Each family of restricted data gets one SQL helper that encodes the `roles.md` matrix, added
  by the migration that creates the first table of that family:

  | Helper | True for |
  |---|---|
  | `app_can_see_tuition()` | `owner`, `branch_manager`, `accountant`, `sales` |
  | `app_can_see_pay(p_teacher_user_id uuid)` | `owner`, `branch_manager`, `accountant`, `hr`; `teacher` only when `p_teacher_user_id = app_current_user_id()` |
  | `app_can_see_commission(p_sales_user_id uuid)` | `owner`, `branch_manager`, `accountant`; `sales` only for their own rows |

  Branch limits ("their branches") come from the normal branch policy on the same table, so
  "All" in `roles.md` is read as all people within the user's allowed branches. Helpers are
  `STABLE`, revoked from `PUBLIC` and granted to `iem_app`, like the v1 helpers.

- The table gets the normal tenant or branch policy plus a restrictive one:

  ```sql
  CREATE POLICY restricted_pay ON pay_statement AS RESTRICTIVE
    USING (app_can_see_pay(teacher_user_id))
    WITH CHECK (app_can_see_pay(teacher_user_id));
  ```

- Values derived for wider audiences are stored as their own non-sensitive rows, never read
  through the restricted table: the sales leaderboard is a table of ranks without amounts;
  the owner dashboard reads totals through slice functions under the owner's context.
- The UI also hides what the role cannot see, and the slice's read functions shape DTOs per
  role, but the policy is the control that tests check.
- No views for access control. If a view is ever needed, it is `WITH (security_invoker =
  true)` and noted in its migration.

### 3. Cross-branch reads use projection tables

A function cannot see rows outside `app.branch_ids`, because `iem_owner` has no `BYPASSRLS`
and RLS is forced. When a slice needs center-wide facts, it keeps a **tenant-level projection
table** with only the columns needed and no personal data, written in the same transaction as
the source rows. Example: `teacher_busy_slot (tenant_id, teacher_id, start_at, end_at,
source_type, source_id, branch_id)`, maintained by slice C on every session, leave or
substitution write, read by `checkClashes`. Branch policies are never widened.

### 4. Background jobs (pg-boss)

- **One job = one tenant.** The payload carries `tenantId`, ids of the records concerned and,
  for user-requested work, `requestedBy` (user id). No names, phone numbers, message text or
  amounts in payloads: pg-boss stores them in its tables and archive.
- The worker builds the context the same way as a request (`architecture.md` §2): it checks
  the tenant is `active`, then, for `requestedBy`, loads that user's **current** role and
  branches (revoked access applies to queued work). Scheduled system jobs run with
  `userId: null, role: null` and all branches of the tenant, so restricted tables stay closed
  to them. A system job that genuinely needs restricted data needs a new decision (likely a
  `system` role value in `RequestContext`).
- Each job runs its database work inside one `withTenant` call and writes audit entries with
  `actor_type = 'system'` (or `'user'` with `actor_user_id` for requested work).
- Fan-out (daily reminders, monthly counts) is a scheduler job that enqueues one job per active
  tenant (`0003`: no global read path).
- pg-boss keeps its tables in its own schema (`pgboss`), outside `public`. `iem_app` has no DDL
  rights, so that schema is installed and upgraded by the migrate step with the owner
  connection, and the worker starts with pg-boss's automatic migration turned off. The exact
  options are checked when the queue issue adds the dependency.

### 5. Platform support access

Follows `0004` §8 (separate admin login, `admin` host, second factor). In the database:

- Support staff act **inside one center at a time** through `withTenant` with that center's
  `tenantId`; there is no cross-tenant query path and no RLS-bypassing role.
- Access is read-only by default, time-boxed, and every action is written to that center's
  `audit_log` with `actor_type = 'platform'`. By default support does not see tuition, pay or
  commission; widening that is an owner decision.
- `RequestContext` will need an actor type and a platform-admin id that is not an `app_user`
  row; the architect adds this with the platform-admin issue.

### 6. Tenant-isolation test obligations

`tests/db/tenancy.test.ts` already checks every table with `tenant_id` automatically (forced
RLS, `tenant_id NOT NULL`, a `tenant_id`-led index, no rows without context, no rows from the
other seed tenant). A PR that adds tables must also:

1. Add seed rows for the table in **both** seed tenants (the cross-tenant test requires rows).
2. For branch-scoped tables: show that a user limited to one branch cannot read, insert,
   update or move rows of another branch.
3. For each composite foreign key: show that a row cannot reference another tenant's row.
4. For restricted tables: one test per role in `roles.md` (allowed **and** denied), including
   "own only" for teachers and sales.
5. For projection tables: show they carry no personal data columns and stay in sync with the
   source rows.
6. For jobs: show a job for tenant A cannot read or write tenant B's rows, and that a revoked
   `requestedBy` user's job is refused.

## Consequences

- Restricted data is enforced even if a screen or slice function forgets a check; the cost is
  more tables (side tables, projections) and one extra policy per restricted table.
- Projection tables duplicate a few columns and must be kept in sync by the owning slice in the
  same transaction.
- RLS protects against mistakes in application code, not against code that deliberately calls
  `set_config('app.tenant_id', ...)`. Setting `app.*` settings is allowed only in `src/db/`;
  review and tooling must enforce that.
- Platform support and system jobs with restricted access need small context changes before
  they are built; nothing in v1 depends on them.
