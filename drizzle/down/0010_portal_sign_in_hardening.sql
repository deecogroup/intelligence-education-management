-- Rollback of 0010_portal_sign_in_hardening. Applied by `pnpm db:rollback` as the owner role.
-- Restores the 0009 bodies of portal_account_pre_sign_in_guard, app_portal_resolve_phone and
-- app_portal_open_account (and its grant), drops code_check_failure (throttle counters only,
-- kept at most a day: losing them is harmless), makes portal_account.phone NOT NULL again and
-- restores the 0009 action CHECK.
--
-- Refuses while audit_log holds portal.phone_moved / portal.account_detached entries (the old
-- CHECK would reject them; deleting audit history is not a rollback's call) or while detached
-- portal accounts (phone NULL) exist (NOT NULL would fail; staff delete them or their holders
-- sign in first). RLS on audit_log and portal_account is forced and the owner role has no
-- BYPASSRLS, so the checks lift FORCE inside this transaction (architecture.md §2, Audit log).
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_account NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE action IN ('portal.phone_moved', 'portal.account_detached')) THEN
    RAISE EXCEPTION 'audit_log has portal.phone_moved or portal.account_detached entries; 0010_portal_sign_in_hardening cannot be rolled back without deleting audit history';
  END IF;
  IF EXISTS (SELECT 1 FROM portal_account WHERE phone IS NULL) THEN
    RAISE EXCEPTION 'detached portal accounts (phone NULL) exist; delete them before rolling back 0010_portal_sign_in_hardening';
  END IF;
END
$$;
ALTER TABLE portal_account FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

-- app_portal_open_account and app_portal_resolve_phone as in 0009.
REVOKE ALL ON FUNCTION app_portal_open_account(uuid) FROM iem_app;
DROP FUNCTION app_portal_open_account(uuid);
DROP FUNCTION app_portal_resolve_phone(text);
CREATE FUNCTION app_portal_resolve_phone(p_phone text)
  RETURNS TABLE (outcome text, kind text, guardian_id uuid, student_id uuid, portal_account_id uuid)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_kind text;
  v_guardian uuid;
  v_student uuid;
  v_students uuid[];
  v_account uuid;
  v_account_status text;
BEGIN
  IF v_tenant IS NULL OR p_phone IS NULL OR p_phone !~ '^0[0-9]{9}$' THEN
    RETURN QUERY SELECT 'not_eligible'::text, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  SELECT g.id INTO v_guardian FROM public.guardian g
  WHERE g.tenant_id = v_tenant AND g.phone = p_phone
    AND EXISTS (SELECT 1 FROM public.app_portal_eligible_students('guardian', g.id));
  IF v_guardian IS NOT NULL THEN
    v_kind := 'guardian';
  ELSE
    v_students := ARRAY(
      SELECT s.id FROM public.student s
      WHERE s.tenant_id = v_tenant AND s.phone = p_phone
        AND EXISTS (SELECT 1 FROM public.app_portal_eligible_students('student', s.id)));
    IF cardinality(v_students) <> 1 THEN
      RETURN QUERY SELECT 'not_eligible'::text, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    v_kind := 'student';
    v_student := v_students[1];
  END IF;

  SELECT pa.id, pa.status INTO v_account, v_account_status
  FROM public.portal_account pa
  WHERE pa.tenant_id = v_tenant
    AND ((v_kind = 'guardian' AND pa.guardian_id = v_guardian)
         OR (v_kind = 'student' AND pa.student_id = v_student));
  IF v_account_status = 'disabled' THEN
    RETURN QUERY SELECT 'account_disabled'::text, v_kind, v_guardian, v_student, v_account;
  ELSIF EXISTS (SELECT 1 FROM public.portal_account pa
                WHERE pa.tenant_id = v_tenant AND pa.phone = p_phone
                  AND pa.id IS DISTINCT FROM v_account) THEN
    RETURN QUERY SELECT 'phone_conflict'::text, v_kind, v_guardian, v_student, v_account;
  ELSE
    RETURN QUERY SELECT 'eligible'::text, v_kind, v_guardian, v_student, v_account;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app_portal_resolve_phone(text) FROM PUBLIC;
CREATE FUNCTION app_portal_open_account(p_one_time_code_id uuid)
  RETURNS TABLE (outcome text, portal_account_id uuid, kind text, student_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_phone text;
  r record;
  v_account uuid;
  v_old_phone text;
  v_ids uuid[];
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'portal sign-in functions are for the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.phone INTO v_phone FROM public.one_time_code c
  WHERE c.tenant_id = v_tenant AND c.id = p_one_time_code_id
    AND c.purpose = 'portal_sign_in' AND c.consumed_at = now() AND c.expires_at > now()
    AND c.created_at < now() AND c.attempts >= 1;
  IF v_phone IS NULL THEN
    RAISE EXCEPTION 'a portal sign-in code from an earlier request, guessed and consumed by this transaction, is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO r FROM public.app_portal_resolve_phone(v_phone);
  IF r.outcome <> 'eligible' THEN
    RETURN QUERY SELECT r.outcome, r.portal_account_id, r.kind, '{}'::uuid[];
    RETURN;
  END IF;

  IF r.portal_account_id IS NULL THEN
    INSERT INTO public.portal_account AS pa (tenant_id, kind, guardian_id, student_id, phone, last_sign_in_at)
    VALUES (v_tenant, r.kind, r.guardian_id, r.student_id, v_phone, now())
    RETURNING pa.id INTO v_account;
  ELSE
    v_account := r.portal_account_id;
    SELECT pa.phone INTO v_old_phone FROM public.portal_account pa
    WHERE pa.tenant_id = v_tenant AND pa.id = v_account
    FOR UPDATE;
    UPDATE public.portal_account pa SET last_sign_in_at = now(), phone = v_phone
    WHERE pa.tenant_id = v_tenant AND pa.id = v_account;
    IF v_old_phone IS DISTINCT FROM v_phone THEN
      DELETE FROM public.session s WHERE s.tenant_id = v_tenant AND s.portal_account_id = v_account;
    END IF;
  END IF;

  v_ids := ARRAY(SELECT e.id
                 FROM public.app_portal_eligible_students(r.kind, coalesce(r.guardian_id, r.student_id)) e(id)
                 ORDER BY e.id);
  DELETE FROM public.portal_account_student l
  WHERE l.tenant_id = v_tenant AND l.portal_account_id = v_account AND l.student_id <> ALL (v_ids);
  INSERT INTO public.portal_account_student (tenant_id, portal_account_id, student_id)
  SELECT v_tenant, v_account, x.id FROM unnest(v_ids) x(id)
  WHERE NOT EXISTS (SELECT 1 FROM public.portal_account_student l
                    WHERE l.tenant_id = v_tenant AND l.portal_account_id = v_account
                      AND l.student_id = x.id);
  RETURN QUERY SELECT 'signed_in'::text, v_account, r.kind, v_ids;
END
$$;
REVOKE ALL ON FUNCTION app_portal_open_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_portal_open_account(uuid) TO iem_app;

-- portal_account_pre_sign_in_guard as in 0009.
CREATE OR REPLACE FUNCTION portal_account_pre_sign_in_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_ignore text[] := ARRAY['last_sign_in_at', 'updated_at'];
BEGIN
  IF public.app_current_role() IS NULL THEN
    IF NEW.phone IS DISTINCT FROM OLD.phone AND current_user = 'iem_owner'
       AND (EXISTS (SELECT 1 FROM public.guardian g
                    WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.guardian_id AND g.phone = NEW.phone)
            OR EXISTS (SELECT 1 FROM public.student s
                       WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.phone = NEW.phone)) THEN
      v_ignore := v_ignore || 'phone'::text;
    END IF;
    IF (to_jsonb(NEW) - v_ignore) IS DISTINCT FROM (to_jsonb(OLD) - v_ignore) THEN
      RAISE EXCEPTION 'before sign-in only the last sign-in time of a portal account may change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TABLE "code_check_failure";
ALTER TABLE "portal_account" ALTER COLUMN "phone" SET NOT NULL;
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out'));
