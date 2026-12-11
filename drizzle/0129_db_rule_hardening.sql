-- ===== #196 hand-written migration ==============================================================
-- Database write and read rules for user branches and the portal context (issue #196, found in the
-- review of PR 71 / migration 0015; ADR 0003, ADR 0006 §4, ADR 0013). No generated part: nothing
-- in src/db/schema.ts changes (policies, one function and one trigger only), so the snapshot is
-- 0125's with a new id.
--
--   1. user_branch (#196 AC1): NOTHING to change. 0118 already made writes restrictive for the app
--      role (user_branch_write_insert / user_branch_write_delete through
--      app_user_branch_write_allowed, no UPDATE grant): the owner, or HR / a branch manager for a
--      teacher login at a branch they hold themselves (narrowed further by 0127, #370, which needs
--      the login linked to a teacher profile; this migration does not touch that function). Every
--      other actor is refused, including `system` (no background job grants access to a branch)
--      and `platform` (support contexts do not exist yet; withTenant() refuses them, and ADR 0006
--      §5 leaves their grants to the platform-admin issue). tests/db/db-rule-hardening.test.ts
--      proves each refused role and actor.
--
--   2. The anonymous actor (#196 AC2): the app role in the anonymous context (sign-in pages, and
--      the portal before and after sign-in) no longer reads `teacher` or `course` at all, and reads
--      `tenant_setting` only for the family-facing keys of app_setting_portal_readable():
--      `absence.portal_max_days_ahead` (read directly by the portal absence form, #97),
--      `portal.students_see_payments` and `portal.link_valid_days`. Three RESTRICTIVE SELECT
--      policies `TO iem_app`, so every portal SECURITY DEFINER function (0009, 0015, 0031, 0040,
--      0050, 0085, 0119: current_user = 'iem_owner') reads as before; staff (`user`), `system`
--      and `platform` actors are unchanged. A context whose actor type does not resolve
--      (app_current_actor_type() NULL) is refused like the anonymous actor. Not covered here (not
--      in the AC): `branch` (the staff session check reads an owner's branches in the anonymous
--      context, src/lib/auth/session.ts) and `tenant` (time zone, branding).
--
--   3. Ending an enrolment with an open roster place (#196 AC3, defaults row 320): REFUSED, not
--      closed automatically. Constraint trigger enrolment_roster_closed (AFTER UPDATE OF status ON
--      enrolment, DEFERRABLE INITIALLY DEFERRED, so the order of the statements inside one
--      transaction does not matter): at commit, an enrolment that was set to `finished` or
--      `cancelled` may have no class_enrolment row (regular or make-up; trial rows carry no
--      enrolment) whose left_on is NULL or, when the enrolment has an end date, later than it.
--      23514 `enrolment_roster_open`. Fired by a status update only (not by end_date alone: the app
--      role cannot write end_date, column grants of 0004, and a column in the trigger's list would
--      block 0016's rollback from dropping it); a statement that sets the status re-checks both. Every existing flow already closes the places first or in the same
--      transaction: refunds and transfers end an enrolment only through app_enrolment_end (0050:
--      status, end date and the roster places together); pauses (0050, 0054) keep the enrolment
--      active; a class move (0120) and the waiting-list opening (0122) change roster rows, not the
--      status; class_enrolment_course_guard (0086) already refuses placing or re-opening a place of
--      an enrolment that is not active. Refusal rather than an automatic close: closing needs a
--      date and may have to delete places that start later (which fails on attendance already
--      taken, 23503); the caller that ends an enrolment knows that date, the trigger does not.
--      SECURITY INVOKER: a roster row has its enrolment's branch (class_enrolment_enrolment_fk),
--      so whoever may update the enrolment sees its roster rows (tenant_branch_isolation).
--
-- No audit action is added (the list stays 0122's, as 0124 and 0125 left it).
--
-- Numbering: journal idx 100, `when` 1796924000000, snapshot 0129_snapshot.json chained after
-- 0125_snapshot.json (0125_next_level_proposal, #146, idx 99, `when` 1796921000000). 0126, 0127
-- and 0128 are reserved by other open work (their `when` values go between 0125's and this one);
-- whichever merges later rechains (idx, `when`, prevId, rollback chain).
--
-- Rollback: drizzle/down/0129_db_rule_hardening.sql (see its header).

-- ===== 2. The anonymous actor reads no teacher, course or non-portal setting ===================
-- The tenant settings the app role may read in the anonymous context. Family-facing keys only;
-- src/lib/settings/registry.ts PORTAL_READABLE_SETTING_KEYS lists the same (a DB test compares).
CREATE FUNCTION app_setting_portal_readable(p_key text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_key IN ('absence.portal_max_days_ahead', 'portal.students_see_payments', 'portal.link_valid_days')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_setting_portal_readable(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_setting_portal_readable(text) TO iem_app;
--> statement-breakpoint
CREATE POLICY teacher_not_anonymous ON teacher AS RESTRICTIVE FOR SELECT TO iem_app
  USING (coalesce(app_current_actor_type() <> 'anonymous', false));
--> statement-breakpoint
CREATE POLICY course_not_anonymous ON course AS RESTRICTIVE FOR SELECT TO iem_app
  USING (coalesce(app_current_actor_type() <> 'anonymous', false));
--> statement-breakpoint
CREATE POLICY tenant_setting_anonymous_read ON tenant_setting AS RESTRICTIVE FOR SELECT TO iem_app
  USING (coalesce(app_current_actor_type() <> 'anonymous', false) OR app_setting_portal_readable(key));
--> statement-breakpoint

-- ===== 3. An enrolment ends only with its roster places closed ==================================
CREATE FUNCTION enrolment_roster_closed_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
  v_end date;
BEGIN
  -- Deferred: judge the row as it is at commit (it may have changed again, or gone).
  SELECT e.status, e.end_date INTO v_status, v_end
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.id;
  IF NOT FOUND OR v_status = 'active' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.class_enrolment ce
     WHERE ce.tenant_id = NEW.tenant_id AND ce.enrolment_id = NEW.id
       AND (ce.left_on IS NULL OR (v_end IS NOT NULL AND ce.left_on > v_end))
  ) THEN
    RAISE EXCEPTION 'an enrolment is finished or cancelled only after its class places are closed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_roster_open';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION enrolment_roster_closed_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enrolment_roster_closed
  AFTER UPDATE OF status ON enrolment
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status <> 'active')
  EXECUTE FUNCTION enrolment_roster_closed_guard();
