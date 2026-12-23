-- Rollback of 0171_portal_request_limit (#591). Applied by `pnpm db:rollback` as the owner role.
-- Never refuses: deletes the counters of portal accounts (limits start again from zero) and restores
-- 0170's key and policies and 0129's app_setting_portal_readable verbatim. Audit entries of families
-- stay (their action is 0170's), so do stored limits.* settings: the previous app does not read them.
-- Deploy the previous app first: the #591 code calls app_portal_request_hit.
DROP FUNCTION app_portal_request_hit(uuid, text, integer, integer);

CREATE OR REPLACE FUNCTION app_setting_portal_readable(p_key text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_key IN ('absence.portal_max_days_ahead', 'portal.students_see_payments', 'portal.link_valid_days')
$$;

ALTER POLICY user_request_hit_select ON user_request_hit
  USING (coalesce((app_current_actor_type() = 'user' AND user_id = app_current_user_id())
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'system'
                      AND app_current_tenant_id() IS NULL), false));
ALTER POLICY user_request_hit_insert ON user_request_hit
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                       AND user_id = app_current_user_id(), false));
ALTER POLICY user_request_hit_update ON user_request_hit
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                  AND user_id = app_current_user_id(), false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                       AND user_id = app_current_user_id(), false));

-- FORCE RLS applies to the owner too; lifted for the delete only (same transaction).
ALTER TABLE "user_request_hit" NO FORCE ROW LEVEL SECURITY;
DELETE FROM "user_request_hit" WHERE "portal_account_id" IS NOT NULL;
ALTER TABLE "user_request_hit" FORCE ROW LEVEL SECURITY;

ALTER TABLE "user_request_hit" DROP CONSTRAINT "user_request_hit_login_check";
ALTER TABLE "user_request_hit" DROP CONSTRAINT "user_request_hit_portal_key";
ALTER TABLE "user_request_hit" DROP CONSTRAINT "user_request_hit_user_key";
ALTER TABLE "user_request_hit" DROP CONSTRAINT "user_request_hit_portal_account_fk";
ALTER TABLE "user_request_hit" DROP COLUMN "portal_account_id";
ALTER TABLE "user_request_hit" DROP COLUMN "id";
ALTER TABLE "user_request_hit" ALTER COLUMN "user_id" SET NOT NULL;
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_pkey" PRIMARY KEY ("tenant_id","user_id","request_class","window_start");
