-- ===== #129 hand-written part ==================================================================
-- Homework reminders before the due date (issue #129, slice B; spec 01 "Homework"; defaults rows
-- 2, 53, 62 and 354 and 355; ADR 0011 §3i; architecture.md §4 "Migrated: homework reminders (#129)").
-- No generated part: src/db/schema.ts does not change (snapshot 0144_snapshot.json is 0142's,
-- chained after it). No table, column, CHECK, policy, index or audit action.
--
--   1. app_homework_reminder_items(due_on, branch, student): the exercises a student still has to
--      hand in on a day, per branch (internal; the one rule the job and the worker share).
--   2. app_homework_reminders_due(at): the reminders the homework job files now, one per student,
--      due date and branch (system actor only).
--   3. app_message_render_values: 0139's, plus the job's homework reminder rendered from the list
--      of (1) at pickup (cancelled when the list is empty) and two new last columns,
--      exercise_count and exercise_titles (dropped and created again: new columns).
--
-- No new message type or related kind: homework_reminder stays about an `exercise` (0030). A job
-- reminder names the first exercise of the student's list as its related record (the "anchor")
-- and the due date in its occasion, `due_YYYYMMDD`; staff requests keep occasion ''. The anchor
-- only keeps the idempotency key and the portal lesson link; what the message lists is computed
-- again when the worker picks it up, so an exercise removed, a due date changed, a student who
-- left the class or paused, or an anchor deleted while the message waited (quiet hours, approval)
-- is reflected: the remaining exercises are listed, or the message is cancelled when none remains.
-- Nothing is stored in params. Time setting: messaging.homework_reminder_minute (minutes after
-- local midnight, default 1080 = 18:00, defaults row 62), read with app_setting_int; on/off is the
-- homework_reminder row of message_setting (defaults row 53; #130 builds its screen). No backfill:
-- the job lists only tomorrow's due date, so go-live never sends reminders for past homework.
--
-- Numbering: 0144 at journal idx 111 (`when` 1796946000000), after 0142_portal_link_class_change
-- (#464, idx 110). 0143 is claimed by #130 (PR 467, `when` 1796944000000), not yet on main:
-- whichever merges second rechains its journal entry and snapshot after the other. 0143 does not
-- replace any function this migration replaces.
--
-- Functions this migration replaces (whoever lands a later migration that also replaces one of
-- them must carry the "0144" lines into its body, and its down script restores this body):
--   app_message_render_values(uuid)  (0139's body + "0144"; two more columns, so DROP + CREATE,
--                                     grants restated)
-- It calls, without replacing, app_message_related_holds and app_message_obsolete (0135),
-- app_enrolment_paused_on (0050) and app_setting_int (0015).
-- Rollback: drizzle/down/0144_homework_reminders.sql (refuses nothing; restores 0139's body).

-- ===== 1. The homework a student still has on a day =============================================
-- app_homework_reminder_items(p_due_on, p_branch_id, p_student_id): for the current tenant, the
-- exercises due on p_due_on at p_branch_id (NULL = every branch of the tenant), for p_student_id
-- (NULL = every student), one row per exercise and student, `rn` = its place in that student's
-- list at that branch (session start, the exercise's sort order, id; rn 1 is the job's anchor).
-- An exercise is the student's homework that day when (defaults rows 354, 355):
--   * the student is not `left`;
--   * the exercise's session is not cancelled;
--   * the student has a regular place in the session's class that began on or before the
--     session's local day and has not ended before that day nor before the due date (trial and
--     make-up places get no homework reminders; a student who left the class before the due date
--     gets none), and the place's enrolment is paused neither on the session's day (the student
--     was not in that lesson) nor on the due date.
-- Only class-level fields of the student's own classes: never another student's data. Internal
-- invoker (no EXECUTE for the app), called inside the #129 definers as the system actor, which
-- reads exercises, sessions and places through the owner-role policies (0033).
CREATE FUNCTION app_homework_reminder_items(p_due_on date, p_branch_id uuid, p_student_id uuid)
  RETURNS TABLE (branch_id uuid, student_id uuid, exercise_id uuid, class_session_id uuid, class_id uuid,
                 title text, rn integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
  v_branches uuid[];
BEGIN
  IF v_tenant IS NULL OR p_due_on IS NULL THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  IF p_branch_id IS NULL THEN
    SELECT pg_catalog.array_agg(b.id) INTO v_branches FROM public.branch b WHERE b.tenant_id = v_tenant;
  ELSE
    v_branches := ARRAY[p_branch_id];
  END IF;
  RETURN QUERY
  SELECT q.branch_id, q.student_id, q.exercise_id, q.class_session_id, q.class_id, q.title,
         (pg_catalog.row_number() OVER (PARTITION BY q.branch_id, q.student_id
                                        ORDER BY q.starts_at, q.sort_order, q.exercise_id))::integer
    FROM (SELECT DISTINCT x.branch_id, ce.student_id, x.id AS exercise_id, x.class_session_id, cs.class_id, x.title,
                 cs.starts_at, x.sort_order
            FROM public.exercise x
            JOIN public.class_session cs ON cs.tenant_id = x.tenant_id AND cs.id = x.class_session_id
                                        AND cs.status <> 'cancelled'
            JOIN public.class_enrolment ce
              ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.tag = 'regular'
             AND ce.joined_on <= (cs.starts_at AT TIME ZONE v_tz)::date
             AND (ce.left_on IS NULL
                  OR ce.left_on >= GREATEST((cs.starts_at AT TIME ZONE v_tz)::date, p_due_on))
             AND (p_student_id IS NULL OR ce.student_id = p_student_id)
            JOIN public.student s ON s.tenant_id = ce.tenant_id AND s.id = ce.student_id AND s.status <> 'left'
           WHERE x.tenant_id = v_tenant AND x.branch_id = ANY (v_branches) AND x.due_date = p_due_on
             AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE v_tz)::date)
             AND NOT public.app_enrolment_paused_on(ce.enrolment_id, p_due_on)) q;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_homework_reminder_items(date, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint

-- ===== 2. The homework job's list (#129 AC1-AC3) ===============================================
-- app_homework_reminders_due(p_at): the homework reminders to file at p_at (NULL = now), as
-- student requests (ADR 0011 §3a: the worker fans them out to the family as the student chose;
-- consent, quiet hours and the sending mode apply there, AC4). System actor only (42501
-- homework_reminders_role). Nothing when the homework_reminder type is switched off
-- (message_setting.enabled, defaults row 53; AC3) or when the tenant's local time at p_at is
-- before the send time (messaging.homework_reminder_minute, default 1080 = 18:00; AC1). From the
-- send time until local midnight, one row per student and branch that has homework due on the
-- next local day (1), listed when no job reminder of that student, branch and due date exists yet
-- (any status, so a reminder discarded, skipped or cancelled is not filed again). So one message
-- lists every exercise due that day (AC2) and a student gets at most one job reminder per due
-- date and branch; an exercise added after it was filed is not sent separately. Nothing for the
-- due day itself or earlier days: a reminder missed on the evening before (worker down) is never
-- sent late, and go-live sends no reminders for old homework (defaults row 354).
-- Columns: branch_id, student_id, exercise_id (the anchor: the first exercise of the list, the
-- message's related record), due_on, occasion 'due_YYYYMMDD', exercise_count (for the job's log).
-- The job files each row with enqueueMessage (type homework_reminder, recipient student, related
-- = exercise_id, occasion), INSERT ... ON CONFLICT DO NOTHING, no params, sent at once.
-- Ordered by branch, student.
CREATE FUNCTION app_homework_reminders_due(p_at timestamptz)
  RETURNS TABLE (branch_id uuid, student_id uuid, exercise_id uuid, due_on date, occasion text, exercise_count integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_local timestamp;
  v_minute integer;
  v_due date;
  v_occasion text;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'homework reminders are listed by the reminder job (system actor) only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'homework_reminders_role';
  END IF;
  IF NOT (SELECT coalesce(ms.enabled, true) FROM (SELECT 1) one
            LEFT JOIN public.message_setting ms
              ON ms.tenant_id = v_tenant AND ms.message_type = 'homework_reminder') THEN
    RETURN;
  END IF;
  SELECT coalesce(p_at, pg_catalog.now()) AT TIME ZONE t.time_zone INTO v_local
    FROM public.tenant t WHERE t.id = v_tenant;
  v_minute := public.app_setting_int('messaging.homework_reminder_minute', 1080, 0, 1439);
  IF (EXTRACT(HOUR FROM v_local)::integer * 60 + EXTRACT(MINUTE FROM v_local)::integer) < v_minute THEN
    RETURN;
  END IF;
  v_due := v_local::date + 1;
  v_occasion := 'due_' || pg_catalog.to_char(v_due, 'YYYYMMDD');
  RETURN QUERY
  SELECT i.branch_id, i.student_id,
         (pg_catalog.array_agg(i.exercise_id ORDER BY i.rn))[1],
         v_due, v_occasion, pg_catalog.count(*)::integer
    FROM public.app_homework_reminder_items(v_due, NULL, NULL) i
   WHERE NOT EXISTS (SELECT 1 FROM public.message x
                      WHERE x.tenant_id = v_tenant AND x.student_id = i.student_id AND x.branch_id = i.branch_id
                        AND x.message_type = 'homework_reminder' AND x.occasion = v_occasion)
   GROUP BY i.branch_id, i.student_id
   ORDER BY i.branch_id, i.student_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_homework_reminders_due(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_homework_reminders_due(timestamptz) TO iem_app;
--> statement-breakpoint

-- ===== 3. What a homework reminder lists, and whether it is still due ===========================
-- 0139's app_message_render_values, verbatim but for the lines marked "0144" (dropped and created
-- again: two new last columns). A job homework reminder (occasion 'due_YYYYMMDD', only the system
-- actor writes a non-empty occasion) is about the student's homework of that day at the message's
-- branch, not about its anchor alone: related_ok holds for it (the job named the student and
-- branch itself; the list below is the check), the list of (1) is read again at pickup and
-- `cancelled` is set when it is empty (AC2, exercises removed, the student left the class or
-- paused). Then class_name = the classes of the list, in list order, joined with ', ' (usually
-- one), due_date = the occasion's day, class_session_id = the first exercise's session (the
-- portal lesson link), exercise_count = how many exercises, exercise_titles = their titles in
-- list order (at most 20). A staff request about one exercise (occasion '') keeps its values and
-- gets exercise_count 1 and its title. Every other type: both NULL.
DROP FUNCTION app_message_render_values(uuid);
--> statement-breakpoint
CREATE FUNCTION app_message_render_values(p_message_id uuid)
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_render_values(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_message_render_values(uuid) TO iem_app;
