-- Portal attendance and make-up credits (issue #133, slice B; spec 01; defaults rows 5, 92, 204-206;
-- architecture.md §4 "Migrated: portal attendance and make-up credits"). Hand-written; no table,
-- column, index or audit action changes (the snapshot is a copy of 0084's, chained after it).
-- Rollback: drizzle/down/0085_portal_attendance.sql (reversible; no data involved): drops the two new
-- functions and makeup_credit_portal_read, restores 0063's makeup_credit_owner_select and 0054's
-- app_portal_student_sessions verbatim.
--
-- Who reads what (ADR 0010, as 0031): portal pages run in the anonymous context of the tenant and
-- get family data only from definer functions that check the account's eligible links
-- (app_portal_account_student_ids raises 42501 outside that context). The definer (iem_owner) is
-- bound by FORCE RLS: makeup_credit is branch-scoped (the anonymous actor has no branch) and its
-- restrictive owner-role SELECT policy admits staff roles, the system actor and a teacher only, so:
-- * makeup_credit_owner_select (restrictive, TO iem_owner) keeps 0063's rule OR the anonymous actor;
-- * makeup_credit_portal_read (permissive, TO iem_owner, SELECT, current tenant and anonymous
--   actor), the shape of attendance_portal_read (0031).
-- The app role gains nothing (makeup_credit_select is TO iem_app and unchanged). No other definer
-- that reads makeup_credit can run as the anonymous actor (checked: app_makeup_credit_sync_marks
-- refuses every caller but a staff user, attendance_makeup_credit_guard is a trigger of a table the
-- anonymous actor cannot write; the invoker readers app_enrolment_sessions_left and
-- app_earned_tuition_inputs are called by no portal definer).
--
-- Never returned: attendance.note (defaults row 92: free text about minors, may name a health
-- reason; staff only), makeup_credit.exception_reason (may name a health reason), granted_by,
-- scheduled_by, created_by, recorded_by / updated_by, cancelled credits, other students' rows,
-- staff names (the teacher's display name only, as 0035), money. The teacher note shown is
-- lesson_report.teacher_note, the note to the whole class that the #92 form tells teachers the
-- class's parents read (defaults row 204).
--
-- No audit entry: what a family reads here is its own child's attendance status, the class's
-- report note and make-up dates, no sensitive record (no note, no reason); same as the portal
-- lessons (0031) and timetable (0015). A new action would rebuild audit_log_action_check.

-- ===== 1. Owner-role read policies for make-up credits =========================================
DROP POLICY makeup_credit_owner_select ON makeup_credit;
--> statement-breakpoint
CREATE POLICY makeup_credit_owner_select ON makeup_credit AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_student_records() OR coalesce(app_current_actor_type() = 'system', false)
         OR (coalesce(app_current_role() = 'teacher', false)
             AND EXISTS (SELECT 1 FROM class_session s
                          WHERE s.tenant_id = makeup_credit.tenant_id AND s.id = makeup_credit.missed_class_session_id
                            AND coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id()))
         OR app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY makeup_credit_portal_read ON makeup_credit FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint

-- ===== 2. Attendance history (#133 AC1, AC3, AC4) ===============================================
-- app_portal_student_attendance(account, student, before_starts_at, before_session_id, limit): the
-- sessions that have started (starts_at <= now()) that the student was expected at, newest first
-- (starts_at DESC, id DESC):
-- * regular: a class_enrolment row of the session's class with joined_on <= the session's local
--   date (tenant time zone) and left_on NULL or >= it, and that place's enrolment not paused that
--   day (app_enrolment_paused_on, 0054: a paused child was not expected); classes of any status
--   (the child's history);
-- * make-up: the session a make-up credit of the student is booked into or was used in
--   (makeup_credit.scheduled_class_session_id, status scheduled or used; #126 writes it), with
--   is_makeup = true. A one-day roster row #126 may add for it is the same session (UNION).
-- Sessions of every status: session_status 'cancelled' (the center cancelled it) and 'moved' are
-- returned so the page marks them; attendance_status NULL = not marked (yet). teacher_note = the
-- session's lesson report note to the class (NULL without a report or note); has_report = a report
-- exists (the page links to the lesson, #95). Both only when the student has a place in the
-- session's class on its local date (0031's rule for app_portal_student_lesson: families see
-- reports of their own roster classes only); a make-up session in a class the student is not on
-- has has_report false and teacher_note NULL (the lesson page would answer 404). Keyset paging as app_portal_student_lessons (0031):
-- pass the last row's (starts_at, class_session_id); both NULL = first page; a starts_at with a NULL
-- id = rows that start strictly earlier. p_limit 1-50 (NULL or < 1: none; more: 54000). Empty when
-- the student is not one of the account's eligible students (AC4: the page answers 404).
CREATE FUNCTION app_portal_student_attendance(p_portal_account_id uuid, p_student_id uuid,
                                              p_before_starts_at timestamptz, p_before_session_id uuid,
                                              p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, session_status text,
                 attendance_status text, is_makeup boolean, has_report boolean, teacher_note text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_tz text;
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
    WITH expected AS (
      SELECT s.id AS session_id
        FROM public.class_enrolment ce
        JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
       WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
         AND s.starts_at <= pg_catalog.now()
         AND ce.joined_on <= (s.starts_at AT TIME ZONE v_tz)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE v_tz)::date)
         AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE v_tz)::date)
      UNION
      SELECT m.scheduled_class_session_id
        FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.student_id = p_student_id
         AND m.status IN ('scheduled', 'used') AND m.scheduled_class_session_id IS NOT NULL
    )
    SELECT s.id, c.id, c.code, c.name, s.starts_at, s.ends_at, (s.starts_at AT TIME ZONE v_tz)::date,
           s.status, a.status,
           EXISTS (SELECT 1 FROM public.makeup_credit m
                    WHERE m.tenant_id = s.tenant_id AND m.student_id = p_student_id
                      AND m.scheduled_class_session_id = s.id AND m.status IN ('scheduled', 'used')),
           lr.id IS NOT NULL, lr.teacher_note
      FROM expected x
      JOIN public.class_session s ON s.tenant_id = v_tenant AND s.id = x.session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      LEFT JOIN public.attendance a
        ON a.tenant_id = s.tenant_id AND a.class_session_id = s.id AND a.student_id = p_student_id
      CROSS JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM public.class_enrolment ce
                        WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
                          AND ce.student_id = p_student_id
                          AND ce.joined_on <= (s.starts_at AT TIME ZONE v_tz)::date
                          AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE v_tz)::date))
          AS on_roster) r
      LEFT JOIN public.lesson_report lr
        ON lr.tenant_id = s.tenant_id AND lr.class_session_id = s.id AND r.on_roster
     WHERE s.starts_at <= pg_catalog.now()
       AND (p_before_starts_at IS NULL
            OR (s.starts_at, s.id) < (p_before_starts_at,
                                      coalesce(p_before_session_id, '00000000-0000-0000-0000-000000000000'::uuid)))
     ORDER BY s.starts_at DESC, s.id DESC
     LIMIT p_limit;
END
$$;
--> statement-breakpoint

-- ===== 3. Make-up credits (#133 AC2, AC4) =======================================================
-- app_portal_student_makeup_credits(account, student): the student's make-up credits of every
-- enrolment, except cancelled ones (a corrected mark: 0082, never a make-up the family had).
-- status is the effective one: an available credit past expires_at is 'expired' even before the
-- daily job (00:40) marks it. valid_until = the last local day it can be used
-- ((expires_at AT TIME ZONE tenant time zone)::date - 1, as #125's profile); NULL = never expires.
-- The scheduled_* columns are set while the credit is scheduled or used (the make-up session; #126
-- writes it; until then no credit is scheduled). kind 'excused' | 'exception'; never the exception
-- reason, who granted or booked it, or money. Ordered: scheduled (soonest make-up first),
-- available (soonest expiry first, never-expiring last), used, expired (newest missed session
-- first), then id. Unpaged: a credit needs a missed session, so a student holds few. Empty when the
-- student is not one of the account's eligible students (AC4: the page answers 404).
CREATE FUNCTION app_portal_student_makeup_credits(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (credit_id uuid, kind text, status text, course_name text,
                 missed_class_session_id uuid, missed_class_name text, missed_starts_at timestamptz,
                 missed_on date, valid_until date,
                 scheduled_class_session_id uuid, scheduled_class_name text,
                 scheduled_starts_at timestamptz, scheduled_ends_at timestamptz, scheduled_on date,
                 scheduled_branch_name text, scheduled_room_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_tz text;
BEGIN
  IF p_student_id IS NULL OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
    SELECT y.id, y.kind, y.eff, y.course_name, y.missed_id, y.missed_class_name, y.missed_starts_at,
           y.missed_on, y.valid_until, y.sched_id, y.sched_class_name, y.sched_starts_at, y.sched_ends_at,
           y.sched_on, y.sched_branch_name, y.sched_room_name
      FROM (
        SELECT m.id, m.kind,
               CASE WHEN m.status = 'available' AND m.expires_at IS NOT NULL AND m.expires_at <= pg_catalog.now()
                    THEN 'expired' ELSE m.status END AS eff,
               m.expires_at,
               co.name AS course_name,
               ms.id AS missed_id, mc.name AS missed_class_name, ms.starts_at AS missed_starts_at,
               (ms.starts_at AT TIME ZONE v_tz)::date AS missed_on,
               ((m.expires_at AT TIME ZONE v_tz)::date - 1) AS valid_until,
               ss.id AS sched_id, sc.name AS sched_class_name, ss.starts_at AS sched_starts_at,
               ss.ends_at AS sched_ends_at, (ss.starts_at AT TIME ZONE v_tz)::date AS sched_on,
               sb.name AS sched_branch_name, sr.name AS sched_room_name
          FROM public.makeup_credit m
          JOIN public.enrolment e ON e.tenant_id = m.tenant_id AND e.id = m.enrolment_id
          JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
          JOIN public.class_session ms ON ms.tenant_id = m.tenant_id AND ms.id = m.missed_class_session_id
          JOIN public.class mc ON mc.tenant_id = ms.tenant_id AND mc.id = ms.class_id
          LEFT JOIN public.class_session ss
            ON ss.tenant_id = m.tenant_id AND ss.id = m.scheduled_class_session_id
          LEFT JOIN public.class sc ON sc.tenant_id = ss.tenant_id AND sc.id = ss.class_id
          LEFT JOIN public.branch sb ON sb.tenant_id = ss.tenant_id AND sb.id = ss.branch_id
          LEFT JOIN public.room sr ON sr.tenant_id = ss.tenant_id AND sr.id = ss.room_id
         WHERE m.tenant_id = v_tenant AND m.student_id = p_student_id AND m.status <> 'cancelled'
      ) y
     ORDER BY CASE y.eff WHEN 'scheduled' THEN 1 WHEN 'available' THEN 2 WHEN 'used' THEN 3 ELSE 4 END,
              CASE y.eff WHEN 'scheduled' THEN y.sched_starts_at WHEN 'available' THEN y.expires_at END ASC NULLS LAST,
              y.missed_starts_at DESC, y.id;
END
$$;
--> statement-breakpoint

-- ===== 4. Timetable marks make-up sessions (#133 AC3) ===========================================
-- app_portal_student_sessions (0054): DROP + CREATE (a column is added at the end). Upcoming
-- sessions (ends_at > now()) of the regular rule of 0054 unchanged (planned or open classes, roster
-- row not left before today and covering the session's local date, not paused), plus the sessions
-- a make-up credit of the student is booked into (status scheduled or used; any class status, no
-- pause rule: the booking is explicit, #126 refuses a paused day), each once; is_makeup = such a
-- credit exists. status already carries 'cancelled' and 'moved' for the marks (a moved session
-- shows its new time only: the previous time is not stored, defaults row 206).
DROP FUNCTION app_portal_student_sessions(uuid, uuid, integer);
--> statement-breakpoint
CREATE FUNCTION app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, status text, branch_name text, room_name text,
                 teacher_display_name text, is_makeup boolean)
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
    WITH upcoming AS (
      SELECT s.id AS session_id
        FROM public.class_enrolment ce
        JOIN public.tenant t ON t.id = ce.tenant_id
        JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
        JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
       WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
         AND s.ends_at > pg_catalog.now()
         AND c.status IN ('planned', 'open')
         AND (ce.left_on IS NULL OR ce.left_on >= (pg_catalog.now() AT TIME ZONE t.time_zone)::date)
         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
         AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE t.time_zone)::date)
      UNION
      SELECT m.scheduled_class_session_id
        FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.student_id = p_student_id
         AND m.status IN ('scheduled', 'used') AND m.scheduled_class_session_id IS NOT NULL
    )
    SELECT s.id, c.id, c.name, s.starts_at, s.ends_at, s.status, b.name, r.name, tc.display_name,
           EXISTS (SELECT 1 FROM public.makeup_credit m
                    WHERE m.tenant_id = s.tenant_id AND m.student_id = p_student_id
                      AND m.scheduled_class_session_id = s.id AND m.status IN ('scheduled', 'used'))
      FROM upcoming x
      JOIN public.class_session s ON s.tenant_id = v_tenant AND s.id = x.session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      JOIN public.branch b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
      LEFT JOIN public.room r ON r.tenant_id = s.tenant_id AND r.id = s.room_id
      LEFT JOIN public.teacher tc
        ON tc.tenant_id = s.tenant_id AND tc.id = coalesce(s.substitute_teacher_id, s.teacher_id)
     WHERE s.ends_at > pg_catalog.now()
     ORDER BY s.starts_at, s.id
     LIMIT p_limit;
END
$$;
--> statement-breakpoint

-- ===== 5. Grants ================================================================================
REVOKE ALL ON FUNCTION app_portal_student_attendance(uuid, uuid, timestamptz, uuid, integer),
  app_portal_student_makeup_credits(uuid, uuid), app_portal_student_sessions(uuid, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_attendance(uuid, uuid, timestamptz, uuid, integer),
  app_portal_student_makeup_credits(uuid, uuid), app_portal_student_sessions(uuid, uuid, integer) TO iem_app;
