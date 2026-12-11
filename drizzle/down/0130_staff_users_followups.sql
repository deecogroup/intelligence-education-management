-- Rollback of 0130_staff_users_followups (#370). Applied by `pnpm db:rollback` as the owner role.
-- Restores verbatim: 0118's app_user_branch_write_allowed (HR / a branch manager may again write
-- user_branch for ANY teacher login at a branch they hold) and app_user_status_effects (an email
-- change no longer ends reset links), 0114's app_password_reset_check and password_reset_token
-- policies, and 0124's app_staff_message_recipient (STABLE, no row lock). CREATE OR REPLACE keeps
-- every grant.
--
-- Reset links already ended as `email_changed` stay ended: they are rewritten to `replaced` (the
-- old list's nearest reason; both answer 'expired' in the check and the redeem) so 0114's
-- end_reason check holds again. Token rows are not audit history; the rewrite bypasses RLS and the
-- "only ends, once" guard for that one statement only. Nothing to refuse: 0130 adds no audit
-- action. The #370 app code calls nothing new, so either app version runs on either schema.

ALTER TABLE password_reset_token NO FORCE ROW LEVEL SECURITY;
ALTER TABLE password_reset_token DISABLE TRIGGER password_reset_token_guard;
UPDATE password_reset_token SET end_reason = 'replaced' WHERE end_reason = 'email_changed';
ALTER TABLE password_reset_token ENABLE TRIGGER password_reset_token_guard;
ALTER TABLE password_reset_token FORCE ROW LEVEL SECURITY;
ALTER TABLE "password_reset_token" DROP CONSTRAINT "password_reset_token_end_reason_check";
ALTER TABLE "password_reset_token" ADD CONSTRAINT "password_reset_token_end_reason_check" CHECK ("password_reset_token"."end_reason" is null or "password_reset_token"."end_reason" in ('used', 'replaced', 'password_reset'));

DROP POLICY password_reset_token_select ON password_reset_token;
CREATE POLICY password_reset_token_select ON password_reset_token AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'anonymous'
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'system'), false));
DROP POLICY password_reset_token_update ON password_reset_token;
CREATE POLICY password_reset_token_update ON password_reset_token AS RESTRICTIVE FOR UPDATE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() IN ('anonymous', 'system'), false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() IN ('anonymous', 'system'), false));

-- 0118's function, verbatim.
CREATE OR REPLACE FUNCTION app_user_branch_write_allowed(p_user_id uuid, p_branch_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(public.app_current_actor_type() = 'user'
           AND (public.app_current_role() = 'owner'
                OR (public.app_current_role() IN ('hr', 'branch_manager')
                    AND public.app_branch_allowed(p_branch_id)
                    AND EXISTS (SELECT 1 FROM public.app_user u
                                 WHERE u.tenant_id = public.app_current_tenant_id()
                                   AND u.id = p_user_id AND u.role = 'teacher'))), false)
$$;

-- 0118's function, verbatim.
CREATE OR REPLACE FUNCTION app_user_status_effects() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'active' AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM public.session s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.id;
  END IF;
  IF (NEW.status = 'disabled' AND OLD.status IS DISTINCT FROM 'disabled')
     OR NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.staff_invitation_token t
       SET ended_at = now(), end_reason = 'revoked'
     WHERE t.tenant_id = NEW.tenant_id AND t.user_id = NEW.id AND t.ended_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;

-- 0114's function, verbatim.
CREATE OR REPLACE FUNCTION app_password_reset_check(p_token_hash text)
  RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  l record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'password reset links are checked by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;
  SELECT t.end_reason, t.expires_at, u.status INTO l
    FROM public.password_reset_token t
    JOIN public.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.user_id
   WHERE t.tenant_id = v_tenant AND t.token_hash = p_token_hash;
  IF NOT FOUND OR l.status IS DISTINCT FROM 'active' THEN
    RETURN 'invalid';
  END IF;
  RETURN CASE WHEN l.end_reason IN ('used', 'password_reset') THEN 'used'
              WHEN l.end_reason = 'replaced' OR l.expires_at <= now() THEN 'expired'
              ELSE 'valid' END;
END
$$;

-- 0124's function, verbatim. VOLATILE -> STABLE needs no DROP (CREATE OR REPLACE may change it).
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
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
             OR (m.message_type = 'password_reset' AND u.status = 'active'
                 AND NOT EXISTS (SELECT 1 FROM public.password_reset_token t
                                  WHERE t.tenant_id = m.tenant_id AND t.user_id = m.user_id
                                    AND t.end_reason = 'used' AND t.used_at >= m.created_at)),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled');
END
$$;
