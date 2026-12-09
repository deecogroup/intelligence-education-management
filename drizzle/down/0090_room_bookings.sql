-- Rollback of 0090_room_bookings (#107). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a room booking entry (room_booking.*): audit history is never
-- deleted or rewritten by a rollback (export and remove them by hand, an owner decision, first).
-- Then restores 0086's room_booking_guard verbatim (no capacity check), the app's DELETE on
-- room_booking with 0086's restrictive delete policy, drops room_booking.people_count (with its
-- check and column grant; the head counts are lost, bookings stay), and restores 0089's audit
-- action list verbatim. Deploy the previous app first: the #107 service writes people_count.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" LIKE 'room\_booking.%') THEN
    RAISE EXCEPTION 'audit_log has room booking entries; remove them by hand before rolling back 0090';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0086's guard, verbatim.
CREATE OR REPLACE FUNCTION room_booking_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.room_id <> OLD.room_id)
     AND NOT EXISTS (SELECT 1 FROM public.room r
                      WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.room_id AND r.is_active) THEN
    RAISE EXCEPTION 'the room is not in use any more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_room_inactive';
  END IF;
  IF NEW.teacher_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher t
                      WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.teacher_id AND t.is_active) THEN
    RAISE EXCEPTION 'the teacher is not active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_teacher_inactive';
  END IF;
  IF NEW.status = 'booked'
     AND (TG_OP = 'INSERT' OR NEW.room_id <> OLD.room_id OR NEW.starts_at <> OLD.starts_at
          OR NEW.ends_at <> OLD.ends_at OR OLD.status <> 'booked') THEN
    PERFORM public.app_room_clash_check(NEW.tenant_id, NEW.room_id, NEW.starts_at, NEW.ends_at, NULL, NEW.id);
  END IF;
  RETURN NULL;
END
$$;

GRANT DELETE ON room_booking TO iem_app;
CREATE POLICY room_booking_plan_delete ON room_booking AS RESTRICTIVE FOR DELETE
  USING (app_can_plan_schedule());

ALTER TABLE "room_booking" DROP COLUMN "people_count";

-- 0089's audit action list, verbatim (0090 lands after 0089_pay_rate_pick; app_audit_action_category
-- is 0089's and 0090 does not change it).
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted'));
