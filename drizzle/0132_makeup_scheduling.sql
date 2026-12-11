ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_scheduled_check";--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD COLUMN "makeup_credit_id" uuid;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD COLUMN "scheduled_room_booking_id" uuid;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_tenant_id_id_enrolment_student_key" UNIQUE("tenant_id","id","enrolment_id","student_id");--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_makeup_credit_fk" FOREIGN KEY ("tenant_id","makeup_credit_id","enrolment_id","student_id") REFERENCES "public"."makeup_credit"("tenant_id","id","enrolment_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_scheduled_booking_fk" FOREIGN KEY ("tenant_id","scheduled_room_booking_id","branch_id") REFERENCES "public"."room_booking"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_enrolment_tenant_makeup_credit_idx" ON "class_enrolment" USING btree ("tenant_id","makeup_credit_id") WHERE "class_enrolment"."makeup_credit_id" is not null;--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_scheduled_booking_idx" ON "makeup_credit" USING btree ("tenant_id","scheduled_room_booking_id") WHERE "makeup_credit"."scheduled_room_booking_id" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed'));--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_makeup_credit_check" CHECK ("class_enrolment"."makeup_credit_id" is null or "class_enrolment"."tag" = 'makeup');--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_scheduled_check" CHECK (("makeup_credit"."status" in ('scheduled', 'used')) = ("makeup_credit"."scheduled_class_session_id" is not null or "makeup_credit"."scheduled_room_booking_id" is not null)
          and ("makeup_credit"."scheduled_class_session_id" is null or "makeup_credit"."scheduled_room_booking_id" is null)
          and ("makeup_credit"."scheduled_class_session_id" is null and "makeup_credit"."scheduled_room_booking_id" is null) = ("makeup_credit"."scheduled_at" is null)
          and "makeup_credit"."scheduled_class_session_id" is distinct from "makeup_credit"."missed_class_session_id");--> statement-breakpoint

-- ===== #126 hand-written part ==================================================================
-- Make-up scheduling (issue #126, slice B with C's places and bookings; spec 01 "Make-up
-- lessons", spec 03 "Capacity" and "Rooms"; defaults rows 5, 196, 209, 219 and 310-318;
-- architecture.md §4 "Migrated: make-up scheduling (#126)"). Journal idx 102 (`when`
-- 1796927000000), tag 0132_makeup_scheduling, after 0130_staff_users_followups (#370, idx 101;
-- snapshot chained after 0130's; renumbered from 0128 so the newest migration carries the highest
-- number). 0130 changes only login, reset-link and user-branch functions and two token policies,
-- none of them touched here. 0131 (#139, schedule messages) is held by other open work and is not
-- on main: whichever lands later rechains (journal idx, `when`, snapshot prevId, and, for the audit
-- action list, the union of both lists). This migration does not touch the message functions 0131
-- redefines (app_message_related_holds, app_message_obsolete, app_message_render_values) nor the
-- message CHECKs: the make-up messages use the existing
-- makeup_confirmation / makeup_reminder types about the make-up's class_session.
--
-- Generated part (drizzle-kit, from src/db/schema.ts; statement order edited by hand so the new
-- unique key exists before the foreign key that targets it):
-- * class_enrolment.makeup_credit_id: the credit a `makeup` place spends, kept for good. Composite
--   key (tenant_id, makeup_credit_id, enrolment_id, student_id) -> makeup_credit (same enrolment and
--   student), NO ACTION; class_enrolment_makeup_credit_check (only on `makeup` places); partial
--   index class_enrolment_tenant_makeup_credit_idx.
-- * makeup_credit.scheduled_room_booking_id: a separate make-up session (AC3), key (tenant_id,
--   scheduled_room_booking_id, branch_id) -> room_booking (same branch), NO ACTION; partial index
--   makeup_credit_tenant_scheduled_booking_idx; makeup_credit_scheduled_check now reads: scheduled
--   or used = exactly one of the session and the booking; scheduled_at with either.
-- * unique makeup_credit_tenant_id_id_enrolment_student_key (target of the place's key).
-- * audit actions makeup_credit.scheduled, .unscheduled, .used, .released (0125's list plus four).
--
-- Hand-written part:
-- 1. Lifecycle: used -> available (the make-up mark corrected to absent or excused), only for the
--    system actor inside a definer (app_makeup_credit_sync_places, app_makeup_booking_mark);
--    makeup_credit_guard keeps scheduled_room_booking_id in step with the status and checks a booking
--    is booked, for a make-up, with a teacher (23514 makeup_credit_booking).
-- 2. class_enrolment_makeup_credit_guard: a make-up place names a credit that is available or
--    booked (23514 class_enrolment_makeup_credit); makeup_credit_id never changes (23514
--    class_enrolment_makeup_credit_fixed).
-- 3. app_makeup_credit_sync_places(session, students) (SECURITY DEFINER, AC4): called by the
--    attendance save after app_makeup_credit_sync_marks. Present or late on a make-up place -> the
--    credit is `used`; absent or excused -> `available` again.
-- 4. Separate make-up sessions (AC3, AC4): app_makeup_booking_roster(booking) and
--    app_makeup_booking_mark(booking, credit, attended) (SECURITY DEFINER) for the booking's teacher
--    in the attendance window, or the owner or a branch manager.
-- 5. A cancelled, moved-to-another-day or deleted session, and a cancelled booking, release the
--    credits booked into them (back to available; the session's make-up places without a mark are
--    removed): class_session_makeup_release, room_booking_makeup_release (invoker, the planner's own
--    rights). A booking holding make-ups keeps its purpose (23514 room_booking_makeup_purpose).
-- 6. Sessions used (app_enrolment_sessions_left, app_earned_tuition_inputs and
--    app_earned_tuition_inputs_months, same signatures): a make-up place booked from a credit no
--    longer counts its own mark; the credit counts once `used` (missed session still excused),
--    like an expired one. Absent on a make-up therefore costs nothing (AC4: the credit returns).
-- 7. Audit categories: 0099's app_audit_action_category plus the four actions (tuition family).
-- 8. Grant: UPDATE (scheduled_room_booking_id) on makeup_credit for the app role.
-- No backfill: no credit is scheduled through the app before this migration (no app path wrote
-- scheduled credits; tests and seeds did, without places, and keep working: a credit booked into a
-- session without a place behaves as before).
--
-- 0129 (#196): none of the functions replaced here (app_enrolment_sessions_left,
-- app_earned_tuition_inputs*, app_audit_action_category) nor the audit action list is touched by
-- 0129 (it adds no action, so this list is still 0125's plus four). Its enrolment_roster_closed
-- trigger counts a make-up place (one-day: left_on = joined_on) as open only when its day is after
-- the enrolment's end date. That is the intended rule (a make-up after the enrolment ended is a
-- place the student no longer has), and nothing here ends an enrolment: app_enrolment_end (0050,
-- refunds and transfers) leaves the earlier make-up places as they are (left_on <= end date) and
-- deletes the places from the end on, make-up places included, so the trigger never refuses it.
--
-- Rollback: drizzle/down/0132_makeup_scheduling.sql. It refuses while a makeup_credit.scheduled /
-- .unscheduled / .used / .released audit entry exists, a credit is booked into a room booking, or a
-- make-up place names a credit (student-care history is never rewritten by a rollback), then
-- restores 0082's lifecycle functions, 0063's app_enrolment_sessions_left and
-- app_earned_tuition_inputs, 0103's app_earned_tuition_inputs_months, 0099's
-- app_audit_action_category and 0125's audit action list verbatim.

-- ===== 1. Lifecycle ===========================================================================
-- 0082's moves plus used -> available. makeup_credit_guard allows that move only to the system actor
-- inside a definer (the make-up's mark was corrected to absent or excused); for everyone else a used
-- credit stays final (23514 makeup_credit_final).
CREATE OR REPLACE FUNCTION app_makeup_credit_transition_ok(p_from text, p_to text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce((p_from, p_to) IN (('available', 'scheduled'), ('available', 'expired'),
                                           ('scheduled', 'used'), ('scheduled', 'available'),
                                           ('scheduled', 'expired'), ('scheduled', 'scheduled'),
                                           ('available', 'available'), ('available', 'cancelled'),
                                           ('used', 'available')), false) $$;
--> statement-breakpoint
-- 0082's guard with: scheduled_room_booking_id cleared on insert and for available, expired and
-- cancelled credits, kept when a credit is used; a credit is booked into a room booking only while the
-- booking is booked, for a make-up and has a teacher (23514 makeup_credit_booking); used -> available
-- only for the system inside a definer.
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
--> statement-breakpoint

-- ===== 2. A make-up place spends a credit ======================================================
-- BEFORE INSERT OR UPDATE OF makeup_credit_id on class_enrolment (SECURITY INVOKER: the planner reads
-- the credit under their own row security; a credit they cannot see is refused like a spent one).
-- The composite key already ties it to the place's enrolment and student; class_enrolment_course_guard
-- (0086) already checks the enrolment is active, of the class's course, at its branch.
CREATE FUNCTION class_enrolment_makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.makeup_credit_id IS DISTINCT FROM OLD.makeup_credit_id THEN
      RAISE EXCEPTION 'a make-up place keeps the credit it was booked from'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'class_enrolment_makeup_credit_fixed';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.makeup_credit_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.makeup_credit m
                      WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.makeup_credit_id
                        AND m.status IN ('available', 'scheduled')) THEN
    RAISE EXCEPTION 'a make-up place is booked from a credit that is available or booked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'class_enrolment_makeup_credit';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_enrolment_makeup_credit_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_enrolment_makeup_credit_guard BEFORE INSERT OR UPDATE OF makeup_credit_id ON class_enrolment
  FOR EACH ROW EXECUTE FUNCTION class_enrolment_makeup_credit_guard();
--> statement-breakpoint

-- ===== 3. Attendance on a make-up place moves its credit (AC4) =================================
-- app_makeup_credit_sync_places(session, students): saveAttendance calls it in its savepoint right
-- after app_makeup_credit_sync_marks, with the same students (marks inserted or changed). Caller: as
-- app_makeup_credit_sync_marks (the owner or a branch manager of the session's branch, or the
-- session's teacher inside their window; else 42501 makeup_credit_sync_role; also for a session the
-- caller cannot see). A cancelled session returns nothing.
-- For each listed student whose mark is on a `makeup` place with makeup_credit_id (student order):
-- * present or late: a credit booked into this session becomes `used` (`used`); one already used
--   here is left alone (no row); an `available` one (released by an earlier absent mark on this same
--   place) is booked into this session again and used (`used`); a credit booked or used elsewhere,
--   expired or cancelled refuses the save (23514 makeup_place_credit_moved: the place's credit was
--   rebooked after the student was marked absent; a manager sorts it out).
-- * absent or excused: a credit booked or used in this session becomes `available` (`released`);
--   otherwise nothing.
-- Rows: ids, the outcome, the credit's kind and the mark; never anything about other credits.
-- SECURITY DEFINER for the same reason as app_makeup_credit_sync_marks (teachers save attendance and
-- have no write on makeup_credit): after the caller check, the four context settings are switched to
-- the system actor of the session's branch (where the place and its credit are: same branch by the
-- place's enrolment key and makeup_credit_enrolment_fk) and put back before returning; a failure
-- aborts the savepoint, which undoes the settings. Credits are locked FOR UPDATE.
CREATE FUNCTION app_makeup_credit_sync_places(p_class_session_id uuid, p_student_ids uuid[])
  RETURNS TABLE (student_id uuid, enrolment_id uuid, credit_id uuid, class_enrolment_id uuid,
                 outcome text, kind text, mark text)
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
  v_mstatus text;
  v_msession uuid;
  v_kind text;
  r record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_role IS NULL
     OR v_role NOT IN ('owner', 'branch_manager', 'teacher') THEN
    RAISE EXCEPTION 'make-up credits follow attendance saved by the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_sync_role';
  END IF;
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

  PERFORM pg_catalog.set_config('app.actor_type', 'system', true),
          pg_catalog.set_config('app.user_id', '', true),
          pg_catalog.set_config('app.role', '', true),
          pg_catalog.set_config('app.branch_ids', v_branch::text, true);

  FOR r IN SELECT a.student_id AS sid, a.status AS amark, ce.id AS ceid, ce.enrolment_id AS eid,
                  ce.makeup_credit_id AS mid
             FROM public.attendance a
             JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
            WHERE a.tenant_id = v_tenant AND a.class_session_id = p_class_session_id
              AND a.student_id = ANY (p_student_ids)
              AND ce.tag = 'makeup' AND ce.makeup_credit_id IS NOT NULL
            ORDER BY a.student_id LOOP
    SELECT m.status, m.scheduled_class_session_id, m.kind INTO v_mstatus, v_msession, v_kind
      FROM public.makeup_credit m
     WHERE m.tenant_id = v_tenant AND m.id = r.mid
       FOR UPDATE;
    student_id := r.sid; enrolment_id := r.eid; credit_id := r.mid; class_enrolment_id := r.ceid;
    kind := v_kind; mark := r.amark;
    IF r.amark IN ('present', 'late') THEN
      IF v_mstatus = 'used' AND v_msession = p_class_session_id THEN
        CONTINUE;
      ELSIF v_mstatus = 'scheduled' AND v_msession = p_class_session_id THEN
        UPDATE public.makeup_credit m SET status = 'used', version = m.version + 1
         WHERE m.tenant_id = v_tenant AND m.id = r.mid;
      ELSIF v_mstatus = 'available' THEN
        UPDATE public.makeup_credit m
           SET status = 'scheduled', scheduled_class_session_id = p_class_session_id, version = m.version + 1
         WHERE m.tenant_id = v_tenant AND m.id = r.mid;
        UPDATE public.makeup_credit m SET status = 'used', version = m.version + 1
         WHERE m.tenant_id = v_tenant AND m.id = r.mid;
      ELSE
        RAISE EXCEPTION 'the make-up credit of this place was booked elsewhere, used or expired'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_place_credit_moved';
      END IF;
      outcome := 'used';
      RETURN NEXT;
    ELSIF v_mstatus IN ('scheduled', 'used') AND v_msession = p_class_session_id THEN
      UPDATE public.makeup_credit m SET status = 'available', version = m.version + 1
       WHERE m.tenant_id = v_tenant AND m.id = r.mid;
      outcome := 'released';
      RETURN NEXT;
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
          pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
          pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_credit_sync_places(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_credit_sync_places(uuid, uuid[]) TO iem_app;
--> statement-breakpoint

-- ===== 4. Separate make-up sessions (AC3, AC4) ================================================
-- A separate make-up session is a room_booking (purpose makeup, a teacher, a room free at that time:
-- room_booking_guard and app_room_clash_check, 0086/0090) with one or more credits booked into it
-- (makeup_credit.scheduled_room_booking_id, at most people_count: the service checks). No roster
-- place and no attendance row: the outcome is the credit itself.
--
-- app_makeup_booking_roster(booking): who is booked into it, for the booking's teacher (who reads
-- neither credits nor the student list otherwise) and for the student-records roles of its branch.
-- Credits `scheduled` or `used` there, by student name. Anyone else, or a booking they cannot see,
-- gets no rows. Names only (no phone, no guardian, no figure). SECURITY DEFINER: reads the credits
-- and names as the system actor of the booking's branch after the caller check, then puts the
-- caller's settings back.
CREATE FUNCTION app_makeup_booking_roster(p_room_booking_id uuid)
  RETURNS TABLE (credit_id uuid, student_id uuid, student_name text, enrolment_id uuid, status text,
                 version integer)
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
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_role IS NULL THEN
    RETURN;
  END IF;
  SELECT b.branch_id INTO v_branch
    FROM public.room_booking b
   WHERE b.tenant_id = v_tenant AND b.id = p_room_booking_id AND b.purpose = 'makeup'
     AND public.app_branch_allowed(b.branch_id)
     AND (public.app_can_see_student_records()
          OR (v_role = 'teacher' AND b.teacher_id IS NOT NULL AND b.teacher_id = public.app_current_teacher_id()));
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('app.actor_type', 'system', true),
          pg_catalog.set_config('app.user_id', '', true),
          pg_catalog.set_config('app.role', '', true),
          pg_catalog.set_config('app.branch_ids', v_branch::text, true);
  RETURN QUERY
  SELECT m.id, m.student_id, st.full_name, m.enrolment_id, m.status, m.version
    FROM public.makeup_credit m
    JOIN public.student st ON st.tenant_id = m.tenant_id AND st.id = m.student_id
   WHERE m.tenant_id = v_tenant AND m.scheduled_room_booking_id = p_room_booking_id
     AND m.status IN ('scheduled', 'used')
   ORDER BY st.full_name, m.id;
  PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
          pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
          pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_booking_roster(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_booking_roster(uuid) TO iem_app;
--> statement-breakpoint
-- app_makeup_booking_mark(booking, credit, attended): the outcome of a separate make-up session.
-- Caller: the booking's teacher inside the attendance window of its start (app_attendance_window,
-- the same setting as class attendance), or the owner or a branch manager of its branch at any time;
-- else 42501 makeup_booking_mark_role (also for a booking the caller cannot see). The booking must be
-- booked, for a make-up, and started (23514 makeup_booking_not_open). The credit must be booked or
-- used in this booking (23514 makeup_booking_credit). attended = true: scheduled -> used (`used`), a
-- used one stays (`unchanged`); false: scheduled or used -> available (`released`; it then leaves
-- this booking's roster: to correct that, staff book the credit into the booking again and mark it).
-- Written as the system actor of the booking's branch (context switched and put back), like the
-- class path. Rows: ids, kind and the outcome.
CREATE FUNCTION app_makeup_booking_mark(p_room_booking_id uuid, p_credit_id uuid, p_attended boolean)
  RETURNS TABLE (credit_id uuid, enrolment_id uuid, student_id uuid, branch_id uuid, kind text, outcome text)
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
  v_bstatus text;
  v_purpose text;
  v_starts timestamptz;
  v_mstatus text;
  r record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_role IS NULL
     OR v_role NOT IN ('owner', 'branch_manager', 'teacher') OR p_attended IS NULL THEN
    RAISE EXCEPTION 'a separate make-up is marked by its teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_booking_mark_role';
  END IF;
  SELECT b.branch_id, b.status, b.purpose, b.starts_at INTO v_branch, v_bstatus, v_purpose, v_starts
    FROM public.room_booking b
   WHERE b.tenant_id = v_tenant AND b.id = p_room_booking_id
     AND public.app_branch_allowed(b.branch_id)
     AND (v_role IN ('owner', 'branch_manager')
          OR (b.teacher_id IS NOT NULL AND b.teacher_id = public.app_current_teacher_id()
              AND EXISTS (SELECT 1 FROM public.app_attendance_window(b.starts_at) w
                           WHERE pg_catalog.now() >= w.opens_at AND pg_catalog.now() < w.closes_at)));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a separate make-up is marked by its teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_booking_mark_role';
  END IF;
  IF v_bstatus <> 'booked' OR v_purpose <> 'makeup' OR v_starts > pg_catalog.now() THEN
    RAISE EXCEPTION 'this booking is not a make-up that has started'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_booking_not_open';
  END IF;

  PERFORM pg_catalog.set_config('app.actor_type', 'system', true),
          pg_catalog.set_config('app.user_id', '', true),
          pg_catalog.set_config('app.role', '', true),
          pg_catalog.set_config('app.branch_ids', v_branch::text, true);

  SELECT m.id, m.enrolment_id, m.student_id, m.branch_id, m.kind, m.status INTO r
    FROM public.makeup_credit m
   WHERE m.tenant_id = v_tenant AND m.id = p_credit_id AND m.scheduled_room_booking_id = p_room_booking_id
     AND m.status IN ('scheduled', 'used')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this credit is not booked into this make-up'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_booking_credit';
  END IF;
  credit_id := r.id; enrolment_id := r.enrolment_id; student_id := r.student_id; branch_id := r.branch_id;
  kind := r.kind;
  IF p_attended AND r.status = 'used' THEN
    outcome := 'unchanged';
  ELSIF p_attended THEN
    UPDATE public.makeup_credit m SET status = 'used', version = m.version + 1
     WHERE m.tenant_id = v_tenant AND m.id = r.id;
    outcome := 'used';
  ELSE
    UPDATE public.makeup_credit m SET status = 'available', version = m.version + 1
     WHERE m.tenant_id = v_tenant AND m.id = r.id;
    outcome := 'released';
  END IF;

  PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
          pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
          pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_booking_mark(uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_booking_mark(uuid, uuid, boolean) TO iem_app;
--> statement-breakpoint

-- ===== 5. A changed session or booking releases its make-ups ===================================
-- class_session_makeup_release: AFTER UPDATE OF status, starts_at (cancelled, or moved to another
-- local day) and BEFORE DELETE (a session replaced by a class's new plan, sessions.ts) of a
-- class_session. Credits `scheduled` into it go back to `available`, and their make-up places in the
-- session's class on its old local day are removed when they have no mark. A move within the same
-- local day keeps everything (a place is for a day). SECURITY INVOKER: only planners (owner, branch
-- manager, sales: app_can_plan_schedule) cancel, move or delete sessions (class_session_plan_update /
-- _delete; a teacher only marks taught, which does not reach the update below), and exactly they may
-- unbook a credit (makeup_credit_update) and remove a place (class_enrolment_plan_delete); the credit
-- and the place are at the session's branch. Queued make-up messages about the session then fail at
-- the worker (the student is no longer on its roster: related_mismatch), so no reminder goes out for
-- a lesson that will not happen. Not at trigger depth > 1 (a cascade from deleting the class or the
-- tenant; 0063's convention). Nothing is audited here: the session change is audited by its service,
-- and the credit shows as available again (defaults row 316).
CREATE FUNCTION class_session_makeup_release() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tz text;
  v_old date;
  v_ids uuid[];
BEGIN
  IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
     AND NOT (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled') THEN
    RETURN NULL;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = OLD.tenant_id;
  v_old := (OLD.starts_at AT TIME ZONE v_tz)::date;
  IF TG_OP = 'UPDATE'
     AND NOT ((NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
              OR (NEW.starts_at AT TIME ZONE v_tz)::date IS DISTINCT FROM v_old) THEN
    RETURN NULL;
  END IF;
  WITH rel AS (
    UPDATE public.makeup_credit m SET status = 'available', version = m.version + 1
     WHERE m.tenant_id = OLD.tenant_id AND m.scheduled_class_session_id = OLD.id AND m.status = 'scheduled'
    RETURNING m.id
  )
  SELECT coalesce(pg_catalog.array_agg(rel.id), '{}'::uuid[]) INTO v_ids FROM rel;
  IF pg_catalog.cardinality(v_ids) > 0 THEN
    DELETE FROM public.class_enrolment ce
     WHERE ce.tenant_id = OLD.tenant_id AND ce.class_id = OLD.class_id AND ce.tag = 'makeup'
       AND ce.makeup_credit_id = ANY (v_ids) AND ce.joined_on = v_old
       AND NOT EXISTS (SELECT 1 FROM public.attendance a
                        WHERE a.tenant_id = ce.tenant_id AND a.class_enrolment_id = ce.id);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NULL END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_session_makeup_release() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_session_makeup_release AFTER UPDATE OF status, starts_at ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_makeup_release();
--> statement-breakpoint
CREATE TRIGGER class_session_makeup_release_delete BEFORE DELETE ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_makeup_release();
--> statement-breakpoint
-- room_booking_makeup_release: AFTER UPDATE OF status, purpose of a room_booking. Cancelled: the credits
-- `scheduled` into it go back to `available` (planners cancel bookings and may unbook credits; same
-- branch by makeup_credit_scheduled_booking_fk). A booking that holds booked or used make-ups keeps
-- the purpose `makeup` (23514 room_booking_makeup_purpose). Moving the booking (room, times, another
-- day) keeps its make-ups: the booking is the make-up (no day-bound place). SECURITY INVOKER.
CREATE FUNCTION room_booking_makeup_release() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.purpose IS DISTINCT FROM OLD.purpose AND OLD.purpose = 'makeup'
     AND EXISTS (SELECT 1 FROM public.makeup_credit m
                  WHERE m.tenant_id = NEW.tenant_id AND m.scheduled_room_booking_id = NEW.id
                    AND m.status IN ('scheduled', 'used')) THEN
    RAISE EXCEPTION 'this booking holds make-ups; unbook them before changing its purpose'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_makeup_purpose';
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' THEN
    UPDATE public.makeup_credit m SET status = 'available', version = m.version + 1
     WHERE m.tenant_id = NEW.tenant_id AND m.scheduled_room_booking_id = NEW.id AND m.status = 'scheduled';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION room_booking_makeup_release() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_booking_makeup_release AFTER UPDATE OF status, purpose ON room_booking
  FOR EACH ROW EXECUTE FUNCTION room_booking_makeup_release();
--> statement-breakpoint

-- ===== 6. Sessions used: a used make-up counts through its credit ===============================
-- 0063's rule was: marks present, late or absent on any place of the enrolment (make-up places
-- included) + expired credits whose missed session is still excused. With make-ups booked from
-- credits that rule charges a session for a make-up the student missed (absent on the make-up place)
-- while AC4 gives the credit back, cannot see a separate make-up session (no attendance row), charges
-- an exception's make-up on top of the absence it replaces (defaults row 162), and misses a make-up
-- taken at another branch for a home-branch-only finance user (0063 §8b). New rule, the same in the
-- three functions: marks present, late or absent on the enrolment's places **except make-up places
-- booked from a credit** + credits **expired or used** whose missed session is still marked excused
-- (through a place of the same enrolment) and not cancelled. Each missed lesson still counts at most
-- once: by its credit when the credit is consumed (used or expired), never by the make-up's own mark.
-- Make-up places without a credit (none are made by the app) count their marks as before.
-- app_enrolment_sessions_left: 0063's text with those two changes (same signature and grants).
CREATE OR REPLACE FUNCTION app_enrolment_sessions_left(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, sessions_purchased integer, sessions_used integer, sessions_left integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF NOT (public.app_can_see_student_records()
          OR (coalesce(public.app_current_actor_type() = 'system', false) AND current_user = 'iem_owner')) THEN
    RAISE EXCEPTION 'sessions left are read by the student-records roles'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sessions_left_role';
  END IF;
  RETURN QUERY
  SELECT u.id, u.bought, u.used,
         CASE WHEN u.bought IS NULL THEN NULL ELSE GREATEST(0, u.bought - u.used) END
    FROM (SELECT e.id,
                 CASE WHEN c.billing_unit = 'sessions'
                      THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS bought,
                 ((SELECT count(*) FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE ce.tenant_id = e.tenant_id AND ce.enrolment_id = e.id
                      AND a.status IN ('present', 'late', 'absent') AND cs.status <> 'cancelled'
                      AND (ce.tag = 'regular' OR ce.makeup_credit_id IS NULL))
                  + (SELECT count(*) FROM public.makeup_credit m
                      WHERE m.tenant_id = e.tenant_id AND m.enrolment_id = e.id AND m.status IN ('expired', 'used')
                        AND EXISTS (SELECT 1 FROM public.attendance a
                                      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                                      JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                                     WHERE a.tenant_id = m.tenant_id AND a.class_session_id = m.missed_class_session_id
                                       AND ce.enrolment_id = m.enrolment_id AND a.status = 'excused'
                                       AND cs.status <> 'cancelled')))::integer AS used
            FROM public.enrolment e
            JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
           WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = ANY (p_enrolment_ids)) u;
END
$$;
--> statement-breakpoint
-- app_earned_tuition_inputs: 0063's text with the new attended rule (used credits dated by used_at,
-- added to attended_open / attended_close; expired_credits_* unchanged). Same signature (the 0052
-- contract) and grants.
CREATE OR REPLACE FUNCTION app_earned_tuition_inputs(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
                 enrolment_status text, billing_unit text, start_date date,
                 agreed_price_vnd bigint, sessions_purchased integer, period_days integer,
                 pauses jsonb, end_on date, end_reason text,
                 attended_open integer, attended_close integer,
                 expired_credits_open integer, expired_credits_close integer,
                 paid_open_vnd bigint, paid_close_vnd bigint,
                 released_open_vnd bigint, released_close_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_open date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a period needs both dates in order, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_open := p_from - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH en AS (
    SELECT e.id, e.branch_id, e.student_id, e.course_id, e.status, c.billing_unit, e.start_date,
           CASE WHEN c.billing_unit = 'sessions'
                THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS sessions_purchased,
           CASE WHEN c.billing_unit = 'months'
                THEN ((e.start_date + pg_catalog.make_interval(months => c.month_count::integer))::date
                      - e.start_date) END AS period_days
      FROM public.enrolment e
      JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant
       AND (p_branch_ids IS NULL OR e.branch_id = ANY (p_branch_ids))
       AND public.app_can_read_finance(e.branch_id)
  ),
  ids AS (
    SELECT coalesce(pg_catalog.array_agg(en.id), '{}'::uuid[]) AS a FROM en
  ),
  pr AS (
    SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
      FROM public.enrolment_price ep, ids
     WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = ANY (ids.a)
     ORDER BY ep.enrolment_id, ep.revision DESC
  ),
  ev AS (
    SELECT DISTINCT ON (x.enrolment_id) x.enrolment_id, x.end_on, x.end_reason
      FROM (SELECT r.enrolment_id, r.effective_on AS end_on, 'refund'::text AS end_reason
              FROM public.refund r, ids
             WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a)
               AND r.status = 'approved' AND r.ends_enrolment
            UNION ALL
            SELECT t.from_enrolment_id, t.transfer_on, 'transfer'::text
              FROM public.transfer t, ids
             WHERE t.tenant_id = v_tenant AND t.from_enrolment_id = ANY (ids.a)) x
     ORDER BY x.enrolment_id, x.end_on, x.end_reason
  ),
  -- 0132 (#126): sessions taken = marks present, late or absent on the enrolment's places, except
  -- make-up places booked from a credit (their mark moves the credit instead), dated by the
  -- session's local day; plus make-up credits used for an excused absence, dated by used_at (the
  -- moment the make-up was marked taken; the same rule as the expired credits below, so a late
  -- mark never moves earned tuition into a month already reported). A used credit stands for the
  -- make-up whether it was a place in another class or a separate make-up session (room booking);
  -- it is at the enrolment's branch, so a home-branch-only caller sees it (0063 §8b's note).
  -- A credit used for an exception (its missed session is marked absent, already counted here) adds
  -- nothing: the make-up gives that session back (defaults row 162).
  att AS (
    SELECT u.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE u.local_day <= v_open)::integer AS attended_open,
           pg_catalog.count(*)::integer AS attended_close
      FROM (SELECT ce.enrolment_id, (cs.starts_at AT TIME ZONE v_tz)::date AS local_day
              FROM public.attendance a
              JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
              JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
              CROSS JOIN ids
             WHERE a.tenant_id = v_tenant
               AND ce.tenant_id = v_tenant AND ce.enrolment_id = ANY (ids.a)
               AND a.status IN ('present', 'late', 'absent')
               AND (ce.tag = 'regular' OR ce.makeup_credit_id IS NULL)
               AND cs.status <> 'cancelled'
            UNION ALL
            SELECT mc.enrolment_id, (mc.used_at AT TIME ZONE v_tz)::date AS local_day
              FROM public.makeup_credit mc
              CROSS JOIN ids
             WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
               AND mc.status = 'used'
               AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')) u
      LEFT JOIN ev ON ev.enrolment_id = u.enrolment_id
     WHERE u.local_day <= p_to
       AND (ev.end_on IS NULL OR u.local_day < ev.end_on)
     GROUP BY u.enrolment_id
  ),
  -- Expired make-up credits (defaults rows 5, 29, 162): counted only while the missed session is
  -- still marked 'excused' through a place of the same enrolment and is not cancelled, whatever
  -- the credit's kind, so a missed session is in att or here, never both and never neither
  -- (same rule as app_enrolment_sessions_left). Dated by expired_at, the moment it was marked
  -- expired, in the tenant calendar: never earlier than that, so a late expiry job does not move
  -- earned tuition into a month already reported (a credit planned to expire on the last day of a
  -- month and marked the next day counts in the next month). The credit and its missed session are
  -- at the enrolment's branch (makeup_credit_enrolment_fk, makeup_credit_missed_session_fk), so a
  -- home-branch-only caller sees both.
  ex AS (
    SELECT mc.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE x.local_day <= v_open)::integer AS expired_open,
           pg_catalog.count(*)::integer AS expired_close
      FROM public.makeup_credit mc
      CROSS JOIN LATERAL (SELECT (mc.expired_at AT TIME ZONE v_tz)::date AS local_day) x
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = mc.enrolment_id
     WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
       AND mc.status = 'expired'
       AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')
       AND x.local_day <= p_to
       AND (ev.end_on IS NULL OR x.local_day < ev.end_on)
     GROUP BY mc.enrolment_id
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd AS (
    SELECT p.enrolment_id,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
     GROUP BY p.enrolment_id
  ),
  rf AS (
    SELECT r.enrolment_id,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_released,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_released
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
     GROUP BY r.enrolment_id
  ),
  -- No join to `transfer`: it is visible at the old branch only (section 1).
  tr AS (
    SELECT ta.enrolment_id,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= v_open) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= p_to) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= v_open) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= p_to) AS close_released
      FROM public.transfer_amount ta, ids
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id
  ),
  m AS (
    SELECT en.id,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      LEFT JOIN pd ON pd.enrolment_id = en.id
      LEFT JOIN rf ON rf.enrolment_id = en.id
      LEFT JOIN tr ON tr.enrolment_id = en.id
  )
  SELECT en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         coalesce(ex.expired_open, 0), coalesce(ex.expired_close, 0),
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id
    LEFT JOIN ex ON ex.enrolment_id = en.id
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= p_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY en.branch_id, en.id;
END
$$;
--> statement-breakpoint
-- app_earned_tuition_inputs_months: 0103's text with the same change (kept together with the
-- single-month function; tests/db/earned-tuition-months compares the two). CREATE OR REPLACE keeps
-- its grants.
CREATE OR REPLACE FUNCTION app_earned_tuition_inputs_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (month_from date, month_to date,
                 enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
                 enrolment_status text, billing_unit text, start_date date,
                 agreed_price_vnd bigint, sessions_purchased integer, period_days integer,
                 pauses jsonb, end_on date, end_reason text,
                 attended_open integer, attended_close integer,
                 expired_credits_open integer, expired_credits_close integer,
                 paid_open_vnd bigint, paid_close_vnd bigint,
                 released_open_vnd bigint, released_close_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_last date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 23))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'months need first days in order, at most 24 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_last := (p_to + pg_catalog.make_interval(months => 1))::date - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH mo AS (
    -- Month starts as dates (date + interval is a timestamp without time zone: no session zone).
    SELECT (p_from + pg_catalog.make_interval(months => k))::date AS month_from,
           ((p_from + pg_catalog.make_interval(months => k + 1))::date - 1) AS month_to,
           ((p_from + pg_catalog.make_interval(months => k))::date - 1) AS open_day
      FROM pg_catalog.generate_series(0, ((pg_catalog.date_part('year', p_to) - pg_catalog.date_part('year', p_from)) * 12
                                          + pg_catalog.date_part('month', p_to) - pg_catalog.date_part('month', p_from))::integer) k
  ),
  en AS (
    SELECT e.id, e.branch_id, e.student_id, e.course_id, e.status, c.billing_unit, e.start_date,
           CASE WHEN c.billing_unit = 'sessions'
                THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS sessions_purchased,
           CASE WHEN c.billing_unit = 'months'
                THEN ((e.start_date + pg_catalog.make_interval(months => c.month_count::integer))::date
                      - e.start_date) END AS period_days
      FROM public.enrolment e
      JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant
       AND (p_branch_ids IS NULL OR e.branch_id = ANY (p_branch_ids))
       AND public.app_can_read_finance(e.branch_id)
  ),
  ids AS (
    SELECT coalesce(pg_catalog.array_agg(en.id), '{}'::uuid[]) AS a FROM en
  ),
  pr AS (
    SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
      FROM public.enrolment_price ep, ids
     WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = ANY (ids.a)
     ORDER BY ep.enrolment_id, ep.revision DESC
  ),
  ev AS (
    SELECT DISTINCT ON (x.enrolment_id) x.enrolment_id, x.end_on, x.end_reason
      FROM (SELECT r.enrolment_id, r.effective_on AS end_on, 'refund'::text AS end_reason
              FROM public.refund r, ids
             WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a)
               AND r.status = 'approved' AND r.ends_enrolment
            UNION ALL
            SELECT t.from_enrolment_id, t.transfer_on, 'transfer'::text
              FROM public.transfer t, ids
             WHERE t.tenant_id = v_tenant AND t.from_enrolment_id = ANY (ids.a)) x
     ORDER BY x.enrolment_id, x.end_on, x.end_reason
  ),
  -- Sessions used per enrolment and tenant-calendar month (bucket = first day of the local month),
  -- with the single-month function's conditions; one pass over attendance for the whole range.
  -- 0132 (#126): the single-month function's rule (marks on places other than make-up places
  -- booked from a credit, plus credits used for an excused absence, dated by used_at).
  att_m AS (
    SELECT u.enrolment_id, (u.local_day - (pg_catalog.date_part('day', u.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
      FROM (SELECT ce.enrolment_id, (cs.starts_at AT TIME ZONE v_tz)::date AS local_day
              FROM public.attendance a
              JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
              JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
              CROSS JOIN ids
             WHERE a.tenant_id = v_tenant
               AND ce.tenant_id = v_tenant AND ce.enrolment_id = ANY (ids.a)
               AND a.status IN ('present', 'late', 'absent')
               AND (ce.tag = 'regular' OR ce.makeup_credit_id IS NULL)
               AND cs.status <> 'cancelled'
            UNION ALL
            SELECT mc.enrolment_id, (mc.used_at AT TIME ZONE v_tz)::date AS local_day
              FROM public.makeup_credit mc
              CROSS JOIN ids
             WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
               AND mc.status = 'used'
               AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')) u
      LEFT JOIN ev ON ev.enrolment_id = u.enrolment_id
     WHERE u.local_day <= v_last
       AND (ev.end_on IS NULL OR u.local_day < ev.end_on)
     GROUP BY 1, 2
  ),
  att AS (
    SELECT am.enrolment_id, mo.month_from,
           coalesce(pg_catalog.sum(am.n) FILTER (WHERE am.bucket < mo.month_from), 0)::integer AS attended_open,
           pg_catalog.sum(am.n)::integer AS attended_close
      FROM att_m am JOIN mo ON am.bucket <= mo.month_from
     GROUP BY am.enrolment_id, mo.month_from
  ),
  -- Expired make-up credits: the single-month function's rule (0063 §8b), per local month of
  -- expired_at, then summed up to each month end as att.
  ex_m AS (
    SELECT mc.enrolment_id, (x.local_day - (pg_catalog.date_part('day', x.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
      FROM public.makeup_credit mc
      CROSS JOIN LATERAL (SELECT (mc.expired_at AT TIME ZONE v_tz)::date AS local_day) x
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = mc.enrolment_id
     WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
       AND mc.status = 'expired'
       AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')
       AND x.local_day <= v_last
       AND (ev.end_on IS NULL OR x.local_day < ev.end_on)
     GROUP BY 1, 2
  ),
  ex AS (
    SELECT xm.enrolment_id, mo.month_from,
           coalesce(pg_catalog.sum(xm.n) FILTER (WHERE xm.bucket < mo.month_from), 0)::integer AS expired_open,
           pg_catalog.sum(xm.n)::integer AS expired_close
      FROM ex_m xm JOIN mo ON xm.bucket <= mo.month_from
     GROUP BY xm.enrolment_id, mo.month_from
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd_d AS (
    SELECT p.enrolment_id, (p.paid_at AT TIME ZONE v_tz)::date AS d, p.amount_vnd
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
  ),
  pd AS (
    SELECT pd_d.enrolment_id, mo.month_from,
           pg_catalog.sum(pd_d.amount_vnd) FILTER (WHERE pd_d.d <= mo.open_day) AS open_amount,
           pg_catalog.sum(pd_d.amount_vnd) AS close_amount
      FROM pd_d JOIN mo ON pd_d.d <= mo.month_to
     GROUP BY pd_d.enrolment_id, mo.month_from
  ),
  rf_d AS (
    SELECT r.enrolment_id, (r.paid_at AT TIME ZONE v_tz)::date AS d, r.amount_vnd, r.price_released_vnd
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
  ),
  rf AS (
    SELECT rf_d.enrolment_id, mo.month_from,
           pg_catalog.sum(rf_d.amount_vnd) FILTER (WHERE rf_d.d <= mo.open_day) AS open_amount,
           pg_catalog.sum(rf_d.amount_vnd) AS close_amount,
           pg_catalog.sum(rf_d.price_released_vnd) FILTER (WHERE rf_d.d <= mo.open_day) AS open_released,
           pg_catalog.sum(rf_d.price_released_vnd) AS close_released
      FROM rf_d JOIN mo ON rf_d.d <= mo.month_to
     GROUP BY rf_d.enrolment_id, mo.month_from
  ),
  -- No join to `transfer`: it is visible at the old branch only (0052 section 1).
  tr AS (
    SELECT ta.enrolment_id, mo.month_from,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= mo.open_day) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= mo.open_day) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) AS close_released
      FROM public.transfer_amount ta
      CROSS JOIN ids
      JOIN mo ON ta.transfer_on <= mo.month_to
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id, mo.month_from
  ),
  m AS (
    SELECT en.id, mo.month_from, mo.month_to,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      CROSS JOIN mo
      LEFT JOIN pd ON pd.enrolment_id = en.id AND pd.month_from = mo.month_from
      LEFT JOIN rf ON rf.enrolment_id = en.id AND rf.month_from = mo.month_from
      LEFT JOIN tr ON tr.enrolment_id = en.id AND tr.month_from = mo.month_from
  )
  SELECT m.month_from, m.month_to,
         en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         coalesce(ex.expired_open, 0), coalesce(ex.expired_close, 0),
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id AND att.month_from = m.month_from
    LEFT JOIN ex ON ex.enrolment_id = en.id AND ex.month_from = m.month_from
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= m.month_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY m.month_from, en.branch_id, en.id;
END
$$;
--> statement-breakpoint

-- ===== 7. Audit categories ====================================================================
-- 0099's function plus the four make-up scheduling actions (tuition family: the credit readers).
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled',
                             'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used',
                             'makeup_credit.released')
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported')
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;
--> statement-breakpoint

-- ===== 8. Grants ==============================================================================
-- Staff book a credit into a separate make-up session (0063 granted the session column only).
GRANT UPDATE (scheduled_room_booking_id) ON makeup_credit TO iem_app;
