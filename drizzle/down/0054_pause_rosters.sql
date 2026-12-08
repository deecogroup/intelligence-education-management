-- Rollback of 0054_pause_rosters (#123). Applied by `pnpm db:rollback` as the owner role.
-- Restores verbatim the bodies 0054 replaced (app_session_roster and app_class_roster of 0015,
-- attendance_guard of 0008, app_session_absences of 0022, app_message_related_holds of 0033,
-- app_portal_student_sessions of 0035, app_absence_sessions of 0037, pause_guard of 0050) and the
-- 0050 pause_select policy (sales read pauses again); drops app_enrolment_pause_periods,
-- app_pause_returns, pause_portal_read and pause_tenant_branch_ends_on_idx. No data involved.
DROP FUNCTION app_pause_returns(uuid[], date, date);
DROP FUNCTION app_enrolment_pause_periods(uuid[]);
DROP POLICY pause_portal_read ON pause;
DROP POLICY pause_select ON pause;
CREATE POLICY pause_select ON pause AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records());
DROP INDEX pause_tenant_branch_ends_on_idx;
DROP FUNCTION app_class_roster(uuid, date);
CREATE OR REPLACE FUNCTION public.app_class_roster(p_class_id uuid, p_on date)
 RETURNS TABLE(class_enrolment_id uuid, student_id uuid, student_code text, full_name text, joined_on date, left_on date, tag text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT ce.id, st.id, st.student_code, st.full_name, ce.joined_on, ce.left_on, ce.tag
        FROM public.class c
        JOIN public.tenant t ON t.id = c.tenant_id
        JOIN public.class_enrolment ce ON ce.tenant_id = c.tenant_id AND ce.class_id = c.id
        JOIN public.student st ON st.tenant_id = ce.tenant_id AND st.id = ce.student_id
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
        ORDER BY st.full_name, st.student_code $function$
;

REVOKE ALL ON FUNCTION app_class_roster(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_class_roster(uuid, date) TO iem_app;
CREATE OR REPLACE FUNCTION public.app_session_roster(p_class_session_id uuid)
 RETURNS TABLE(class_enrolment_id uuid, student_id uuid, student_code text, full_name text, tag text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT ce.id, st.id, st.student_code, st.full_name, ce.tag
        FROM public.class_session s
        JOIN public.tenant t ON t.id = s.tenant_id
        JOIN public.class_enrolment ce
          ON ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
        JOIN public.student st ON st.tenant_id = ce.tenant_id AND st.id = ce.student_id
        WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id
          AND (public.app_can_see_student_records() OR public.app_current_role() IN ('teacher', 'hr'))
        ORDER BY st.full_name, st.student_code $function$
;

CREATE OR REPLACE FUNCTION public.attendance_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date;
  v_status text;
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
    IF NOT EXISTS (
      SELECT 1 FROM public.class_enrolment ce
      WHERE ce.tenant_id = NEW.tenant_id AND ce.id = NEW.class_enrolment_id
        AND ce.joined_on <= v_day AND (ce.left_on IS NULL OR ce.left_on >= v_day)
    ) THEN
      RAISE EXCEPTION 'the student is not on the roster of this session'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    NEW.recorded_by := OLD.recorded_by;
    NEW.recorded_at := OLD.recorded_at;
    NEW.updated_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$function$
;

CREATE OR REPLACE FUNCTION public.pause_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_max integer;
  v_e record;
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
  RETURN NULL;
END
$function$
;

CREATE OR REPLACE FUNCTION public.app_session_absences(p_class_session_id uuid)
 RETURNS TABLE(student_id uuid, absence_report_id uuid, status text, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT DISTINCT ON (ce.student_id) ce.student_id, ar.id, ar.status, ar.reason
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
        ORDER BY ce.student_id, (ar.status = 'recorded') DESC, ar.created_at DESC, ar.id $function$
;

CREATE OR REPLACE FUNCTION public.app_absence_sessions(p_student_id uuid, p_from date, p_to date)
 RETURNS TABLE(class_session_id uuid, class_id uuid, class_name text, starts_at timestamp with time zone, ends_at timestamp with time zone, session_day date, status text, attendance_taken boolean, started boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT cs.id, c.id, c.name, cs.starts_at, cs.ends_at, (cs.starts_at AT TIME ZONE t.time_zone)::date,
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
                          AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date))
         ORDER BY cs.starts_at, cs.id $function$
;

CREATE OR REPLACE FUNCTION public.app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
 RETURNS TABLE(class_session_id uuid, class_id uuid, class_name text, starts_at timestamp with time zone, ends_at timestamp with time zone, status text, branch_name text, room_name text, teacher_display_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
     ORDER BY s.starts_at, s.id
     LIMIT p_limit;
END
$function$
;

CREATE OR REPLACE FUNCTION public.app_message_related_holds(p_message_type text, p_related_type text, p_related_id uuid, p_student_id uuid, p_branch_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT coalesce(public.app_current_tenant_id() IS NOT NULL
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
                AND cs.branch_id = p_branch_id)
           WHEN 'lesson_report' THEN EXISTS (
             SELECT 1 FROM public.lesson_report lr
               JOIN public.class_session cs ON cs.tenant_id = lr.tenant_id AND cs.id = lr.class_session_id
               JOIN public.tenant t ON t.id = lr.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = lr.tenant_id AND ce.class_id = lr.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE lr.tenant_id = public.app_current_tenant_id() AND lr.id = p_related_id
                AND lr.branch_id = p_branch_id)
           WHEN 'exercise' THEN EXISTS (
             SELECT 1 FROM public.exercise x
               JOIN public.class_session cs ON cs.tenant_id = x.tenant_id AND cs.id = x.class_session_id
               JOIN public.tenant t ON t.id = cs.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE x.tenant_id = public.app_current_tenant_id() AND x.id = p_related_id
                AND x.branch_id = p_branch_id)
           ELSE false
         END, false) $function$
;

