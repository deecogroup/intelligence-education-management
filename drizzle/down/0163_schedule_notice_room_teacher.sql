-- Rollback of 0163_schedule_notice_room_teacher (#399). Applied by `pnpm db:rollback` as the owner role.
-- Restores 0133's two function bodies verbatim, then drops schedule_change.seq (and its sequence).
-- Never refuses: no row of the log is lost. Deploy the previous app first: the #399 code reads seq.
CREATE OR REPLACE FUNCTION app_schedule_notice_student_items(p_notice_id uuid, p_student_id uuid, p_at timestamptz)
  RETURNS TABLE (class_session_id uuid, class_id uuid, kind text,
                 previous_starts_at timestamptz, previous_ends_at timestamptz, previous_room_id uuid,
                 starts_at timestamptz, ends_at timestamptz, room_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  WITH n AS (
    SELECT sn.tenant_id, sn.id, sn.branch_id, sn.formed_at, t.time_zone,
           public.app_setting_int('messaging.schedule_change_horizon_days', 60, 1, 365) AS horizon
      FROM public.schedule_notice sn
      JOIN public.tenant t ON t.id = sn.tenant_id
     WHERE sn.tenant_id = public.app_current_tenant_id() AND sn.id = p_notice_id
       AND p_student_id IS NOT NULL AND p_at IS NOT NULL
  ), told AS (
    SELECT DISTINCT x.related_id AS notice_id
      FROM n JOIN public.message x
        ON x.tenant_id = n.tenant_id AND x.student_id = p_student_id AND x.branch_id = n.branch_id
       AND x.message_type = 'schedule_change' AND x.related_type = 'schedule_notice'
       AND x.status IN ('sending', 'sent')
  ), carried AS (
    SELECT m.id AS notice_id
      FROM n JOIN public.schedule_notice m
        ON m.tenant_id = n.tenant_id AND m.branch_id = n.branch_id
       AND (m.formed_at, m.id) < (n.formed_at, n.id)
       AND m.formed_at > p_at - pg_catalog.make_interval(days => n.horizon)
     WHERE EXISTS (SELECT 1 FROM public.message x
                    WHERE x.tenant_id = m.tenant_id AND x.related_type = 'schedule_notice' AND x.related_id = m.id
                      AND x.message_type = 'schedule_change' AND x.student_id = p_student_id
                      AND x.status IN ('queued', 'waiting_approval', 'held_quiet_hours', 'cancelled'))
       AND NOT EXISTS (SELECT 1 FROM told WHERE told.notice_id = m.id)
  ), sess AS (
    SELECT DISTINCT c.class_session_id AS session_id
      FROM n
      JOIN public.schedule_notice_change l
        ON l.tenant_id = n.tenant_id
       AND (l.notice_id = n.id OR l.notice_id IN (SELECT carried.notice_id FROM carried))
      JOIN public.schedule_change c ON c.tenant_id = l.tenant_id AND c.id = l.schedule_change_id
     WHERE c.class_session_id IS NOT NULL
  ), chg AS (
    SELECT c.id, c.class_session_id AS session_id, c.class_id AS cls, c.kind AS k, c.changed_at,
           c.previous_starts_at AS p_start, c.previous_ends_at AS p_end, c.previous_room_id AS p_room,
           c.previous_teacher_id AS p_teacher, c.starts_at AS n_start, c.ends_at AS n_end,
           c.room_id AS n_room, c.teacher_id AS n_teacher,
           max(CASE WHEN told.notice_id IS NOT NULL THEN c.changed_at END)
             OVER (PARTITION BY c.class_session_id) AS told_upto
      FROM n
      JOIN sess ON true
      JOIN public.schedule_change c ON c.tenant_id = n.tenant_id AND c.class_session_id = sess.session_id
      JOIN public.schedule_notice_change l ON l.tenant_id = c.tenant_id AND l.schedule_change_id = c.id
      LEFT JOIN told ON told.notice_id = l.notice_id
  ), agg AS (
    SELECT ch.session_id,
           (pg_catalog.array_agg(ch.cls))[1] AS cls,
           (pg_catalog.array_agg(ch.k ORDER BY ch.changed_at, ch.id))[1] AS first_kind,
           (pg_catalog.array_agg(ch.k ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS last_kind,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_start ELSE ch.n_start END
                                 ORDER BY ch.changed_at, ch.id))[1] AS b_start,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_end ELSE ch.n_end END
                                 ORDER BY ch.changed_at, ch.id))[1] AS b_end,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_room ELSE ch.n_room END
                                 ORDER BY ch.changed_at, ch.id))[1] AS b_room,
           (pg_catalog.array_agg(ch.n_start ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS a_start,
           (pg_catalog.array_agg(ch.n_end ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS a_end,
           (pg_catalog.array_agg(ch.n_room ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS a_room,
           pg_catalog.bool_or(ch.k IN ('moved', 'cancelled')) AS has_move,
           (pg_catalog.array_agg(ch.p_teacher ORDER BY ch.changed_at, ch.id)
              FILTER (WHERE ch.k IN ('moved', 'cancelled')))[1] AS b_main,
           pg_catalog.bool_or(ch.k IN ('moved', 'added', 'replacement')) AS has_assign,
           (pg_catalog.array_agg(ch.n_teacher ORDER BY ch.changed_at DESC, ch.id DESC)
              FILTER (WHERE ch.k IN ('moved', 'added', 'replacement')))[1] AS a_main,
           pg_catalog.bool_or(ch.k = 'substitute') AS has_sub,
           (pg_catalog.array_agg(ch.p_teacher ORDER BY ch.changed_at, ch.id) FILTER (WHERE ch.k = 'substitute'))[1] AS b_sub,
           (pg_catalog.array_agg(ch.n_teacher ORDER BY ch.changed_at DESC, ch.id DESC)
              FILTER (WHERE ch.k = 'substitute'))[1] AS a_sub
      FROM chg ch
     WHERE ch.told_upto IS NULL OR ch.changed_at > ch.told_upto
     GROUP BY ch.session_id
  ), st AS (
    SELECT a.session_id, a.cls, a.b_start, a.b_end, a.b_room, a.a_start, a.a_end, a.a_room,
           a.first_kind NOT IN ('added', 'replacement') AS b_exists,
           a.last_kind <> 'cancelled' AS a_exists,
           coalesce(CASE WHEN a.has_sub THEN a.b_sub ELSE cs.substitute_teacher_id END,
                    CASE WHEN a.has_move THEN a.b_main ELSE cs.teacher_id END) AS b_teacher,
           coalesce(CASE WHEN a.has_sub THEN a.a_sub ELSE cs.substitute_teacher_id END,
                    CASE WHEN a.has_assign THEN a.a_main
                         WHEN a.has_move THEN a.b_main ELSE cs.teacher_id END) AS a_teacher
      FROM agg a
      JOIN public.class_session cs ON cs.tenant_id = public.app_current_tenant_id() AND cs.id = a.session_id
  ), k AS (
    SELECT st.*,
           CASE WHEN st.b_exists AND NOT st.a_exists THEN 'cancelled'
                WHEN NOT st.b_exists AND st.a_exists THEN 'added'
                WHEN st.b_exists AND st.a_exists AND (st.b_start, st.b_end) IS DISTINCT FROM (st.a_start, st.a_end) THEN 'moved'
                WHEN st.b_exists AND st.a_exists AND st.b_room IS DISTINCT FROM st.a_room THEN 'room'
                WHEN st.b_exists AND st.a_exists AND st.b_teacher IS DISTINCT FROM st.a_teacher THEN 'teacher'
           END AS kind
      FROM st
  ), paired AS (
    SELECT k.* FROM k
     WHERE k.kind IS NOT NULL
       AND NOT (k.kind = 'cancelled' AND EXISTS (
             SELECT 1 FROM k q WHERE q.kind = 'added' AND q.cls = k.cls AND q.a_start = k.b_start AND q.a_end = k.b_end))
       AND NOT (k.kind = 'added' AND EXISTS (
             SELECT 1 FROM k p WHERE p.kind = 'cancelled' AND p.cls = k.cls AND p.b_start = k.a_start AND p.b_end = k.a_end))
  )
  SELECT p.session_id, p.cls, p.kind,
         CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.b_exists THEN p.b_end END,
         CASE WHEN p.b_exists THEN p.b_room END,
         CASE WHEN p.a_exists THEN p.a_start END, CASE WHEN p.a_exists THEN p.a_end END,
         CASE WHEN p.a_exists THEN p.a_room END
    FROM paired p
    JOIN n ON true
   WHERE GREATEST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END) > p_at
     AND LEAST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END)
         <= p_at + pg_catalog.make_interval(days => n.horizon)
     AND EXISTS (
       SELECT 1 FROM public.class_enrolment ce
        WHERE ce.tenant_id = n.tenant_id AND ce.class_id = p.cls AND ce.student_id = p_student_id
          AND ce.joined_on <= ((CASE WHEN p.a_exists THEN p.a_start ELSE p.b_start END) AT TIME ZONE n.time_zone)::date
          AND (ce.left_on IS NULL
               OR ce.left_on >= ((CASE WHEN p.a_exists THEN p.a_start ELSE p.b_start END) AT TIME ZONE n.time_zone)::date)
          AND NOT public.app_enrolment_paused_on(ce.enrolment_id,
                ((CASE WHEN p.a_exists THEN p.a_start ELSE p.b_start END) AT TIME ZONE n.time_zone)::date))
   ORDER BY LEAST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END), p.session_id
$$;

CREATE OR REPLACE FUNCTION app_portal_session_changes(p_portal_account_id uuid, p_student_id uuid, p_session_ids uuid[])
  RETURNS TABLE (class_session_id uuid, original_starts_at timestamptz, original_ends_at timestamptz,
                 added_as text, room_changed boolean, substitute boolean, last_changed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF pg_catalog.cardinality(p_session_ids) > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_session_ids IS NULL OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    WITH seen AS (
      SELECT s.id, s.starts_at, s.ends_at, s.room_id, s.substitute_teacher_id
        FROM public.class_session s
        JOIN public.tenant t ON t.id = s.tenant_id
       WHERE s.tenant_id = v_tenant AND s.id = ANY (p_session_ids)
         AND (EXISTS (SELECT 1 FROM public.class_enrolment ce
                       WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id AND ce.student_id = p_student_id
                         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
                         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date))
              OR EXISTS (SELECT 1 FROM public.makeup_credit mc
                          WHERE mc.tenant_id = s.tenant_id AND mc.student_id = p_student_id
                            AND mc.scheduled_class_session_id = s.id AND mc.status IN ('scheduled', 'used')))
    ), log AS (
      SELECT c.class_session_id AS sid,
             (pg_catalog.array_agg(c.kind ORDER BY c.changed_at, c.id))[1] AS first_kind,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_starts_at ELSE c.starts_at END
                                   ORDER BY c.changed_at, c.id))[1] AS o_start,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_ends_at ELSE c.ends_at END
                                   ORDER BY c.changed_at, c.id))[1] AS o_end,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_room_id ELSE c.room_id END
                                   ORDER BY c.changed_at, c.id))[1] AS o_room,
             max(c.changed_at) AS last_at
        FROM public.schedule_change c
       WHERE c.tenant_id = v_tenant AND c.class_session_id IN (SELECT seen.id FROM seen)
       GROUP BY c.class_session_id
    )
    SELECT s.id,
           CASE WHEN l.first_kind NOT IN ('added', 'replacement')
                     AND (l.o_start, l.o_end) IS DISTINCT FROM (s.starts_at, s.ends_at) THEN l.o_start END,
           CASE WHEN l.first_kind NOT IN ('added', 'replacement')
                     AND (l.o_start, l.o_end) IS DISTINCT FROM (s.starts_at, s.ends_at) THEN l.o_end END,
           CASE WHEN l.first_kind IN ('added', 'replacement') THEN l.first_kind END,
           l.first_kind NOT IN ('added', 'replacement') AND l.o_room IS DISTINCT FROM s.room_id,
           s.substitute_teacher_id IS NOT NULL,
           l.last_at
      FROM seen s JOIN log l ON l.sid = s.id
     ORDER BY s.starts_at, s.id;
END
$$;

ALTER TABLE "schedule_change" DROP COLUMN "seq";
