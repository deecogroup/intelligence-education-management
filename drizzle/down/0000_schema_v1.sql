-- Rollback of 0000_schema_v1. Destroys all data in these tables; applied by `pnpm db:rollback`.
DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS tenant_setting;
DROP TABLE IF EXISTS user_branch;
DROP TABLE IF EXISTS app_user;
DROP TABLE IF EXISTS branch;
DROP TABLE IF EXISTS tenant_domain;
DROP TABLE IF EXISTS tenant;
