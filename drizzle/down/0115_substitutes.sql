-- Rollback of 0115_substitutes (#106). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a substitute.assigned / substitute.removed entry or schedule_change
-- holds a `substitute` row (audit and schedule history are never deleted or rewritten by a rollback;
-- remove them by hand, an owner decision, first). Then drops app_substitute_availability, restores
-- 0104's schedule_change_guard and schedule_change CHECKs and 0114's audit action list verbatim.
-- Substitutes already set on sessions stay (class_session.substitute_teacher_id predates 0115).
-- Deploy the previous app first: the #106 service calls the function and writes the rows and entries.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "schedule_change" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('substitute.assigned', 'substitute.removed')) THEN
    RAISE EXCEPTION 'audit_log has substitute.* entries; remove them by hand before rolling back 0115';
  END IF;
  IF EXISTS (SELECT 1 FROM "schedule_change" WHERE "kind" = 'substitute') THEN
    RAISE EXCEPTION 'schedule_change has substitute rows; remove them by hand before rolling back 0115';
  END IF;
END $$;
ALTER TABLE "schedule_change" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_substitute_availability(uuid, uuid[]);

-- 0104's schedule_change_guard, verbatim.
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
  SELECT cs.status, cs.starts_at, cs.ends_at, cs.room_id, cs.teacher_id INTO s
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

-- 0104's schedule_change CHECKs, verbatim.
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_kind_check";
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_kind_check" CHECK ("schedule_change"."kind" in ('moved', 'cancelled', 'added', 'replacement'));
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_shape_check";
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_shape_check" CHECK (case "schedule_change"."kind"
            when 'moved' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is not null
            when 'cancelled' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is null and "schedule_change"."room_id" is null
                                  and "schedule_change"."teacher_id" is null and "schedule_change"."reason_code" is not null
            else "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                 and "schedule_change"."previous_teacher_id" is null
          end
          and ("schedule_change"."kind" = 'replacement') = ("schedule_change"."replaces_change_id" is not null));

-- 0114's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset'));
