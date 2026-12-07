-- Rollback of 0011_import_check_functions. Applied by `pnpm db:rollback` as the owner role.
-- Drops the import check functions and restores the 0010 list of audit actions. Refuses to run
-- while audit_log holds import.* entries: audit history is never deleted or rewritten, so
-- such entries must be exported and removed by hand (an owner decision) before rolling back.
REVOKE ALL ON FUNCTION app_import_match_students(text[]), app_student_codes_taken(text[]) FROM iem_app;
DROP FUNCTION IF EXISTS app_import_match_students(text[]);
DROP FUNCTION IF EXISTS app_student_codes_taken(text[]);
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log"
             WHERE "action" IN ('import.uploaded', 'import.checked', 'import.error_file_downloaded')) THEN
    RAISE EXCEPTION 'audit_log has import.* entries; remove them by hand before rolling back 0011';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached'));
