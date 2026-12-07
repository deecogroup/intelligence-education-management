-- Rollback of 0002_resolve_tenant. Applied by `pnpm db:rollback` as the owner role.
-- Restores the 0001 state: the app reads tenant_domain directly.
DROP FUNCTION IF EXISTS resolve_tenant(text);
GRANT SELECT ON tenant_domain TO iem_app;
