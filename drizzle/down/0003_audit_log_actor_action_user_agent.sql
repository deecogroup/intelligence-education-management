-- Rollback of 0003_audit_log_actor_action_user_agent. Applied by `pnpm db:rollback` as the
-- owner role. Restores the 0002 state without losing entries: anonymous actors become `user`
-- with a null actor_user_id, and the user agent moves back into data.userAgent.
-- Rows the up migration deleted (action 'test.%', test-suite leftovers) are not restored.
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_actor_type_check";
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_actor_user_check";
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_user_agent_check";
-- FORCE RLS applies to the owner too; lifted for the data steps only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
UPDATE "audit_log" SET "actor_type" = 'user' WHERE "actor_type" = 'anonymous';
UPDATE "audit_log"
  SET "data" = coalesce("data", '{}'::jsonb) || jsonb_build_object('userAgent', "user_agent")
  WHERE "user_agent" IS NOT NULL;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" DROP COLUMN IF EXISTS "user_agent";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_type_check"
  CHECK ("audit_log"."actor_type" in ('user', 'system', 'platform'));
