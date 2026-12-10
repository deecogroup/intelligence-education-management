-- Rollback of 0117_closure_replan (#102). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a holiday.sessions_replanned / holiday.sessions_restored /
-- class_session.flag_cleared entry, schedule_change holds a `closure_removed` row (audit and
-- schedule history are never deleted or rewritten by a rollback; remove them by hand, an owner
-- decision, first), a session is still flagged (dropping the column would hide a clash nobody
-- fixed), or two sessions of one class share a start (a session put back next to its cancelled
-- original: the full unique constraint cannot come back). Then restores 0015's unique constraint,
-- reason code list and 0116's audit action list verbatim and drops clash_flagged_at (its partial index
-- goes with it). Sessions the re-plan cancelled and replaced stay as they are (0104's data).
-- Deploy the previous app first: the #102 service writes the flag, the reason and the entries.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "schedule_change" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "class_session" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log"
              WHERE "action" IN ('holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared')) THEN
    RAISE EXCEPTION 'audit_log has closure re-plan entries; remove them by hand before rolling back 0117';
  END IF;
  IF EXISTS (SELECT 1 FROM "schedule_change" WHERE "reason_code" = 'closure_removed') THEN
    RAISE EXCEPTION 'schedule_change has closure_removed rows; remove them by hand before rolling back 0117';
  END IF;
  IF EXISTS (SELECT 1 FROM "class_session" WHERE "clash_flagged_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'class_session has flagged sessions; fix or clear them by hand before rolling back 0117';
  END IF;
  IF EXISTS (SELECT 1 FROM "class_session"
              GROUP BY "tenant_id", "class_id", "starts_at" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'class_session has two sessions of a class at one start; remove them by hand before rolling back 0117';
  END IF;
END $$;
ALTER TABLE "class_session" FORCE ROW LEVEL SECURITY;
ALTER TABLE "schedule_change" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0015's unique constraint, verbatim (every session, cancelled ones too).
DROP INDEX "class_session_tenant_class_starts_key";
ALTER TABLE "class_session" ADD CONSTRAINT "class_session_tenant_class_starts_key" UNIQUE("tenant_id","class_id","starts_at");

DROP INDEX "class_session_tenant_flagged_idx";
ALTER TABLE "class_session" DROP COLUMN "clash_flagged_at";

-- 0104's reason code list, verbatim.
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_reason_code_check";
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_reason_code_check" CHECK ("schedule_change"."reason_code" is null or "schedule_change"."reason_code" in ('teacher_unavailable', 'room_unavailable', 'center_closed', 'family_request', 'low_attendance', 'other'));

-- 0116's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved'));
