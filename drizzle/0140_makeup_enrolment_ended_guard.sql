-- ===== #450 item 1 hand-written part ===========================================================
-- Make-up credit of an ended enrolment (issue #450 item 1, follow-up of the PR 449 review;
-- defaults row 334; architecture.md §4 "Migrated: make-up of an ended enrolment (#450)"). No
-- generated part: src/db/schema.ts does not change (snapshot 0140_snapshot.json is 0139's, chained
-- after it). No table, column, policy, CHECK, grant or audit action.
--
-- makeup_credit_guard (0132's body, verbatim plus the lines marked `-- 0140`): a credit is booked
-- into a separate make-up (scheduled_room_booking_id set or changed, or the credit booked again)
-- only while its enrolment is active; otherwise 23514 makeup_credit_enrolment_ended. Until now
-- only scheduleMakeup checked this (makeup.enrolment_ended), and the app role holds UPDATE
-- (scheduled_room_booking_id) on makeup_credit, so a direct write or a race with a refund or
-- transfer ending the enrolment could still book one. The service maps the constraint to
-- makeup.enrolment_ended. Checked before makeup_credit_booking, in the app's order.
-- Paths that are not affected: unbooking (available), using a booked credit (used keeps the
-- booking), expiry and cancellation clear the booking before the check; the definers that touch
-- credits (app_enrolment_end releasing make-ups of an ending enrolment, 0137; refunds and
-- transfers through it; app_makeup_booking_mark; app_makeup_credit_sync_places; the release
-- triggers) never book a credit into a room booking. A session make-up is unchanged (the place's
-- class_enrolment_course_guard already requires an active enrolment). Credits already booked into
-- a separate make-up are not re-checked (no backfill).
--
-- Numbering: 0140 at journal idx 109 (`when` 1796940000000), after 0139_renewal_reminders
-- (#128, idx 108). Of the functions replaced here, no migration after 0132 replaced
-- makeup_credit_guard (0133-0139 do not touch it), so the body is 0132's.
-- Rollback: drizzle/down/0140_makeup_enrolment_ended_guard.sql (restores 0132's body verbatim;
-- refuses nothing).

CREATE OR REPLACE FUNCTION makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
BEGIN
  IF NEW.expires_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.expires_at IS DISTINCT FROM OLD.expires_at)
     AND EXISTS (SELECT 1 FROM public.class_session s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.missed_class_session_id
                    AND NEW.expires_at < s.starts_at) THEN
    RAISE EXCEPTION 'a make-up credit does not expire before the session it makes up for'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_expires_before_session';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'available' THEN
      RAISE EXCEPTION 'a make-up credit starts available'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_initial_status';
    END IF;
    IF NEW.kind = 'exception' THEN
      IF NOT v_manager THEN
        RAISE EXCEPTION 'the owner or a branch manager grants a make-up credit as an exception'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_exception_role';
      END IF;
      NEW.granted_by := public.app_current_user_id();
    ELSE
      NEW.granted_by := NULL;
    END IF;
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.used_at := NULL;
    NEW.expired_at := NULL;
    NEW.cancelled_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.missed_class_session_id, NEW.kind,
      NEW.exception_reason, NEW.granted_by, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.missed_class_session_id,
                       OLD.kind, OLD.exception_reason, OLD.granted_by, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a make-up credit keeps its enrolment and missed session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_immutable';
  END IF;
  IF OLD.status IN ('expired', 'cancelled')
     OR (OLD.status = 'used' AND NOT (NEW.status = 'available' AND v_system AND v_definer)) THEN
    RAISE EXCEPTION 'a used, expired or cancelled make-up credit does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_final';
  END IF;
  IF NOT public.app_makeup_credit_transition_ok(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'a make-up credit cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_transition';
  END IF;
  IF NEW.status IN ('used', 'expired') AND NOT (v_system OR v_definer OR v_manager) THEN
    RAISE EXCEPTION 'credits are marked used or expired by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.status = 'cancelled' AND NOT (v_system AND v_definer) THEN
    RAISE EXCEPTION 'a credit is cancelled only when its attendance mark is corrected'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (v_definer OR v_manager) THEN
    RAISE EXCEPTION 'the owner or a branch manager changes a credit''s expiry'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;

  IF NEW.status IN ('expired', 'cancelled') THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    IF NEW.status = 'expired' THEN
      NEW.expired_at := pg_catalog.now();
    ELSE
      NEW.cancelled_at := pg_catalog.now();
    END IF;
  ELSIF NEW.status = 'available' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
  ELSIF NEW.status = 'used' THEN
    NEW.scheduled_class_session_id := OLD.scheduled_class_session_id;
    NEW.scheduled_room_booking_id := OLD.scheduled_room_booking_id;
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
    NEW.used_at := pg_catalog.now();
  ELSIF NEW.scheduled_class_session_id IS DISTINCT FROM OLD.scheduled_class_session_id
        OR NEW.scheduled_room_booking_id IS DISTINCT FROM OLD.scheduled_room_booking_id OR OLD.status <> 'scheduled' THEN
    -- 0140 (#450): a credit of an enrolment that is no longer active (ended by a refund or transfer)
    -- is not booked into a separate make-up (defaults row 334, the app's makeup.enrolment_ended).
    -- Read under the caller's row security: an enrolment the caller cannot see is refused too.
    IF NEW.scheduled_room_booking_id IS NOT NULL -- 0140
       AND NOT EXISTS (SELECT 1 FROM public.enrolment e -- 0140
                        WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status = 'active') THEN -- 0140
      RAISE EXCEPTION 'a make-up credit of an ended enrolment is not booked into a separate make-up' -- 0140
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_enrolment_ended'; -- 0140
    END IF; -- 0140
    IF NEW.scheduled_room_booking_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.room_booking b
                        WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.scheduled_room_booking_id
                          AND b.status = 'booked' AND b.purpose = 'makeup' AND b.teacher_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a separate make-up is a booked room booking for a make-up, with a teacher'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_booking';
    END IF;
    IF NEW.scheduled_class_session_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.class_session s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.scheduled_class_session_id AND s.status = 'cancelled') THEN
      RAISE EXCEPTION 'a make-up is not scheduled into a cancelled session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_session_cancelled';
    END IF;
    NEW.scheduled_at := pg_catalog.now();
    NEW.scheduled_by := public.app_current_user_id();
  ELSE
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
  END IF;
  IF NEW.status <> 'used' THEN
    NEW.used_at := NULL;
  END IF;
  IF NEW.status <> 'expired' THEN
    NEW.expired_at := NULL;
  END IF;
  IF NEW.status <> 'cancelled' THEN
    NEW.cancelled_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

