-- Rollback of 0133_schedule_notices (#139). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a message about a schedule_notice exists (message history is never deleted or
-- rewritten by a rollback; an owner decision to remove them by hand first). Then drops the
-- portal marks, the job's entry point, the worker's items read and the two helpers, restores
-- 0094's app_message_render_values, app_message_obsolete and app_message_related_holds verbatim,
-- drops schedule_change_portal_read and the tables schedule_notice and schedule_notice_change
-- (derived from the schedule_change log, which stays untouched; no personal data), and restores
-- the message CHECKs of 0094 (related type list of 0030; `schedule_change:class_session`).
-- Rows a center saved for the settings messaging.schedule_change_window_minutes / _horizon_days
-- stay in tenant_setting (unread). Deploy the previous app first: the #139 code calls these
-- functions and files messages about notices.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "message" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "message" WHERE "related_type" = 'schedule_notice') THEN
    RAISE EXCEPTION 'message has rows about a schedule_notice; remove them by hand before rolling back 0133';
  END IF;
END $$;
ALTER TABLE "message" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_portal_session_changes(uuid, uuid, uuid[]);
DROP FUNCTION app_schedule_notice_message_items(uuid);
DROP FUNCTION app_schedule_notice_collect(timestamptz);

-- 0094's app_message_render_values, verbatim.
DROP FUNCTION app_message_render_values(uuid);
CREATE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean,
                 class_session_id uuid)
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
    -- 0043: the session whose portal lesson page the link opens (#94).
    IF m.message_type IN ('lesson_report_ready', 'homework_reminder') THEN
      class_session_id := v_session;
    END IF;
  END IF;
  IF m.message_type IN ('makeup_confirmation', 'makeup_reminder', 'trial_confirmation') THEN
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

-- 0094's app_message_obsolete, verbatim.
CREATE OR REPLACE FUNCTION app_message_obsolete(p_message_type text, p_related_type text, p_related_id uuid,
                                                p_student_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT CASE
           WHEN p_message_type = 'absent_notice' AND p_related_type = 'class_session' THEN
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
           WHEN p_message_type = 'lesson_report_ready' AND p_related_type = 'lesson_report' THEN
           EXISTS (SELECT 1 FROM public.student st
                    WHERE st.tenant_id = public.app_current_tenant_id() AND st.id = p_student_id
                      AND st.status = 'left')
           WHEN p_message_type = 'trial_confirmation' AND p_related_type = 'class_session' THEN
           EXISTS (SELECT 1 FROM public.class_session s
                    WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_related_id
                      AND (s.status = 'cancelled' OR s.starts_at <= now()))
         ELSE false END $$;
REVOKE ALL ON FUNCTION app_message_obsolete(text, text, uuid, uuid) FROM PUBLIC;

-- 0094's app_message_related_holds, verbatim.
CREATE OR REPLACE FUNCTION app_message_related_holds(p_message_type text, p_related_type text, p_related_id uuid,
                                                     p_student_id uuid, p_branch_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_tenant_id() IS NOT NULL
         AND p_related_id IS NOT NULL AND p_student_id IS NOT NULL AND p_branch_id IS NOT NULL
         AND (p_message_type || ':' || p_related_type) IN ('absent_notice:class_session',
               'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report',
               'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment',
               'renewal_reminder:enrolment', 'makeup_confirmation:class_session',
               'makeup_reminder:class_session', 'schedule_change:class_session', 'consent_request:student',
               'trial_confirmation:class_session')
         AND CASE p_related_type
           WHEN 'student' THEN p_related_id = p_student_id
           WHEN 'enrolment' THEN EXISTS (
             SELECT 1 FROM public.enrolment e
              WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_related_id
                AND e.student_id = p_student_id AND e.branch_id = p_branch_id)
           WHEN 'absence_report' THEN EXISTS (
             SELECT 1 FROM public.absence_report a
              WHERE a.tenant_id = public.app_current_tenant_id() AND a.id = p_related_id
                AND a.student_id = p_student_id AND a.branch_id = p_branch_id)
           WHEN 'class_session' THEN EXISTS (
             SELECT 1 FROM public.class_session cs
               JOIN public.tenant t ON t.id = cs.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE cs.tenant_id = public.app_current_tenant_id() AND cs.id = p_related_id
                AND cs.branch_id = p_branch_id
                AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
           WHEN 'lesson_report' THEN EXISTS (
             SELECT 1 FROM public.lesson_report lr
               JOIN public.class_session cs ON cs.tenant_id = lr.tenant_id AND cs.id = lr.class_session_id
               JOIN public.tenant t ON t.id = lr.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = lr.tenant_id AND ce.class_id = lr.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE lr.tenant_id = public.app_current_tenant_id() AND lr.id = p_related_id
                AND lr.branch_id = p_branch_id
                AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
           WHEN 'exercise' THEN EXISTS (
             SELECT 1 FROM public.exercise x
               JOIN public.class_session cs ON cs.tenant_id = x.tenant_id AND cs.id = x.class_session_id
               JOIN public.tenant t ON t.id = cs.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE x.tenant_id = public.app_current_tenant_id() AND x.id = p_related_id
                AND x.branch_id = p_branch_id
                AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
           ELSE false
         END, false) $$;

DROP FUNCTION app_schedule_notice_obsolete(uuid, uuid, timestamptz);
DROP FUNCTION app_schedule_notice_student_items(uuid, uuid, timestamptz);

DROP POLICY schedule_change_portal_read ON schedule_change;

DROP POLICY schedule_notice_change_delete ON schedule_notice_change;
DROP POLICY schedule_notice_change_update ON schedule_notice_change;
DROP POLICY schedule_notice_change_insert ON schedule_notice_change;
DROP POLICY schedule_notice_change_select ON schedule_notice_change;
DROP POLICY tenant_branch_isolation ON schedule_notice_change;
REVOKE ALL ON schedule_notice_change FROM iem_app;
DROP TABLE "schedule_notice_change";
DROP POLICY schedule_notice_delete ON schedule_notice;
DROP POLICY schedule_notice_update ON schedule_notice;
DROP POLICY schedule_notice_insert ON schedule_notice;
DROP POLICY schedule_notice_select ON schedule_notice;
DROP POLICY tenant_branch_isolation ON schedule_notice;
REVOKE ALL ON schedule_notice FROM iem_app;
DROP TABLE "schedule_notice";

ALTER TABLE "message" DROP CONSTRAINT "message_related_type_check";
ALTER TABLE "message" ADD CONSTRAINT "message_related_type_check" CHECK ("message"."related_type" in ('student', 'enrolment', 'class_session', 'lesson_report', 'exercise', 'absence_report'));
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:class_session', 'consent_request:student', 'trial_confirmation:class_session'));
