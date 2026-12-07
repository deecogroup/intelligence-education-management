-- Rollback of 0012_import_commit. Applied by `pnpm db:rollback` as the owner role.
-- Drops the import_row and student guards, app_next_student_codes and student_code_counter
-- (the next generated number is lost; codes already given stay on their students and are
-- skipped if numbering restarts, so nothing clashes) and restores the 0011 list of audit
-- actions. Refuses to run while audit_log holds import.committed or import.student_filled
-- entries: audit history is never deleted or rewritten, so such entries must be exported and
-- removed by hand (an owner decision) before rolling back.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('import.committed', 'import.student_filled')) THEN
    RAISE EXCEPTION 'audit_log has import.committed or import.student_filled entries; remove them by hand before rolling back 0012';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS import_row_result_guard ON import_row;
DROP FUNCTION IF EXISTS import_row_result_guard();
DROP TRIGGER IF EXISTS student_import_job_guard ON student;
DROP FUNCTION IF EXISTS student_import_job_guard();
REVOKE ALL ON FUNCTION app_next_student_codes(integer) FROM iem_app;
DROP FUNCTION IF EXISTS app_next_student_codes(integer);
DROP TABLE IF EXISTS "student_code_counter";
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached'));
