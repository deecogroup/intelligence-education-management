-- Rollback of 0014_student_list_and_profile. Applied by `pnpm db:rollback` as the owner role.
-- Drops app_fold_text(), restores student_tenant_name_idx without id and the list of audit
-- actions as 0015_schedule_chain left it (0014 merged after 0015 and runs after it in the
-- journal). Refuses to run while
-- audit_log holds student.list_viewed or student.viewed entries: audit history is never
-- deleted or rewritten, so such entries must be exported and removed by hand (an owner
-- decision) before rolling back.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('student.list_viewed', 'student.viewed')) THEN
    RAISE EXCEPTION 'audit_log has student.list_viewed or student.viewed entries; remove them by hand before rolling back 0014';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON FUNCTION app_fold_text(text) FROM iem_app;
DROP FUNCTION IF EXISTS app_fold_text(text);
DROP INDEX IF EXISTS "student_tenant_name_idx";
CREATE INDEX "student_tenant_name_idx" ON "student" USING btree ("tenant_id",lower("full_name"));
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected'));
