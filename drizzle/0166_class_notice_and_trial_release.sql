-- ===== #399 items 1 and 7 =======================================================================
-- Guests of a moved, cancelled or re-planned session, and "tell the families" on a class save (slice
-- C; owner decisions of 2026-12-23 on #399; defaults rows 316, 412-416; architecture.md section 4
-- "Migrated: session guests and class change notices (#399)"). Journal idx 131 (`when`
-- 1798160000000), tag 0166_class_notice_and_trial_release, after 0164_cancel_closure_link (#369, idx
-- 130; snapshot chained after 0164's). 0165 is held by #429: whichever lands second rechains (they
-- share no object).
--
-- Generated part (drizzle-kit, from src/db/schema.ts): schedule_change kind `class_update` with its
-- columns (start date and weekly timetable before and after, notify_families, notify_student_count)
-- and CHECKs; schedule_notice.class_id with its key and index.
--
-- Hand-written part:
--   1. class_session_trial_release: a trial place goes when its session is cancelled, moved to
--      another day or deleted by a regeneration, as a booked make-up already does (0132).
--   2. app_class_pattern_json and schedule_change_guard: a `class_update` row names no session and
--      describes its class as it now is.
--   3. app_schedule_notice_class_item, and app_schedule_notice_student_items / _obsolete /
--      _collect: a class save staff asked to announce becomes its own notice, one message per
--      student. Also fixes student_items: the second guardian of a family got no message.
-- app_message_render_values, app_schedule_notice_message_items and app_portal_session_changes are
-- unchanged: a class item has the shape of a session item, and the marks look rows up by session.
-- No new table, policy, definer or audit action.
--
-- Rollback: drizzle/down/0166_class_notice_and_trial_release.sql. Refuses while a `class_update` row
-- exists (the log is never rewritten by a rollback). Deploy the previous app first.

ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_kind_check";--> statement-breakpoint
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_shape_check";--> statement-breakpoint
ALTER TABLE "schedule_change" ADD COLUMN "previous_start_date" date;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD COLUMN "previous_pattern" jsonb;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD COLUMN "pattern" jsonb;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD COLUMN "notify_families" boolean;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD COLUMN "notify_student_count" integer;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD COLUMN "class_id" uuid;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_class_fk" FOREIGN KEY ("tenant_id","class_id","branch_id") REFERENCES "public"."class"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_notice_tenant_class_formed_idx" ON "schedule_notice" USING btree ("tenant_id","class_id","formed_at") WHERE "schedule_notice"."class_id" is not null;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_class_update_check" CHECK (case when "schedule_change"."kind" = 'class_update'
            then "schedule_change"."previous_start_date" is not null and "schedule_change"."start_date" is not null
                 and coalesce(jsonb_typeof("schedule_change"."previous_pattern") = 'array', false) and coalesce(jsonb_typeof("schedule_change"."pattern") = 'array', false)
                 and "schedule_change"."notify_families" is not null
                 and ("schedule_change"."notify_student_count" is null or ("schedule_change"."notify_families" and "schedule_change"."notify_student_count" >= 0))
                 and ("schedule_change"."previous_room_id" is distinct from "schedule_change"."room_id" or "schedule_change"."previous_teacher_id" is distinct from "schedule_change"."teacher_id"
                      or "schedule_change"."previous_start_date" <> "schedule_change"."start_date" or "schedule_change"."previous_pattern" <> "schedule_change"."pattern")
            else "schedule_change"."previous_start_date" is null and "schedule_change"."start_date" is null and "schedule_change"."previous_pattern" is null and "schedule_change"."pattern" is null
                 and "schedule_change"."notify_families" is null and "schedule_change"."notify_student_count" is null
          end);--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_kind_check" CHECK ("schedule_change"."kind" in ('moved', 'cancelled', 'added', 'replacement', 'substitute', 'class_update'));--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_shape_check" CHECK (case "schedule_change"."kind"
            when 'moved' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is not null
            when 'cancelled' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is null and "schedule_change"."room_id" is null
                                  and "schedule_change"."teacher_id" is null and "schedule_change"."reason_code" is not null
            when 'substitute' then "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                                   and "schedule_change"."previous_teacher_id" is distinct from "schedule_change"."teacher_id"
            when 'class_update' then "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is null and "schedule_change"."class_session_id" is null
                                     and "schedule_change"."reason_code" is null and "schedule_change"."reason_note" is null
            else "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                 and "schedule_change"."previous_teacher_id" is null
          end
          and ("schedule_change"."kind" = 'replacement') = ("schedule_change"."replaces_change_id" is not null));
--> statement-breakpoint

-- ===== 1. A trial place goes with its session's day ==============================================
-- A trial (class_enrolment tag `trial`) is a place for one local day of a class, not for a session.
-- When a session is cancelled, moved to another local day, or deleted by a regeneration, the
-- unmarked trial places of its old day are removed, unless the class still has another session that
-- is not cancelled on that day. In the writer's transaction, so the schedule notice job never finds
-- the place and the family gets no automatic message (owner decision, #399). Same-day changes keep
-- the place. SECURITY INVOKER: only those who plan schedules can delete the place
-- (class_enrolment_plan_delete), the same people who may move or cancel. A cascade (the class is
-- being deleted) is left alone, as in 0132. Several sessions of one statement: AFTER UPDATE sees
-- all of them changed, BEFORE DELETE sees the rows deleted before it, so the last one releases.
CREATE FUNCTION class_session_trial_release() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tz text;
  v_old date;
BEGIN
  IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = OLD.tenant_id;
  v_old := (OLD.starts_at AT TIME ZONE v_tz)::date;
  IF TG_OP = 'UPDATE'
     AND NOT ((NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
              OR (NEW.starts_at AT TIME ZONE v_tz)::date IS DISTINCT FROM v_old) THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.class_enrolment ce
   WHERE ce.tenant_id = OLD.tenant_id AND ce.class_id = OLD.class_id AND ce.tag = 'trial' AND ce.joined_on = v_old
     AND NOT EXISTS (SELECT 1 FROM public.attendance a
                      WHERE a.tenant_id = ce.tenant_id AND a.class_enrolment_id = ce.id)
     AND NOT EXISTS (SELECT 1 FROM public.class_session o
                      WHERE o.tenant_id = OLD.tenant_id AND o.class_id = OLD.class_id AND o.id <> OLD.id
                        AND o.status <> 'cancelled' AND (o.starts_at AT TIME ZONE v_tz)::date = v_old);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NULL END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_session_trial_release() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_session_trial_release AFTER UPDATE OF status, starts_at ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_trial_release();
--> statement-breakpoint
CREATE TRIGGER class_session_trial_release_delete BEFORE DELETE ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_trial_release();
--> statement-breakpoint

-- ===== 2. The log row of a class save ============================================================
-- The class's weekly timetable as the log keeps it: [{weekday, startTime, endTime}], local HH:mm, by
-- weekday and start. Invoker: the caller's row security decides. Used by the guard and the item.
CREATE FUNCTION app_class_pattern_json(p_class_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'weekday', p.weekday, 'startTime', pg_catalog.to_char(p.start_time, 'HH24:MI'),
                 'endTime', pg_catalog.to_char(p.end_time, 'HH24:MI')) ORDER BY p.weekday, p.start_time), '[]'::jsonb)
          FROM public.class_pattern p
         WHERE p.tenant_id = public.app_current_tenant_id() AND p.class_id = p_class_id $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_class_pattern_json(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_class_pattern_json(uuid) TO iem_app;
--> statement-breakpoint
-- 0115's guard, verbatim but for the `class_update` branch.
CREATE OR REPLACE FUNCTION schedule_change_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  s record;
  v_ok boolean;
BEGIN
  -- 0166 (#399): a class save. About the class as it now is, under the caller's row security, and
  -- never about a session (what differs from before is schedule_change_class_update_check's).
  IF NEW.kind = 'class_update' THEN
    IF NEW.class_session_id IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM public.class c
          WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.class_id AND c.branch_id = NEW.branch_id
            AND (c.room_id, c.teacher_id, c.start_date) IS NOT DISTINCT FROM (NEW.room_id, NEW.teacher_id, NEW.start_date)
            AND public.app_class_pattern_json(c.id) = NEW.pattern) THEN
      RAISE EXCEPTION 'a class change must describe its class as it now is'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_class_check';
    END IF;
    RETURN NULL;
  END IF;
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
--> statement-breakpoint

-- ===== 3. Class saves become notices =============================================================
-- What a class notice tells one enrolled student, or no row. The `class_update` rows staff asked to
-- announce of this notice and of the class's earlier notices whose message to the student is still
-- waiting (or was cancelled), after the newest one the family was told. Per part (room, teacher,
-- timetable, start date): told only if one of those rows changed it, comparing the value before the
-- first such row with the class NOW, so an undo (announced or not) says nothing and a message never
-- names a state that no longer stands. The time is the first lesson to come it applies to and on
-- which the student has a regular place, not paused; none: no row, no message. No horizon: staff
-- asked for the message. kind: class_schedule (timetable, with or without the start date),
-- class_start, class_room, class_teacher, or class_several for more than one of those.
CREATE FUNCTION app_schedule_notice_class_item(p_notice_id uuid, p_student_id uuid, p_at timestamptz)
  RETURNS TABLE (class_session_id uuid, class_id uuid, kind text, previous_room_id uuid,
                 starts_at timestamptz, ends_at timestamptz, room_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  WITH n AS (
    SELECT sn.tenant_id, sn.id, sn.branch_id, sn.class_id, sn.formed_at, t.time_zone
      FROM public.schedule_notice sn
      JOIN public.tenant t ON t.id = sn.tenant_id
     WHERE sn.tenant_id = public.app_current_tenant_id() AND sn.id = p_notice_id AND sn.class_id IS NOT NULL
       AND p_student_id IS NOT NULL AND p_at IS NOT NULL
  ), other AS (
    -- The class's other notices the student has a message about, and whether one of them went out.
    SELECT m.id AS notice_id, (m.formed_at, m.id) < (n.formed_at, n.id) AS earlier,
           pg_catalog.bool_or(x.status IN ('sending', 'sent')) AS told,
           pg_catalog.bool_or(x.status IN ('queued', 'waiting_approval', 'held_quiet_hours', 'cancelled')) AS waiting
      FROM n
      JOIN public.schedule_notice m ON m.tenant_id = n.tenant_id AND m.class_id = n.class_id AND m.id <> n.id
      JOIN public.message x
        ON x.tenant_id = m.tenant_id AND x.related_type = 'schedule_notice' AND x.related_id = m.id
       AND x.message_type = 'schedule_change' AND x.student_id = p_student_id
     GROUP BY m.id, m.formed_at, n.formed_at, n.id
  ), chg AS (
    SELECT c.*
      FROM n
      JOIN public.schedule_notice_change l
        ON l.tenant_id = n.tenant_id
       AND (l.notice_id = n.id
            OR l.notice_id IN (SELECT o.notice_id FROM other o WHERE o.earlier AND o.waiting AND NOT o.told))
      JOIN public.schedule_change c
        ON c.tenant_id = l.tenant_id AND c.id = l.schedule_change_id AND c.kind = 'class_update'
     WHERE NOT EXISTS (SELECT 1 FROM other o
                         JOIN public.schedule_notice_change tl ON tl.tenant_id = c.tenant_id AND tl.notice_id = o.notice_id
                         JOIN public.schedule_change tc ON tc.tenant_id = tl.tenant_id AND tc.id = tl.schedule_change_id
                        WHERE o.told AND (tc.changed_at, tc.seq) > (c.changed_at, c.seq))
  ), agg AS (
    SELECT pg_catalog.bool_or(c.previous_room_id IS DISTINCT FROM c.room_id) AS room_hit,
           (pg_catalog.array_agg(c.previous_room_id ORDER BY c.changed_at, c.seq)
              FILTER (WHERE c.previous_room_id IS DISTINCT FROM c.room_id))[1] AS b_room,
           pg_catalog.bool_or(c.previous_teacher_id IS DISTINCT FROM c.teacher_id) AS teacher_hit,
           (pg_catalog.array_agg(c.previous_teacher_id ORDER BY c.changed_at, c.seq)
              FILTER (WHERE c.previous_teacher_id IS DISTINCT FROM c.teacher_id))[1] AS b_teacher,
           pg_catalog.bool_or(c.previous_start_date <> c.start_date) AS start_hit,
           (pg_catalog.array_agg(c.previous_start_date ORDER BY c.changed_at, c.seq)
              FILTER (WHERE c.previous_start_date <> c.start_date))[1] AS b_start,
           pg_catalog.bool_or(c.previous_pattern <> c.pattern) AS pattern_hit,
           (pg_catalog.array_agg(c.previous_pattern ORDER BY c.changed_at, c.seq)
              FILTER (WHERE c.previous_pattern <> c.pattern))[1] AS b_pattern
      FROM chg c
  ), diff AS (
    SELECT n.tenant_id, n.time_zone, k.id AS cls, k.room_id AS a_room, k.teacher_id AS a_teacher, a.b_room,
           coalesce(a.room_hit, false) AND a.b_room IS DISTINCT FROM k.room_id AS room,
           coalesce(a.teacher_hit, false) AND a.b_teacher IS DISTINCT FROM k.teacher_id AS teacher,
           coalesce(a.start_hit, false) AND a.b_start IS DISTINCT FROM k.start_date AS start,
           coalesce(a.pattern_hit, false) AND a.b_pattern IS DISTINCT FROM public.app_class_pattern_json(k.id) AS pattern
      FROM n
      CROSS JOIN agg a
      JOIN public.class k ON k.tenant_id = n.tenant_id AND k.id = n.class_id AND k.status IN ('planned', 'open')
  ), named AS (
    SELECT d.*, CASE
             WHEN d.room::integer + d.teacher::integer + (d.start OR d.pattern)::integer > 1 THEN 'class_several'
             WHEN d.pattern THEN 'class_schedule'
             WHEN d.start THEN 'class_start'
             WHEN d.room THEN 'class_room'
             WHEN d.teacher THEN 'class_teacher'
           END AS k
      FROM diff d
  )
  SELECT f.id, d.cls, d.k, CASE WHEN d.room THEN d.b_room END, f.starts_at, f.ends_at, f.room_id
    FROM named d
    CROSS JOIN LATERAL (
      SELECT s.id, s.starts_at, s.ends_at, s.room_id
        FROM public.class_session s
       WHERE s.tenant_id = d.tenant_id AND s.class_id = d.cls AND s.status IN ('scheduled', 'moved') AND s.starts_at > p_at
         -- A session moved by hand keeps its own room and teacher: not the one to name.
         AND (d.k <> 'class_room' OR s.room_id IS NOT DISTINCT FROM d.a_room)
         AND (d.k <> 'class_teacher' OR s.teacher_id IS NOT DISTINCT FROM d.a_teacher)
         AND EXISTS (
           SELECT 1 FROM public.class_enrolment ce
            WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id AND ce.student_id = p_student_id
              AND ce.tag = 'regular'
              AND ce.joined_on <= (s.starts_at AT TIME ZONE d.time_zone)::date
              AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE d.time_zone)::date)
              AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE d.time_zone)::date))
       ORDER BY s.starts_at, s.id
       LIMIT 1) f
   WHERE d.k IS NOT NULL
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_schedule_notice_class_item(uuid, uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- 0163's, verbatim but for the lines marked 0166.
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
     WHERE sn.tenant_id = public.app_current_tenant_id() AND sn.id = p_notice_id AND sn.class_id IS NULL -- 0166
       AND p_student_id IS NOT NULL AND p_at IS NOT NULL
  ), told AS (
    SELECT DISTINCT x.related_id AS notice_id
      FROM n JOIN public.message x
        ON x.tenant_id = n.tenant_id AND x.student_id = p_student_id AND x.branch_id = n.branch_id
       AND x.message_type = 'schedule_change' AND x.related_type = 'schedule_notice'
       AND x.status IN ('sending', 'sent')
       -- 0166: this notice is not "told" by its message to another recipient of the same family
       -- (two guardians: the second one's message was cancelled as if nothing were left to say).
       AND x.related_id <> n.id
  ), carried AS (
    SELECT m.id AS notice_id
      FROM n JOIN public.schedule_notice m
        ON m.tenant_id = n.tenant_id AND m.branch_id = n.branch_id AND m.class_id IS NULL -- 0166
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
  (SELECT p.session_id, p.cls, p.kind,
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
   ORDER BY LEAST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END), p.session_id)
  UNION ALL
  -- 0166 (#399): a notice about a class has one item, named by the first lesson it applies to.
  SELECT i.class_session_id, i.class_id, i.kind, NULL::timestamptz, NULL::timestamptz, i.previous_room_id,
         i.starts_at, i.ends_at, i.room_id
    FROM public.app_schedule_notice_class_item(p_notice_id, p_student_id, p_at) i
$$;
--> statement-breakpoint
-- 0133's, verbatim but for class_id: only a later notice of the same class (or, for session changes,
-- about sessions) carries this one.
CREATE OR REPLACE FUNCTION app_schedule_notice_obsolete(p_notice_id uuid, p_student_id uuid, p_at timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (
           SELECT 1 FROM public.schedule_notice n
             JOIN public.schedule_notice m
               ON m.tenant_id = n.tenant_id AND m.branch_id = n.branch_id
              AND m.class_id IS NOT DISTINCT FROM n.class_id AND (m.formed_at, m.id) > (n.formed_at, n.id)
             JOIN public.message x
               ON x.tenant_id = m.tenant_id AND x.related_type = 'schedule_notice' AND x.related_id = m.id
              AND x.message_type = 'schedule_change' AND x.student_id = p_student_id
            WHERE n.tenant_id = public.app_current_tenant_id() AND n.id = p_notice_id)
         OR NOT EXISTS (SELECT 1 FROM public.app_schedule_notice_student_items(p_notice_id, p_student_id, p_at)) $$;
--> statement-breakpoint
-- 0133's, verbatim but for the lines marked 0166 and v_class: a class save staff asked to announce
-- makes a notice of its own per person and class; the others are never gathered.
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
  v_class uuid; -- 0166: the class of a class save, NULL for session changes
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
    SELECT c.branch_id, c.changed_by, CASE WHEN c.kind = 'class_update' THEN c.class_id END, min(c.changed_at)
      INTO v_branch, v_by, v_class, v_first
      FROM public.schedule_change c
     WHERE c.tenant_id = v_tenant
       AND c.changed_at > p_at - interval '1 day' AND c.changed_at <= p_at
       AND (c.class_session_id IS NOT NULL OR (c.kind = 'class_update' AND c.notify_families)) -- 0166
       AND NOT EXISTS (SELECT 1 FROM public.schedule_notice_change l
                        WHERE l.tenant_id = v_tenant AND l.schedule_change_id = c.id)
     GROUP BY 1, 2, 3
    HAVING min(c.changed_at) + v_window <= p_at
     ORDER BY 4, 1, 2, 3
     LIMIT 1;
    EXIT WHEN NOT FOUND;

    INSERT INTO public.schedule_notice AS sn (tenant_id, branch_id, class_id, changed_by, window_starts_at, window_ends_at)
    VALUES (v_tenant, v_branch, v_class, v_by, v_first, v_first + v_window)
    RETURNING sn.id INTO v_notice;

    INSERT INTO public.schedule_notice_change AS l (tenant_id, schedule_change_id, notice_id, branch_id)
    SELECT v_tenant, c.id, v_notice, c.branch_id
      FROM public.schedule_change c
     WHERE c.tenant_id = v_tenant AND c.branch_id = v_branch AND c.changed_by IS NOT DISTINCT FROM v_by
       AND (CASE WHEN c.kind = 'class_update' THEN c.class_id END) IS NOT DISTINCT FROM v_class
       AND c.changed_at >= v_first AND c.changed_at < v_first + v_window AND c.changed_at <= p_at
       AND (c.class_session_id IS NOT NULL OR (c.kind = 'class_update' AND c.notify_families)) -- 0166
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
