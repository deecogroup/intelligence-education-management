-- Early renewal through the whole day the last lesson is marked, and renewal tasks and reminders counted
-- from the end after pauses (issue #653, follow-up to #638; defaults rows 337, 137, 342 and 343, decided by the
-- owner on 2026-12-30; architecture.md "Migrated: last lesson day and reminders after a pause").
--
-- 1. app_renewal_end_dates(enrolments) (new): the last day of a course as the renewal rules count it. The stored
--    end date, else for a course sold by months start + months - 1 day; for an active month course moved later
--    by the days of its active pauses (setting pauses.extend_month_courses): the rule of plannedEndDate
--    (src/modules/records/pause-model.ts) and of the offer (0176). NULL for a course sold by sessions without a
--    stored end date. SECURITY DEFINER because sales read the renewal list but not the pause table (0054);
--    dates only, under the caller's tenant and branches, for the student-records roles and the system.
-- 2. app_renewal_sync (0063's body, "0180" lines): a renewal and its task open by that day.
-- 3. app_renewal_reminder_ends_on (0139's body, "0180" lines): the reminder days count back from that day; the
--    estimated last day of a course sold by sessions skips the lessons inside a pause, as the offer does.
-- 4. app_promotion_conditions_core (0176's body, "0180" lines): with N set and no lesson left, the course stays
--    open through the day its last lesson was used up, which is its last day (pay-by day); nothing after it.
--
-- Signatures and grants of the replaced functions stay. No data is written: renewals, tasks and messages that
-- exist stay, recorded prices and discount lines too. A later migration replacing one of these functions must
-- carry the "0180" lines.
--
-- Tag 0180_last_lesson_day_renewal_end, journal idx 145, after 0179_merge_keeps_custom_field_values. No table
-- change: the snapshot equals 0179's. Rollback: drizzle/down/0180_last_lesson_day_renewal_end.sql.
CREATE FUNCTION app_renewal_end_dates(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, ends_on date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_extend boolean;
BEGIN
  IF v_tenant IS NULL
     OR NOT (public.app_can_see_student_records()
             OR coalesce(public.app_current_actor_type() = 'system', false)) THEN
    RAISE EXCEPTION 'renewal end dates are read by the student-records roles and the system'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_end_dates_role';
  END IF;
  v_extend := public.app_pause_extend_month_courses();
  RETURN QUERY
  SELECT e.id,
         CASE WHEN co.billing_unit = 'months'
              THEN coalesce(e.end_date, (e.start_date + pg_catalog.make_interval(months => co.month_count::integer))::date - 1)
                   + paused.days
              ELSE e.end_date END
    FROM public.enrolment e
    JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
   CROSS JOIN LATERAL (SELECT coalesce(sum(p.ends_on - p.starts_on + 1), 0)::integer AS days
                         FROM public.pause p
                        WHERE v_extend AND co.billing_unit = 'months' AND e.status = 'active'
                          AND p.tenant_id = v_tenant AND p.enrolment_id = e.id AND p.status = 'active') paused
   WHERE e.tenant_id = v_tenant AND e.id = ANY (p_enrolment_ids);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_end_dates(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_end_dates(uuid[]) TO iem_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_renewal_sync(p_as_of date)
  RETURNS TABLE (renewal_id uuid, follow_up_task_id uuid, enrolment_id uuid, branch_id uuid, change text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_actor text := public.app_current_actor_type();
  v_today date;
  v_as_of date;
  v_ids uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT (coalesce(v_actor = 'system', false)
                              OR (coalesce(v_actor = 'user', false)
                                  AND coalesce(public.app_current_role() IN ('owner', 'branch_manager'), false))) THEN
    RAISE EXCEPTION 'renewals are synced by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_sync_role';
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  IF p_as_of IS NOT NULL AND p_as_of IS DISTINCT FROM v_today AND v_actor <> 'system' THEN
    RAISE EXCEPTION 'only the renewal job syncs renewals as of another day'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_sync_as_of';
  END IF;
  v_as_of := coalesce(p_as_of, v_today);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('renewal_sync:' || v_tenant::text, 0));

  -- 1. Closed: the enrolment was cancelled or transferred away.
  RETURN QUERY
  WITH closed AS (
    UPDATE public.renewal r SET status = 'closed'
     WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND public.app_can_write_renewal(r.branch_id)
       AND EXISTS (SELECT 1 FROM public.enrolment e
                    WHERE e.tenant_id = r.tenant_id AND e.id = r.enrolment_id
                      AND (e.status = 'cancelled'
                           OR EXISTS (SELECT 1 FROM public.transfer t
                                       WHERE t.tenant_id = e.tenant_id AND t.from_enrolment_id = e.id)))
    RETURNING r.id, r.enrolment_id, r.branch_id
  )
  SELECT c.id, NULL::uuid, c.enrolment_id, c.branch_id, 'closed' FROM closed c;

  -- 2. Reopened: the renewing enrolment was cancelled.
  RETURN QUERY
  WITH reopened AS (
    UPDATE public.renewal r SET status = 'due'
     WHERE r.tenant_id = v_tenant AND r.status = 'renewed' AND public.app_can_write_renewal(r.branch_id)
       AND EXISTS (SELECT 1 FROM public.enrolment e
                    WHERE e.tenant_id = r.tenant_id AND e.id = r.renewed_enrolment_id AND e.status = 'cancelled')
    RETURNING r.id, r.enrolment_id, r.branch_id
  )
  SELECT o.id, NULL::uuid, o.enrolment_id, o.branch_id, 'reopened' FROM reopened o;

  -- 3. New renewals.
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND public.app_can_write_renewal(e.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.renewal r WHERE r.tenant_id = v_tenant AND r.enrolment_id = e.id)
     AND EXISTS (SELECT 1 FROM public.renewal_rule rr
                  WHERE rr.tenant_id = v_tenant AND rr.course_id = e.course_id AND rr.branch_id = e.branch_id);
  RETURN QUERY
  WITH due AS (
    SELECT e.id, e.branch_id, e.student_id, e.salesperson_user_id, e.start_date, e.created_at, rr.next_course_id,
           CASE WHEN rr.days_before_end IS NOT NULL
                     AND x.ends_on - rr.days_before_end <= v_as_of  -- 0180: the end after pauses
                     THEN 'days_before_end'
                WHEN rr.sessions_left_threshold IS NOT NULL AND sl.sessions_left IS NOT NULL
                     AND sl.sessions_left <= rr.sessions_left_threshold THEN 'sessions_left' END AS reason
      FROM public.enrolment e
      JOIN public.renewal_rule rr ON rr.tenant_id = e.tenant_id AND rr.course_id = e.course_id AND rr.branch_id = e.branch_id
      LEFT JOIN public.app_renewal_end_dates(v_ids) x ON x.enrolment_id = e.id  -- 0180
      LEFT JOIN public.app_enrolment_sessions_left(v_ids) sl ON sl.enrolment_id = e.id
     WHERE e.tenant_id = v_tenant AND e.id = ANY (v_ids)
  ), created AS (
    INSERT INTO public.renewal (tenant_id, branch_id, enrolment_id, student_id, next_course_id, due_on, due_reason,
                                status, salesperson_user_id, renewed_enrolment_id)
    SELECT v_tenant, d.branch_id, d.id, d.student_id, d.next_course_id, least(v_as_of, v_today), d.reason,
           CASE WHEN n.id IS NULL THEN 'due' ELSE 'renewed' END, d.salesperson_user_id, n.id
      FROM due d
      LEFT JOIN LATERAL (
        SELECT o.id FROM public.enrolment o
         WHERE o.tenant_id = v_tenant AND o.branch_id = d.branch_id AND o.student_id = d.student_id
           AND o.id <> d.id AND o.status <> 'cancelled' AND o.source = 'manual'
           AND (d.next_course_id IS NULL OR o.course_id = d.next_course_id)
           AND (o.start_date, o.created_at, o.id) > (d.start_date, d.created_at, d.id)
           AND NOT public.app_enrolment_is_transfer_target(o.id)
           AND NOT EXISTS (SELECT 1 FROM public.renewal x
                            WHERE x.tenant_id = v_tenant AND x.renewed_enrolment_id = o.id)
         ORDER BY o.start_date, o.created_at, o.id
         LIMIT 1) n ON true
     WHERE d.reason IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING id, enrolment_id, branch_id, status
  )
  SELECT c.id, NULL::uuid, c.enrolment_id, c.branch_id, CASE WHEN c.status = 'renewed' THEN 'renewed' ELSE 'created' END
    FROM created c;

  -- 4. Open renewals whose student enrolled again (the match the trigger makes, re-run).
  RETURN QUERY
  WITH cand AS (
    SELECT r.id AS rid, n.id AS nid, (r.next_course_id IS NULL) AS any_course, r.due_on
      FROM public.renewal r
      JOIN public.enrolment d ON d.tenant_id = r.tenant_id AND d.id = r.enrolment_id
      CROSS JOIN LATERAL (
        SELECT o.id FROM public.enrolment o
         WHERE o.tenant_id = v_tenant AND o.branch_id = r.branch_id AND o.student_id = r.student_id
           AND o.id <> r.enrolment_id AND o.status <> 'cancelled' AND o.source = 'manual'
           AND (r.next_course_id IS NULL OR o.course_id = r.next_course_id)
           AND o.id IS DISTINCT FROM r.unlinked_enrolment_id
           AND (o.start_date, o.created_at, o.id) > (d.start_date, d.created_at, d.id)
           AND NOT public.app_enrolment_is_transfer_target(o.id)
           AND NOT EXISTS (SELECT 1 FROM public.renewal x
                            WHERE x.tenant_id = v_tenant AND x.renewed_enrolment_id = o.id)
         ORDER BY o.start_date, o.created_at, o.id
         LIMIT 1) n
     WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND public.app_can_write_renewal(r.branch_id)
  ), pick AS (
    SELECT DISTINCT ON (c.nid) c.rid, c.nid FROM cand c ORDER BY c.nid, c.any_course, c.due_on, c.rid
  ), matched AS (
    UPDATE public.renewal r SET status = 'renewed', renewed_enrolment_id = p.nid
      FROM pick p
     WHERE r.tenant_id = v_tenant AND r.id = p.rid
    RETURNING r.id, r.enrolment_id, r.branch_id
  )
  SELECT m.id, NULL::uuid, m.enrolment_id, m.branch_id, 'renewed' FROM matched m;

  -- 5. Tasks for open renewals without an open or done one.
  RETURN QUERY
  WITH task AS (
    INSERT INTO public.follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, renewal_id,
                                       assigned_user_id, due_on)
    SELECT v_tenant, r.branch_id, r.enrolment_id, r.student_id, 'renewal', r.id,
           coalesce(CASE WHEN public.app_renewal_assignable(r.salesperson_user_id, r.branch_id)
                         THEN r.salesperson_user_id END,
                    (SELECT u.id FROM public.app_user u
                       JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
                      WHERE u.tenant_id = v_tenant AND u.role = 'branch_manager' AND u.status = 'active'
                        AND ub.branch_id = r.branch_id
                      ORDER BY u.id LIMIT 1)),
           least(v_as_of, v_today)
      FROM public.renewal r
     WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND public.app_can_write_renewal(r.branch_id)
       AND NOT EXISTS (SELECT 1 FROM public.follow_up_task t
                        WHERE t.tenant_id = v_tenant AND t.enrolment_id = r.enrolment_id AND t.kind = 'renewal'
                          AND (t.status = 'open' OR (t.status = 'done' AND t.renewal_id = r.id)))
    ON CONFLICT DO NOTHING
    RETURNING id, renewal_id, enrolment_id, branch_id
  )
  SELECT k.renewal_id, k.id, k.enrolment_id, k.branch_id, 'task' FROM task k;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_renewal_reminder_ends_on(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, ends_on date, estimated boolean, sessions_left integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
BEGIN
  IF v_tenant IS NULL OR p_enrolment_ids IS NULL OR pg_catalog.cardinality(p_enrolment_ids) = 0 THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
  WITH en AS (
    SELECT e.id, e.student_id, x.ends_on AS known_end  -- 0180: after pauses
      FROM public.enrolment e
      JOIN public.app_renewal_end_dates(p_enrolment_ids) x ON x.enrolment_id = e.id
     WHERE e.tenant_id = v_tenant AND e.id = ANY (p_enrolment_ids)
  ), sl AS (
    SELECT l.enrolment_id AS id, l.sessions_left AS n FROM public.app_enrolment_sessions_left(p_enrolment_ids) l
  )
  SELECT en.id, coalesce(en.known_end, est.d), en.known_end IS NULL AND est.d IS NOT NULL, sl.n
    FROM en
    LEFT JOIN sl ON sl.id = en.id
    LEFT JOIN LATERAL (
      SELECT q.d
        FROM (SELECT (cs.starts_at AT TIME ZONE v_tz)::date AS d,
                     pg_catalog.row_number() OVER (ORDER BY cs.starts_at, cs.id) AS rn
                FROM public.class_enrolment ce
                JOIN public.class_session cs ON cs.tenant_id = ce.tenant_id AND cs.class_id = ce.class_id
               WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = en.id AND ce.tag = 'regular'
                 AND cs.status <> 'cancelled'
                 AND (cs.starts_at AT TIME ZONE v_tz)::date >= ce.joined_on
                 AND (ce.left_on IS NULL OR (cs.starts_at AT TIME ZONE v_tz)::date <= ce.left_on)
                 AND NOT EXISTS (SELECT 1 FROM public.attendance a
                                  WHERE a.tenant_id = v_tenant AND a.class_session_id = cs.id
                                    AND a.student_id = en.student_id)
                 -- 0180: a lesson inside a pause is not the student's (the rule of the offer, 0176).
                 AND NOT EXISTS (SELECT 1 FROM public.pause p
                                  WHERE p.tenant_id = v_tenant AND p.enrolment_id = en.id AND p.status = 'active'
                                    AND (cs.starts_at AT TIME ZONE v_tz)::date BETWEEN p.starts_on AND p.ends_on)) q
       WHERE q.rn = sl.n
    ) est ON en.known_end IS NULL AND sl.n > 0;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_promotion_conditions_core(p_student_id uuid, p_branch_id uuid,
                                              p_exclude_enrolment_id uuid, p_as_of date)
  RETURNS TABLE (sibling_enrolment_id uuid, sibling_student_id uuid,
                 current_enrolment_id uuid, current_ends_on date, current_open_from date)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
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
           CROSS JOIN LATERAL (SELECT (SELECT (u.used_at AT TIME ZONE v_zone)::date
                                         FROM (SELECT a.recorded_at AS used_at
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
