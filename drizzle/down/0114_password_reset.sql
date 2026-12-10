-- Rollback of 0114_password_reset (#179). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds an auth.password_reset_requested or auth.password_reset entry
-- (audit history is never deleted or rewritten by a rollback; remove them by hand, an owner
-- decision, first). Then drops the five functions, the token guard and both tables (live reset
-- links stop working: hashes only, no personal data; ask again after the deploy; request rows
-- hold email HMACs and IP buckets only), and restores 0112's staff_message_insert policy
-- (unchanged by 0113) and 0113's audit action list verbatim. Queued password_reset staff messages
-- stay; without the #179 minter the worker fails them. Deploy the previous app first: the #179
-- code calls these functions.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('auth.password_reset_requested', 'auth.password_reset')) THEN
    RAISE EXCEPTION 'audit_log has password reset entries; remove them by hand before rolling back 0114';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_password_reset_request(text, bytea, text, integer, integer, integer);
DROP FUNCTION app_password_reset_mint(uuid, text);
DROP FUNCTION app_password_reset_check(text);
DROP FUNCTION app_password_reset_redeem(text, text);
DROP FUNCTION app_password_reset_cleanup();
DROP TABLE "password_reset_token";
DROP FUNCTION password_reset_token_guard();
DROP TABLE "password_reset_request";

DROP POLICY staff_message_insert ON staff_message;
CREATE POLICY staff_message_insert ON staff_message AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(
    app_current_actor_type() = 'system'
    OR (app_current_actor_type() = 'user'
        AND app_current_role() = 'owner'
        AND message_type = 'staff_invitation'
        AND requested_by = app_current_user_id()
        AND status = 'queued'
        AND attempts = 0
        AND channel IS NULL
        AND last_error_code IS NULL
        AND last_attempt_at IS NULL
        AND provider_message_id IS NULL
        AND cost_vnd IS NULL
        AND sent_at IS NULL),
    false));

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided'));
