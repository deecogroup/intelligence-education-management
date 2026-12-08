-- Rollback of 0043_lesson_report_message. Applied by `pnpm db:rollback` as the owner role.
-- Exact: restores app_message_obsolete and app_message_render_values as 0037 created them (no
-- class_session_id column, no lesson_report_ready rule). Messages are not touched: a lesson
-- report message cancelled under the 0043 rule stays `cancelled`, a status 0037 admits.
CREATE OR REPLACE FUNCTION app_message_obsolete(p_message_type text, p_related_type text, p_related_id uuid, p_student_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT CASE WHEN p_message_type = 'absent_notice' AND p_related_type = 'class_session' THEN
           NOT EXISTS (SELECT 1 FROM public.attendance a
                        WHERE a.tenant_id = public.app_current_tenant_id() AND a.class_session_id = p_related_id
                          AND a.student_id = p_student_id AND a.status = 'absent')
           OR EXISTS (SELECT 1 FROM public.class_session s
                        JOIN public.tenant t ON t.id = s.tenant_id
                        JOIN public.absence_report ar
                          ON ar.tenant_id = s.tenant_id AND ar.student_id = p_student_id AND ar.status = 'recorded'
                         AND (ar.class_session_id = s.id
                              OR (ar.class_session_id IS NULL
                                  AND ar.from_date <= (s.starts_at AT TIME ZONE t.time_zone)::date
                                  AND ar.to_date >= (s.starts_at AT TIME ZONE t.time_zone)::date))
                       WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_related_id)
         ELSE false END $$;
REVOKE ALL ON FUNCTION app_message_obsolete(text, text, uuid, uuid) FROM PUBLIC;

DROP FUNCTION IF EXISTS app_message_render_values(uuid);
CREATE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
  v_class uuid;
  v_session uuid;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message values are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.message_type, x.recipient_kind, x.branch_id, x.student_id, x.guardian_id, x.related_type, x.related_id
    INTO m
    FROM public.message x WHERE x.tenant_id = v_tenant AND x.id = p_message_id
     AND x.status NOT IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  related_ok := public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                 m.branch_id);
  IF NOT related_ok THEN
    RETURN NEXT;
    RETURN;
  END IF;
  cancelled := public.app_message_obsolete(m.message_type, m.related_type, m.related_id, m.student_id);

  SELECT t.name INTO center_name FROM public.tenant t WHERE t.id = v_tenant;
  IF m.message_type NOT IN ('payment_reminder', 'overdue_reminder') THEN
    SELECT s.full_name INTO student_name FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = m.student_id;
  END IF;

  -- The session and class the message is about.
  IF m.related_type = 'class_session' THEN
    v_session := m.related_id;
  ELSIF m.related_type = 'lesson_report' THEN
    SELECT lr.class_session_id INTO v_session
      FROM public.lesson_report lr WHERE lr.tenant_id = v_tenant AND lr.id = m.related_id;
  ELSIF m.related_type = 'exercise' THEN
    SELECT x.class_session_id, x.due_date INTO v_session, due_date
      FROM public.exercise x WHERE x.tenant_id = v_tenant AND x.id = m.related_id;
  ELSIF m.message_type = 'renewal_reminder' THEN
    SELECT c.name,
           CASE WHEN e.sessions_purchased IS NOT NULL THEN GREATEST(0, e.sessions_purchased - (
             SELECT count(*) FROM public.attendance a
               JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
              WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = e.id
                AND a.status IN ('present', 'late', 'absent'))::integer) END
      INTO course_name, sessions_left
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
  ELSIF m.related_type = 'absence_report' THEN
    SELECT a.from_date, a.to_date INTO absence_from, absence_to
      FROM public.absence_report a WHERE a.tenant_id = v_tenant AND a.id = m.related_id;
  END IF;
  IF v_session IS NOT NULL THEN
    SELECT cs.class_id, cs.starts_at INTO v_class, session_starts_at
      FROM public.class_session cs WHERE cs.tenant_id = v_tenant AND cs.id = v_session;
    SELECT c.name INTO class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_class;
    IF m.message_type = 'homework_reminder' THEN
      session_starts_at := NULL; -- the homework text names the due date, not the session
    END IF;
  END IF;
  IF m.message_type IN ('makeup_confirmation', 'makeup_reminder') THEN
    SELECT b.name INTO branch_name FROM public.branch b WHERE b.tenant_id = v_tenant AND b.id = m.branch_id;
  END IF;

  IF m.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                        'consent_request') THEN
    SELECT pa.id INTO portal_account_id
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
  END IF;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app_message_render_values(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_message_render_values(uuid) TO iem_app;
