-- Restricted audit entries (issue #227, ADR 0006 §2). Some audit actions carry restricted
-- figures in their metadata (tuition: list and agreed prices, payment amounts). Until now
-- audit_log_select checked the tenant only, so a teacher or HR context could read them. This
-- migration classifies actions into the restricted families of ADR 0006 §2 and adds one
-- RESTRICTIVE SELECT policy that applies the family's read rule to the entry's branch.
-- No table or column changes (snapshot = 0032's with a new id); hand-written. Rollback:
-- drizzle/down/0034_audit_restricted_read.sql (reversible, no data involved).
-- architecture.md §2 "Audit log" and §4 "Migrated: restricted audit entries".

-- The single SQL definition of "restricted audit actions". Must list exactly
-- AUDIT_RESTRICTED_ACTIONS (src/lib/audit/actions.ts); tests/db/audit-restricted.test.ts compares
-- them for every action. NULL = not restricted. IMMUTABLE: depends on its argument only.
CREATE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided')
             THEN 'tuition'
         END $$;
--> statement-breakpoint
-- May the current context read an audit entry of this family at this branch? Not restricted
-- (NULL): yes, as before (tenant policy only). An entry with a branch uses the family's branch
-- rule; an entry without a branch (e.g. course.fee_changed, which spans the course's branches)
-- needs a signed-in staff user who holds at least one branch and whose role reads the family. Pay and commission
-- have no audit actions yet and no read helpers (they come with their first tables); their rule
-- here is the family's role list without the "own only" clause (an entry names no subject
-- column), so teachers and sales read none. Any other category: false (fail closed).
CREATE FUNCTION app_can_read_audit_category(p_category text, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_category IS NULL THEN true
           WHEN p_category = 'tuition' AND p_branch_id IS NOT NULL
             THEN public.app_can_read_tuition(p_branch_id)
           WHEN p_branch_id IS NOT NULL AND NOT coalesce(public.app_branch_allowed(p_branch_id), false)
             THEN false
           WHEN public.app_current_actor_type() IS DISTINCT FROM 'user' THEN false
           WHEN p_branch_id IS NULL AND coalesce(cardinality(public.app_current_branch_ids()), 0) = 0
             THEN false
           ELSE coalesce(public.app_current_role() = ANY (CASE p_category
                  WHEN 'tuition' THEN ARRAY['owner', 'branch_manager', 'accountant', 'sales']
                  WHEN 'pay' THEN ARRAY['owner', 'branch_manager', 'accountant', 'hr']
                  WHEN 'commission' THEN ARRAY['owner', 'branch_manager', 'accountant']
                END), false)
         END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_action_category(text), app_can_read_audit_category(text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audit_action_category(text), app_can_read_audit_category(text, uuid) TO iem_app;
--> statement-breakpoint
-- RESTRICTIVE: AND-ed with audit_log_select (tenant), so it can only narrow reads. Applies to
-- SELECT (and to INSERT ... RETURNING, which the writer does not use). Writes are unchanged:
-- a teacher's request may still write an entry it cannot read back.
CREATE POLICY audit_log_restricted_read ON audit_log AS RESTRICTIVE FOR SELECT
  USING (app_can_read_audit_category(app_audit_action_category(action), branch_id));
