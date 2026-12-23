-- Rollback of 0166_class_notice_and_trial_release (#399). Applied by `pnpm db:rollback` as the owner
-- role. Refuses while schedule_change holds a `class_update` row (the change history is never
-- rewritten by a rollback; an owner decision to remove them by hand first, with their notices). Then
-- restores 0163's app_schedule_notice_student_items, 0133's _obsolete and _collect and 0115's guard
-- verbatim, drops the trial release and the new columns, and puts the CHECKs back. Trial places
-- already released stay released. Deploy the previous app first.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "schedule_change" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "schedule_change" WHERE "kind" = 'class_update') THEN
    RAISE EXCEPTION 'schedule_change has class_update rows; remove them by hand before rolling back 0166';
  END IF;
END $$;
ALTER TABLE "schedule_change" FORCE ROW LEVEL SECURITY;

DROP TRIGGER class_session_trial_release_delete ON class_session;
DROP TRIGGER class_session_trial_release ON class_session;
DROP FUNCTION class_session_trial_release();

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

CREATE OR REPLACE FUNCTION app_schedule_notice_obsolete(p_notice_id uuid, p_student_id uuid, p_at timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (
           SELECT 1 FROM public.schedule_notice n
             JOIN public.schedule_notice m
               ON m.tenant_id = n.tenant_id AND m.branch_id = n.branch_id AND (m.formed_at, m.id) > (n.formed_at, n.id)
             JOIN public.message x
               ON x.tenant_id = m.tenant_id AND x.related_type = 'schedule_notice' AND x.related_id = m.id
              AND x.message_type = 'schedule_change' AND x.student_id = p_student_id
            WHERE n.tenant_id = public.app_current_tenant_id() AND n.id = p_notice_id)
         OR NOT EXISTS (SELECT 1 FROM public.app_schedule_notice_student_items(p_notice_id, p_student_id, p_at)) $$;

CREATE OR REPLACE FUNCTION app_schedule_notice_collect(p_at timestamptz DEFAULT now())
  RETURNS TABLE (notice_id uuid, branch_id uuid, student_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_window interval;
  v_branch uuid;
  v_by uuid;
  v_first timestamptz;
  v_notice uuid;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'only the schedule notice job (system actor) gathers schedule changes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.branch b
              WHERE b.tenant_id = v_tenant AND NOT coalesce(public.app_branch_allowed(b.id), false)) THEN
    RAISE EXCEPTION 'the schedule notice job needs every branch of the center in its context'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'p_at is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('schedule_notice:' || v_tenant::text, 0));
  v_window := pg_catalog.make_interval(mins => public.app_setting_int('messaging.schedule_change_window_minutes', 10, 1, 120));

  LOOP
    SELECT c.branch_id, c.changed_by, min(c.changed_at)
      INTO v_branch, v_by, v_first
      FROM public.schedule_change c
     WHERE c.tenant_id = v_tenant
       AND c.changed_at > p_at - interval '1 day' AND c.changed_at <= p_at
       AND c.class_session_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.schedule_notice_change l
                        WHERE l.tenant_id = v_tenant AND l.schedule_change_id = c.id)
     GROUP BY c.branch_id, c.changed_by
    HAVING min(c.changed_at) + v_window <= p_at
     ORDER BY min(c.changed_at), c.branch_id, c.changed_by
     LIMIT 1;
    EXIT WHEN NOT FOUND;

    INSERT INTO public.schedule_notice AS sn (tenant_id, branch_id, changed_by, window_starts_at, window_ends_at)
    VALUES (v_tenant, v_branch, v_by, v_first, v_first + v_window)
    RETURNING sn.id INTO v_notice;

    INSERT INTO public.schedule_notice_change AS l (tenant_id, schedule_change_id, notice_id, branch_id)
    SELECT v_tenant, c.id, v_notice, c.branch_id
      FROM public.schedule_change c
     WHERE c.tenant_id = v_tenant AND c.branch_id = v_branch AND c.changed_by IS NOT DISTINCT FROM v_by
       AND c.changed_at >= v_first AND c.changed_at < v_first + v_window AND c.changed_at <= p_at
       AND c.class_session_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.schedule_notice_change x
                        WHERE x.tenant_id = v_tenant AND x.schedule_change_id = c.id);

    RETURN QUERY
      SELECT v_notice, v_branch, r.sid
        FROM (SELECT DISTINCT ce.student_id AS sid
                FROM public.class_enrolment ce
               WHERE ce.tenant_id = v_tenant
                 AND ce.class_id IN (SELECT c.class_id
                                       FROM public.schedule_notice_change l
                                       JOIN public.schedule_change c ON c.tenant_id = l.tenant_id AND c.id = l.schedule_change_id
                                      WHERE l.tenant_id = v_tenant AND l.notice_id = v_notice)) r
       WHERE EXISTS (SELECT 1 FROM public.app_schedule_notice_student_items(v_notice, r.sid, p_at))
         AND coalesce(public.app_message_recipient_in_branch(r.sid, NULL, v_branch), false)
       ORDER BY r.sid;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION schedule_change_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  s record;
  v_ok boolean;
BEGIN
  IF NEW.class_session_id IS NULL THEN
    RAISE EXCEPTION 'a schedule change names its session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  -- Under the caller's row security: a session they cannot see is "not found".
  SELECT cs.status, cs.starts_at, cs.ends_at, cs.room_id, cs.teacher_id, cs.substitute_teacher_id INTO s
    FROM public.class_session cs
   WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.class_session_id
     AND cs.class_id = NEW.class_id AND cs.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the session of this schedule change was not found'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  v_ok := CASE NEW.kind
       WHEN 'moved' THEN
         s.status = 'moved'
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.teacher_id)
         AND (NEW.previous_starts_at, NEW.previous_ends_at, NEW.previous_room_id, NEW.previous_teacher_id)
             IS DISTINCT FROM (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
       WHEN 'cancelled' THEN s.status = 'cancelled'
       WHEN 'substitute' THEN
         s.status IN ('scheduled', 'moved')
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.substitute_teacher_id)
       ELSE
         s.status = 'scheduled'
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.teacher_id)
     END;
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'a schedule change must describe its session as it now is'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  IF NEW.kind = 'replacement' AND NOT EXISTS (
       SELECT 1 FROM public.schedule_change c
        WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.replaces_change_id
          AND c.kind = 'cancelled' AND c.class_id = NEW.class_id) THEN
    RAISE EXCEPTION 'a replacement makes up for a cancelled session of the same class'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_replaces_check';
  END IF;
  RETURN NULL;
END
$$;

DROP FUNCTION app_schedule_notice_class_item(uuid, uuid, timestamptz);
DROP FUNCTION app_class_pattern_json(uuid);

DROP INDEX "schedule_notice_tenant_class_formed_idx";
ALTER TABLE "schedule_notice" DROP CONSTRAINT "schedule_notice_class_fk";
ALTER TABLE "schedule_notice" DROP COLUMN "class_id";
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_class_update_check";
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_shape_check";
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_kind_check";
ALTER TABLE "schedule_change" DROP COLUMN "previous_start_date", DROP COLUMN "start_date", DROP COLUMN "previous_pattern",
  DROP COLUMN "pattern", DROP COLUMN "notify_families", DROP COLUMN "notify_student_count";
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_kind_check" CHECK ("schedule_change"."kind" in ('moved', 'cancelled', 'added', 'replacement', 'substitute'));
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_shape_check" CHECK (case "schedule_change"."kind"
            when 'moved' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is not null
            when 'cancelled' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is null and "schedule_change"."room_id" is null
                                  and "schedule_change"."teacher_id" is null and "schedule_change"."reason_code" is not null
            when 'substitute' then "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                                   and "schedule_change"."previous_teacher_id" is distinct from "schedule_change"."teacher_id"
            else "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                 and "schedule_change"."previous_teacher_id" is null
          end
          and ("schedule_change"."kind" = 'replacement') = ("schedule_change"."replaces_change_id" is not null));
