-- Rollback of 0004_auth_sessions. Applied by `pnpm db:rollback` as the owner role.
-- Drops all sessions (everyone is signed out) and all login attempts.
REVOKE ALL ON "login_attempt", "session" FROM iem_app;
DROP POLICY IF EXISTS login_attempt_delete ON "login_attempt";
DROP POLICY IF EXISTS login_attempt_insert ON "login_attempt";
DROP POLICY IF EXISTS login_attempt_select ON "login_attempt";
DROP POLICY IF EXISTS tenant_isolation ON "session";
DROP TABLE IF EXISTS "login_attempt";
DROP TABLE IF EXISTS "session";
ALTER TABLE "app_user" DROP CONSTRAINT IF EXISTS "app_user_disabled_at_check";
ALTER TABLE "app_user" DROP COLUMN IF EXISTS "disabled_at";
ALTER TABLE "app_user" DROP COLUMN IF EXISTS "password_changed_at";
