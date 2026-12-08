-- Rollback of 0045_message_queue_followups. Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any message uses one of the new codes (internal_error, send_unknown,
-- rate_limited) or audit_log holds message.send_unknown / message.send_resolved /
-- message.rate_limited entries: the older CHECKs would reject them, and message history (frozen
-- by message_guard) and audit history are not rewritten by a rollback (as 0037 and 0040).
-- Otherwise exact: drops app_message_recipient_rate, message_tenant_sent_at_idx,
-- message_tenant_open_attempt_idx and message_sending_check, and restores message_guard (0037),
-- the 0033 error-code CHECK and the 0044 action CHECK. Tenant settings
-- messaging.send_unknown_after_minutes, messaging.max_per_recipient and
-- messaging.recipient_window_hours, if set, stay in tenant_setting (unused).
-- FORCE RLS applies to the owner too and it has no BYPASSRLS: lifted for the checks only, inside
-- the rollback's one transaction.
ALTER TABLE message NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM message WHERE last_error_code IN ('internal_error', 'send_unknown', 'rate_limited')) THEN
    RAISE EXCEPTION 'cannot roll back 0045_message_queue_followups: messages use error codes added by it';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_log WHERE action IN ('message.send_unknown', 'message.send_resolved', 'message.rate_limited')) THEN
    RAISE EXCEPTION 'cannot roll back 0045_message_queue_followups: audit_log has message.* entries';
  END IF;
END
$$;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
ALTER TABLE message FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_message_recipient_rate(uuid, timestamptz);

CREATE OR REPLACE FUNCTION message_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF OLD.status IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled') THEN
    RAISE EXCEPTION 'message % is final (%) and cannot change', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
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

DROP INDEX IF EXISTS "message_tenant_open_attempt_idx";
DROP INDEX IF EXISTS "message_tenant_sent_at_idx";
ALTER TABLE "message" DROP CONSTRAINT IF EXISTS "message_sending_check";
ALTER TABLE "message" DROP CONSTRAINT "message_last_error_code_check";
ALTER TABLE "message" ADD CONSTRAINT "message_last_error_code_check" CHECK ("message"."last_error_code" is null or "message"."last_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch', 'value_missing'));
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported'));
