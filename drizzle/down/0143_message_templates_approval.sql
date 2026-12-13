-- Rollback of 0143_message_templates_approval (#130). Applied by `pnpm db:rollback` as the owner
-- role. Refuses while a message carries an approval decision or audit_log holds one of the #130
-- actions (message_template.saved, message_template.reset, message.approved, message.discarded):
-- 0139's action list and 0096's message_guard cannot hold them, and message and audit history are
-- never rewritten by a rollback (export and remove them by hand, an owner decision, first). Then
-- restores message_update and message_guard (0096) verbatim, drops message_rules_filed with its
-- trigger, the two checks, the decision FK and the two indexes and the five columns (the column
-- grants go with them), and restores 0139's (= 0140's = 0142's) audit action list verbatim. The rules filed on
-- pending messages (rule_sending_mode, rule_enabled) are dropped: after the rollback the worker
-- reads the current settings at pickup again, as before 0143. Template overrides and settings rows
-- are 0030's tables and stay. Deploy the previous app first: the #130 code writes the new columns.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "message" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('message_template.saved', 'message_template.reset',
                                                         'message.approved', 'message.discarded')) THEN
    RAISE EXCEPTION 'audit_log has #130 message_template.* or message.approved / message.discarded entries; remove them by hand before rolling back 0143';
  END IF;
  IF EXISTS (SELECT 1 FROM "message" WHERE "approval_decision" IS NOT NULL) THEN
    RAISE EXCEPTION 'messages were approved or discarded by hand; export and remove them by hand before rolling back 0143';
  END IF;
END $$;
ALTER TABLE "message" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0096's message_update, verbatim.
DROP POLICY message_update ON message;
CREATE POLICY message_update ON message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false)
         OR coalesce(app_current_actor_type() = 'user'
                     AND app_current_role() IN ('owner', 'branch_manager')
                     AND status = 'failed' AND retried_at IS NULL AND last_error_code <> 'send_unknown', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false)
              OR coalesce(app_current_actor_type() = 'user'
                          AND app_current_role() IN ('owner', 'branch_manager')
                          AND status = 'queued' AND retried_by = app_current_user_id(), false));

-- 0096's message_guard, verbatim.
CREATE OR REPLACE FUNCTION message_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  -- 0096 (#131 AC4): the owner or a branch manager retries a failed message, once. Not
  -- send_unknown: that message may already have reached the family (defaults row 106).
  IF OLD.status = 'failed' AND NEW.status = 'queued' THEN
    IF NOT (coalesce(app_current_actor_type() = 'user', false)
            AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
            AND OLD.retried_at IS NULL
            AND OLD.last_error_code IS DISTINCT FROM 'send_unknown'
            AND NEW.retried_at IS NOT DISTINCT FROM now()
            AND NEW.retried_by IS NOT DISTINCT FROM app_current_user_id()
            AND NEW.retry_error_code IS NOT DISTINCT FROM OLD.last_error_code
            AND NEW.last_error_code IS NULL
            AND NEW.send_after IS NOT DISTINCT FROM now()
            AND (to_jsonb(NEW) - 'status' - 'send_after' - 'last_error_code' - 'retried_at' - 'retried_by'
                   - 'retry_error_code' - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'send_after' - 'last_error_code' - 'retried_at' - 'retried_by'
                   - 'retry_error_code' - 'updated_at')) THEN
      RAISE EXCEPTION 'message % can be retried only once, by the owner or a branch manager, after it failed', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled') THEN
    IF NOT (OLD.status = 'failed' AND OLD.last_error_code = 'send_unknown'
            AND (NEW.status = 'sent'
                 OR (NEW.status = 'failed'
                     AND NEW.last_error_code IN ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected')))
            AND (to_jsonb(NEW) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')) THEN
      RAISE EXCEPTION 'message % is final (%) and cannot change', OLD.id, OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'recipient_phone_masked' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'recipient_phone_masked' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER message_rules_filed ON message;
DROP FUNCTION message_rules_filed();

ALTER TABLE "message" DROP CONSTRAINT "message_approval_check";
ALTER TABLE "message" DROP CONSTRAINT "message_rule_check";
ALTER TABLE "message" DROP CONSTRAINT "message_approval_decided_by_fk";
DROP INDEX "message_tenant_approval_decided_by_idx";
DROP INDEX "message_tenant_branch_waiting_idx";
ALTER TABLE "message" DROP COLUMN "approval_decided_at";
ALTER TABLE "message" DROP COLUMN "approval_decided_by";
ALTER TABLE "message" DROP COLUMN "approval_decision";
ALTER TABLE "message" DROP COLUMN "rule_enabled";
ALTER TABLE "message" DROP COLUMN "rule_sending_mode";

-- 0139's audit action list, verbatim (0137, 0138, 0140 and 0142 left it unchanged; 0139 added one).
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed'));
