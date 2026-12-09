-- Rollback of 0096_message_log (#131; first numbered 0088). Applied by `pnpm db:rollback` as the
-- owner role. Refuses while a message was retried by hand (retried_at set) or audit_log holds
-- message.viewed / message.retried entries: 0094's action list and message_guard cannot hold them, and message and
-- audit history are never rewritten by a rollback (export and remove them by hand, an owner
-- decision, first). Then restores message_update (0030) and message_guard (0045) verbatim,
-- revokes the column grants, drops the two checks, the retry FK, index and columns and
-- recipient_phone_masked (its values are lost: display only, the masked number of the last call;
-- the phone of record stays on the guardian or student), puts the log indexes back as 0030 had
-- them, and restores 0094_trial_booking's audit action list verbatim (app_audit_action_category is
-- not touched by 0096: it stays 0093's). Deploy the previous app first: the
-- message log reads and the worker writes the new columns.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "message" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('message.viewed', 'message.retried')) THEN
    RAISE EXCEPTION 'audit_log has message.viewed or message.retried entries; remove them by hand before rolling back 0096';
  END IF;
  IF EXISTS (SELECT 1 FROM "message" WHERE "retried_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'messages were retried by hand; export and remove them by hand before rolling back 0096';
  END IF;
END $$;
ALTER TABLE "message" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP POLICY message_update ON message;
CREATE POLICY message_update ON message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));

CREATE OR REPLACE FUNCTION message_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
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
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

REVOKE UPDATE (recipient_phone_masked, retried_at, retried_by, retry_error_code) ON message FROM iem_app;

ALTER TABLE "message" DROP CONSTRAINT "message_retry_check";
ALTER TABLE "message" DROP CONSTRAINT "message_recipient_phone_masked_check";
ALTER TABLE "message" DROP CONSTRAINT "message_retried_by_fk";
DROP INDEX "message_tenant_retried_by_idx";
DROP INDEX "message_tenant_created_idx";
DROP INDEX "message_tenant_branch_created_idx";
DROP INDEX "message_tenant_student_created_idx";
CREATE INDEX "message_tenant_branch_created_idx" ON "message" USING btree ("tenant_id","branch_id","created_at" DESC NULLS LAST);
CREATE INDEX "message_tenant_student_created_idx" ON "message" USING btree ("tenant_id","student_id","created_at" DESC NULLS LAST);
ALTER TABLE "message" DROP COLUMN "retry_error_code";
ALTER TABLE "message" DROP COLUMN "retried_by";
ALTER TABLE "message" DROP COLUMN "retried_at";
ALTER TABLE "message" DROP COLUMN "recipient_phone_masked";

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled'));
