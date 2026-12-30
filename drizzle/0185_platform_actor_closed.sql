-- ===== #185 hand-written migration ==============================================================
-- The web app's database login cannot act as platform support (issue #185; ADR 0027 §13, PR 2).
-- withTenant() has always refused a `platform` context; this makes the database refuse it too.
-- No generated part: src/db/schema.ts does not change, so the snapshot is 0184's with a new id.
--
--   1. app_current_actor_type(): 0044's, without `platform`. A connection that sets
--      app.actor_type = 'platform' is now no actor (NULL), like any unknown value, so it reads and
--      writes only what an unresolved context may. tenant_setting's owner policies (0015) still name
--      `platform`; that branch can no longer match. The body keeps 0044's form (no FROM clause, no
--      SET), so the planner still inlines it into row-security checks.
--   2. audit_log_no_platform_insert: no new audit entry says actor_type = 'platform', whatever context
--      the transaction has. It is for every role, so it also binds SECURITY DEFINER functions (they run
--      as iem_owner, and row security is forced). Existing entries stay readable.
--
-- Nothing of the support feature is here. Its own migration (ADR 0027 §13, PR 5) gives the actor and
-- the entries to the support login only, and must keep both closed for iem_app.
--
-- Numbering: journal idx 150, `when` 1799760000000, after 0184_reserve_mail_subdomain.
--
-- Function this migration replaces (a later migration that also replaces it must carry the change):
-- app_current_actor_type().
-- Rollback: drizzle/down/0185_platform_actor_closed.sql.

-- ===== 1. `platform` is no actor ================================================================
CREATE OR REPLACE FUNCTION app_current_actor_type() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN nullif(current_setting('app.actor_type', true), '') = 'user'
                AND public.app_current_user_id() IS NOT NULL AND public.app_current_role() IS NOT NULL
             THEN 'user'
           WHEN nullif(current_setting('app.actor_type', true), '') = 'anonymous'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
                AND cardinality(public.app_current_branch_ids()) = 0
             THEN 'anonymous'
           WHEN nullif(current_setting('app.actor_type', true), '') = 'system'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
             THEN 'system'
         END $$;
--> statement-breakpoint

-- ===== 2. No forged support entry in the audit log ==============================================
CREATE POLICY audit_log_no_platform_insert ON audit_log AS RESTRICTIVE FOR INSERT
  WITH CHECK (actor_type <> 'platform');
