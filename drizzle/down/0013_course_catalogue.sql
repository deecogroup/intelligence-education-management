-- Rollback of 0013_course_catalogue. Applied by `pnpm db:rollback` as the owner role.
-- Restores the 0012 list of audit actions. Refuses to run while audit_log holds
-- course.created, course.updated or course.fee_changed entries: audit history is never deleted
-- or rewritten, so such entries must be exported and removed by hand (an owner decision)
-- before rolling back. Nothing else to undo: 0013 changed no table, policy or function.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('course.created', 'course.updated', 'course.fee_changed')) THEN
    RAISE EXCEPTION 'audit_log has course.created, course.updated or course.fee_changed entries; remove them by hand before rolling back 0013';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached'));
