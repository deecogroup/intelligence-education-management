CREATE INDEX "pause_tenant_branch_ends_on_idx" ON "pause" USING btree ("tenant_id","branch_id","ends_on") WHERE "pause"."status" = 'active';--> statement-breakpoint
-- What a pause does (issue #123; defaults rows 11, 116, 117, 136-139). Generated part: one index,
-- pause_tenant_branch_ends_on_idx (app_pause_returns' window per branch). Everything below the
-- index is hand-written. Journal idx 51, after 0053_transfer_as_of (snapshot chained after
-- 0053's). architecture.md §4 "Migrated: pause effects".
--
-- One rule, read at query time, no stored roster state and no job: on a local date inside an
-- ACTIVE pause of an enrolment, the student of that enrolment is NOT EXPECTED at any session of
-- any class place of the enrolment. The class place itself is untouched (class_enrolment keeps
-- joined_on / left_on), so the student holds the seat, stays on the class list with the pause
-- dates, and is expected again from the day after the pause without anything being written
-- (#123 AC3). Consequences, all through app_enrolment_paused_on (0050):
-- * app_session_roster: paused students are left out, so the attendance sheet, the teacher's
--   session view, the lesson report and its message (0043) skip them: never marked absent, so no
--   absent notice and no make-up credit (#123 AC1);
-- * attendance_guard: a mark for a paused day is refused (23514 attendance_enrolment_paused),
--   under a shared per-enrolment lock that pause_guard takes exclusively;
-- * pause_guard: a new or lengthened pause may not cover a day whose attendance was already
--   taken (23514 pause_attendance_taken, DETAIL first_day=);
-- * app_class_roster: the student stays listed (seat held, capacity counts them) with the
--   current or next pause (paused_from, paused_to; new columns, so DROP + CREATE);
-- * app_session_absences (excused pre-marks, absent-notice skip), app_absence_sessions (the
--   portal absence form), app_portal_student_sessions (the portal timetable) and
--   app_message_related_holds (class-session, lesson-report and exercise messages: a message
--   queued before the pause is dropped as related_mismatch when it is sent) leave paused days
--   out.
-- Not here: the portal's past lessons (0031) still show what the class learnt during a pause
-- (catch-up material); payment due dates do not move (defaults row 117); the end date of a course
-- sold by months is derived in TypeScript (setting pauses.extend_month_courses, defaults row 137).
--
-- Row security: pause rows (with the reason, which may mention a family matter) are read by the
-- owner, branch managers and accountants only (#123 roles; sales lose the read they had in 0050).
-- Two readers without the reason:
-- * app_enrolment_pause_periods(enrolment_ids): SECURITY DEFINER, active pause dates for any
--   signed-in staff user, bound by the tenant and branch policies (a sales user's student
--   profile, slice B's staff absence form);
-- * app_pause_returns(branch_ids, from, to): SECURITY INVOKER, the pauses ending in a window and
--   whether the student returns to a class session, the class has no session left, or there is
--   no class place (#123 AC3: staff are alerted).
-- The portal definers run as iem_owner in the anonymous context, which has no branch: a
-- read-only owner-role policy (pause_portal_read) lets them see pauses, as enrolment_portal_read.
--
-- Rollback: drizzle/down/0054_pause_rosters.sql restores the earlier bodies verbatim (0005/0015
-- rosters, 0008 attendance_guard, 0022, 0033, 0035, 0037 and 0050 functions), the 0050 pause_select
-- policy, and drops the new readers, the portal policy and the index. Reversible; no data involved.

-- ===== 1. Who reads pause rows ====================================================================
DROP POLICY pause_select ON pause;
--> statement-breakpoint
CREATE POLICY pause_select ON pause AS RESTRICTIVE FOR SELECT TO iem_app
  USING (coalesce(app_current_role() IN ('owner', 'branch_manager', 'accountant'), false));
--> statement-breakpoint
CREATE POLICY pause_portal_read ON pause FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint

-- ===== 2. Session roster: paused students are not expected =======================================
CREATE OR REPLACE FUNCTION app_session_roster(p_class_session_id uuid)
  RETURNS TABLE (class_enrolment_id uuid, student_id uuid, student_code text, full_name text, tag text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT ce.id, st.id, st.student_code, st.full_name, ce.tag
        FROM public.class_session s
        JOIN public.tenant t ON t.id = s.tenant_id
        JOIN public.class_enrolment ce
          ON ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
        JOIN public.student st ON st.tenant_id = ce.tenant_id AND st.id = ce.student_id
        WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id
          AND (public.app_can_see_student_records() OR public.app_current_role() IN ('teacher', 'hr'))
          AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE t.time_zone)::date)
        ORDER BY st.full_name, st.student_code $$;
--> statement-breakpoint

-- ===== 3. Class roster: the seat is held; the pause is shown ======================================
-- As 0015, plus paused_from / paused_to: the place's enrolment's first active pause that ends on
-- or after the day asked (p_on, or today in the tenant's time zone when NULL), i.e. the current
-- or the next pause; NULL when none. Dates only, never the reason.
DROP FUNCTION app_class_roster(uuid, date);
--> statement-breakpoint
CREATE FUNCTION app_class_roster(p_class_id uuid, p_on date)
  RETURNS TABLE (class_enrolment_id uuid, student_id uuid, student_code text, full_name text,
                 joined_on date, left_on date, tag text, paused_from date, paused_to date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT ce.id, st.id, st.student_code, st.full_name, ce.joined_on, ce.left_on, ce.tag,
               pz.starts_on, pz.ends_on
        FROM public.class c
        JOIN public.tenant t ON t.id = c.tenant_id
        JOIN public.class_enrolment ce ON ce.tenant_id = c.tenant_id AND ce.class_id = c.id
        JOIN public.student st ON st.tenant_id = ce.tenant_id AND st.id = ce.student_id
        LEFT JOIN LATERAL (
          SELECT p.starts_on, p.ends_on FROM public.pause p
           WHERE p.tenant_id = ce.tenant_id AND p.enrolment_id = ce.enrolment_id AND p.status = 'active'
             AND p.ends_on >= coalesce(p_on, (now() AT TIME ZONE t.time_zone)::date)
           ORDER BY p.starts_on LIMIT 1) pz ON true
        WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_class_id
          AND public.app_current_actor_type() = 'user'
          AND (public.app_can_see_student_records()
               OR (public.app_current_role() = 'teacher'
                   AND (c.teacher_id = public.app_current_teacher_id()
                        OR EXISTS (SELECT 1 FROM public.class_session s
                                   WHERE s.tenant_id = c.tenant_id AND s.class_id = c.id
                                     AND s.teacher_id = public.app_current_teacher_id()))))
          AND CASE WHEN p_on IS NULL
                   THEN ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date
                   ELSE ce.joined_on <= p_on AND (ce.left_on IS NULL OR ce.left_on >= p_on) END
        ORDER BY st.full_name, st.student_code $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_class_roster(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_class_roster(uuid, date) TO iem_app;
--> statement-breakpoint

-- ===== 4. Attendance: no mark on a paused day ====================================================
-- As 0008, plus: the place's enrolment is not paused on the session's local date (23514
-- attendance_enrolment_paused; the attendance service maps 23514 to roster_changed). The check
-- runs under a SHARED advisory lock on the enrolment ('pause:' key of pause_guard), so a pause
-- saved concurrently either is seen here or sees this mark (pause_attendance_taken); attendance
-- saves never wait for each other.
CREATE OR REPLACE FUNCTION attendance_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_day date;
  v_status text;
  v_enrolment uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := public.app_current_user_id();
    NEW.recorded_at := now();
    NEW.updated_by := public.app_current_user_id();
    SELECT (s.starts_at AT TIME ZONE t.time_zone)::date, s.status INTO v_day, v_status
      FROM public.class_session s JOIN public.tenant t ON t.id = s.tenant_id
      WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the session of this attendance was not found'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_status = 'cancelled' THEN
      RAISE EXCEPTION 'attendance cannot be taken for a cancelled session'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT ce.enrolment_id INTO v_enrolment
      FROM public.class_enrolment ce
      WHERE ce.tenant_id = NEW.tenant_id AND ce.id = NEW.class_enrolment_id
        AND ce.joined_on <= v_day AND (ce.left_on IS NULL OR ce.left_on >= v_day);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the student is not on the roster of this session'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('pause:' || NEW.tenant_id::text || ':' || v_enrolment::text, 0));
    IF EXISTS (SELECT 1 FROM public.pause p
                WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = v_enrolment
                  AND p.status = 'active' AND v_day BETWEEN p.starts_on AND p.ends_on) THEN
      RAISE EXCEPTION 'the student''s enrolment is paused on the day of this session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_enrolment_paused';
    END IF;
  ELSE
    NEW.recorded_by := OLD.recorded_by;
    NEW.recorded_at := OLD.recorded_at;
    NEW.updated_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- ===== 5. pause_guard: a pause never covers attendance already taken =============================
-- As 0050, plus (after the per-enrolment lock, so a concurrent attendance save is seen): a new or
-- lengthened pause may not cover a local day on which attendance of the enrolment (any class
-- place, any mark) is recorded: 23514 pause_attendance_taken, DETAIL first_day=. A pause may
-- start in the past when nothing was marked. Shortening and cancelling are never refused.
CREATE OR REPLACE FUNCTION pause_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_max integer;
  v_e record;
  v_marked date;
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NULL;
  END IF;
  SELECT e.status, e.start_date, e.end_date INTO v_e FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id;
  IF TG_OP = 'INSERT' AND v_e.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'only an active enrolment can be paused'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_enrolment_not_active';
  END IF;
  -- A new pause, or a longer one. Shortening (or cancelling) is always allowed, so a branch
  -- manager may shorten a pause the owner made longer than the limit, or one that ends after an
  -- enrolment end date set later.
  IF TG_OP = 'INSERT' OR NEW.ends_on > OLD.ends_on THEN
    IF NEW.starts_on < v_e.start_date OR NEW.ends_on > v_e.end_date THEN
      RAISE EXCEPTION 'a pause lies within the enrolment''s start and end dates'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_outside_enrolment',
              DETAIL = pg_catalog.format('start_date=%s end_date=%s', v_e.start_date, coalesce(v_e.end_date::text, ''));
    END IF;
    v_max := public.app_setting_int('pauses.max_days', 60, 1, 365);
    IF NEW.ends_on - NEW.starts_on + 1 > v_max AND public.app_current_role() IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'a pause longer than % days needs the owner', v_max
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pause_owner_required',
              DETAIL = pg_catalog.format('max_days=%s', v_max);
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pause:' || NEW.tenant_id::text || ':' || NEW.enrolment_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.pause p
              WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id AND p.id <> NEW.id
                AND p.status = 'active' AND p.starts_on <= NEW.ends_on AND NEW.starts_on <= p.ends_on) THEN
    RAISE EXCEPTION 'pauses of an enrolment do not overlap'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'pause_overlap';
  END IF;
  IF TG_OP = 'INSERT' OR NEW.ends_on > OLD.ends_on THEN
    SELECT pg_catalog.min((s.starts_at AT TIME ZONE t.time_zone)::date) INTO v_marked
      FROM public.class_enrolment ce
      JOIN public.attendance a ON a.tenant_id = ce.tenant_id AND a.class_enrolment_id = ce.id
      JOIN public.class_session s ON s.tenant_id = a.tenant_id AND s.id = a.class_session_id
      JOIN public.tenant t ON t.id = s.tenant_id
     WHERE ce.tenant_id = NEW.tenant_id AND ce.enrolment_id = NEW.enrolment_id
       AND (s.starts_at AT TIME ZONE t.time_zone)::date BETWEEN NEW.starts_on AND NEW.ends_on;
    IF v_marked IS NOT NULL THEN
      RAISE EXCEPTION 'attendance is already taken on a day of this pause'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_attendance_taken',
              DETAIL = pg_catalog.format('first_day=%s', v_marked);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- ===== 6. Absences and the portal timetable skip paused days ======================================
-- app_session_absences (0022): only students on the session roster, now without paused ones.
CREATE OR REPLACE FUNCTION app_session_absences(p_class_session_id uuid)
  RETURNS TABLE (student_id uuid, absence_report_id uuid, status text, reason text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT DISTINCT ON (ce.student_id) ce.student_id, ar.id, ar.status, ar.reason
        FROM public.class_session s
        JOIN public.tenant t ON t.id = s.tenant_id
        JOIN public.class_enrolment ce
          ON ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
        JOIN public.absence_report ar
          ON ar.tenant_id = s.tenant_id AND ar.student_id = ce.student_id
         AND (ar.class_session_id = s.id
              OR (ar.class_session_id IS NULL
                  AND ar.from_date <= (s.starts_at AT TIME ZONE t.time_zone)::date
                  AND ar.to_date >= (s.starts_at AT TIME ZONE t.time_zone)::date))
        WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id
          AND (public.app_can_see_student_records()
               OR coalesce(public.app_current_role() = 'teacher', false)
               OR coalesce(public.app_current_actor_type() = 'system', false))
          AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE t.time_zone)::date)
        ORDER BY ce.student_id, (ar.status = 'recorded') DESC, ar.created_at DESC, ar.id $$;
--> statement-breakpoint
-- app_absence_sessions (0037, the portal absence form): a paused day has no session to report.
CREATE OR REPLACE FUNCTION app_absence_sessions(p_student_id uuid, p_from date, p_to date)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz, ends_at timestamptz,
                 session_day date, status text, attendance_taken boolean, started boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT cs.id, c.id, c.name, cs.starts_at, cs.ends_at, (cs.starts_at AT TIME ZONE t.time_zone)::date,
               cs.status,
               EXISTS (SELECT 1 FROM public.attendance a
                        WHERE a.tenant_id = cs.tenant_id AND a.class_session_id = cs.id AND a.student_id = p_student_id),
               cs.starts_at <= now()
          FROM public.class_session cs
          JOIN public.tenant t ON t.id = cs.tenant_id
          JOIN public.class c ON c.tenant_id = cs.tenant_id AND c.id = cs.class_id
         WHERE cs.tenant_id = public.app_current_tenant_id()
           AND cs.status <> 'cancelled'
           AND (cs.starts_at AT TIME ZONE t.time_zone)::date BETWEEN p_from AND p_to
           AND EXISTS (SELECT 1 FROM public.class_enrolment ce
                        WHERE ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
                          AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                          AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
                          AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
         ORDER BY cs.starts_at, cs.id $$;
--> statement-breakpoint
-- app_portal_student_sessions (0035): upcoming sessions without the paused ones.
CREATE OR REPLACE FUNCTION app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, status text, branch_name text, room_name text,
                 teacher_display_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, c.id, c.name, s.starts_at, s.ends_at, s.status, b.name, r.name,
           tc.display_name
      FROM public.class_enrolment ce
      JOIN public.tenant t ON t.id = ce.tenant_id
      JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
      JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
      JOIN public.branch b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
      LEFT JOIN public.room r ON r.tenant_id = s.tenant_id AND r.id = s.room_id
      LEFT JOIN public.teacher tc
        ON tc.tenant_id = s.tenant_id AND tc.id = coalesce(s.substitute_teacher_id, s.teacher_id)
     WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
       AND s.ends_at > now()
       AND c.status IN ('planned', 'open')
       AND (ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date)
       AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
       AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
       AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE t.time_zone)::date)
     ORDER BY s.starts_at, s.id
     LIMIT p_limit;
END
$$;
--> statement-breakpoint

-- ===== 7. Messages about a paused day no longer hold ==============================================
-- app_message_related_holds (0033): the class-session, lesson-report and exercise cases also
-- require the student's place not to be paused on the session's local date, so an absent notice,
-- schedule change, make-up message, lesson-report message or homework reminder queued before a
-- pause is not sent (the worker records related_mismatch). Other cases unchanged.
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
               'makeup_reminder:class_session', 'schedule_change:class_session', 'consent_request:student')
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
--> statement-breakpoint

-- ===== 8. Pause dates without the reason ==========================================================
-- app_enrolment_pause_periods(enrolment_ids): the ACTIVE pauses (dates only) of the given
-- enrolments, by enrolment and start. For any signed-in staff user (actor 'user' with a role);
-- SECURITY DEFINER, so the role restriction of pause_select does not apply, but the tenant and
-- branch policies do: only enrolments of the caller's branches. Other actors get no rows. At
-- most 1000 ids (54000). Cross-slice reader of "is this enrolment paused" (architecture.md §3).
CREATE FUNCTION app_enrolment_pause_periods(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, starts_on date, ends_on date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR public.app_current_role() IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT p.enrolment_id, p.starts_on, p.ends_on
    FROM public.pause p
   WHERE p.tenant_id = public.app_current_tenant_id()
     AND p.enrolment_id = ANY (p_enrolment_ids)
     AND p.status = 'active'
   ORDER BY p.enrolment_id, p.starts_on;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_pause_periods(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_pause_periods(uuid[]) TO iem_app;
--> statement-breakpoint

-- ===== 9. Returns from a pause (#123 AC3) =========================================================
-- app_pause_returns(branch_ids, from, to): one row per ACTIVE pause of an ACTIVE enrolment that
-- ends on a local date in [from, to], at p_branch_ids (NULL = every branch of the context), by
-- end date:
--   return_on       ends_on + 1, the first day the student is expected again;
--   return_state    'returns'      a class place of the enrolment that is open on or after
--                                  return_on, in a planned or open class, has a session (not
--                                  cancelled) on or after return_on: class_id and
--                                  next_session_at are the earliest such session's;
--                   'class_ended'  the enrolment has a place open during or after the pause,
--                                  but no such session is left: class_id is that place's class
--                                  (the latest joined), next_session_at NULL;
--                   'no_class'     no such place; class_id and next_session_at NULL.
-- Staff are alerted with the rows whose state is not 'returns'. SECURITY INVOKER: the owner,
-- branch managers and accountants (pause_select), else 42501 pause_returns_role (also for every
-- actor other than a signed-in user); 22023 pause_returns_filter for a NULL date, from > to, a
-- window of more than 367 days (to - from > 366), a NULL branch id or more than 1000 branches.
CREATE FUNCTION app_pause_returns(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (pause_id uuid, enrolment_id uuid, student_id uuid, branch_id uuid, starts_on date,
                 ends_on date, return_on date, return_state text, class_id uuid, next_session_at timestamptz)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'accountant'), false) THEN
    RAISE EXCEPTION 'returns from pauses are read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pause_returns_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR p_to - p_from > 366
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a window of at most 367 days with both dates in order, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'pause_returns_filter';
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
  SELECT p.id, p.enrolment_id, e.student_id, p.branch_id, p.starts_on, p.ends_on, p.ends_on + 1,
         CASE WHEN nx.class_id IS NOT NULL THEN 'returns'
              WHEN pl.class_id IS NOT NULL THEN 'class_ended'
              ELSE 'no_class' END,
         coalesce(nx.class_id, pl.class_id),
         nx.starts_at
    FROM public.pause p
    JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id AND e.status = 'active'
    LEFT JOIN LATERAL (
      SELECT ce.class_id, s.starts_at
        FROM public.class_enrolment ce
        JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id AND c.status IN ('planned', 'open')
        JOIN LATERAL (
          SELECT s.starts_at FROM public.class_session s
           WHERE s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id AND s.status <> 'cancelled'
             AND s.starts_at >= (GREATEST(p.ends_on + 1, ce.joined_on)::timestamp AT TIME ZONE v_tz)
             AND (ce.left_on IS NULL OR s.starts_at < ((ce.left_on + 1)::timestamp AT TIME ZONE v_tz))
           ORDER BY s.starts_at LIMIT 1) s ON true
       WHERE ce.tenant_id = p.tenant_id AND ce.enrolment_id = p.enrolment_id
         AND (ce.left_on IS NULL OR ce.left_on > p.ends_on)
       ORDER BY s.starts_at, ce.class_id LIMIT 1) nx ON true
    LEFT JOIN LATERAL (
      SELECT ce.class_id
        FROM public.class_enrolment ce
       WHERE ce.tenant_id = p.tenant_id AND ce.enrolment_id = p.enrolment_id
         AND (ce.left_on IS NULL OR ce.left_on >= p.starts_on)
       ORDER BY ce.joined_on DESC, ce.class_id LIMIT 1) pl ON true
   WHERE p.tenant_id = v_tenant AND p.status = 'active'
     AND p.ends_on BETWEEN p_from AND p_to
     AND (p_branch_ids IS NULL OR p.branch_id = ANY (p_branch_ids))
   ORDER BY p.ends_on, p.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_pause_returns(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_pause_returns(uuid[], date, date) TO iem_app;
