-- Rollback of 0124_signin_hardening (#361). Applied by `pnpm db:rollback` as the owner role.
-- Drops the cross-center limiter (app_signed_out_ip_hit, app_signed_out_ip_cleanup and the table
-- signed_out_ip_hit with its counters: limits per IP across centers start again from zero once
-- re-applied; no personal data, no audit history). Restores 0114's app_password_reset_redeem,
-- 0118's app_staff_message_recipient (SECURITY INVOKER again) and 0112's staff_message_select /
-- staff_message_update policies verbatim. Staff messages already cancelled by a redeem stay
-- `cancelled` (final; their reset was redeemed, so they must not go out). Nothing to refuse:
-- 0124 adds no audit action. Deploy the previous app first: the #361 code calls
-- app_signed_out_ip_hit.

DROP FUNCTION app_signed_out_ip_cleanup();
DROP FUNCTION app_signed_out_ip_hit(text, bytea, integer, integer);
DROP POLICY signed_out_ip_hit_delete ON signed_out_ip_hit;
DROP POLICY signed_out_ip_hit_definers ON signed_out_ip_hit;
DROP TABLE "signed_out_ip_hit";

DROP POLICY staff_message_select ON staff_message;
CREATE POLICY staff_message_select ON staff_message AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner'), false));
DROP POLICY staff_message_update ON staff_message;
CREATE POLICY staff_message_update ON staff_message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));

-- 0114's function, verbatim.
CREATE OR REPLACE FUNCTION app_password_reset_redeem(p_token_hash text, p_password_hash text)
  RETURNS TABLE (outcome text, user_id uuid, sessions_ended integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  l record;
  v_status text;
  v_sessions integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'password reset links are redeemed by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_password_hash IS NULL OR char_length(p_password_hash) > 512
     OR p_password_hash !~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$' THEN
    RAISE EXCEPTION 'a new password is stored as an argon2id PHC string'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  SELECT t.id, t.user_id, t.end_reason, t.expires_at INTO l
    FROM public.password_reset_token t
   WHERE t.tenant_id = v_tenant AND t.token_hash = p_token_hash
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  -- Locked, so a disable or a second redeem in parallel waits for this one.
  SELECT u.status INTO v_status FROM public.app_user u
   WHERE u.tenant_id = v_tenant AND u.id = l.user_id
     FOR UPDATE;
  IF v_status IS DISTINCT FROM 'active' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF l.end_reason IS NOT NULL OR l.expires_at <= now() THEN
    RETURN QUERY SELECT CASE WHEN l.end_reason IN ('used', 'password_reset') THEN 'used' ELSE 'expired' END,
                        NULL::uuid, 0;
    RETURN;
  END IF;

  UPDATE public.password_reset_token t
     SET used_at = now(), ended_at = now(), end_reason = 'used'
   WHERE t.tenant_id = v_tenant AND t.id = l.id;
  UPDATE public.password_reset_token t
     SET ended_at = now(), end_reason = 'password_reset'
   WHERE t.tenant_id = v_tenant AND t.user_id = l.user_id AND t.ended_at IS NULL;
  INSERT INTO public.user_credential AS c (tenant_id, user_id, password_hash, password_changed_at)
  VALUES (v_tenant, l.user_id, p_password_hash, now())
  ON CONFLICT (tenant_id, user_id)
    DO UPDATE SET password_hash = EXCLUDED.password_hash, password_changed_at = EXCLUDED.password_changed_at;
  DELETE FROM public.session s WHERE s.tenant_id = v_tenant AND s.user_id = l.user_id;
  GET DIAGNOSTICS v_sessions = ROW_COUNT;
  RETURN QUERY SELECT 'reset'::text, l.user_id, v_sessions;
END
$$;

-- 0118's function, verbatim (SECURITY INVOKER).
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled');
END
$$;
