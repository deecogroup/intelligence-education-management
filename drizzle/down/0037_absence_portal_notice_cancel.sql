-- Rollback of 0037_absence_portal_notice_cancel. Applied by `pnpm db:rollback` as the owner
-- role. Refuses while any message is `cancelled`: the 0033 CHECKs do not admit it and stored
-- message history is not rewritten (message_guard freezes final rows). Otherwise exact: drops
-- the portal absence functions and the three helpers, restores app_message_render_values and
-- app_message_family_guardians (0033), app_message_recipient (0030), message_guard and the
-- message CHECKs (0033), message_insert for every role and absence_report_insert (0022), and
-- drops the owner-role policies of this migration. Portal reports and their confirmation
-- messages stay (valid under the older rules; staff then read them as before).
-- The check must see every tenant's rows: rollback runs as iem_owner with no app.* context, and
-- message has FORCE ROW LEVEL SECURITY, so FORCE is lifted for the check only and restored
-- right after, inside the rollback's one transaction.
ALTER TABLE message NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM message WHERE status = 'cancelled') THEN
    RAISE EXCEPTION 'cannot roll back 0037_absence_portal_notice_cancel: messages use status cancelled';
  END IF;
END
$$;
ALTER TABLE message FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_portal_record_absence(uuid, uuid, date, date, text);
DROP FUNCTION IF EXISTS app_portal_absence_sessions(uuid, uuid, date, date);
DROP FUNCTION IF EXISTS app_absence_sessions(uuid, date, date);

DROP POLICY IF EXISTS message_portal_insert ON message;
DROP POLICY IF EXISTS message_owner_insert ON message;
ALTER POLICY message_insert ON message TO public;

DROP POLICY IF EXISTS absence_report_owner_insert ON absence_report;
DROP POLICY IF EXISTS absence_report_portal_insert ON absence_report;
DROP POLICY IF EXISTS absence_report_portal_read ON absence_report;
ALTER POLICY absence_report_insert ON absence_report WITH CHECK (app_can_write_student_records());

DROP FUNCTION IF EXISTS app_message_render_values(uuid);
CREATE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid)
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
     AND x.status NOT IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  related_ok := public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                 m.branch_id);
  IF NOT related_ok THEN
    RETURN NEXT;
    RETURN;
  END IF;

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

-- 0030's app_message_recipient (CREATE OR REPLACE keeps its grants).
CREATE OR REPLACE FUNCTION app_message_recipient(p_message_id uuid)
  RETURNS TABLE (recipient_kind text, phone text, linked boolean, in_branch boolean, message_recipient text,
                 recipient_allowed boolean, student_status text, messages_consent text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_kind text;
  v_type text;
  v_branch uuid;
  v_student uuid;
  v_guardian uuid;
  v_phone text;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT m.recipient_kind, m.message_type, m.branch_id, m.student_id, m.guardian_id
    INTO v_kind, v_type, v_branch, v_student, v_guardian
    FROM public.message m WHERE m.tenant_id = v_tenant AND m.id = p_message_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  recipient_kind := v_kind;
  SELECT s.status, s.phone, s.message_recipient INTO student_status, v_phone, message_recipient
    FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = v_student;
  in_branch := EXISTS (SELECT 1 FROM public.student s
                        WHERE s.tenant_id = v_tenant AND s.id = v_student AND s.branch_id = v_branch)
            OR EXISTS (SELECT 1 FROM public.enrolment e
                        WHERE e.tenant_id = v_tenant AND e.student_id = v_student AND e.branch_id = v_branch);
  IF v_kind = 'guardian' THEN
    SELECT g.phone INTO v_phone FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = v_guardian;
    linked := EXISTS (SELECT 1 FROM public.student_guardian sg
                      WHERE sg.tenant_id = v_tenant AND sg.student_id = v_student AND sg.guardian_id = v_guardian);
    recipient_allowed := v_type = 'consent_request' OR message_recipient IN ('parent', 'both');
  ELSE
    linked := true;
    -- Never the consent request (the parent consents; also a CHECK on message).
    recipient_allowed := v_type <> 'consent_request' AND message_recipient IN ('student', 'both');
  END IF;
  phone := CASE WHEN linked AND in_branch AND coalesce(recipient_allowed, false) THEN v_phone END;
  SELECT c.decision INTO messages_consent
    FROM public.consent_record c
   WHERE c.tenant_id = v_tenant AND c.student_id = v_student AND c.scope = 'messages'
   ORDER BY c.occurred_at DESC, c.id DESC
   LIMIT 1;
  RETURN NEXT;
END
$$;

-- 0033's app_message_family_guardians.
CREATE OR REPLACE FUNCTION app_message_family_guardians(p_message_id uuid)
  RETURNS TABLE (guardian_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message fan-out is read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT sg.guardian_id
      FROM public.message m
      JOIN public.student s ON s.tenant_id = m.tenant_id AND s.id = m.student_id
      JOIN public.student_guardian sg ON sg.tenant_id = m.tenant_id AND sg.student_id = m.student_id
     WHERE m.tenant_id = v_tenant AND m.id = p_message_id
       AND m.recipient_kind = 'student'
       AND m.status NOT IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded')
       AND s.message_recipient IN ('parent', 'both')
       AND (s.branch_id = m.branch_id
            OR EXISTS (SELECT 1 FROM public.enrolment e
                        WHERE e.tenant_id = m.tenant_id AND e.student_id = m.student_id AND e.branch_id = m.branch_id))
       AND public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id, m.branch_id)
     ORDER BY sg.is_primary DESC, sg.guardian_id;
END
$$;

DROP FUNCTION IF EXISTS app_message_obsolete(text, text, uuid, uuid);
DROP FUNCTION IF EXISTS app_message_portal_reply(text, text, uuid, text, uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION message_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF OLD.status IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded') THEN
    RAISE EXCEPTION 'message % is final (%) and cannot change', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE "message" DROP CONSTRAINT "message_cancelled_check";
ALTER TABLE "message" DROP CONSTRAINT "message_status_check";
ALTER TABLE "message" ADD CONSTRAINT "message_status_check" CHECK ("message"."status" in ('queued', 'waiting_approval', 'held_quiet_hours', 'sending', 'sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded'));
