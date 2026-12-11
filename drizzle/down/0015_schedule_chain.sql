-- Rollback of 0015_schedule_chain. Applied by `pnpm db:rollback` as the owner role.
-- Restores the 0005/0008 policies, guards and roster function, drops the attendance window
-- helpers, the owner-only tenant_setting write policies, app_class_roster, the portal timetable
-- functions and their read policies, the roster overlap and reopen checks, the two unique keys
-- and teacher.display_name (display names are lost; everything else is
-- reconstructible), and restores the 0013 list of audit actions. Refuses to run while
-- audit_log holds entries with an action added by 0015: audit history is never deleted or
-- rewritten, so such entries must be exported and removed by hand (an owner decision) first.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected')) THEN
    RAISE EXCEPTION 'audit_log has entries with actions added by 0015 (room.*, holiday.*, teacher.*, class.*, attendance.*); remove them by hand before rolling back 0015';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- #44 portal timetable
REVOKE ALL ON FUNCTION app_portal_children(uuid), app_portal_student_classes(uuid, uuid),
  app_portal_student_sessions(uuid, uuid, integer) FROM iem_app;
DROP FUNCTION IF EXISTS app_portal_student_sessions(uuid, uuid, integer);
DROP FUNCTION IF EXISTS app_portal_student_classes(uuid, uuid);
DROP FUNCTION IF EXISTS app_portal_children(uuid);
DROP POLICY IF EXISTS room_portal_read ON room;
DROP POLICY IF EXISTS class_enrolment_portal_read ON class_enrolment;
DROP POLICY IF EXISTS class_session_portal_read ON class_session;
DROP POLICY IF EXISTS class_portal_read ON class;

-- #39/#41 rosters
REVOKE ALL ON FUNCTION app_class_roster(uuid, date) FROM iem_app;
DROP FUNCTION IF EXISTS app_class_roster(uuid, date);
CREATE OR REPLACE FUNCTION app_session_roster(p_class_session_id uuid)
  RETURNS TABLE (class_enrolment_id uuid, student_id uuid, student_code text, full_name text, tag text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT ce.id, st.id, st.student_code, st.full_name, ce.tag
        FROM public.class_session s
        JOIN public.tenant t ON t.id = s.tenant_id
        JOIN public.class_enrolment ce
          ON ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
        JOIN public.student st ON st.tenant_id = ce.tenant_id AND st.id = ce.student_id
        WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id
          AND (public.app_can_see_student_records() OR public.app_current_role() = 'teacher')
        ORDER BY st.full_name, st.student_code $$;

-- #41 tenant settings: writable by every actor of the tenant again (0001)
DROP POLICY IF EXISTS tenant_setting_owner_delete ON tenant_setting;
DROP POLICY IF EXISTS tenant_setting_owner_update ON tenant_setting;
DROP POLICY IF EXISTS tenant_setting_owner_insert ON tenant_setting;

-- #41 attendance window (policies first: they call the helpers)
CREATE OR REPLACE FUNCTION class_session_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_role text := public.app_current_role();
BEGIN
  IF TG_OP = 'UPDATE' AND v_role = 'teacher' THEN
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
  ELSE
    IF NOT coalesce(v_role IN ('owner', 'branch_manager'), false)
       AND ((TG_OP = 'INSERT' AND NEW.status = 'taught')
            OR (TG_OP = 'UPDATE' AND (OLD.status = 'taught' OR NEW.status = 'taught'))) THEN
      RAISE EXCEPTION 'only the session''s teacher, the owner or a branch manager may mark a session taught, and only the owner or a branch manager may change a taught session'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'taught' THEN
      IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'taught' THEN
        NEW.taught_at := coalesce(NEW.taught_at, now());
      END IF;
    ELSE
      NEW.taught_at := NULL;
    END IF;
  END IF;

  IF NEW.taught_at < NEW.starts_at THEN
    RAISE EXCEPTION 'a session cannot be taught before it starts'
      USING ERRCODE = 'check_violation';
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

DROP POLICY attendance_select ON attendance;
DROP POLICY attendance_insert ON attendance;
DROP POLICY attendance_update ON attendance;
CREATE POLICY attendance_select ON attendance AS RESTRICTIVE FOR SELECT
  USING (app_can_see_student_records()
         OR (app_current_role() = 'teacher' AND EXISTS (
               SELECT 1 FROM class_session s
               WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                 AND app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id))));
CREATE POLICY attendance_insert ON attendance AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
              OR (app_current_role() = 'teacher' AND EXISTS (
                    SELECT 1 FROM class_session s
                    WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                      AND coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id())));
CREATE POLICY attendance_update ON attendance AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
         OR (app_current_role() = 'teacher' AND EXISTS (
               SELECT 1 FROM class_session s
               WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                 AND coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id())))
  WITH CHECK (coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
              OR (app_current_role() = 'teacher' AND EXISTS (
                    SELECT 1 FROM class_session s
                    WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                      AND coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id())));
REVOKE ALL ON FUNCTION app_setting_int(text, integer, integer, integer), app_attendance_window(timestamptz),
  app_attendance_teacher_may_write(uuid) FROM iem_app;
DROP FUNCTION IF EXISTS app_attendance_teacher_may_write(uuid);
DROP FUNCTION IF EXISTS app_attendance_window(timestamptz);
DROP FUNCTION IF EXISTS app_setting_int(text, integer, integer, integer);

-- #39 roster guard (back to AFTER INSERT, course check only)
DROP TRIGGER class_enrolment_course_guard ON class_enrolment;
CREATE OR REPLACE FUNCTION class_enrolment_course_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.enrolment e
    JOIN public.class c ON c.tenant_id = e.tenant_id AND c.course_id = e.course_id
    WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND c.id = NEW.class_id
  ) THEN
    RAISE EXCEPTION 'a student joins a class of the course they are enrolled in'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER class_enrolment_course_guard
  AFTER INSERT ON class_enrolment
  FOR EACH ROW EXECUTE FUNCTION class_enrolment_course_guard();

-- #36/#37 class guard
DROP TRIGGER class_guard ON class;
CREATE OR REPLACE FUNCTION class_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.course_id IS DISTINCT FROM OLD.course_id
      OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.course_branch cb
                     WHERE cb.tenant_id = NEW.tenant_id AND cb.course_id = NEW.course_id
                       AND cb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the course is not offered at this branch'
      USING ERRCODE = 'check_violation';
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
  RETURN NULL;
END
$$;
CREATE TRIGGER class_guard
  AFTER INSERT OR UPDATE OF course_id, branch_id, teacher_id ON class
  FOR EACH ROW EXECUTE FUNCTION class_guard();

-- #36 teacher branches
DROP POLICY teacher_branch_manage_insert ON teacher_branch;
DROP POLICY teacher_branch_manage_delete ON teacher_branch;
CREATE POLICY teacher_branch_manage_insert ON teacher_branch AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_manage_teacher(branch_id));
CREATE POLICY teacher_branch_manage_delete ON teacher_branch AS RESTRICTIVE FOR DELETE
  USING (app_can_manage_teacher(branch_id));

-- Generated part
ALTER TABLE "teacher" DROP CONSTRAINT IF EXISTS "teacher_display_name_check";
ALTER TABLE "class_session" DROP CONSTRAINT IF EXISTS "class_session_tenant_class_starts_key";
DROP INDEX IF EXISTS "class_enrolment_tenant_enrolment_open_key";
ALTER TABLE "teacher" DROP COLUMN IF EXISTS "display_name";
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached'));
