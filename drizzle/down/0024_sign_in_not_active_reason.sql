-- Rollback of 0024_sign_in_not_active_reason. Applied by `pnpm db:rollback` as the owner role.
-- Restores the pre-0024 login_attempt_reason_check. Existing login_attempt rows with
-- 'account_not_active' are rewritten to 'account_disabled', which is what sign-in recorded for
-- invited users before 0024, so the rate-limit counts (failures only) are unchanged. This loses
-- only the invited/disabled distinction on recent attempts (normally at most 30 days old, once
-- the cleanup job runs).
-- audit_log is not touched: audit history is never rewritten, and its metadata has no database
-- CHECK on the reason, so auth.sign_in_failed entries keep 'account_not_active'.
-- FORCE RLS applies to the owner too; lifted for the rewrite only (same transaction).
ALTER TABLE "login_attempt" NO FORCE ROW LEVEL SECURITY;
UPDATE "login_attempt" SET "reason" = 'account_disabled' WHERE "reason" = 'account_not_active';
ALTER TABLE "login_attempt" FORCE ROW LEVEL SECURITY;
ALTER TABLE "login_attempt" DROP CONSTRAINT IF EXISTS "login_attempt_reason_check";
ALTER TABLE "login_attempt" ADD CONSTRAINT "login_attempt_reason_check" CHECK ("login_attempt"."reason" in ('unknown_account', 'wrong_password', 'account_disabled', 'rate_limited', 'invalid_code', 'code_expired'));
