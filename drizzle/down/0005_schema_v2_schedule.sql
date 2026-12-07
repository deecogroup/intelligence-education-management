-- Rollback of 0005_schema_v2_schedule. Destroys all data in the schedule tables; applied by
-- `pnpm db:rollback` as the owner role. Grants are revoked and policies dropped explicitly
-- (ADR 0006 §1), then the 0004 definitions changed by 0005 are restored (the xmin-based
-- app_xact_wrote and its callers, the portal link policy, the student policy's role), and the
-- new tables, functions and columns are dropped.
REVOKE ALL ON attendance, class_enrolment, teacher_busy_slot, class_session, class_pattern,
  class, teacher_branch, teacher, holiday, room FROM iem_app;

DROP POLICY IF EXISTS attendance_delete ON attendance;
DROP POLICY IF EXISTS attendance_insert ON attendance;
DROP POLICY IF EXISTS attendance_select ON attendance;
DROP POLICY IF EXISTS attendance_update ON attendance;
DROP POLICY IF EXISTS tenant_branch_isolation ON attendance;
DROP POLICY IF EXISTS class_enrolment_not_teacher ON class_enrolment;
DROP POLICY IF EXISTS class_enrolment_plan_delete ON class_enrolment;
DROP POLICY IF EXISTS class_enrolment_plan_insert ON class_enrolment;
DROP POLICY IF EXISTS class_enrolment_plan_update ON class_enrolment;
DROP POLICY IF EXISTS tenant_branch_isolation ON class_enrolment;
DROP POLICY IF EXISTS busy_slot_delete ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_insert ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_plan_delete ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_plan_insert ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_plan_update ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_select ON teacher_busy_slot;
DROP POLICY IF EXISTS busy_slot_update ON teacher_busy_slot;
DROP POLICY IF EXISTS class_pattern_plan_delete ON class_pattern;
DROP POLICY IF EXISTS class_pattern_plan_insert ON class_pattern;
DROP POLICY IF EXISTS class_pattern_plan_update ON class_pattern;
DROP POLICY IF EXISTS class_pattern_visible_class ON class_pattern;
DROP POLICY IF EXISTS tenant_branch_isolation ON class_pattern;
DROP POLICY IF EXISTS class_plan_delete ON class;
DROP POLICY IF EXISTS class_plan_insert ON class;
DROP POLICY IF EXISTS class_plan_update ON class;
DROP POLICY IF EXISTS class_teacher_select ON class;
DROP POLICY IF EXISTS tenant_branch_isolation ON class;
DROP POLICY IF EXISTS class_session_plan_delete ON class_session;
DROP POLICY IF EXISTS class_session_plan_insert ON class_session;
DROP POLICY IF EXISTS class_session_plan_update ON class_session;
DROP POLICY IF EXISTS class_session_teacher_select ON class_session;
DROP POLICY IF EXISTS tenant_branch_isolation ON class_session;
DROP POLICY IF EXISTS teacher_branch_manage_delete ON teacher_branch;
DROP POLICY IF EXISTS teacher_branch_manage_insert ON teacher_branch;
DROP POLICY IF EXISTS tenant_isolation ON teacher_branch;
DROP POLICY IF EXISTS teacher_manage_delete ON teacher;
DROP POLICY IF EXISTS teacher_manage_insert ON teacher;
DROP POLICY IF EXISTS teacher_manage_update ON teacher;
DROP POLICY IF EXISTS tenant_isolation ON teacher;
DROP POLICY IF EXISTS holiday_write_delete ON holiday;
DROP POLICY IF EXISTS holiday_write_insert ON holiday;
DROP POLICY IF EXISTS holiday_write_update ON holiday;
DROP POLICY IF EXISTS tenant_isolation ON holiday;
DROP POLICY IF EXISTS room_manage_delete ON room;
DROP POLICY IF EXISTS room_manage_insert ON room;
DROP POLICY IF EXISTS room_manage_update ON room;
DROP POLICY IF EXISTS tenant_branch_isolation ON room;

-- Triggers 0005 put on tables that stay.
DROP TRIGGER IF EXISTS app_user_teacher_role_guard ON app_user;
DROP TRIGGER IF EXISTS guardian_stamp_write_xact ON guardian;
DROP TRIGGER IF EXISTS course_stamp_write_xact ON course;
DROP TRIGGER IF EXISTS import_job_stamp_write_xact ON import_job;

-- 0004 definitions restored.
ALTER POLICY restricted_student_records ON student TO PUBLIC;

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
                         AND pa.id = portal_account_student.portal_account_id));;

DROP POLICY IF EXISTS restricted_student_records_delete ON enrolment;
CREATE FUNCTION app_xact_wrote(p_xmin xid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(p_xmin = pg_current_xact_id_if_assigned()::xid, false) $$;
REVOKE ALL ON FUNCTION app_xact_wrote(xid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_xact_wrote(xid) TO iem_app;
CREATE OR REPLACE FUNCTION import_job_status_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_same_xact boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'undone' THEN
      RAISE EXCEPTION 'only a committed import job can be undone'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'committed' THEN
      NEW.committed_at := now();
      NEW.committed_by := public.app_current_user_id();
    END IF;
    RETURN NEW;
  END IF;

  SELECT public.app_xact_wrote(j.xmin) INTO v_same_xact
    FROM public.import_job j WHERE j.tenant_id = OLD.tenant_id AND j.id = OLD.id;
  v_same_xact := coalesce(v_same_xact, false);

  IF OLD.status = 'undone' THEN
    IF NEW.status <> 'undone' OR NOT v_same_xact THEN
      RAISE EXCEPTION 'an undone import job cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'committed' THEN
    IF NEW.status = 'undone' THEN
      IF public.app_current_role() IS NULL
         OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'sales') THEN
        RAISE EXCEPTION 'only the owner, a branch manager or sales may undo an import'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF (to_jsonb(NEW) - 'status' - 'undone_at' - 'undone_by' - 'updated_at')
         IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'undone_at' - 'undone_by' - 'updated_at') THEN
        RAISE EXCEPTION 'undoing an import changes only its status'
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.undone_at := now();
      NEW.undone_by := public.app_current_user_id();
    ELSIF NEW.status <> 'committed' OR NOT v_same_xact THEN
      RAISE EXCEPTION 'a committed import job can only be undone'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status = 'undone' THEN
    RAISE EXCEPTION 'only a committed import job can be undone'
      USING ERRCODE = 'check_violation';
  ELSIF NEW.status = 'committed' THEN
    NEW.committed_at := now();
    NEW.committed_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE FUNCTION enrolment_import_job_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.source = 'import' AND NOT EXISTS (
    SELECT 1 FROM public.import_job j
    WHERE j.tenant_id = NEW.tenant_id AND j.id = NEW.import_job_id AND j.branch_id = NEW.branch_id
      AND j.status = 'committed' AND public.app_xact_wrote(j.xmin)
  ) THEN
    RAISE EXCEPTION 'an imported enrolment must be written by its import job, committed in this transaction at the same branch'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE OR REPLACE FUNCTION app_can_see_unlinked_guardian(p_guardian_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT public.app_guardian_is_unlinked(p_guardian_id)
          AND (public.app_current_role() = 'owner'
               OR NOT EXISTS (SELECT 1 FROM public.guardian g
                              WHERE g.tenant_id = public.app_current_tenant_id()
                                AND g.id = p_guardian_id
                                AND NOT public.app_xact_wrote(g.xmin))) $$;
CREATE OR REPLACE FUNCTION app_can_manage_course(p_course_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(
          public.app_current_role() = 'owner'
          OR (public.app_current_role() = 'branch_manager'
              AND NOT EXISTS (
                SELECT 1 FROM public.course_branch cb
                WHERE cb.tenant_id = public.app_current_tenant_id() AND cb.course_id = p_course_id
                  AND NOT coalesce(public.app_branch_allowed(cb.branch_id), false))
              AND (EXISTS (
                     SELECT 1 FROM public.course_branch cb
                     WHERE cb.tenant_id = public.app_current_tenant_id() AND cb.course_id = p_course_id)
                   OR NOT EXISTS (
                     SELECT 1 FROM public.course c
                     WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_course_id
                       AND NOT public.app_xact_wrote(c.xmin)))),
          false) $$;
CREATE POLICY restricted_student_records_delete ON enrolment AS RESTRICTIVE FOR DELETE
  USING (app_can_see_student_records()
         AND (app_current_role() = 'owner'
              OR (source = 'import'
                  AND EXISTS (SELECT 1 FROM import_job j
                              WHERE j.tenant_id = enrolment.tenant_id AND j.id = enrolment.import_job_id
                                AND j.branch_id = enrolment.branch_id AND j.status = 'undone'
                                AND app_xact_wrote(j.xmin))
                  AND (SELECT max(p.revision) FROM enrolment_price p
                       WHERE p.tenant_id = enrolment.tenant_id AND p.enrolment_id = enrolment.id) = 1)));;
DROP FUNCTION IF EXISTS app_xact_wrote(xid8);
DROP FUNCTION IF EXISTS app_stamp_write_xact();

DROP TABLE IF EXISTS attendance;
DROP TABLE IF EXISTS class_enrolment;
DROP TABLE IF EXISTS teacher_busy_slot;
DROP TABLE IF EXISTS class_session;
DROP TABLE IF EXISTS class_pattern;
DROP TABLE IF EXISTS class;
DROP TABLE IF EXISTS teacher_branch;
DROP TABLE IF EXISTS teacher;
DROP TABLE IF EXISTS holiday;
DROP TABLE IF EXISTS room;

DROP FUNCTION IF EXISTS app_teacher_timetable(uuid, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS app_session_roster(uuid);
DROP FUNCTION IF EXISTS attendance_guard();
DROP FUNCTION IF EXISTS class_enrolment_course_guard();
DROP FUNCTION IF EXISTS class_pattern_time_zone_guard();
DROP FUNCTION IF EXISTS class_guard();
DROP FUNCTION IF EXISTS class_session_busy_sync();
DROP FUNCTION IF EXISTS class_session_guard();
DROP FUNCTION IF EXISTS app_user_teacher_role_guard();
DROP FUNCTION IF EXISTS teacher_app_user_guard();
DROP FUNCTION IF EXISTS app_can_manage_teacher(uuid);
DROP FUNCTION IF EXISTS app_can_write_holiday(uuid);
DROP FUNCTION IF EXISTS app_can_plan_schedule();
DROP FUNCTION IF EXISTS app_current_teacher_id();

ALTER TABLE enrolment DROP CONSTRAINT IF EXISTS enrolment_tenant_id_id_branch_id_student_id_key;
ALTER TABLE import_job DROP COLUMN IF EXISTS last_write_xact;
ALTER TABLE guardian DROP COLUMN IF EXISTS last_write_xact;
ALTER TABLE course DROP COLUMN IF EXISTS last_write_xact;
