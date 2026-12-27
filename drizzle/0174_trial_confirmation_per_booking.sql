-- Trial confirmation per booking (issue #313 item 5; defaults row 231, decided by the owner
-- 2026-12-27; ADR 0011 §3; architecture.md "Migrated: trial confirmation per booking").
--
-- A trial cancelled and booked again into the same session filed no second confirmation: the
-- message's idempotency key (related record, type, recipient, occasion) matched the first one. The
-- occasion of a trial_confirmation is now its booking: the id of the trial place (class_enrolment)
-- as 32 hex digits. Cancelling deletes the place and booking again makes a new one, so each booking
-- has its own message, while a repeat for the same place stays a duplicate.
--
-- 1. app_message_trial_booking(occasion, student, session) (new, invoker): true for '' (rows filed
--    before 0174, or by the previous app during a deploy) and for the id of a trial place the
--    student holds now in the session's class on its local day.
-- 2. message_insert (0030, app role): staff still file no occasion, except that one. The value is
--    checked against the place, so it can carry no text. message_owner_insert (0037) stays: no
--    definer files this type.
-- 3. app_message_render_values: 0144's body plus the "0174" lines. A confirmation of a booking that
--    is gone while the student holds a new one is `cancelled`, so the family gets one message, not two.
--
-- Tag 0174_trial_confirmation_per_booking, journal idx 139, after 0173_sibling_transfer_paused_renewal. No table
-- change: the snapshot equals 0173's. Rollback: drizzle/down/0174_trial_confirmation_per_booking.sql.
CREATE FUNCTION app_message_trial_booking(p_occasion text, p_student_id uuid, p_class_session_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(p_occasion = '' OR EXISTS (
          SELECT 1 FROM public.class_session cs
            JOIN public.tenant t ON t.id = cs.tenant_id
            JOIN public.class_enrolment ce
              ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
             AND ce.tag = 'trial' AND ce.joined_on = (cs.starts_at AT TIME ZONE t.time_zone)::date
           WHERE cs.tenant_id = public.app_current_tenant_id() AND cs.id = p_class_session_id
             AND pg_catalog.replace(ce.id::text, '-', '') = p_occasion), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_trial_booking(text, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_message_trial_booking(text, uuid, uuid) TO iem_app;
--> statement-breakpoint
ALTER POLICY message_insert ON message
  WITH CHECK (coalesce(
    app_current_actor_type() = 'system'
    OR (app_current_actor_type() = 'user'
        AND app_message_type_allowed(message_type)
        AND requested_by = app_current_user_id()
        AND params = '{}'::jsonb AND (occasion = '' OR (message_type = 'trial_confirmation'
                                                       AND app_message_trial_booking(occasion, student_id, related_id)))
        AND status = 'queued' AND attempts = 0
        AND channel IS NULL AND template_id IS NULL AND default_template_id IS NULL
        AND template_revision IS NULL AND rendered_text IS NULL AND last_error_code IS NULL
        AND last_attempt_at IS NULL AND provider_message_id IS NULL AND cost_vnd IS NULL
        AND sent_at IS NULL
        AND app_message_related_belongs(related_type, related_id, student_id, branch_id)), false)
    AND coalesce(app_message_recipient_in_branch(student_id, guardian_id, branch_id), false));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean,
                 class_session_id uuid, change_kind text, change_count integer, room_name text,
                 previous_class_name text,
                 exercise_count integer, exercise_titles text[]) -- 0144
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
  v_today date; -- 0136
  v_obsolete boolean; -- 0136
  v_class uuid;
  v_session uuid;
  v_room uuid;
  v_previous_class uuid;
  v_homework_due date; -- 0144
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message values are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.message_type, x.recipient_kind, x.branch_id, x.student_id, x.guardian_id, x.related_type, x.related_id,
         x.occasion -- 0136
    INTO m
    FROM public.message x WHERE x.tenant_id = v_tenant AND x.id = p_message_id
     AND x.status NOT IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- 0144 (#129): a job homework reminder is about the student's homework of its due date.
  IF m.message_type = 'homework_reminder' AND m.occasion ~ '^due_[0-9]{8}$' THEN
    v_homework_due := pg_catalog.to_date(pg_catalog.substr(m.occasion, 5), 'YYYYMMDD');
  END IF;
  related_ok := public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                 m.branch_id)
                OR v_homework_due IS NOT NULL; -- 0144
  IF NOT related_ok THEN
    RETURN NEXT;
    RETURN;
  END IF;
  cancelled := public.app_message_obsolete(m.message_type, m.related_type, m.related_id, m.student_id);
  -- 0174 (#313): a trial confirmation names its booking. Booked again after a cancel, the student has
  -- a place again (related_ok), but the first booking's message is superseded by the new one.
  cancelled := cancelled OR (m.message_type = 'trial_confirmation'
                             AND NOT public.app_message_trial_booking(m.occasion, m.student_id, m.related_id));

  SELECT t.name, (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO center_name, v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  -- 0136: the tuition reminders name the student too.
  SELECT s.full_name INTO student_name FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = m.student_id;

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
    -- 0137 (#422): sessions left as everywhere else (0132's sessions-used rule, read through
    -- app_enrolment_sessions_left: the system actor inside this definer is one of its callers).
    SELECT c.name INTO course_name
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
    SELECT l.sessions_left INTO sessions_left
      FROM public.app_enrolment_sessions_left(ARRAY[m.related_id]) l;
    -- 0139 (#128 AC2): no longer due once the renewal is renewed, lost or closed, the enrolment
    -- is cancelled or paused today, or a payment was recorded for a new enrolment of the student
    -- at the branch (app_renewal_reminder_obsolete); the worker then cancels it at pickup.
    cancelled := cancelled OR public.app_renewal_reminder_obsolete(m.related_id, v_today);
  ELSIF m.message_type IN ('payment_reminder', 'overdue_reminder') THEN
    -- 0136 (#119): the course, and the amount and due date the occasion names (or, for a staff
    -- request, the next unpaid instalment / what is overdue now); no longer due -> cancelled.
    SELECT c.name INTO course_name
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
    SELECT tv.amount_due_vnd, tv.payment_due_date, tv.obsolete INTO amount_due_vnd, payment_due_date, v_obsolete
      FROM public.app_message_tuition_values(m.message_type, m.related_id, m.occasion, v_today) tv;
    cancelled := cancelled OR coalesce(v_obsolete, false);
  ELSIF m.related_type = 'absence_report' THEN
    SELECT a.from_date, a.to_date INTO absence_from, absence_to
      FROM public.absence_report a WHERE a.tenant_id = v_tenant AND a.id = m.related_id;
  ELSIF m.related_type = 'schedule_notice' THEN
    -- 0133 (#139): the first item and the number of items (3).
    SELECT i.class_id, i.kind, i.previous_starts_at, i.starts_at, i.room_id, (count(*) OVER ())::integer
      INTO v_class, change_kind, previous_starts_at, session_starts_at, v_room, change_count
      FROM public.app_schedule_notice_student_items(m.related_id, m.student_id, now()) i
     ORDER BY LEAST(i.previous_starts_at, i.starts_at), i.class_session_id
     LIMIT 1;
    IF v_class IS NOT NULL THEN
      SELECT c.name INTO class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_class;
    ELSE
      change_count := 0;
    END IF;
    IF v_room IS NOT NULL AND change_kind IN ('moved', 'room') THEN
      SELECT r.name INTO room_name FROM public.room r WHERE r.tenant_id = v_tenant AND r.id = v_room;
    END IF;
  ELSIF m.related_type = 'class_enrolment' THEN
    -- 0135 (#378): the new place of a move; the old class through moved_from_id; the first
    -- session of the new class still to come (app_class_change_first_session) and its room.
    SELECT ce.class_id, o.class_id INTO v_class, v_previous_class
      FROM public.class_enrolment ce
      LEFT JOIN public.class_enrolment o ON o.tenant_id = ce.tenant_id AND o.id = ce.moved_from_id
     WHERE ce.tenant_id = v_tenant AND ce.id = m.related_id;
    SELECT c.name INTO class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_class;
    SELECT c.name INTO previous_class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_previous_class;
    SELECT f.starts_at, f.room_id INTO session_starts_at, v_room
      FROM public.app_class_change_first_session(m.related_id, now()) f;
    IF v_room IS NOT NULL THEN
      SELECT r.name INTO room_name FROM public.room r WHERE r.tenant_id = v_tenant AND r.id = v_room;
    END IF;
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
  -- 0144 (#129): what a homework reminder lists.
  IF v_homework_due IS NOT NULL THEN
    SELECT pg_catalog.count(*)::integer, (pg_catalog.array_agg(i.title ORDER BY i.rn))[1:20],
           (pg_catalog.array_agg(i.class_session_id ORDER BY i.rn))[1]
      INTO exercise_count, exercise_titles, class_session_id
      FROM public.app_homework_reminder_items(v_homework_due, m.branch_id, m.student_id) i;
    SELECT pg_catalog.string_agg(c.name, ', ' ORDER BY f.first_rn) INTO class_name
      FROM (SELECT i.class_id, pg_catalog.min(i.rn) AS first_rn
              FROM public.app_homework_reminder_items(v_homework_due, m.branch_id, m.student_id) i
             GROUP BY i.class_id) f
      JOIN public.class c ON c.tenant_id = v_tenant AND c.id = f.class_id;
    due_date := v_homework_due;
    session_starts_at := NULL;
    -- Held past its due date (staff approval, worker down): never sent late (row 354). The due
    -- day itself may still go (quiet hours hold an evening reminder until the morning).
    cancelled := cancelled OR exercise_count = 0 OR v_today > v_homework_due;
  ELSIF m.message_type = 'homework_reminder' THEN
    SELECT 1, ARRAY[x.title] INTO exercise_count, exercise_titles
      FROM public.exercise x WHERE x.tenant_id = v_tenant AND x.id = m.related_id;
  END IF;
  IF m.message_type IN ('makeup_confirmation', 'makeup_reminder', 'trial_confirmation', 'class_change') THEN
    SELECT b.name INTO branch_name FROM public.branch b WHERE b.tenant_id = v_tenant AND b.id = m.branch_id;
  END IF;

  IF m.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                        'consent_request', 'class_change', 'payment_reminder', 'overdue_reminder', -- 0136
                        'renewal_reminder') THEN -- 0139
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
