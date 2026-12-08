-- Portal consent screen (issue #45, ADR 0010): a parent signed in to the portal reads the
-- consent state of each linked child and records one decision per child and scope. Hand-written
-- (no change to src/db/schema.ts or AUDIT_ACTIONS: the app audits each row as `consent.recorded`
-- with source 'portal', which 0018 already allows for the anonymous actor). architecture.md §4,
-- "Migrated: portal consent".
-- Rollback: drizzle/down/0020_portal_consent.sql (reversible; consent rows written through the
-- portal stay valid under the older policies and are kept).
--
-- Like the 0015 portal timetable functions, both functions run in the anonymous context of the
-- tenant with the signed-in account id, as SECURITY DEFINER owned by iem_owner (search_path
-- pinned, EXECUTE for iem_app only), and see only the account's current students
-- (app_portal_account_student_ids, which raises 42501 for any other context).

-- ===== consent_record: who the owner role may insert for ======================================
-- 0009 let the owner role insert with a records role only (app_can_see_student_records), so the
-- definer, running for the anonymous actor, could not write. The new rule for iem_owner:
-- * a staff context needs a role that may WRITE student records (0018's
--   app_can_write_student_records, so a definer called by the accountant cannot write consent;
--   the 0018 note in architecture.md asked for this narrowing);
-- * the anonymous actor writes portal rows only: source 'portal', no staff user, a named
--   guardian, and recorded by an active guardian account of that same guardian.
-- consent_record_visible_student (every role) still requires the student to be visible and the
-- guardian to be linked to the student when the row is written. The app role is unchanged:
-- restricted_student_records and student_records_insert (TO iem_app) keep the anonymous
-- context of the app from inserting directly.
ALTER POLICY consent_record_owner_insert ON consent_record
  WITH CHECK (app_can_write_student_records()
              OR (app_current_actor_type() = 'anonymous'
                  AND source = 'portal' AND recorded_by_user_id IS NULL AND guardian_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM portal_account pa
                              WHERE pa.tenant_id = consent_record.tenant_id
                                AND pa.id = consent_record.recorded_by_portal_account_id
                                AND pa.kind = 'guardian' AND pa.status = 'active'
                                AND pa.guardian_id = consent_record.guardian_id)));
--> statement-breakpoint
-- app_can_write_student_records() was granted to iem_app only (0018); the policy above is
-- evaluated as iem_owner, which owns the function, so no grant is needed.

-- ===== Read: consent state of the account's children (#45 AC1, AC6) ==========================
-- One row per student the guardian account may see now, with the latest decision per scope
-- ('granted', 'withdrawn' or NULL when none was recorded; latest = occurred_at, then id, as in
-- app_portal_eligible_students). The app shows the consent screen, before any child data, when
-- a row has portal_decision IS DISTINCT FROM 'granted' (a child whose portal consent was
-- withdrawn is not eligible, so it never appears). Empty for a student account (a student
-- never consents for a minor, defaults row 27; an adult student consenting for themselves is
-- out of scope), and for an unknown, disabled, stale or other tenant's account.
CREATE FUNCTION app_portal_consent_status(p_portal_account_id uuid)
  RETURNS TABLE (student_id uuid, full_name text, messages_decision text, portal_decision text,
                 data_use_decision text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.portal_account pa
                 WHERE pa.tenant_id = v_tenant AND pa.id = p_portal_account_id AND pa.kind = 'guardian') THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT st.id, st.full_name,
           (SELECT c.decision FROM public.consent_record c
             WHERE c.tenant_id = st.tenant_id AND c.student_id = st.id AND c.scope = 'messages'
             ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1),
           (SELECT c.decision FROM public.consent_record c
             WHERE c.tenant_id = st.tenant_id AND c.student_id = st.id AND c.scope = 'portal'
             ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1),
           (SELECT c.decision FROM public.consent_record c
             WHERE c.tenant_id = st.tenant_id AND c.student_id = st.id AND c.scope = 'data_use'
             ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1)
      FROM public.student st
     WHERE st.tenant_id = v_tenant AND st.id = ANY (v_ids)
     ORDER BY st.full_name, st.id;
END
$$;
--> statement-breakpoint

-- ===== Write: record the guardian's decisions (#45 AC3, AC4, AC5, AC7) ========================
-- One consent_record per (p_student_ids[i], p_scopes[i], p_decisions[i]): source 'portal',
-- guardian_id = the account's guardian, recorded_by_portal_account_id = the account,
-- recorded_by_user_id NULL, occurred_at = now() (rows of one call share it; their ids keep the
-- array order), wording_version = p_wording_version (the placeholder wording's label, may be
-- NULL). All or nothing:
-- * 22023 (invalid_parameter_value): arrays of different lengths, empty or longer than 100, a
--   NULL element, an unknown scope or decision, the same (student, scope) twice, or a wording
--   version longer than 64 characters;
-- * P0002 (no_data_found, the app answers 404): the account is not an active guardian account
--   of this tenant (unknown, disabled, stale phone, a student account, another tenant's), or a
--   student is not one of its current students (not linked to the guardian, left, portal
--   consent withdrawn, another tenant's);
-- * 42501: not the anonymous actor of a tenant.
-- Returns the rows written, for the app's `consent.recorded` audit entries (same transaction).
CREATE FUNCTION app_portal_record_consent(p_portal_account_id uuid, p_student_ids uuid[],
                                          p_scopes text[], p_decisions text[], p_wording_version text)
  RETURNS TABLE (consent_record_id bigint, student_id uuid, scope text, decision text,
                 guardian_id uuid, occurred_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_n integer := coalesce(cardinality(p_student_ids), 0);
  v_guardian uuid;
BEGIN
  IF v_n = 0 OR v_n > 100
     OR v_n IS DISTINCT FROM cardinality(p_scopes) OR v_n IS DISTINCT FROM cardinality(p_decisions)
     OR array_position(p_student_ids, NULL) IS NOT NULL
     OR array_position(p_scopes, NULL) IS NOT NULL
     OR array_position(p_decisions, NULL) IS NOT NULL
     OR NOT p_scopes <@ ARRAY['messages', 'portal', 'data_use']
     OR NOT p_decisions <@ ARRAY['granted', 'withdrawn']
     OR char_length(p_wording_version) > 64
     OR (SELECT count(DISTINCT (x.s, x.sc)) FROM unnest(p_student_ids, p_scopes) x(s, sc)) <> v_n THEN
    RAISE EXCEPTION 'one decision per child and scope: equal non-empty arrays (at most 100), known scopes and decisions, no repeats'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT pa.guardian_id INTO v_guardian FROM public.portal_account pa
   WHERE pa.tenant_id = v_tenant AND pa.id = p_portal_account_id
     AND pa.kind = 'guardian' AND pa.status = 'active';
  IF v_guardian IS NULL OR NOT p_student_ids <@ v_ids
     OR EXISTS (SELECT 1 FROM unnest(p_student_ids) x(s)
                WHERE NOT EXISTS (SELECT 1 FROM public.student_guardian sg
                                  WHERE sg.tenant_id = v_tenant AND sg.guardian_id = v_guardian
                                    AND sg.student_id = x.s)) THEN
    RAISE EXCEPTION 'not found'
      USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
    INSERT INTO public.consent_record AS c
           (tenant_id, student_id, guardian_id, scope, decision, source, wording_version,
            recorded_by_user_id, recorded_by_portal_account_id, occurred_at)
    SELECT v_tenant, x.s, v_guardian, x.sc, x.d, 'portal', p_wording_version,
           NULL, p_portal_account_id, now()
      FROM unnest(p_student_ids, p_scopes, p_decisions) WITH ORDINALITY x(s, sc, d, n)
     ORDER BY x.n
    RETURNING c.id, c.student_id, c.scope, c.decision, c.guardian_id, c.occurred_at;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_consent_status(uuid),
  app_portal_record_consent(uuid, uuid[], text[], text[], text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_consent_status(uuid),
  app_portal_record_consent(uuid, uuid[], text[], text[], text) TO iem_app;
