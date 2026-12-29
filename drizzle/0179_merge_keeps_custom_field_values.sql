-- Merging two students combines their custom field values key by key (issue #645, slice A; ADR 0025;
-- architecture.md "Migrated: merging keeps custom field values").
--
-- app_merge_students (0153) took the whole student.custom_fields object of the chosen record. The value
-- of a field only the other record had was lost, including one in a removed field, which no screen shows.
-- Now a key only one record has is kept. A key both have takes the chosen record's value (the kept
-- record's when nothing is chosen) while the field is in use; for a removed field the kept record's value
-- always stays, because the side-by-side view does not show it and a merge cannot be undone.
--
-- The function is 0153's body with only the custom_fields assignment changed ("0179" comment); a later
-- replacement must carry it. CREATE OR REPLACE keeps the owner and the grants (iem_app only). No table,
-- policy, grant or audit action changes, and no stored data is rewritten.
--
-- Numbering: journal idx 144 (`when` 1799280000000) after 0177 (idx 143); the snapshot equals 0177's.
-- Rollback: drizzle/down/0179_merge_keeps_custom_field_values.sql restores 0153's body; it never refuses.

CREATE OR REPLACE FUNCTION app_merge_students(p_keep_id uuid, p_merge_id uuid, p_keep_version integer,
                                   p_merge_version integer, p_choices jsonb)
  RETURNS TABLE (merge_id uuid, fields_from_merged text[], moved jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  c_fields CONSTANT text[] := ARRAY['full_name', 'date_of_birth', 'school', 'grade', 'level', 'learning_goal',
                                    'lead_source', 'phone', 'message_recipient', 'portal_access', 'custom_fields',
                                    'status'];
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  k public.student;
  m public.student;
  c record;
  v_key text;
  v_val jsonb;
  v_fields text[];
  v_status text;
  v_status_from_merged boolean;
  v_moved jsonb := '{}'::jsonb;
  v_n bigint;
  v_merge uuid;
  v_k_account uuid;
  v_m_account uuid;
  v_k_lead boolean;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR coalesce(public.app_current_role() NOT IN ('owner', 'branch_manager'), true) THEN
    RAISE EXCEPTION 'only the owner or a branch manager merges records'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_role';
  END IF;
  IF p_keep_id IS NULL OR p_merge_id IS NULL OR p_keep_id = p_merge_id OR p_keep_version IS NULL
     OR p_merge_version IS NULL OR p_choices IS NULL OR jsonb_typeof(p_choices) <> 'object' THEN
    RAISE EXCEPTION 'two different students, their versions and a choices object are needed'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input';
  END IF;
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(p_choices) e LOOP
    IF NOT (v_key = ANY (c_fields)) OR v_val NOT IN ('"kept"'::jsonb, '"merged"'::jsonb) THEN
      RAISE EXCEPTION 'unknown merge choice'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input', DETAIL = 'field=' || v_key;
    END IF;
  END LOOP;

  -- Both rows locked, in id order (two merges of the same pair cannot deadlock). Row security: only
  -- students in the caller's branches are seen.
  PERFORM 1 FROM public.student s
   WHERE s.tenant_id = v_tenant AND s.id IN (p_keep_id, p_merge_id) ORDER BY s.id FOR UPDATE;
  SELECT * INTO k FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_keep_id;
  SELECT * INTO m FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_merge_id;
  IF k.id IS NULL OR m.id IS NULL THEN
    RAISE EXCEPTION 'both students must be in your branches'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_forbidden';
  END IF;
  IF k.version <> p_keep_version OR m.version <> p_merge_version THEN
    RAISE EXCEPTION 'one of the students changed meanwhile; reload'
      USING ERRCODE = 'serialization_failure', CONSTRAINT = 'record_merge_stale';
  END IF;
  FOR c IN SELECT * FROM public.app_student_merge_conflicts(k.id, m.id) x WHERE x.severity = 'block' LOOP
    RAISE EXCEPTION 'the students cannot be merged: %', c.code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'student_merge_' || c.code,
            DETAIL = coalesce(c.ref_id::text, '');
  END LOOP;

  v_status_from_merged := NOT ('enrolled' IN (k.status, m.status)) AND p_choices ->> 'status' = 'merged';
  v_status := CASE WHEN 'enrolled' IN (k.status, m.status) THEN 'enrolled'
                   WHEN v_status_from_merged THEN m.status ELSE k.status END;
  SELECT coalesce(array_agg(f ORDER BY o), ARRAY[]::text[]) INTO v_fields
    FROM unnest(c_fields) WITH ORDINALITY u(f, o)
   WHERE CASE WHEN f = 'status' THEN v_status IS DISTINCT FROM k.status ELSE p_choices ->> f = 'merged' END;

  INSERT INTO public.record_merge (tenant_id, kind, branch_id, kept_student_id, merged_student_id,
                                   fields_from_merged, merged_by, merge_xact)
  VALUES (v_tenant, 'student', k.branch_id, k.id, m.id, v_fields, v_user, pg_catalog.pg_current_xact_id())
  RETURNING id INTO v_merge;

  -- Keys that carry the student id: checked at the end of this function (0153 §4).
  SET CONSTRAINTS public.class_enrolment_enrolment_fk, public.class_enrolment_makeup_credit_fk,
                  public.attendance_class_enrolment_fk, public.follow_up_task_enrolment_fk,
                  public.makeup_credit_enrolment_fk, public.makeup_credit_withheld_enrolment_fk,
                  public.renewal_enrolment_fk, public.renewal_renewed_enrolment_fk,
                  public.renewal_unlinked_enrolment_fk, public.lead_stage_event_lead_fk,
                  public.referral_lead_fk, public.placement_test_lead_fk,
                  public.assessment_placement_test_fk DEFERRED;

  -- Parent links. The kept student's primary parent stays primary; a parent of both keeps the kept
  -- student's link (made primary when the merged link was and the kept student had none).
  IF EXISTS (SELECT 1 FROM public.student_guardian g WHERE g.tenant_id = v_tenant AND g.student_id = k.id AND g.is_primary) THEN
    UPDATE public.student_guardian g SET is_primary = false
     WHERE g.tenant_id = v_tenant AND g.student_id = m.id AND g.is_primary;
  ELSE
    UPDATE public.student_guardian kg SET is_primary = true
      FROM public.student_guardian mg
     WHERE kg.tenant_id = v_tenant AND kg.student_id = k.id
       AND mg.tenant_id = v_tenant AND mg.student_id = m.id AND mg.guardian_id = kg.guardian_id AND mg.is_primary;
    IF FOUND THEN
      UPDATE public.student_guardian g SET is_primary = false
       WHERE g.tenant_id = v_tenant AND g.student_id = m.id AND g.is_primary;
    END IF;
  END IF;
  DELETE FROM public.student_guardian mg
   WHERE mg.tenant_id = v_tenant AND mg.student_id = m.id
     AND EXISTS (SELECT 1 FROM public.student_guardian kg
                  WHERE kg.tenant_id = v_tenant AND kg.student_id = k.id AND kg.guardian_id = mg.guardian_id);
  UPDATE public.student_guardian g SET student_id = k.id WHERE g.tenant_id = v_tenant AND g.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('student_guardian', v_n);

  UPDATE public.consent_record r SET student_id = k.id WHERE r.tenant_id = v_tenant AND r.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('consent_record', v_n);

  -- Enrolments and what hangs off them by (enrolment, branch, student).
  UPDATE public.enrolment e SET student_id = k.id WHERE e.tenant_id = v_tenant AND e.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('enrolment', v_n);
  UPDATE public.class_enrolment x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('class_enrolment', v_n);
  UPDATE public.attendance x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('attendance', v_n);
  UPDATE public.makeup_credit x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('makeup_credit', v_n);
  UPDATE public.makeup_credit_withheld x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('makeup_credit_withheld', v_n);
  UPDATE public.renewal x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('renewal', v_n);
  UPDATE public.follow_up_task x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('follow_up_task', v_n);

  -- The lead pipeline (slice D's rows, keyed by the student).
  v_k_lead := EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = k.id);
  IF EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = m.id) THEN
    UPDATE public.lead_stage_event x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('lead_stage_event', v_n);
    UPDATE public.placement_test x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('placement_test', v_n);
    UPDATE public.referral x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('referral', v_n);
    IF v_k_lead THEN
      DELETE FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = m.id;
      v_moved := v_moved || jsonb_build_object('lead', 0);
    ELSE
      UPDATE public.lead l SET student_id = k.id WHERE l.tenant_id = v_tenant AND l.student_id = m.id;
      v_moved := v_moved || jsonb_build_object('lead', 1);
    END IF;
  END IF;

  UPDATE public.assessment x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('assessment', v_n);
  UPDATE public.absence_report x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('absence_report', v_n);
  UPDATE public.absence_conversation x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('absence_conversation', v_n);

  UPDATE public.waiting_list_entry wm SET status = 'withdrawn'
   WHERE wm.tenant_id = v_tenant AND wm.student_id = m.id AND wm.status = 'waiting'
     AND EXISTS (SELECT 1 FROM public.waiting_list_entry wk
                  WHERE wk.tenant_id = v_tenant AND wk.student_id = k.id AND wk.class_id = wm.class_id
                    AND wk.status = 'waiting');
  UPDATE public.waiting_list_entry x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('waiting_list_entry', v_n);

  -- Messages: the log keeps one message per occasion and recipient (message_idempotency_key).
  UPDATE public.message x SET student_id = k.id
   WHERE x.tenant_id = v_tenant AND x.student_id = m.id
     AND NOT EXISTS (SELECT 1 FROM public.message o
                      WHERE o.tenant_id = v_tenant AND o.student_id = k.id
                        AND o.related_type IS NOT DISTINCT FROM x.related_type
                        AND o.related_id IS NOT DISTINCT FROM x.related_id
                        AND o.message_type IS NOT DISTINCT FROM x.message_type
                        AND o.occasion IS NOT DISTINCT FROM x.occasion
                        AND o.recipient_kind IS NOT DISTINCT FROM x.recipient_kind
                        AND o.guardian_id IS NOT DISTINCT FROM x.guardian_id);
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('message', v_n);

  -- Portal: the student's own account moves unless the kept student has one (then it is closed:
  -- disabled, phone cleared, its links removed, so its sessions end); parents' account links follow.
  SELECT a.id INTO v_k_account FROM public.portal_account a WHERE a.tenant_id = v_tenant AND a.student_id = k.id;
  SELECT a.id INTO v_m_account FROM public.portal_account a WHERE a.tenant_id = v_tenant AND a.student_id = m.id;
  IF v_m_account IS NOT NULL THEN
    IF v_k_account IS NULL THEN
      UPDATE public.portal_account a SET student_id = k.id, version = a.version + 1
       WHERE a.tenant_id = v_tenant AND a.id = v_m_account;
      v_moved := v_moved || jsonb_build_object('portal_account', 1);
    ELSE
      DELETE FROM public.portal_account_student l WHERE l.tenant_id = v_tenant AND l.portal_account_id = v_m_account;
      UPDATE public.portal_account a SET status = 'disabled', phone = NULL, version = a.version + 1
       WHERE a.tenant_id = v_tenant AND a.id = v_m_account;
      v_moved := v_moved || jsonb_build_object('portal_account', 0);
    END IF;
  END IF;
  DELETE FROM public.portal_account_student lm
   WHERE lm.tenant_id = v_tenant AND lm.student_id = m.id
     AND EXISTS (SELECT 1 FROM public.portal_account_student lk
                  WHERE lk.tenant_id = v_tenant AND lk.portal_account_id = lm.portal_account_id AND lk.student_id = k.id);
  UPDATE public.portal_account_student x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('portal_account_student', v_n);

  -- The merged student is archived first (its portal access off), then the kept one takes the chosen values.
  UPDATE public.student s
     SET status = 'merged', merged_into_id = k.id, merged_at = pg_catalog.now(), leaving_reason = NULL,
         portal_access = false, version = s.version + 1
   WHERE s.tenant_id = v_tenant AND s.id = m.id;
  UPDATE public.student s
     SET full_name = CASE WHEN 'full_name' = ANY (v_fields) THEN m.full_name ELSE s.full_name END,
         date_of_birth = CASE WHEN 'date_of_birth' = ANY (v_fields) THEN m.date_of_birth ELSE s.date_of_birth END,
         school = CASE WHEN 'school' = ANY (v_fields) THEN m.school ELSE s.school END,
         grade = CASE WHEN 'grade' = ANY (v_fields) THEN m.grade ELSE s.grade END,
         level = CASE WHEN 'level' = ANY (v_fields) THEN m.level ELSE s.level END,
         learning_goal = CASE WHEN 'learning_goal' = ANY (v_fields) THEN m.learning_goal ELSE s.learning_goal END,
         lead_source = CASE WHEN 'lead_source' = ANY (v_fields) THEN m.lead_source ELSE s.lead_source END,
         phone = CASE WHEN 'phone' = ANY (v_fields) THEN m.phone ELSE s.phone END,
         message_recipient = CASE WHEN 'message_recipient' = ANY (v_fields) THEN m.message_recipient ELSE s.message_recipient END,
         portal_access = CASE WHEN 'portal_access' = ANY (v_fields) THEN m.portal_access ELSE s.portal_access END,
         -- 0179: key by key, never the whole object. A key only one record has is kept. Where both have one
         -- the kept record's stays, unless the merged record was chosen and the field is in use: a removed
         -- field is not shown before the merge, so its value is never replaced (ADR 0025).
         custom_fields = m.custom_fields || s.custom_fields
           || CASE WHEN 'custom_fields' = ANY (v_fields)
                   THEN (SELECT coalesce(jsonb_object_agg(d.key, m.custom_fields -> d.key), '{}'::jsonb)
                           FROM public.custom_field_definition d
                          WHERE d.tenant_id = v_tenant AND d.entity_type = 'student' AND d.status = 'active'
                            AND m.custom_fields ? d.key)
                   ELSE '{}'::jsonb END,
         status = v_status,
         leaving_reason = CASE WHEN v_status = 'left' THEN CASE WHEN v_status_from_merged THEN m.leaving_reason ELSE k.leaving_reason END END,
         leaving_note = CASE WHEN v_status = 'left' THEN CASE WHEN v_status_from_merged THEN m.leaving_note ELSE k.leaving_note END ELSE s.leaving_note END,
         version = s.version + 1
   WHERE s.tenant_id = v_tenant AND s.id = k.id;

  UPDATE public.record_merge r SET moved = v_moved WHERE r.tenant_id = v_tenant AND r.id = v_merge;

  SET CONSTRAINTS public.class_enrolment_enrolment_fk, public.class_enrolment_makeup_credit_fk,
                  public.attendance_class_enrolment_fk, public.follow_up_task_enrolment_fk,
                  public.makeup_credit_enrolment_fk, public.makeup_credit_withheld_enrolment_fk,
                  public.renewal_enrolment_fk, public.renewal_renewed_enrolment_fk,
                  public.renewal_unlinked_enrolment_fk, public.lead_stage_event_lead_fk,
                  public.referral_lead_fk, public.placement_test_lead_fk,
                  public.assessment_placement_test_fk IMMEDIATE;
  RETURN QUERY SELECT v_merge, v_fields, v_moved;
END
$$;
