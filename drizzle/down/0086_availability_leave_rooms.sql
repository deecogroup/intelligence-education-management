-- Rollback of 0086_availability_leave_rooms (#76). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a make-up or trial roster place exists (the 0084 schema cannot hold a place
-- without an enrolment or a second place of an enrolment in one class): attendance may refer to
-- them, so they are removed by hand (an owner decision), never by a rollback. Then drops
-- teacher_availability, leave_request, leave_request_part, substitution and room_booking WITH
-- THEIR ROWS (export leave requests and bookings first if they matter), the busy slots of
-- bookings and leave parts, and every 0086 function and trigger; restores verbatim 0005's
-- app_teacher_timetable (SECURITY INVOKER) and the app's table-level SELECT on teacher_busy_slot,
-- 0015's class_enrolment_course_guard and its trigger, and the 0084 class_enrolment shape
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

-- class_enrolment as in 0084 (every row is a regular place with an enrolment, checked above).
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_trial_check";
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_one_day_check";
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_tag_check";
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_tag_check" CHECK ("class_enrolment"."tag" in ('regular'));
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_student_fk";
DROP INDEX "class_enrolment_tenant_class_student_day_key";
DROP INDEX "class_enrolment_tenant_class_enrolment_key";
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_tenant_class_enrolment_key" UNIQUE("tenant_id","class_id","enrolment_id");
ALTER TABLE "class_enrolment" ALTER COLUMN "enrolment_id" SET NOT NULL;
