-- Rollback of 0006_auth_sessions. Applied by `pnpm db:rollback` as the owner role.
-- Drops all login attempts; sessions stay (the table belongs to 0004_schema_v2_records).
REVOKE ALL ON "login_attempt" FROM iem_app;
DROP POLICY IF EXISTS login_attempt_delete ON "login_attempt";
DROP POLICY IF EXISTS login_attempt_insert ON "login_attempt";
DROP POLICY IF EXISTS login_attempt_select ON "login_attempt";
DROP TABLE IF EXISTS "login_attempt";
REVOKE UPDATE (last_seen_at, idle_expires_at) ON "session" FROM iem_app;
GRANT UPDATE ON "session" TO iem_app;
ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_user_agent_check";
ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_token_hash_check";
