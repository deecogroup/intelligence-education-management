# 0006 – RLS policy templates, restricted data, background jobs and platform access

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical decisions.

**Amendments:** 2026-12-07, `drizzle/0008_job_context_and_schedule_hardening.sql` (issues #50
and #56; details in `architecture.md` §2 and §4). §3: projection tables are no longer written
by the app; `teacher_busy_slot` has a `SELECT` grant only and is written by a `SECURITY
DEFINER` sync trigger with a pinned `search_path` (the planner write policies in the §3
example are dropped). §4: the actor type exists (`app.actor_type`,
`app_current_actor_type()`, `withSystemActor`); sign-in tables are reachable before sign-in
by the `anonymous` actor only, not by "no user in context" (`message_send_log`: `anonymous` and
`system` only); fan-out uses
`app_active_tenant_ids()` (system actor, no tenant context, ids only). §5: `platform` is a
placeholder that `withTenant` refuses, and the database too since `0185` (ADR `0027`).
Commission helpers (§2) still name `system` when they are created.

2026-12-08, `drizzle/0050_refunds_transfers_pauses.sql` (issue #114; details in `architecture.md`
§4 "Migrated: refunds, transfers, pauses and follow-up tasks"). §2: the portal tuition read is
decided (last bullet of §2): SECURITY DEFINER portal functions read the tuition family through
owner-role policy twins that admit the `anonymous` actor, never through the app role. The
restrictive `restricted_tuition_select` policies of `enrolment_price`, `payment`,
`payment_schedule`, `receipt`, `refund` and `transfer_amount` apply `TO iem_app`, each with a
`restricted_tuition_owner_select` twin `TO iem_owner`. `refund` and `transfer_amount` are
restricted as whole tables; `transfer` and `pause` hold no figures and are not restricted.

2026-12-08, `drizzle/0051_leads_promotions.sql` (issue #75; details in `architecture.md` §4,
"Migrated: leads, lead sources and promotions"). §2 classifications (defaults row 36):
`course_fee` is in the **tuition family** (branch-scoped, read `app_can_read_tuition`, written by
the owner only, as migrated in `0004`); `enrolment_discount` is in the tuition family and strictly
append-only. New **promotion family** (`promotion`, `promotion_branch`, `promotion_course`): read
helper `app_can_read_promotion(p_promotion_id, p_status)` (owner; branch manager, accountant and
sales when the promotion is offered at one of their branches; sales never read drafts), write
helper `app_can_manage_promotion(p_promotion_id)` (owner; a branch manager for a draft whose
branches are all theirs). HR, teachers, the portal and the `anonymous`/`system` actors read
nothing. **Recorded exception to "every restricted table carries `branch_id`"**: `promotion` is
a tenant-level header because one promotion spans branches; its visibility comes from its
`promotion_branch` rows (which hold no figure and are readable center-wide by the family's roles
so the write helper can see every branch of a draft). Splitting it per branch like `course_fee`
would split usage limits and counts that are center-wide.

2026-12-09, `drizzle/0073_overdue_state.sql` (issue #257; details in `architecture.md` §4
"Migrated: stored overdue state"). §2: `enrolment_overdue_state` (per enrolment, the oldest
unpaid due date) is in the **tuition family**: branch-scoped, `restricted_tuition_select` TO
`iem_app`, an owner-role twin for its writers (a tuition reader of the branch or `system`), no app
write. It is derived data, written only by statement triggers on the money tables and the
overdue definers, never by the app. The owner-role `follow_up_task` policies admit an overdue
task at a branch where the caller writes tuition, so the per-enrolment sync of a salesperson's
payment reaches a task assigned to someone else; the app-role policies are unchanged.

2026-12-09, `drizzle/0086_availability_leave_rooms.sql` (issue #76; details in `architecture.md` §4
"Migrated: availability, leave requests, substitutions and room bookings"). §3: the app's `SELECT`
on `teacher_busy_slot` is column-level and excludes `source_type` and `source_id`, so "busy,
nothing more" (defaults row 35) is enforced by grants, not only by `checkClashes`; readers that need
the source (`app_teacher_timetable`, the sync triggers, `app_leave_request_submit`) are `SECURITY
DEFINER`; `app_teacher_timetable` answers the `user` actor only, since the owner role also passes
the anonymous-actor portal policy on `class_session` (0015). Slots now also come from booked room bookings with a teacher and approved leave parts
(whole local days, branch of the part). Leave parts follow the 0077 owner-role marker pattern for the
one branchless read (`app_leave_request_parts`: the whole request for the teacher, the owner and HR of
the home branch).

2026-12-09, `drizzle/0087_pay_and_waiting_lists.sql` (issue #116; details in `architecture.md` §4
"Migrated: pay and waiting lists"). §2 **pay family** created: `pay_rate`, `pay_statement`,
`pay_statement_line` (per branch; statements stay one per teacher, period and branch, the spec's
cross-branch statement being their sum) and the tenant-level `payroll_period` (dates and status, no
figures; read by the pay roles and teachers). Pay rows carry `teacher_id` (the `teacher` profile)
instead of `teacher_user_id`, so the helpers are `app_can_read_pay(p_branch_id uuid, p_teacher_id
uuid)` (own = `app_current_teacher_id()`) and `app_can_write_pay(p_branch_id uuid)`, neither naming
`system`. The known limitation below (own rows from a former branch) is lifted for teacher pay
(defaults row 210): a teacher reads their own **approved** statements and lines of every branch through
the definers `app_my_pay_statements` / `app_my_pay_statement_lines` and owner-role own-rows policies
(`TO iem_owner`, the portal-read pattern); the app role's permissive policies stay branch-scoped.
Commission keeps the limitation.

2026-12-10, `drizzle/0121_usage_counts.sql` (issue #182; details in `architecture.md` §4 "Migrated:
active-student usage counts"). §4 and §5: the monthly billing count is the first platform-level
figure. No platform-admin concept exists yet (§5 placeholder; #185 undecided), and none is added: the
count table `active_student_count` is a branch-scoped tenant table read by the center's owner and the
`system` actor only, written only by the definer `app_usage_recalculate_month()` for the `system`
actor. The platform reads it per center as that center's `system` actor (fan-out over
`app_active_tenant_ids()`, a script run by the platform operator), so `0003`'s "no global read path"
and the forced RLS stay as they are; there is no new role, no `BYPASSRLS` and no cross-tenant
definer. The `platform` actor is added to the table's SELECT policy by the #185 migration, if that
issue goes ahead. Reversible: dropping the table and function (the down script) removes it all.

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
- Grant only the verbs the slice uses. Strictly append-only tables get `SELECT, INSERT` and
  no `UPDATE`/`DELETE` policy (the `audit_log` pattern). Tables whose money is immutable but
  whose status changes get a column-level `UPDATE` grant on the status columns only. Which
  table is which is listed in `0005` (Money and quantities).
- Moving a row to another branch must pass `WITH CHECK` for the new branch, so only a user
  with access to both branches (or an owner) can transfer it.

### 2. Restricted figures: separate tables plus role policies

- Restricted figures live **only** in tables whose every row is restricted. If a
  non-restricted entity has a restricted figure, the figure moves to a 1:1 side table. So
  `enrolment` (student, class or course, branch, status, dates) is **not** restricted and can
  be listed by teachers and HR; the agreed price lives in `enrolment_price` and discounts in
  `enrolment_discount`, which are restricted. `payment`, `receipt`, `refund` and
  `payment_schedule` are restricted as whole tables.
- **Pay rates and sales targets are restricted too:** `pay_rate` is in the pay family
  (per branch, `teacher_user_id`, `app_can_read_pay` / `app_can_write_pay`) and
  `sales_target` is in the commission family (per branch, `sales_user_id`,
  `app_can_read_commission` / `app_can_write_commission`). A center-wide rate is stored as one
  row per branch. Unclassified tables that hold prices or rates (`discount_request`,
  `commission_rule`) are classified when they are migrated, following `defaults.md` #36; until
  then they default to restricted. `course_fee` (tuition family) and promotions (promotion
  family) were classified by `0051` (see Amendments).
- **Every restricted table carries `branch_id NOT NULL`** and uses the branch-scoped
  `tenant_branch_isolation` policy (§1). Figures that span branches are split into per-branch
  rows: a teacher's pay for a period is `pay_statement` + `pay_statement_line` rows **per
  branch** (a teacher working at X and Y gets one statement per branch; totals across branches
  are sums computed by slice C), and commission likewise per branch. Rows also carry the
  subject's `app_user` id (`teacher_user_id`, `sales_user_id`, composite FK, nullable when the
  person has no account) so "own only" can be checked without a join.
- Each family gets one **read** helper and one **write** helper, added by the migration that
  creates the first table of that family. Every helper also checks
  `app_branch_allowed(p_branch_id)` itself, so branch limits hold even if a table were given
  the wrong permissive policy:

  | Helper | True for (and only when `app_branch_allowed(p_branch_id)`) |
  |---|---|
  | `app_can_read_tuition(p_branch_id uuid)` | `owner`, `branch_manager`, `accountant`, `sales` |
  | `app_can_write_tuition(p_branch_id uuid)` | `owner`, `branch_manager`, `accountant`, `sales` (finer rules, e.g. who approves a refund, are in `can()`) |
  | `app_can_read_pay(p_branch_id uuid, p_teacher_user_id uuid)` | `owner`, `branch_manager`, `accountant`, `hr`; `teacher` only when `p_teacher_user_id = app_current_user_id()` |
  | `app_can_write_pay(p_branch_id uuid)` | `owner`, `accountant`, `hr` |
  | `app_can_read_commission(p_branch_id uuid, p_sales_user_id uuid)` | `owner`, `branch_manager`, `accountant`, the `system` actor (§4; needed because `INSERT ... RETURNING` and `UPDATE ... WHERE` also apply SELECT policies); `sales` only when `p_sales_user_id = app_current_user_id()` |
  | `app_can_write_commission(p_branch_id uuid)` | `owner`, `accountant`, and the `system` actor (§4) |

  Teachers never write pay rows and sales never write commission rows. Commission accrual on a
  payment therefore does **not** run inside the sales user's `recordPayment` transaction: the
  payment enqueues a commission job that runs as the `system` actor (§4). "All" in `roles.md`
  is read as "all branches the user is assigned to" (owners are assigned every branch); whether
  the accountant's "All" for commission means every branch is an open question in
  `defaults.md`. Helpers are `STABLE`, revoked from `PUBLIC` and granted to `iem_app`, like the
  v1 helpers. Role names in helpers follow `roles.md` and change if roles become tenant
  settings (`0005` Consequences).

- The table gets the `tenant_branch_isolation` policy plus **one restrictive policy per
  granted command**: reads use the read helper, writes use the write helper. No restrictive
  `FOR ALL` policy, because it would let anyone who may read a row also write it:

  ```sql
  CREATE POLICY restricted_pay_select ON pay_statement_line AS RESTRICTIVE FOR SELECT
    USING (app_can_read_pay(branch_id, teacher_user_id));
  CREATE POLICY restricted_pay_insert ON pay_statement_line AS RESTRICTIVE FOR INSERT
    WITH CHECK (app_can_write_pay(branch_id));
  -- only on tables with an UPDATE grant (status columns, 0005):
  CREATE POLICY restricted_pay_update ON pay_statement AS RESTRICTIVE FOR UPDATE
    USING (app_can_write_pay(branch_id)) WITH CHECK (app_can_write_pay(branch_id));
  ```

- Known limitation: a teacher or sales user sees their own rows only for branches currently
  in their list; statements from a branch they no longer work at disappear for them (owners,
  accountants and HR still see them). If that matters, both the permissive branch policy (split
  into a `FOR SELECT` variant) and the read helper's branch check gain an own-rows clause
  (`OR teacher_user_id = app_current_user_id()`); open item in `architecture.md` §5.
- Values derived for wider audiences are stored as their own non-sensitive rows, never read
  through the restricted table: the sales leaderboard is a table of ranks without amounts;
  the owner dashboard reads totals through slice functions under the owner's context.
- The UI also hides what the role cannot see, and the slice's read functions shape DTOs per
  role, but the policies are the control that tests check.
- No views for access control. If a view is ever needed, it is `WITH (security_invoker =
  true)` and noted in its migration.
- **Portal (parent/student) access to tuition** (amended with `0050`, #114). Parents see
  tuition for their own children only; students see their own unless the center hides it
  (`portal.students_see_payments`, defaults row 31). Portal users stay the `anonymous` actor
  (ADR `0010`): no role, no branch list. They never read a restricted table through the app
  role: `restricted_tuition_select` is `TO iem_app`, so for `iem_app` an anonymous context
  matches nothing. They read only through `SECURITY DEFINER` portal functions
  (`app_portal_student_tuition`, `_instalments`, `_payments`) that first check the student
  against `app_portal_account_student_ids()` and, for a student account, the setting. Inside
  those functions the owner role reads through two policy kinds:
  1. `restricted_tuition_owner_select` (restrictive, `TO iem_owner`):
     `app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system')`.
     The `system` part serves the overdue job (`app_follow_up_overdue_sync`), which returns no
     amounts.
  2. `<table>_portal_read` (permissive, `TO iem_owner`, anonymous actor and the tenant only).
     These are listed in `BRANCHLESS_PERMISSIVE_POLICIES`, like the `0015`/`0031` portal
     policies.

  Staff definers keep the staff rules: for a user context the twin reduces to
  `app_can_read_tuition`. Every portal function filters to the account's students in its
  own body, so the anonymous twin is never used by a query without that filter. A new portal
  read of a restricted family follows the same pattern.

### 3. Cross-branch reads use projection tables

A function cannot see rows outside `app.branch_ids`, because `iem_owner` has no `BYPASSRLS`
and RLS is forced. When a slice needs center-wide facts, it keeps a **tenant-level projection
table** with only the columns needed and no personal data, written in the same transaction as
the source rows. Branch policies are never widened.

One recorded exception (issue #27, migration `0011_import_check_functions`): the import
check's duplicate and student-code lookups widen `app.branch_ids` to the tenant's branches for
one fixed query inside two `SECURITY DEFINER` functions, restricted to importing roles and
returning names and codes only, because a projection would have to copy names and phones.
Details and limits: `docs/specs/architecture.md` §4, "Migrated: import check functions".

Example: `teacher_busy_slot (tenant_id, teacher_id, branch_id, start_at, end_at, source_type,
source_id)`, maintained by slice C on every session, leave or substitution write, read by
`checkClashes`. Policies:

```sql
CREATE POLICY busy_slot_select ON teacher_busy_slot FOR SELECT
  USING (tenant_id = app_current_tenant_id());                      -- whole center
CREATE POLICY busy_slot_insert ON teacher_busy_slot FOR INSERT
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
CREATE POLICY busy_slot_update ON teacher_busy_slot FOR UPDATE
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
CREATE POLICY busy_slot_delete ON teacher_busy_slot FOR DELETE
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
```

So every staff user can see when a teacher is busy anywhere, but only writes slots of their own
branches (leave slots carry the branch of the leave part they come from). The table says
**busy, nothing more**: no leave type or reason, no notes, no class or student names.
`source_type`/`source_id` exist only to keep the projection in sync; `checkClashes` returns
busy/free and the branch for slots of other branches, not the source type, until the owner
answers whether staff at other branches may see that a teacher is on leave (`defaults.md`).

### 4. Background jobs (pg-boss)

- **One job = one tenant.** The payload carries `tenantId`, ids of the records concerned and,
  for user-requested work, `requestedBy` (user id). No names, phone numbers, message text or
  amounts in payloads: pg-boss stores them in its tables and archive.
- The worker builds the context the same way as a request (`architecture.md` §2): it checks
  the tenant is `active`, then, for `requestedBy`, loads that user's **current** role and
  branches (revoked access applies to queued work).
- **System actor (scheduled follow-up).** Today `RequestContext` (`src/db/context.ts`) has only
  the pre-sign-in shape for jobs: `userId: null, role: null`, which RLS treats like an
  anonymous login lookup. That is not good enough: commission accrual (§2) and reminder jobs
  need a distinct, auditable actor. The architect adds an explicit actor type to
  `RequestContext` (`user` / `system` / `platform` / `anonymous`), an `app.actor_type`
  setting with an `app_current_actor_type()` helper, and grants the `system` actor exactly the
  write helpers that name it (§2). System jobs keep running with all branches of the tenant in
  `app.branch_ids` and no user id. This lands in one PR **before the first pg-boss job merges** (tracked
  in `architecture.md` §5). Until then no job may touch restricted tables.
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
4. For restricted tables, per role in `roles.md`:
   - **read** allowed and denied, including "own only" for teachers and sales;
   - **branch limit**: a `branch_manager`, `accountant` or `hr` assigned only to branch X
     cannot read rows of branch Y, including pay of a teacher who works only at Y and
     commission of a sales user who works only at Y;
   - **write denied** for every role without the write helper: a `teacher` cannot insert or
     update their own pay rows, a `sales` user cannot insert or update their own commission
     rows, `hr` and `teacher` cannot insert tuition rows, `branch_manager` cannot insert pay
     rows; and no role can update an amount column or delete a row of a strictly append-only
     table.
5. For projection tables: show they carry no personal data columns, stay in sync with the
   source rows, are readable across branches and writable only for allowed branches.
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
- Platform support, the `system` actor and portal users need context changes before they are
  built; the `system` actor is scheduled before the first job (§4), the others come with their
  issues. Nothing in v1 depends on them.
- Per-branch pay and commission rows mean a teacher working at two branches gets two
  statements per period; a combined view is a sum, built by slice C for roles that may see
  both branches.
- RLS helpers name the fixed roles from `roles.md`. If roles become a tenant setting
  (open question in `defaults.md`), the helpers switch to permission keys in one migration.
