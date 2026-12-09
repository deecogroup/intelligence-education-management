-- Message log (issue #131, slice B; spec 01 "Messages"; ADR 0011 §3e; defaults rows 26, 106,
-- 235-238; architecture.md §4 "Migrated: message log (#131)"). Journal idx 79 (`when`
-- 1796796000000), tag 0096_message_log, after 0094_trial_booking (snapshot chained after 0094's).
-- First written as 0088 after 0085; renumbered when 0086-0094 merged first. 0095 is held by
-- another branch (#143): whichever merges second rechains after the other. A migration that lands
-- after this one and changes the audit action list, message_guard or message_update rechains
-- after it, as a union. No migration 0086-0094 touched message_guard, message_update or the log
-- indexes; 0094 changed the message CHECKs and functions, which 0096 leaves alone.

-- Generated part (drizzle-kit, from src/db/schema.ts): message.recipient_phone_masked with
-- message_recipient_phone_masked_check (a masked number only); message.retried_at, retried_by
-- (FK to app_user, indexed) and retry_error_code with message_retry_check (set together, the code
-- one of MESSAGE_RETRYABLE_ERRORS: every code but send_unknown); the log's keyset indexes
-- (message_tenant_branch_created_idx and message_tenant_student_created_idx gain `id DESC`,
-- new message_tenant_created_idx for an owner's all-branches view); the audit action list =
-- 0094's plus message.viewed and message.retried (not restricted: metadata holds a source or an
-- error code only, no recipient, phone, text or message type; app_audit_action_category is
-- unchanged: 0093's).
--
-- Hand-written part (below the generated statements):
-- 1. message_guard = 0045's plus the retry transition: a `failed` row, never retried, whose code
--    is not send_unknown, goes back to `queued` once, by a signed-in owner or branch manager,
--    with send_after = retried_at = now(), retried_by = the caller, retry_error_code = the old
--    code and last_error_code cleared; nothing else changes (the earlier text, channel, template
--    and attempts stay until the worker's next call). recipient_phone_masked joins the delivery
--    columns the worker may set. The retry columns never change otherwise (every role).
-- 2. message_update (restrictive): the system actor as before, OR that retry (old row failed, not
--    retried, not send_unknown; new row queued, retried_by = the caller). The branch policy
--    (tenant_branch_isolation) still limits a branch manager to their branches.
-- 3. iem_app gets UPDATE on the four new columns (the guard decides who sets what).
-- No definer: the owner and branch managers already read `message` (message_select, 0030), and
-- the retry is a plain UPDATE under their own context, as ADR 0011 §3 prefers policies to
-- definers. No backfill (no old row has a masked phone; no row was retried).
--
-- Rollback: drizzle/down/0096_message_log.sql. Refuses while a message was retried or audit_log
-- holds message.viewed / message.retried (message and audit history are not rewritten by a
-- rollback); otherwise exact, except that recipient_phone_masked values are dropped with the
-- column (display only: the masked number at the last call; the phone of record stays on the
-- guardian or student).

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
DROP INDEX "message_tenant_branch_created_idx";--> statement-breakpoint
DROP INDEX "message_tenant_student_created_idx";--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "recipient_phone_masked" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "retried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "retried_by" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "retry_error_code" text;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_retried_by_fk" FOREIGN KEY ("tenant_id","retried_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_tenant_created_idx" ON "message" USING btree ("tenant_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "message_tenant_retried_by_idx" ON "message" USING btree ("tenant_id","retried_by") WHERE "message"."retried_by" is not null;--> statement-breakpoint
CREATE INDEX "message_tenant_branch_created_idx" ON "message" USING btree ("tenant_id","branch_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "message_tenant_student_created_idx" ON "message" USING btree ("tenant_id","student_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_recipient_phone_masked_check" CHECK ("message"."recipient_phone_masked" is null or "message"."recipient_phone_masked" ~ '^[*]{7}[0-9]{3}$');--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_retry_check" CHECK (("message"."retried_at" is null) = ("message"."retried_by" is null) and ("message"."retried_at" is null) = ("message"."retry_error_code" is null) and ("message"."retry_error_code" is null or "message"."retry_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch', 'value_missing', 'internal_error', 'rate_limited')));
--> statement-breakpoint

-- ===== #131 hand-written part ==================================================================
-- ===== 1. message_guard: the retry by hand =====================================================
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
--> statement-breakpoint

-- ===== 2. message_update: the system actor, or the retry by hand ==============================
-- USING sees the old row (a failed, never-retried message whose outcome is known), WITH CHECK the
-- new one (queued again, retried by the caller). A row outside the caller's branches is not seen
-- (tenant_branch_isolation), so the UPDATE matches nothing; a second retry matches nothing too.
DROP POLICY message_update ON message;
--> statement-breakpoint
CREATE POLICY message_update ON message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false)
         OR coalesce(app_current_actor_type() = 'user'
                     AND app_current_role() IN ('owner', 'branch_manager')
                     AND status = 'failed' AND retried_at IS NULL AND last_error_code <> 'send_unknown', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false)
              OR coalesce(app_current_actor_type() = 'user'
                          AND app_current_role() IN ('owner', 'branch_manager')
                          AND status = 'queued' AND retried_by = app_current_user_id(), false));
--> statement-breakpoint

-- ===== 3. Grants ================================================================================
GRANT UPDATE (recipient_phone_masked, retried_at, retried_by, retry_error_code) ON message TO iem_app;
