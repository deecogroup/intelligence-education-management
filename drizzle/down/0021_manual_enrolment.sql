-- Rollback of 0021_manual_enrolment. Applied by `pnpm db:rollback` as the owner role.
-- Drops enrolment_price_fee_guard (revision 1 of a manual enrolment is again unchecked against
-- the fee, an application-level rule) and the enrolment_records_insert policy (the accountant
-- may again insert enrolments), and restores the 0020 list of audit actions (0020 added none,
-- so it equals 0019's). Refuses to run while audit_log holds enrolment.created entries: audit
-- history is never deleted or rewritten, so such entries must be exported and removed by hand
-- (an owner decision) before rolling back.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'enrolment.created') THEN
    RAISE EXCEPTION 'audit_log has enrolment.created entries; remove them by hand before rolling back 0021';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS enrolment_price_fee_guard ON enrolment_price;
DROP FUNCTION IF EXISTS enrolment_price_fee_guard();
DROP POLICY IF EXISTS enrolment_records_insert ON enrolment;
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded'));
