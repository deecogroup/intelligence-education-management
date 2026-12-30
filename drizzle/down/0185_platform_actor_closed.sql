-- Rollback of 0185_platform_actor_closed (#185): 0044's app_current_actor_type(), verbatim, and no insert
-- policy on `platform` audit entries. No data to clear; never refuses. It removes a protection: use it only
-- to step back past this migration, and re-apply it as soon as possible.
DROP POLICY audit_log_no_platform_insert ON audit_log;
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
           WHEN nullif(current_setting('app.actor_type', true), '') IN ('system', 'platform')
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
             THEN nullif(current_setting('app.actor_type', true), '')
         END $$;
