-- The day of the last lesson when an excused mark is corrected (issue #653, follow-up to 0180; defaults row 337,
-- decided by the owner on 2026-12-30: the day of the correction; architecture.md "Migrated: a corrected mark counts
-- from the correction").
--
-- 1. attendance.counted_at (new, nullable): when a mark first saved as excused, which uses up no lesson, was
--    corrected to one that does (present, late or absent). NULL: the mark counts since recorded_at. Stamped only
--    by attendance_guard; the app cannot write it (no UPDATE grant, and the guard clears it on insert).
-- 2. attendance_guard (0153's body, "0190" lines): stamps it. A change between present, late and absent, a note
--    or a merge of two records does not move it. recorded_at keeps the first save, as before.
-- 3. app_promotion_conditions_core (0180's body, "0190" lines): the day the last lesson was used up reads it. SET
--    jit = off (0182) is written in the header, because CREATE OR REPLACE drops it. A later migration replacing
--    this function must carry the "0180" and "0190" lines and SET jit = off.
--
-- Signatures and grants stay. No data is written: marks corrected before this migration keep counting from their
-- first save (it matters only on the day of the correction itself). Recorded prices and lines stay.
--
-- Tag 0190_correction_day_counts, journal idx 154, after 0188_absence_conversations. 0189 was held by another open
-- pull request when this was written. Rollback: drizzle/down/0190_correction_day_counts.sql.
ALTER TABLE "attendance" ADD COLUMN "counted_at" timestamp with time zone;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.attendance_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date;
  v_status text;
  v_enrolment uuid;
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := public.app_current_user_id();
    NEW.recorded_at := now();
    NEW.counted_at := NULL; -- 0190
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
    -- 0190: an excused mark uses up no lesson; corrected to one that does, it counts from now.
    NEW.counted_at := CASE WHEN OLD.status = 'excused' AND NEW.status <> 'excused' THEN now()
                           ELSE OLD.counted_at END; -- 0190
    NEW.updated_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_promotion_conditions_core(p_student_id uuid, p_branch_id uuid,
                                              p_exclude_enrolment_id uuid, p_as_of date)
  RETURNS TABLE (sibling_enrolment_id uuid, sibling_student_id uuid,
                 current_enrolment_id uuid, current_ends_on date, current_open_from date)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  SET jit = off  -- 0182
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_caller_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_zone text;
  v_x_enrolled timestamptz;
  v_x_start date;
  v_x_created timestamptz;
  v_x_id uuid;
  v_extend boolean;   -- 0176
  v_lessons integer;  -- 0176
BEGIN
  IF v_tenant IS NULL OR p_student_id IS NULL OR p_branch_id IS NULL OR p_as_of IS NULL THEN
    RETURN;
  END IF;
  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches
    FROM public.branch b WHERE b.tenant_id = v_tenant;
  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);

  SELECT t.time_zone INTO v_zone FROM public.tenant t WHERE t.id = v_tenant;

  -- 0172: ranked by when the family enrolled (enrolled_at), then by 0138's key.
  -- 0173: the key is read from f, the enrolment the active one e descends from by transfers (e itself
  -- without a transfer), so a class, course or branch transfer keeps the student's place.
  -- OFFSET 0 (here and in the sibling query) stops the planner inlining r: under row-level security the
  -- call would otherwise be a filter no index can serve, and every enrolment of the tenant is read.
  -- The student's own rank: its first active enrolment, the one being priced excluded unless a
  -- transfer created it (0173: it then already has a place).
  SELECT k.enrolled_at, f.start_date, f.created_at, f.id INTO v_x_enrolled, v_x_start, v_x_created, v_x_id
    FROM public.enrolment e
   CROSS JOIN LATERAL (SELECT public.app_enrolment_first_of_transfers(e.id) AS id OFFSET 0) r
    JOIN public.enrolment f ON f.tenant_id = v_tenant AND f.id = r.id
   CROSS JOIN LATERAL (SELECT CASE WHEN f.source = 'import'
                                   THEN least(f.created_at, f.start_date::timestamp AT TIME ZONE v_zone)
                                   ELSE f.created_at END AS enrolled_at) k
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.status = 'active'
     AND (e.id IS DISTINCT FROM p_exclude_enrolment_id OR f.id <> e.id)
   ORDER BY k.enrolled_at, f.start_date, f.created_at, f.id
   LIMIT 1;

  SELECT e.id, e.student_id INTO sibling_enrolment_id, sibling_student_id
    FROM public.enrolment e
   CROSS JOIN LATERAL (SELECT public.app_enrolment_first_of_transfers(e.id) AS id OFFSET 0) r
    JOIN public.enrolment f ON f.tenant_id = v_tenant AND f.id = r.id
   CROSS JOIN LATERAL (SELECT CASE WHEN f.source = 'import'
                                   THEN least(f.created_at, f.start_date::timestamp AT TIME ZONE v_zone)
                                   ELSE f.created_at END AS enrolled_at) k
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND e.student_id <> p_student_id
     AND e.id IS DISTINCT FROM p_exclude_enrolment_id
     AND EXISTS (SELECT 1
                   FROM public.student_guardian a
                   JOIN public.student_guardian b ON b.tenant_id = a.tenant_id AND b.guardian_id = a.guardian_id
                  WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND b.student_id = e.student_id)
     AND (v_x_id IS NULL
          OR (k.enrolled_at, f.start_date, f.created_at, f.id) < (v_x_enrolled, v_x_start, v_x_created, v_x_id))
   ORDER BY k.enrolled_at, f.start_date, f.created_at, f.id
   LIMIT 1;

  -- 0176: the current course and its last day. Sold by months: the stored end date, else start + months
  -- - 1 day, moved later by the days of its active pauses (setting pauses.extend_month_courses; the rule of
  -- plannedEndDate in src/modules/records/pause-model.ts). Sold by sessions: a stored end date as before;
  -- and, with N set, open from p_as_of while 1 to N lessons are left. Without a stored end date its last
  -- day is then the day of the last of those lessons still to come (planned, not cancelled, not marked, not
  -- in a pause; its real day when moved), p_as_of at the earliest.
  -- 0180: with no lesson left the course stays open through the day its last bought lesson was used up
  -- (done.d: the day that lesson was marked, or its make-up credit was used or expired; a mark beyond the
  -- lessons bought moves nothing). That day is then its last day, or a stored end date before it.
  -- OFFSET 0 keeps the lessons-left call a value computed once per row of this one student's enrolments.
  v_extend := public.app_pause_extend_month_courses();
  v_lessons := public.app_early_renewal_sessions_left();
  SELECT c.id, c.ends_on, c.open_from INTO current_enrolment_id, current_ends_on, current_open_from
    FROM (SELECT e.id,
                 CASE WHEN co.billing_unit = 'months'
                      THEN coalesce(e.end_date, (e.start_date + pg_catalog.make_interval(months => co.month_count::integer))::date - 1)
                           + paused.days
                      WHEN sl.n = 0 THEN CASE WHEN e.end_date < done.d THEN e.end_date ELSE done.d END  -- 0180
                      ELSE coalesce(e.end_date, CASE WHEN sl.n BETWEEN 1 AND v_lessons THEN greatest(p_as_of, last.d) END)
                 END AS ends_on,
                 CASE WHEN sl.n BETWEEN 0 AND v_lessons THEN p_as_of END AS open_from  -- 0180: 0 too
            FROM public.enrolment e
            JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
           CROSS JOIN LATERAL (SELECT coalesce(sum(p.ends_on - p.starts_on + 1), 0)::integer AS days
                                 FROM public.pause p
                                WHERE v_extend AND co.billing_unit = 'months'
                                  AND p.tenant_id = v_tenant AND p.enrolment_id = e.id AND p.status = 'active') paused
            LEFT JOIN LATERAL (SELECT l.sessions_left AS n, l.sessions_purchased AS bought
                                 FROM public.app_enrolment_sessions_left(ARRAY[e.id]) l
                                WHERE v_lessons IS NOT NULL AND co.billing_unit = 'sessions'
                               OFFSET 0) sl ON true
           CROSS JOIN LATERAL (SELECT max(q.d) AS d
                                 FROM (SELECT (cs.starts_at AT TIME ZONE v_zone)::date AS d
                                         FROM public.class_enrolment ce
                                         JOIN public.class_session cs ON cs.tenant_id = ce.tenant_id AND cs.class_id = ce.class_id
                                        WHERE sl.n BETWEEN 1 AND v_lessons AND e.end_date IS NULL
                                          AND ce.tenant_id = v_tenant AND ce.enrolment_id = e.id AND ce.tag = 'regular'
                                          AND cs.status <> 'cancelled'
                                          AND (cs.starts_at AT TIME ZONE v_zone)::date >= ce.joined_on
                                          AND (ce.left_on IS NULL OR (cs.starts_at AT TIME ZONE v_zone)::date <= ce.left_on)
                                          AND NOT EXISTS (SELECT 1 FROM public.attendance a
                                                           WHERE a.tenant_id = v_tenant AND a.class_session_id = cs.id
                                                             AND a.student_id = e.student_id)
                                          AND NOT EXISTS (SELECT 1 FROM public.pause p
                                                           WHERE p.tenant_id = v_tenant AND p.enrolment_id = e.id AND p.status = 'active'
                                                             AND (cs.starts_at AT TIME ZONE v_zone)::date BETWEEN p.starts_on AND p.ends_on)
                                        ORDER BY cs.starts_at, cs.id
                                        LIMIT greatest(sl.n, 0)) q) last
           -- 0180: what app_enrolment_sessions_left (0132) counts as used, by the moment it was recorded.
           -- 0190: a mark corrected from excused counts from the correction (attendance.counted_at).
           CROSS JOIN LATERAL (SELECT (SELECT (u.used_at AT TIME ZONE v_zone)::date
                                         FROM (SELECT coalesce(a.counted_at, a.recorded_at) AS used_at  -- 0190
                                                 FROM public.class_enrolment ce
                                                 JOIN public.attendance a ON a.tenant_id = ce.tenant_id AND a.class_enrolment_id = ce.id
                                                 JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                                                WHERE sl.n = 0 AND ce.tenant_id = v_tenant AND ce.enrolment_id = e.id
                                                  AND a.status IN ('present', 'late', 'absent') AND cs.status <> 'cancelled'
                                                  AND (ce.tag = 'regular' OR ce.makeup_credit_id IS NULL)
                                               UNION ALL
                                               SELECT coalesce(m.used_at, m.expired_at)
                                                 FROM public.makeup_credit m
                                                WHERE sl.n = 0 AND m.tenant_id = v_tenant AND m.enrolment_id = e.id
                                                  AND m.status IN ('used', 'expired')
                                                  AND EXISTS (SELECT 1
                                                                FROM public.attendance a
                                                                JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                                                                JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                                                               WHERE a.tenant_id = v_tenant AND a.class_session_id = m.missed_class_session_id
                                                                 AND ce.enrolment_id = e.id AND a.status = 'excused'
                                                                 AND cs.status <> 'cancelled')) u
                                        ORDER BY u.used_at
                                       OFFSET greatest(sl.bought, 1) - 1 LIMIT 1) AS d) done
           WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.branch_id = p_branch_id
             AND e.status = 'active' AND e.id IS DISTINCT FROM p_exclude_enrolment_id
             -- 0173: an enrolment paused on the day asked about gives no early renewal.
             AND NOT EXISTS (SELECT 1 FROM public.pause p
                              WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id AND p.status = 'active'
                                AND p_as_of BETWEEN p.starts_on AND p.ends_on)) c
   WHERE c.ends_on IS NOT NULL AND c.ends_on >= p_as_of
   -- 0176: a course already open by its lessons first: every early-renewal promotion takes it, while one
   -- judged by days may still be outside a promotion's window.
   ORDER BY c.open_from IS NULL, c.ends_on, c.id
   LIMIT 1;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN NEXT;
END
$$;
