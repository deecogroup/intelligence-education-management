-- ===== #399 items 3 and 4 =======================================================================
-- Schedule change messages: room and teacher count when a session is put back, and a fixed order for
-- changes of one transaction (slice C; defaults rows 269, 271; architecture.md section 4 "Migrated:
-- schedule notices compare room and teacher (#399)"). Journal idx 129 (`when` 1797920000000), tag
-- 0163_schedule_notice_room_teacher, after 0162_message_channel_credential (#81, idx 128; snapshot
-- chained after 0162's), which touches no object of this file.
--
--   1. schedule_change.seq: identity column, the insertion order. changed_at stays now() (the
--      transaction's start: the notice window and "one save, one time" rely on it), so rows of one
--      transaction share it and were ordered by their random id. seq is the tie-break after
--      changed_at. Existing rows are numbered by the order the log showed until now (changed_at, a
--      replacement after its cancellation, id), not by their place on disk, which a deleted session
--      (class_session_id SET NULL) changes. drizzle-kit writes one ADD COLUMN; split by hand for that.
--      The app role needs no grant (identity, table-level INSERT) and cannot set it (ALWAYS).
--   2. app_schedule_notice_student_items (0133's, verbatim but for seq and the `paired` step): a
--      cancelled and an added session of the same class at the same times cancel out only when room
--      and teacher (substitute, else class teacher) are the same too; otherwise the family gets one
--      `room` or `teacher` item (room first, as for a single session). Same signature and kinds, so
--      the message text and the worker do not change. Still invoker, no app grant.
--   3. app_portal_session_changes (0133's, verbatim but for seq). Still SECURITY DEFINER with a
--      pinned search_path, EXECUTE for iem_app only (CREATE OR REPLACE keeps owner and grants).
--
-- Rollback: drizzle/down/0163_schedule_notice_room_teacher.sql (restores 0133's bodies, drops the
-- column; reversible, only the numbers are lost). Deploy the previous app first: it reads seq.

-- ===== 1. schedule_change.seq ====================================================================
ALTER TABLE "schedule_change" ADD COLUMN "seq" bigint;
--> statement-breakpoint
-- FORCE RLS applies to the owner too; lifted for the numbering only (same transaction).
ALTER TABLE "schedule_change" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE "schedule_change" c SET "seq" = o.n
  FROM (SELECT id, row_number() OVER (ORDER BY changed_at, (replaces_change_id IS NOT NULL), id) AS n
          FROM "schedule_change") o
 WHERE o.id = c.id;
--> statement-breakpoint
ALTER TABLE "schedule_change" ALTER COLUMN "seq" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "schedule_change" ALTER COLUMN "seq" ADD GENERATED ALWAYS AS IDENTITY (sequence name "schedule_change_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);
--> statement-breakpoint
SELECT setval('schedule_change_seq_seq', (SELECT coalesce(max(seq), 0) + 1 FROM "schedule_change"), false);
--> statement-breakpoint
ALTER TABLE "schedule_change" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ===== 2. What changed for one student ===========================================================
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
    SELECT c.seq, c.class_session_id AS session_id, c.class_id AS cls, c.kind AS k, c.changed_at,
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
           (pg_catalog.array_agg(ch.k ORDER BY ch.changed_at, ch.seq))[1] AS first_kind,
           (pg_catalog.array_agg(ch.k ORDER BY ch.changed_at DESC, ch.seq DESC))[1] AS last_kind,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_start ELSE ch.n_start END
                                 ORDER BY ch.changed_at, ch.seq))[1] AS b_start,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_end ELSE ch.n_end END
                                 ORDER BY ch.changed_at, ch.seq))[1] AS b_end,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_room ELSE ch.n_room END
                                 ORDER BY ch.changed_at, ch.seq))[1] AS b_room,
           (pg_catalog.array_agg(ch.n_start ORDER BY ch.changed_at DESC, ch.seq DESC))[1] AS a_start,
           (pg_catalog.array_agg(ch.n_end ORDER BY ch.changed_at DESC, ch.seq DESC))[1] AS a_end,
           (pg_catalog.array_agg(ch.n_room ORDER BY ch.changed_at DESC, ch.seq DESC))[1] AS a_room,
           pg_catalog.bool_or(ch.k IN ('moved', 'cancelled')) AS has_move,
           (pg_catalog.array_agg(ch.p_teacher ORDER BY ch.changed_at, ch.seq)
              FILTER (WHERE ch.k IN ('moved', 'cancelled')))[1] AS b_main,
           pg_catalog.bool_or(ch.k IN ('moved', 'added', 'replacement')) AS has_assign,
           (pg_catalog.array_agg(ch.n_teacher ORDER BY ch.changed_at DESC, ch.seq DESC)
              FILTER (WHERE ch.k IN ('moved', 'added', 'replacement')))[1] AS a_main,
           pg_catalog.bool_or(ch.k = 'substitute') AS has_sub,
           (pg_catalog.array_agg(ch.p_teacher ORDER BY ch.changed_at, ch.seq) FILTER (WHERE ch.k = 'substitute'))[1] AS b_sub,
           (pg_catalog.array_agg(ch.n_teacher ORDER BY ch.changed_at DESC, ch.seq DESC)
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
    SELECT k.session_id, k.cls, k.kind, k.b_exists, k.b_start, k.b_end, k.b_room, k.a_exists, k.a_start, k.a_end, k.a_room
      FROM k
     WHERE k.kind IS NOT NULL
       AND NOT (k.kind = 'cancelled' AND EXISTS (
             SELECT 1 FROM k q WHERE q.kind = 'added' AND q.cls = k.cls AND q.a_start = k.b_start AND q.a_end = k.b_end))
       AND NOT (k.kind = 'added' AND EXISTS (
             SELECT 1 FROM k p WHERE p.kind = 'cancelled' AND p.cls = k.cls AND p.b_start = k.a_start AND p.b_end = k.a_end))
    UNION ALL
    -- 0163 (#399): put back at its own times with another room or teacher: one item of the session
    -- that stands now, from the cancelled one. Same room and teacher: nothing to tell. If several
    -- cancelled sessions had those times, the one that matches the session best.
    SELECT q.session_id, q.cls, CASE WHEN c.b_room IS DISTINCT FROM q.a_room THEN 'room' ELSE 'teacher' END,
           true, c.b_start, c.b_end, c.b_room, true, q.a_start, q.a_end, q.a_room
      FROM k q
      CROSS JOIN LATERAL (
        SELECT p.b_start, p.b_end, p.b_room, p.b_teacher
          FROM k p
         WHERE p.kind = 'cancelled' AND p.cls = q.cls AND p.b_start = q.a_start AND p.b_end = q.a_end
         ORDER BY (p.b_room IS NOT DISTINCT FROM q.a_room AND p.b_teacher IS NOT DISTINCT FROM q.a_teacher) DESC,
                  (p.b_room IS NOT DISTINCT FROM q.a_room) DESC, p.session_id
         LIMIT 1) c
     WHERE q.kind = 'added'
       AND (c.b_room IS DISTINCT FROM q.a_room OR c.b_teacher IS DISTINCT FROM q.a_teacher)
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
--> statement-breakpoint

-- ===== 3. Portal timetable marks =================================================================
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
             (pg_catalog.array_agg(c.kind ORDER BY c.changed_at, c.seq))[1] AS first_kind,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_starts_at ELSE c.starts_at END
                                   ORDER BY c.changed_at, c.seq))[1] AS o_start,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_ends_at ELSE c.ends_at END
                                   ORDER BY c.changed_at, c.seq))[1] AS o_end,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_room_id ELSE c.room_id END
                                   ORDER BY c.changed_at, c.seq))[1] AS o_room,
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
