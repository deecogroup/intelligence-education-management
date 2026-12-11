-- Rollback of 0026_lessons_relinked. Applied by `pnpm db:rollback` as the owner role. Drops the
-- syllabus_lock_course_plan trigger, app_relink_course_lessons() and app_relink_class_lessons()
-- and restores the audit action list
-- of 0024 (0025 added none). Session links written by the functions stay as they are (valid
-- links of 0022; nothing to undo). Refuses while audit_log holds class.lessons_relinked
-- entries: audit history is never deleted or rewritten.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'class.lessons_relinked') THEN
    RAISE EXCEPTION 'audit_log has class.lessons_relinked entries; remove them by hand before rolling back 0026';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed'));
DROP FUNCTION IF EXISTS app_relink_course_lessons(uuid);
DROP FUNCTION IF EXISTS app_relink_class_lessons(uuid);
DROP TRIGGER IF EXISTS syllabus_lock_course_plan ON syllabus;
DROP FUNCTION IF EXISTS syllabus_lock_course_plan();
