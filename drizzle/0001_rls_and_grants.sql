-- Row-level security, request-context helpers and grants for schema v1 (issue #3).
-- Hand-written (drizzle-kit generate --custom). Rollback: drizzle/down/0001_rls_and_grants.sql.
--
-- Request context is carried in transaction-local settings set by withTenant() (src/db/tenant.ts):
--   app.tenant_id   uuid of the current center (required; no rows are visible without it)
--   app.user_id     uuid of the signed-in staff user ('' before sign-in)
--   app.branch_ids  comma-separated uuids of the branches the user may access
--   app.role        staff role of the user ('' before sign-in)
-- A missing or empty setting yields NULL, and `tenant_id = NULL` is never true, so queries
-- without context return no rows and writes fail the WITH CHECK clause.

CREATE FUNCTION app_current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_current_role() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.role', true), '') $$;
--> statement-breakpoint
CREATE FUNCTION app_current_branch_ids() RETURNS uuid[]
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(string_to_array(nullif(current_setting('app.branch_ids', true), ''), ',')::uuid[], '{}'::uuid[]) $$;
--> statement-breakpoint
-- For branch-scoped module tables: USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id)).
CREATE FUNCTION app_branch_allowed(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT p_branch_id = ANY (public.app_current_branch_ids()) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_current_tenant_id(), app_current_user_id(), app_current_role(),
  app_current_branch_ids(), app_branch_allowed(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_current_tenant_id(), app_current_user_id(), app_current_role(),
  app_current_branch_ids(), app_branch_allowed(uuid) TO iem_app;
--> statement-breakpoint

-- tenant: a center sees only its own row. New tenants are provisioned by the owner role,
-- which must set app.tenant_id to the new id first (see scripts/db/seed-lib.mts).
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenant
  USING (id = app_current_tenant_id())
  WITH CHECK (id = app_current_tenant_id());
--> statement-breakpoint
-- The app may edit only the center's own profile and branding. id, status and created_at are
-- platform-controlled (suspending or closing a center is an owner-role operation).
GRANT SELECT ON tenant TO iem_app;
--> statement-breakpoint
GRANT UPDATE (name, time_zone, locale, logo_url, primary_color, updated_at) ON tenant TO iem_app;
--> statement-breakpoint

-- tenant_domain: platform directory, no RLS by design (public DNS labels only). Read-only for the app.
GRANT SELECT ON tenant_domain TO iem_app;
--> statement-breakpoint

ALTER TABLE branch ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE branch FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON branch
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON branch TO iem_app;
--> statement-breakpoint

ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON app_user
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON app_user TO iem_app;
--> statement-breakpoint

ALTER TABLE user_branch ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE user_branch FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON user_branch
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON user_branch TO iem_app;
--> statement-breakpoint

ALTER TABLE tenant_setting ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenant_setting FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenant_setting
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_setting TO iem_app;
--> statement-breakpoint

-- audit_log: append-only for the app. No UPDATE/DELETE grant and no UPDATE/DELETE policy,
-- so even an accidental future grant would match zero rows.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_log_select ON audit_log FOR SELECT
  USING (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY audit_log_insert ON audit_log FOR INSERT
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_log TO iem_app;
