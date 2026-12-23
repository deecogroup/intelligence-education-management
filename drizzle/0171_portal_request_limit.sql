ALTER TABLE "user_request_hit" DROP CONSTRAINT "user_request_hit_pkey";--> statement-breakpoint
ALTER TABLE "user_request_hit" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD COLUMN "portal_account_id" uuid;--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_portal_account_fk" FOREIGN KEY ("tenant_id","portal_account_id") REFERENCES "public"."portal_account"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_user_key" UNIQUE("tenant_id","user_id","request_class","window_start");--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_portal_key" UNIQUE("tenant_id","portal_account_id","request_class","window_start");--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_login_check" CHECK (num_nonnulls("user_request_hit"."user_id", "user_request_hit"."portal_account_id") = 1);
--> statement-breakpoint
-- ===== #591 hand-written part ==================================================================
-- Limit on receipt PDFs per family sign-in (issue #591, finding S-3; ADR 0021; architecture.md
-- "Migrated: portal request limit (#591)"). Above: generated from src/db/schema.ts (user_request_hit
-- counts a staff login or a portal account; the old key column user_id may be null, so the primary
-- key becomes the usual id and each kind of login gets its own unique key). Below: hand-written.
-- Tag 0171_portal_request_limit, journal idx 136, after 0170_user_request_limit (#575).
--
-- app_user_request_hit (0170) is unchanged: its ON CONFLICT columns are user_request_hit_user_key.
-- app_user_request_cleanup (0170) deletes the ended windows of both kinds.
--
-- Rollback: drizzle/down/0171_portal_request_limit.sql. Never refuses: only counters go.

-- The definers run as iem_owner. A portal request has no login in its context (anonymous actor), so
-- the policies check the kind of row; the account's center is checked by the foreign key.
ALTER POLICY user_request_hit_select ON user_request_hit
  USING (coalesce((app_current_actor_type() = 'user' AND user_id = app_current_user_id())
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'anonymous'
                      AND portal_account_id IS NOT NULL)
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'system'
                      AND app_current_tenant_id() IS NULL), false));
--> statement-breakpoint
ALTER POLICY user_request_hit_insert ON user_request_hit
  WITH CHECK (coalesce(current_user = 'iem_owner'
                       AND ((app_current_actor_type() = 'user' AND user_id = app_current_user_id())
                            OR (app_current_actor_type() = 'anonymous' AND portal_account_id IS NOT NULL)), false));
--> statement-breakpoint
ALTER POLICY user_request_hit_update ON user_request_hit
  USING (coalesce(current_user = 'iem_owner'
                  AND ((app_current_actor_type() = 'user' AND user_id = app_current_user_id())
                       OR (app_current_actor_type() = 'anonymous' AND portal_account_id IS NOT NULL)), false))
  WITH CHECK (coalesce(current_user = 'iem_owner'
                       AND ((app_current_actor_type() = 'user' AND user_id = app_current_user_id())
                            OR (app_current_actor_type() = 'anonymous' AND portal_account_id IS NOT NULL)), false));
--> statement-breakpoint

-- ===== app_portal_request_hit(): one heavy request of a family's sign-in =======================
-- As app_user_request_hit (0170), same windows and answers, for the anonymous actor of a center and
-- the portal account of the session the app has just validated (as the app_portal_* readers take it).
-- 42501 outside the anonymous actor of a tenant; 22023 for a missing account, a class other than
-- receipt_download, or a limit or window out of range; 23503 for an account of another center.
CREATE FUNCTION app_portal_request_hit(p_portal_account_id uuid, p_class text, p_max integer, p_window_seconds integer)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_start timestamptz;
  v_n integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'portal requests are counted by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_portal_account_id IS NULL OR p_class IS DISTINCT FROM 'receipt_download'
     OR p_max IS NULL OR p_max NOT BETWEEN 1 AND 100000
     OR p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'a counted portal request needs an account, a known class and limits in range'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_start := pg_catalog.to_timestamp(pg_catalog.floor(pg_catalog.date_part('epoch', now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.user_request_hit AS h (tenant_id, portal_account_id, request_class, window_start, window_seconds, hits)
  VALUES (v_tenant, p_portal_account_id, p_class, v_start, p_window_seconds, 1)
  ON CONFLICT (tenant_id, portal_account_id, request_class, window_start)
    DO UPDATE SET hits = h.hits + 1
    WHERE h.hits < p_max;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    RETURN 'admitted';
  END IF;
  UPDATE public.user_request_hit h
     SET refused_at = now()
   WHERE h.tenant_id = v_tenant AND h.portal_account_id = p_portal_account_id AND h.request_class = p_class
     AND h.window_start = v_start AND h.refused_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN CASE WHEN v_n = 1 THEN 'refused_first' ELSE 'refused' END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_request_hit(uuid, text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_request_hit(uuid, text, integer, integer) TO iem_app;
--> statement-breakpoint

-- ===== The portal reads its own two limits =====================================================
-- 0129's list plus the two keys (PORTAL_READABLE_SETTING_KEYS; a DB test keeps the lists equal).
CREATE OR REPLACE FUNCTION app_setting_portal_readable(p_key text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_key IN ('absence.portal_max_days_ahead', 'portal.students_see_payments', 'portal.link_valid_days',
                   'limits.window_minutes', 'limits.portal_receipt_download_max')
$$;
