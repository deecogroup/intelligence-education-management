-- Rollback of 0086_availability_leave_rooms (#76). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a make-up or trial roster place exists (the 0085 schema cannot hold a place
-- without an enrolment or a second place of an enrolment in one class): attendance may refer to
-- them, so they are removed by hand (an owner decision), never by a rollback. Then drops
-- teacher_availability, leave_request, leave_request_part, substitution and room_booking WITH
-- THEIR ROWS (export leave requests and bookings first if they matter), the busy slots of
-- bookings and leave parts, and every 0086 function and trigger; restores verbatim 0005's
-- app_teacher_timetable (SECURITY INVOKER) and the app's table-level SELECT on teacher_busy_slot,
-- 0015's class_enrolment_course_guard and its trigger, 0082's app_makeup_credit_sync_marks,
-- 0085's app_portal_student_attendance and app_portal_student_sessions, and the 0085
-- class_enrolment shape
-- (enrolment_id NOT NULL, tag `regular` only, the unique key on (tenant, class, enrolment)).
-- Deploy the previous app first. No audit actions to check: 0086 adds none.
-- FORCE RLS applies to the owner too; lifted for the check and the deletes only (same transaction).
ALTER TABLE "class_enrolment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "class_enrolment" WHERE "tag" <> 'regular') THEN
    RAISE EXCEPTION 'make-up or trial roster places exist; remove them by hand before rolling back 0086';
  END IF;
END $$;
ALTER TABLE "class_enrolment" FORCE ROW LEVEL SECURITY;

-- Portal attendance and timetable: 0085's app_portal_student_attendance and
-- app_portal_student_sessions, verbatim (CREATE OR REPLACE keeps the grants).
CREATE OR REPLACE FUNCTION app_portal_student_attendance(p_portal_account_id uuid, p_student_id uuid,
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
CREATE OR REPLACE FUNCTION app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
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

-- Make-up credits: 0082's app_makeup_credit_sync_marks, verbatim (CREATE OR REPLACE keeps the grants).
CREATE OR REPLACE FUNCTION app_makeup_credit_sync_marks(p_class_session_id uuid, p_student_ids uuid[])
  RETURNS TABLE (student_id uuid, enrolment_id uuid, attendance_id uuid, credit_id uuid, outcome text,
                 kind text, valid_until date, withheld_reason text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_actor text := current_setting('app.actor_type', true);
  v_user text := current_setting('app.user_id', true);
  v_branches text := current_setting('app.branch_ids', true);
  v_branch uuid;
  v_status text;
  v_on boolean;
  v_max integer;
  v_expires timestamptz;
  v_valid_until date;
  v_held integer;
  v_id uuid;
  r record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_role IS NULL
     OR v_role NOT IN ('owner', 'branch_manager', 'teacher') THEN
    RAISE EXCEPTION 'make-up credits follow attendance saved by the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_sync_role';
  END IF;
  -- The caller's own right to write this session's marks (their context, as the attendance policies).
  SELECT s.branch_id, s.status INTO v_branch, v_status
    FROM public.class_session s
   WHERE s.tenant_id = v_tenant AND s.id = p_class_session_id
     AND public.app_branch_allowed(s.branch_id)
     AND (v_role IN ('owner', 'branch_manager') OR public.app_attendance_teacher_may_write(s.id));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'make-up credits follow attendance saved by the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_sync_role';
  END IF;
  IF v_status = 'cancelled' OR p_student_ids IS NULL OR cardinality(p_student_ids) = 0 THEN
    RETURN;
  END IF;
  v_on := public.app_makeup_credit_for_excused();
  v_max := public.app_makeup_max_credits_held();
  v_expires := public.app_makeup_credit_expires_at(p_class_session_id);
  SELECT (v_expires AT TIME ZONE t.time_zone)::date - 1 INTO v_valid_until FROM public.tenant t WHERE t.id = v_tenant;

  PERFORM pg_catalog.set_config('app.actor_type', 'system', true),
          pg_catalog.set_config('app.user_id', '', true),
          pg_catalog.set_config('app.role', '', true),
          pg_catalog.set_config('app.branch_ids', v_branch::text, true);

  -- Credits this transaction's corrections cancelled (attendance_makeup_credit_guard).
  FOR r IN SELECT m.student_id AS sid, m.enrolment_id AS eid, a.id AS aid, m.id AS mid, m.kind AS mkind,
                  (m.expires_at AT TIME ZONE t.time_zone)::date - 1 AS until
             FROM public.makeup_credit m
             JOIN public.tenant t ON t.id = m.tenant_id
             LEFT JOIN public.attendance a ON a.tenant_id = m.tenant_id AND a.class_session_id = m.missed_class_session_id
                                          AND a.student_id = m.student_id
            WHERE m.tenant_id = v_tenant AND m.missed_class_session_id = p_class_session_id
              AND m.student_id = ANY (p_student_ids) AND m.status = 'cancelled'
              AND m.cancelled_at = pg_catalog.now()
            ORDER BY m.student_id, m.id LOOP
    student_id := r.sid; enrolment_id := r.eid; attendance_id := r.aid; credit_id := r.mid; outcome := 'cancelled';
    kind := r.mkind; valid_until := r.until; withheld_reason := NULL;
    RETURN NEXT;
  END LOOP;

  FOR r IN SELECT a.id AS aid, a.student_id AS sid, ce.enrolment_id AS eid, e.branch_id AS ebranch
             FROM public.attendance a
             JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
             LEFT JOIN public.enrolment e ON e.tenant_id = ce.tenant_id AND e.id = ce.enrolment_id
            WHERE a.tenant_id = v_tenant AND a.class_session_id = p_class_session_id
              AND a.student_id = ANY (p_student_ids) AND a.status = 'excused'
            ORDER BY a.student_id LOOP
    student_id := r.sid; enrolment_id := r.eid; attendance_id := r.aid; credit_id := NULL;
    kind := NULL; valid_until := NULL; withheld_reason := NULL;
    IF r.eid IS NULL OR r.ebranch IS DISTINCT FROM v_branch THEN
      outcome := 'not_eligible';
      RETURN NEXT;
      CONTINUE;
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'makeup_enrolment:' || v_tenant::text || ':' || r.eid::text, 0));
    SELECT m.id, m.kind, (m.expires_at AT TIME ZONE t.time_zone)::date - 1 INTO v_id, kind, valid_until
      FROM public.makeup_credit m JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant AND m.enrolment_id = r.eid AND m.missed_class_session_id = p_class_session_id
       AND m.status <> 'cancelled';
    IF FOUND THEN
      credit_id := v_id;
      outcome := 'existing';
      RETURN NEXT;
      CONTINUE;
    END IF;
    v_held := NULL;
    IF v_on AND v_max IS NOT NULL THEN
      SELECT count(*)::integer INTO v_held FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.enrolment_id = r.eid AND m.status IN ('available', 'scheduled');
    END IF;
    IF NOT v_on OR (v_max IS NOT NULL AND v_held >= v_max) THEN
      INSERT INTO public.makeup_credit_withheld AS w
             (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, reason, held_count, max_held)
      VALUES (v_tenant, v_branch, r.eid, r.sid, p_class_session_id,
              CASE WHEN v_on THEN 'limit_reached' ELSE 'disabled' END,
              CASE WHEN v_on THEN v_held END, CASE WHEN v_on THEN v_max END)
      ON CONFLICT ON CONSTRAINT makeup_credit_withheld_tenant_enrolment_session_key DO UPDATE
        SET reason = EXCLUDED.reason, held_count = EXCLUDED.held_count, max_held = EXCLUDED.max_held,
            decided_at = pg_catalog.now(), version = w.version + 1;
      outcome := 'withheld';
      withheld_reason := CASE WHEN v_on THEN 'limit_reached' ELSE 'disabled' END;
      RETURN NEXT;
      CONTINUE;
    END IF;
    INSERT INTO public.makeup_credit
           (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, status, expires_at)
    VALUES (v_tenant, v_branch, r.eid, r.sid, p_class_session_id, 'excused', 'available', v_expires)
    RETURNING id INTO v_id;
    credit_id := v_id;
    outcome := 'created';
    kind := 'excused';
    valid_until := v_valid_until;
    RETURN NEXT;
  END LOOP;

  PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
          pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
          pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
END
$$;

-- Rosters: 0015's guard and trigger, verbatim.
DROP TRIGGER class_enrolment_course_guard ON class_enrolment;
CREATE OR REPLACE FUNCTION class_enrolment_course_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM public.enrolment e
    JOIN public.class c ON c.tenant_id = e.tenant_id AND c.course_id = e.course_id
    WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND c.id = NEW.class_id
  ) THEN
    RAISE EXCEPTION 'a student joins a class of the course they are enrolled in'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (TG_OP = 'INSERT'
      OR NEW.joined_on < OLD.joined_on
      OR (OLD.left_on IS NOT NULL AND (NEW.left_on IS NULL OR NEW.left_on > OLD.left_on)))
     AND NOT EXISTS (
       SELECT 1 FROM public.enrolment e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status = 'active'
     ) THEN
    RAISE EXCEPTION 'only an active enrolment can be placed in a class'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('class_enrolment:' || NEW.tenant_id::text || ':' || NEW.enrolment_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.class_enrolment o
    WHERE o.tenant_id = NEW.tenant_id AND o.enrolment_id = NEW.enrolment_id AND o.id <> NEW.id
      AND o.joined_on <= coalesce(NEW.left_on, 'infinity'::date)
      AND NEW.joined_on <= coalesce(o.left_on, 'infinity'::date)
  ) THEN
    RAISE EXCEPTION 'an enrolment is on one class roster at a time; leave the other class the day before joining'
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER class_enrolment_course_guard
  AFTER INSERT OR UPDATE OF joined_on, left_on ON class_enrolment
  FOR EACH ROW EXECUTE FUNCTION class_enrolment_course_guard();

-- Room double booking.
DROP TRIGGER class_session_room_clash ON class_session;
DROP FUNCTION class_session_room_clash();

-- Busy slots of the new sources go with their tables.
ALTER TABLE "teacher_busy_slot" NO FORCE ROW LEVEL SECURITY;
DELETE FROM "teacher_busy_slot" WHERE "source_type" IN ('room_booking', 'leave_request_part');
ALTER TABLE "teacher_busy_slot" FORCE ROW LEVEL SECURITY;

DROP TABLE room_booking;
DROP FUNCTION room_booking_stamp();
DROP FUNCTION room_booking_guard();
DROP FUNCTION room_booking_busy_sync();
DROP FUNCTION app_room_clash_check(uuid, uuid, timestamptz, timestamptz, uuid, uuid);

-- Substitutions.
DROP TRIGGER class_session_substitution_log ON class_session;
DROP FUNCTION class_session_substitution_log();
DROP TABLE substitution;

-- Leave.
DROP FUNCTION app_leave_request_submit(uuid, date, date, text);
DROP FUNCTION app_leave_request_parts(uuid);
DROP POLICY leave_request_read ON leave_request;  -- refers to leave_request_part
DROP TABLE leave_request_part;
DROP TABLE leave_request;
DROP FUNCTION leave_request_part_busy_sync();
DROP FUNCTION leave_request_busy_sync();
DROP FUNCTION leave_request_part_guard();
DROP FUNCTION leave_request_guard();

-- Availability.
DROP TABLE teacher_availability;

DROP FUNCTION app_can_write_availability(uuid, uuid);
DROP FUNCTION app_can_decide_leave(uuid);
DROP FUNCTION app_leave_bounds(date, date);

-- teacher_busy_slot: the app reads the whole row again; 0005's timetable, verbatim (SECURITY
-- INVOKER; CREATE OR REPLACE drops the definer and its search_path, and keeps the grants).
REVOKE SELECT (id, tenant_id, teacher_id, branch_id, starts_at, ends_at, created_at) ON teacher_busy_slot FROM iem_app;
GRANT SELECT ON teacher_busy_slot TO iem_app;
CREATE OR REPLACE FUNCTION app_teacher_timetable(p_teacher_id uuid, p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (kind text, starts_at timestamptz, ends_at timestamptz, branch_id uuid,
                 class_session_id uuid, class_id uuid, room_id uuid, status text)
  LANGUAGE sql STABLE
  AS $$ SELECT CASE WHEN s.substitute_teacher_id = p_teacher_id THEN 'substitute'
                    WHEN s.substitute_teacher_id IS NOT NULL THEN 'replaced'
                    ELSE 'teacher' END,
               s.starts_at, s.ends_at, s.branch_id, s.id, s.class_id, s.room_id, s.status
        FROM public.class_session s
        WHERE s.tenant_id = public.app_current_tenant_id()
          AND p_teacher_id IN (s.teacher_id, s.substitute_teacher_id)
          AND s.starts_at < p_to AND s.ends_at > p_from
        UNION ALL
        SELECT 'busy', b.starts_at, b.ends_at, b.branch_id, NULL, NULL, NULL, NULL
        FROM public.teacher_busy_slot b
        WHERE b.tenant_id = public.app_current_tenant_id() AND b.teacher_id = p_teacher_id
          AND b.starts_at < p_to AND b.ends_at > p_from
          AND NOT (b.source_type = 'class_session' AND EXISTS (
                SELECT 1 FROM public.class_session s
                WHERE s.tenant_id = b.tenant_id AND s.id = b.source_id))
        ORDER BY 2, 3 $$;
ALTER TABLE "teacher_busy_slot" DROP CONSTRAINT "teacher_busy_slot_source_type_check";
ALTER TABLE "teacher_busy_slot" ADD CONSTRAINT "teacher_busy_slot_source_type_check" CHECK ("teacher_busy_slot"."source_type" in ('class_session'));

-- class_enrolment as in 0085 (every row is a regular place with an enrolment, checked above).
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_trial_check";
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_one_day_check";
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_tag_check";
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_tag_check" CHECK ("class_enrolment"."tag" in ('regular'));
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_student_fk";
DROP INDEX "class_enrolment_tenant_class_student_day_key";
DROP INDEX "class_enrolment_tenant_class_enrolment_key";
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_tenant_class_enrolment_key" UNIQUE("tenant_id","class_id","enrolment_id");
ALTER TABLE "class_enrolment" ALTER COLUMN "enrolment_id" SET NOT NULL;
