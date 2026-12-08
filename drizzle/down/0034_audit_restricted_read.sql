-- Rollback of 0034_audit_restricted_read. Applied by `pnpm db:rollback` as the owner role.
-- Drops the restrictive read policy and its two functions; audit_log_select (tenant only, 0001)
-- is untouched, so every staff role of the tenant reads every entry again. No data involved.
DROP POLICY IF EXISTS audit_log_restricted_read ON audit_log;
DROP FUNCTION IF EXISTS app_can_read_audit_category(text, uuid);
DROP FUNCTION IF EXISTS app_audit_action_category(text);
