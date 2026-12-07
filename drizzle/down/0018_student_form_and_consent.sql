-- Rollback of 0018_student_form_and_consent. Applied by `pnpm db:rollback` as the owner role.
-- Drops the student-records write policies and app_can_write_student_records(), the
-- student.lead_source column (its values are lost) and restores the 0016 list of audit actions.
-- Refuses to run while audit_log holds entries with the 0018 actions: audit history is never
-- deleted or rewritten, so such entries must be exported and removed by hand (an owner
-- decision) before rolling back.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked',
      'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded')) THEN
    RAISE EXCEPTION 'audit_log has entries with 0018 actions; remove them by hand before rolling back 0018';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS student_records_insert ON consent_record;
DROP POLICY IF EXISTS student_records_delete ON student_guardian;
DROP POLICY IF EXISTS student_records_update ON student_guardian;
DROP POLICY IF EXISTS student_records_insert ON student_guardian;
DROP POLICY IF EXISTS student_records_delete ON guardian;
DROP POLICY IF EXISTS student_records_update ON guardian;
DROP POLICY IF EXISTS student_records_insert ON guardian;
DROP POLICY IF EXISTS student_records_delete ON student;
DROP POLICY IF EXISTS student_records_update ON student;
DROP POLICY IF EXISTS student_records_insert ON student;
REVOKE ALL ON FUNCTION app_can_write_student_records() FROM iem_app;
DROP FUNCTION IF EXISTS app_can_write_student_records();
ALTER TABLE "student" DROP COLUMN IF EXISTS "lead_source";
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed'));
