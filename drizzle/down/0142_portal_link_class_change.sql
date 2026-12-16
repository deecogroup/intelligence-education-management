-- Rollback of 0142_portal_link_class_change (#464). Applied by `pnpm db:rollback` as the owner
-- role. Nothing to refuse: 0142 adds no table, column, CHECK, policy or audit action. Restores
-- 0139's app_portal_link_create verbatim (same signature: owner, grants and search_path unchanged).
-- After it, class change messages again carry the plain portal address instead of a signed link;
-- links already minted for them stay valid until they expire.

-- 0139's app_portal_link_create, verbatim.
CREATE OR REPLACE FUNCTION app_portal_link_create(p_message_id uuid, p_token_hash text, p_target_path text)
  RETURNS TABLE (portal_account_id uuid, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
  v_account uuid;
  v_phone text;
  v_expires timestamptz;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'portal links are created by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_target_path IS NULL OR char_length(p_target_path) > 500
     OR p_target_path !~ '^/portal(/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*/?([?][A-Za-z0-9._~=&-]*)?$' THEN
    RAISE EXCEPTION 'a link needs the sha256 hex of its token and a portal path'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT x.message_type, x.recipient_kind, x.branch_id, x.student_id, x.guardian_id, x.related_type, x.related_id
    INTO m
    FROM public.message x
   WHERE x.tenant_id = v_tenant AND x.id = p_message_id
     AND x.status IN ('queued', 'held_quiet_hours')
     AND x.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                            'consent_request', 'payment_reminder', 'overdue_reminder', -- 0136
                            'renewal_reminder'); -- 0139
  IF NOT FOUND OR NOT public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                        m.branch_id) THEN
    RETURN;
  END IF;
  -- Same rule as app_message_render_values.portal_account_id (tests/db/portal-links.test.ts
  -- checks that the two agree).
  SELECT pa.id, pa.phone INTO v_account, v_phone
    FROM public.portal_account pa
   WHERE pa.tenant_id = v_tenant AND pa.status = 'active' AND pa.phone IS NOT NULL
     AND ((m.recipient_kind = 'guardian' AND pa.kind = 'guardian' AND pa.guardian_id = m.guardian_id
           AND EXISTS (SELECT 1 FROM public.guardian g
                        WHERE g.tenant_id = v_tenant AND g.id = m.guardian_id AND g.phone = pa.phone))
          OR (m.recipient_kind = 'student' AND pa.kind = 'student' AND pa.student_id = m.student_id
              AND EXISTS (SELECT 1 FROM public.student s
                           WHERE s.tenant_id = v_tenant AND s.id = m.student_id AND s.phone = pa.phone)))
     AND m.student_id IN (SELECT e.id FROM public.app_portal_eligible_students(
                            pa.kind, coalesce(pa.guardian_id, pa.student_id)) e(id));
  IF v_account IS NULL THEN
    RETURN;
  END IF;
  v_expires := now() + pg_catalog.make_interval(days => public.app_setting_int('portal.link_valid_days', 7, 1, 30));
  UPDATE public.portal_link_token t
     SET expires_at = CASE WHEN t.created_at < now() THEN now() ELSE t.expires_at END,
         used_at = CASE WHEN t.created_at < now() THEN t.used_at ELSE now() END
   WHERE t.tenant_id = v_tenant AND t.message_id = p_message_id
     AND t.used_at IS NULL AND t.expires_at > now();
  INSERT INTO public.portal_link_token (tenant_id, portal_account_id, target_path, token_hash, message_id,
                                        sent_to_phone, expires_at)
  VALUES (v_tenant, v_account, p_target_path, p_token_hash, p_message_id, v_phone, v_expires);
  RETURN QUERY SELECT v_account, v_expires;
END
$$;
