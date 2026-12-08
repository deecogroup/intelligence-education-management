-- Rollback of 0027_lesson_report_save. Applied by `pnpm db:rollback` as the owner role. Drops
-- the lesson_report_lock_plan and lesson_report_relink triggers, lesson_report_relink() and
-- app_lesson_report_prefill(), restores lesson_report_guard() of 0022 (no taught check) and the
-- audit action list of 0026. Links written by the re-link stay as they are (valid links of
-- 0026; nothing to undo). Refuses while audit_log holds lesson_report.saved or
-- lesson_report.corrected entries: audit history is never deleted or rewritten.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('lesson_report.saved', 'lesson_report.corrected')) THEN
    RAISE EXCEPTION 'audit_log has lesson_report.saved or lesson_report.corrected entries; remove them by hand before rolling back 0027';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked'));
DROP FUNCTION IF EXISTS app_lesson_report_prefill(uuid);
DROP TRIGGER IF EXISTS lesson_report_relink ON lesson_report;
DROP TRIGGER IF EXISTS lesson_report_lock_plan ON lesson_report;
DROP FUNCTION IF EXISTS lesson_report_relink();
CREATE OR REPLACE FUNCTION lesson_report_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_status text;
  v_course uuid;
BEGIN
  NEW.saved_by := public.app_current_user_id();
  NEW.saved_at := now();
  IF TG_OP = 'INSERT'
     OR (NEW.syllabus_lesson_id IS NOT NULL AND NEW.syllabus_lesson_id IS DISTINCT FROM OLD.syllabus_lesson_id) THEN
    SELECT s.status, c.course_id INTO v_status, v_course
      FROM public.class_session s
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the session of this lesson report was not found'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' AND v_status = 'cancelled' THEN
      RAISE EXCEPTION 'a cancelled session has no lesson report'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.syllabus_lesson_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.syllabus_lesson l
                       WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.syllabus_lesson_id
                         AND l.course_id = v_course) THEN
      RAISE EXCEPTION 'the syllabus lesson is not part of the syllabus of this class''s course'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
