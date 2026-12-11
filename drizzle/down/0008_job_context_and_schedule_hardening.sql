-- Rollback of 0008_job_context_and_schedule_hardening. Applied by `pnpm db:rollback` as the
-- owner role. Restores the 0004/0005 definitions this migration replaced (sign-in policies with
-- "no user in context", planner-written busy slots with a SECURITY INVOKER sync trigger, the
-- taught-session rules of 0005, attendance_guard without the not-found check), then drops the
-- new functions and the CHECK. No data is lost.

-- #50: message_send_log policies as in 0007_message_send_log.
DROP POLICY message_send_log_select ON message_send_log;
CREATE POLICY message_send_log_select ON message_send_log FOR SELECT
  USING (tenant_id = app_current_tenant_id() AND app_current_role() = 'owner');
DROP POLICY message_send_log_insert ON message_send_log;
CREATE POLICY message_send_log_insert ON message_send_log FOR INSERT
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_current_user_id() IS NULL);

-- #56: attendance_guard as in 0005.
CREATE OR REPLACE FUNCTION attendance_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  v_day date;
  v_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := public.app_current_user_id();
    NEW.recorded_at := now();
    NEW.updated_by := public.app_current_user_id();
    SELECT (s.starts_at AT TIME ZONE t.time_zone)::date, s.status INTO v_day, v_status
      FROM public.class_session s JOIN public.tenant t ON t.id = s.tenant_id
      WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF FOUND THEN
      IF v_status = 'cancelled' THEN
        RAISE EXCEPTION 'attendance cannot be taken for a cancelled session'
          USING ERRCODE = 'check_violation';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.class_enrolment ce
        WHERE ce.tenant_id = NEW.tenant_id AND ce.id = NEW.class_enrolment_id
          AND ce.joined_on <= v_day AND (ce.left_on IS NULL OR ce.left_on >= v_day)
      ) THEN
        RAISE EXCEPTION 'the student is not on the roster of this session'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSE
    NEW.recorded_by := OLD.recorded_by;
    NEW.recorded_at := OLD.recorded_at;
    NEW.updated_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION attendance_guard() FROM PUBLIC;

-- #56: taught sessions as in 0005.
DROP TRIGGER IF EXISTS class_session_delete_guard ON class_session;
DROP FUNCTION IF EXISTS class_session_delete_guard();
DROP POLICY IF EXISTS class_session_taught_delete ON class_session;
CREATE OR REPLACE FUNCTION class_session_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND public.app_current_role() = 'teacher' THEN
    IF (to_jsonb(NEW) - 'status' - 'taught_at' - 'updated_at' - 'version')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'taught_at' - 'updated_at' - 'version')
       OR (NEW.status IS DISTINCT FROM OLD.status
           AND NOT (NEW.status = 'taught' AND OLD.status IN ('scheduled', 'moved'))) THEN
      RAISE EXCEPTION 'a teacher may only mark their own session as taught'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = OLD.status THEN
      NEW.taught_at := OLD.taught_at;
    ELSE
      NEW.taught_at := now();
    END IF;
  ELSIF NEW.status = 'taught' THEN
    IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'taught' THEN
      NEW.taught_at := coalesce(NEW.taught_at, now());
    END IF;
  ELSE
    NEW.taught_at := NULL;
  END IF;

  IF NEW.teacher_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id
          OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher_branch tb
                     WHERE tb.tenant_id = NEW.tenant_id AND tb.teacher_id = NEW.teacher_id
                       AND tb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the teacher does not teach at this branch'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.substitute_teacher_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.substitute_teacher_id IS DISTINCT FROM OLD.substitute_teacher_id
          OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher_branch tb
                     WHERE tb.tenant_id = NEW.tenant_id AND tb.teacher_id = NEW.substitute_teacher_id
                       AND tb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the substitute does not teach at this branch'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION class_session_guard() FROM PUBLIC;

-- #56: busy slots written by planners again, trigger SECURITY INVOKER (0005).
CREATE OR REPLACE FUNCTION class_session_busy_sync() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_teacher uuid;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.starts_at = OLD.starts_at AND NEW.ends_at = OLD.ends_at
     AND NEW.branch_id = OLD.branch_id
     AND coalesce(NEW.substitute_teacher_id, NEW.teacher_id)
         IS NOT DISTINCT FROM coalesce(OLD.substitute_teacher_id, OLD.teacher_id)
     AND (NEW.status = 'cancelled') = (OLD.status = 'cancelled') THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM public.teacher_busy_slot b
    WHERE b.tenant_id = OLD.tenant_id AND b.source_type = 'class_session' AND b.source_id = OLD.id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_teacher := coalesce(NEW.substitute_teacher_id, NEW.teacher_id);
    IF v_teacher IS NOT NULL AND NEW.status <> 'cancelled' THEN
      INSERT INTO public.teacher_busy_slot
        (tenant_id, teacher_id, branch_id, starts_at, ends_at, source_type, source_id)
      VALUES (NEW.tenant_id, v_teacher, NEW.branch_id, NEW.starts_at, NEW.ends_at, 'class_session', NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
ALTER FUNCTION class_session_busy_sync() SECURITY INVOKER;
ALTER FUNCTION class_session_busy_sync() RESET search_path;
REVOKE ALL ON FUNCTION class_session_busy_sync() FROM PUBLIC;
DROP POLICY IF EXISTS busy_slot_sync_delete ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_sync_insert ON teacher_busy_slot;
CREATE POLICY busy_slot_insert ON teacher_busy_slot FOR INSERT
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
CREATE POLICY busy_slot_update ON teacher_busy_slot FOR UPDATE
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
CREATE POLICY busy_slot_delete ON teacher_busy_slot FOR DELETE
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
CREATE POLICY busy_slot_plan_insert ON teacher_busy_slot AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_plan_schedule());
CREATE POLICY busy_slot_plan_update ON teacher_busy_slot AS RESTRICTIVE FOR UPDATE
  USING (app_can_plan_schedule())
  WITH CHECK (app_can_plan_schedule());
CREATE POLICY busy_slot_plan_delete ON teacher_busy_slot AS RESTRICTIVE FOR DELETE
  USING (app_can_plan_schedule());
GRANT INSERT, UPDATE, DELETE ON teacher_busy_slot TO iem_app;

-- #50: tenant fan-out.
REVOKE ALL ON FUNCTION app_active_tenant_ids() FROM iem_app;
DROP FUNCTION IF EXISTS app_active_tenant_ids();

-- #50: sign-in policies with "no user in context" (0004; the portal link policy as in 0005).
DROP POLICY IF EXISTS restricted_portal_identity ON portal_account_student;
CREATE POLICY restricted_portal_identity ON portal_account_student AS RESTRICTIVE
  USING (app_current_role() IS NULL OR (app_can_see_student_records() AND EXISTS (
           SELECT 1 FROM student s
           WHERE s.tenant_id = portal_account_student.tenant_id AND s.id = portal_account_student.student_id)))
  WITH CHECK (app_can_see_student_records()
           AND EXISTS (SELECT 1 FROM student s
                       WHERE s.tenant_id = portal_account_student.tenant_id
                         AND s.id = portal_account_student.student_id)
           AND EXISTS (SELECT 1 FROM portal_account pa
                       WHERE pa.tenant_id = portal_account_student.tenant_id
                         AND pa.id = portal_account_student.portal_account_id
                         AND (pa.student_id = portal_account_student.student_id
                              OR (pa.guardian_id IS NOT NULL AND EXISTS (
                                    SELECT 1 FROM student_guardian sg
                                    WHERE sg.tenant_id = pa.tenant_id
                                      AND sg.guardian_id = pa.guardian_id
                                      AND sg.student_id = portal_account_student.student_id)))));
DROP POLICY IF EXISTS restricted_portal_identity ON portal_account;
CREATE POLICY restricted_portal_identity ON portal_account AS RESTRICTIVE
  USING (app_current_role() IS NULL OR (app_can_see_student_records() AND (
           (student_id IS NOT NULL AND EXISTS (SELECT 1 FROM student s
              WHERE s.tenant_id = portal_account.tenant_id AND s.id = portal_account.student_id))
           OR (guardian_id IS NOT NULL AND EXISTS (SELECT 1 FROM guardian g
              WHERE g.tenant_id = portal_account.tenant_id AND g.id = portal_account.guardian_id)))))
  WITH CHECK (app_current_role() IS NULL OR (app_can_see_student_records() AND (
           (student_id IS NOT NULL AND EXISTS (SELECT 1 FROM student s
              WHERE s.tenant_id = portal_account.tenant_id AND s.id = portal_account.student_id))
           OR (guardian_id IS NOT NULL AND EXISTS (SELECT 1 FROM guardian g
              WHERE g.tenant_id = portal_account.tenant_id AND g.id = portal_account.guardian_id)))));
-- login_attempt: back to the tenant-only policies of 0006_auth_sessions.
DROP POLICY IF EXISTS login_attempt_anonymous_only ON login_attempt;
DROP POLICY IF EXISTS session_own_update ON session;
CREATE POLICY session_own_update ON session AS RESTRICTIVE FOR UPDATE
  USING (app_current_user_id() IS NULL OR user_id = app_current_user_id())
  WITH CHECK (app_current_user_id() IS NULL OR user_id = app_current_user_id());
DROP POLICY IF EXISTS session_own_insert ON session;
CREATE POLICY session_own_insert ON session AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_current_user_id() IS NULL OR user_id = app_current_user_id());
DROP POLICY IF EXISTS session_own_delete ON session;
CREATE POLICY session_own_delete ON session AS RESTRICTIVE FOR DELETE
  USING (app_current_user_id() IS NULL OR user_id = app_current_user_id()
         OR (app_current_role() = 'owner' AND user_id IS NOT NULL));
DROP POLICY IF EXISTS session_own_select ON session;
CREATE POLICY session_own_select ON session AS RESTRICTIVE FOR SELECT
  USING (app_current_user_id() IS NULL OR user_id = app_current_user_id()
         OR (app_current_role() = 'owner' AND user_id IS NOT NULL));
DROP POLICY IF EXISTS one_time_code_pre_sign_in ON one_time_code;
CREATE POLICY one_time_code_pre_sign_in ON one_time_code AS RESTRICTIVE
  USING (app_current_user_id() IS NULL)
  WITH CHECK (app_current_user_id() IS NULL);
DROP POLICY IF EXISTS restricted_credential ON user_credential;
CREATE POLICY restricted_credential ON user_credential AS RESTRICTIVE
  USING (app_current_user_id() IS NULL OR user_id = app_current_user_id())
  WITH CHECK (app_current_user_id() IS NULL OR user_id = app_current_user_id());

CREATE OR REPLACE FUNCTION app_branch_allowed(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT p_branch_id = ANY (public.app_current_branch_ids()) $$;

REVOKE ALL ON FUNCTION app_current_actor_type() FROM iem_app;
DROP FUNCTION IF EXISTS app_current_actor_type();

ALTER TABLE class_session DROP CONSTRAINT IF EXISTS class_session_taught_at_check;
