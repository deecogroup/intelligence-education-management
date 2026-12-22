-- Rollback of 0156_portal_sign_in_index. Applied by `pnpm db:rollback` as the owner role.
-- Drops the partial index on portal sign-in audit entries (#158). No data is touched; the owner
-- overview's portal sign-ins read still works without it, only slower.
DROP INDEX IF EXISTS "audit_log_tenant_portal_sign_in_idx";
