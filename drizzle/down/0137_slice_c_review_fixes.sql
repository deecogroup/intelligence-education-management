-- Rollback of 0137_slice_c_review_fixes (#450). Applied by `pnpm db:rollback` as the owner role.
-- Nothing to refuse: 0137 adds no table, column, CHECK, policy or audit action. Drops the trigger
-- class_session_makeup_reminder_shift and its function, and restores 0050's app_enrolment_end,
-- 0136's app_message_render_values, 0015's class_session_guard and 0106's
-- app_leave_request_sessions, verbatim (same signatures, so CREATE OR REPLACE keeps the grants).
-- Make-up credits released by an ended enrolment stay `available`; reminders already moved stay
-- at their new time. Deploy the previous app first (nothing in the app depends on 0137).
DROP TRIGGER class_session_makeup_reminder_shift ON class_session;
DROP FUNCTION class_session_makeup_reminder_shift();

-- 0050's app_enrolment_end, verbatim.
CREATE OR REPLACE FUNCTION app_enrolment_end(p_enrolment_id uuid, p_from date) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_closed integer;
  v_removed integer;
BEGIN
  UPDATE public.enrolment e
     SET status = 'finished', end_date = GREATEST(e.start_date, p_from - 1)
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  UPDATE public.class_enrolment ce
     SET left_on = p_from - 1
   WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = p_enrolment_id
     AND ce.joined_on < p_from AND (ce.left_on IS NULL OR ce.left_on >= p_from);
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  DELETE FROM public.class_enrolment ce
   WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = p_enrolment_id AND ce.joined_on >= p_from;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_closed + v_removed;
END
$$;

-- 0136's app_message_render_values, verbatim (0135's body plus the `-- 0136` lines; 0136's own
-- rollback restores 0135's).
CREATE OR REPLACE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean,
                 class_session_id uuid, change_kind text, change_count integer, room_name text,
                 previous_class_name text)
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
  related_ok := public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                 m.branch_id);
  IF NOT related_ok THEN
    RETURN NEXT;
    RETURN;
  END IF;
  cancelled := public.app_message_obsolete(m.message_type, m.related_type, m.related_id, m.student_id);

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
    SELECT c.name,
           CASE WHEN e.sessions_purchased IS NOT NULL THEN GREATEST(0, e.sessions_purchased - (
             SELECT count(*) FROM public.attendance a
               JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
              WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = e.id
                AND a.status IN ('present', 'late', 'absent'))::integer) END
      INTO course_name, sessions_left
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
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
  IF m.message_type IN ('makeup_confirmation', 'makeup_reminder', 'trial_confirmation', 'class_change') THEN
    SELECT b.name INTO branch_name FROM public.branch b WHERE b.tenant_id = v_tenant AND b.id = m.branch_id;
  END IF;

  IF m.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                        'consent_request', 'class_change', 'payment_reminder', 'overdue_reminder') THEN -- 0136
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

-- 0015's class_session_guard, verbatim.
CREATE OR REPLACE FUNCTION class_session_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_role text := public.app_current_role();
BEGIN
  IF TG_OP = 'UPDATE' AND v_role = 'teacher' THEN
    IF (to_jsonb(NEW) - 'status' - 'taught_at' - 'updated_at' - 'version')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'taught_at' - 'updated_at' - 'version')
       OR (NEW.status IS DISTINCT FROM OLD.status
           AND NOT (NEW.status = 'taught' AND OLD.status IN ('scheduled', 'moved'))) THEN
      RAISE EXCEPTION 'a teacher may only mark their own session as taught'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = OLD.status THEN
      NEW.taught_at := OLD.taught_at;
    ELSE
      IF NOT EXISTS (SELECT 1 FROM public.app_attendance_window(NEW.starts_at) w
                     WHERE now() < w.closes_at) THEN
        RAISE EXCEPTION 'the attendance window of this session has closed; ask a branch manager'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.taught_at := now();
    END IF;
  ELSE
    IF NOT coalesce(v_role IN ('owner', 'branch_manager'), false)
       AND ((TG_OP = 'INSERT' AND NEW.status = 'taught')
            OR (TG_OP = 'UPDATE' AND (OLD.status = 'taught' OR NEW.status = 'taught'))) THEN
      RAISE EXCEPTION 'only the session''s teacher, the owner or a branch manager may mark a session taught, and only the owner or a branch manager may change a taught session'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'taught' THEN
      IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'taught' THEN
        NEW.taught_at := coalesce(NEW.taught_at, now());
      END IF;
    ELSE
      NEW.taught_at := NULL;
    END IF;
  END IF;

  IF NEW.taught_at < NEW.starts_at THEN
    RAISE EXCEPTION 'a session cannot be taught before it starts'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.teacher_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id
          OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher_branch tb
                     WHERE tb.tenant_id = NEW.tenant_id AND tb.teacher_id = NEW.teacher_id
                       AND tb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the teacher does not teach at this branch'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.substitute_teacher_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.substitute_teacher_id IS DISTINCT FROM OLD.substitute_teacher_id
          OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher_branch tb
                     WHERE tb.tenant_id = NEW.tenant_id AND tb.teacher_id = NEW.substitute_teacher_id
                       AND tb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the substitute does not teach at this branch'
      USING ERRCODE = 'check_violation';
  END IF;
  -- As class_guard: only when set or changed, so sessions keep a teacher, substitute or room
  -- that is deactivated later.
  IF NEW.teacher_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher t
                     WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.teacher_id AND t.is_active) THEN
    RAISE EXCEPTION 'the teacher is not active'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.substitute_teacher_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.substitute_teacher_id IS DISTINCT FROM OLD.substitute_teacher_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher t
                     WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.substitute_teacher_id AND t.is_active) THEN
    RAISE EXCEPTION 'the substitute is not active'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.room_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.room_id IS DISTINCT FROM OLD.room_id)
     AND NOT EXISTS (SELECT 1 FROM public.room r
                     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.room_id AND r.is_active) THEN
    RAISE EXCEPTION 'the room is not active'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- 0106's app_leave_request_sessions, verbatim.
CREATE OR REPLACE FUNCTION app_leave_request_sessions(p_teacher_id uuid, p_starts_on date, p_ends_on date,
                                           p_starts_time time, p_ends_time time)
  RETURNS TABLE (class_session_id uuid, branch_id uuid, starts_at timestamptz, ends_at timestamptz)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  SELECT c.starts_at, c.ends_at INTO v_from, v_to
    FROM public.app_leave_request_check(p_teacher_id, p_starts_on, p_ends_on, p_starts_time, p_ends_time) c;
  RETURN QUERY SELECT s.class_session_id, s.branch_id, s.starts_at, s.ends_at
                 FROM public.app_leave_sessions(p_teacher_id, v_from, v_to) s;
END
$$;
