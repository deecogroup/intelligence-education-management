-- Lesson report messages (issue #94, ADR 0011 §3d): what the worker needs to send one
-- `lesson_report_ready` per roster student that links to the lesson itself in the portal.
-- Hand-written: no table, column, index, CHECK, policy or audit action changes (the snapshot is
-- a copy chained after 0042's). architecture.md §4, "Migrated: lesson report messages".
--
-- Enqueue needs nothing new: the lesson report save (teacher, or an owner / branch manager
-- correction) files one student-kind request per student of app_session_roster(session) with
-- related record the report, through enqueueMessage, as the absent notice does (0030
-- message_insert: the teacher's type table admits lesson_report_ready; app_message_related_belongs
-- admits the teacher's own report and a student on the class roster; every roster student has an
-- enrolment in the class's branch, so app_message_recipient_in_branch holds). The worker fans the
-- request out to the guardians (0033). Tested as iem_app in tests/db/lesson-report-message.test.ts.
--
-- * app_message_render_values gains a last column `class_session_id` (the function is dropped and
--   created again: a new OUT column changes the row type; the worker selects columns by name):
--   the session the message is about, only when related_ok and only for lesson_report_ready (the
--   report's session) and homework_reminder (the exercise's session), the two types whose link
--   opens the portal lesson page `/portal/learning/<class_session_id>?child=<student_id>`
--   (app_portal_student_lesson takes the session id, 0031). NULL otherwise. The system actor
--   reads no lesson report itself, so this is the worker's only way from the message to the page.
-- * app_message_obsolete gains a rule for lesson_report_ready: no longer due once the student's
--   status is `left` (#94 AC5). A student whose roster entry ended before the session, or a
--   report that no longer exists, already fails related_ok (`related_mismatch`, 0033).
-- Rollback: drizzle/down/0043_lesson_report_message.sql (exact: restores both functions of 0037).

-- ===== app_message_obsolete: + lesson_report_ready (#94 AC5) ====================================
-- Same function as 0037 with a second rule. lesson_report_ready (related lesson_report): true
-- when the message's student has left the center (student.status = 'left') by the time the
-- worker picks the message up; the worker then records `cancelled` and sends nothing (ADR 0011
-- §3c). A student who is still on the books but whose roster entry ended before the report's
-- session is refused earlier, by related_ok. SECURITY INVOKER, no grant to the app role, as
-- before (the owner-role student read admits the system actor, 0009).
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
         ELSE false END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_obsolete(text, text, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint

-- ===== app_message_render_values: + class_session_id (#94) ======================================
-- Same function as 0037, with one more column at the end:
--   class_session_id  only when related_ok, for lesson_report_ready and homework_reminder: the
--                     session of the report / exercise, i.e. the id the portal lesson page takes
--                     (`/portal/learning/<id>`, app_portal_student_lesson, 0031). NULL otherwise.
--                     An id only: the page itself re-checks the account, the student and the
--                     roster on every request.
-- Raises 42501 unless the context is the system actor of a tenant. SECURITY DEFINER (owner
-- iem_owner, pinned search_path), STABLE; EXECUTE to iem_app only.
DROP FUNCTION app_message_render_values(uuid);
--> statement-breakpoint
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_render_values(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_message_render_values(uuid) TO iem_app;
