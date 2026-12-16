-- Message templates and sending modes edited by the owner, and the approval queue for branch
-- managers (issue #130, slice B; spec 01 "Messages"; ADR 0011 §3i; defaults rows 53 and 348-353;
-- architecture.md §4 "Migrated: message templates and approval (#130)").
--
-- Numbering: 0143 at journal idx 111 (`when` 1796944000000), after
-- 0142_portal_link_class_change (#464, idx 110; 0141 was never used on main); snapshot
-- 0143_snapshot.json chained after 0142_snapshot.json (= 0140's schema). 0140 replaces only
-- makeup_credit_guard and 0142 only app_portal_link_create; neither adds an audit action, so
-- nothing here overlaps them. ROLLBACK_0142 runs ROLLBACK_0143 first (tests/db/rollback-0142.ts,
-- rollback-0143.ts); ROLLBACK_0140 and ROLLBACK_0139 reach it through 0142.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * message.rule_sending_mode / rule_enabled (message_rule_check: set together, a known mode):
--     the type's sending mode and on/off switch when the message was filed (AC3).
--   * message.approval_decision / approval_decided_by (FK to app_user, indexed) /
--     approval_decided_at (message_approval_check: set together; `discarded` only on a cancelled
--     row; an approved row never waits for approval again) (AC4).
--   * message_tenant_branch_waiting_idx: the approval queue of a branch, oldest first.
--   * The audit action list = 0139's (0137, 0138, 0140 and 0142 left it unchanged) plus message_template.saved,
--     message_template.reset, message.approved and message.discarded. None is restricted (no
--     text, recipient, figure or, for messages, type in metadata; ADR 0011 §8a point 4), so
--     app_audit_action_category is not replaced (it stays 0139's).
--
-- Hand-written part (below the generated statements):
--   1. message_rules_filed (BEFORE INSERT, every role): stamps rule_sending_mode / rule_enabled
--      from message_setting (no row: automatic, enabled; defaults row 53). A guardian row keeps the
--      values it carries only when they equal those of the student request it fans out from (the
--      worker's copy, ADR 0011 §3a); anything else a caller puts there is overwritten, so no
--      enqueue path can skip approval or a switched-off type.
--   2. message_guard = 0096's plus the approval decision: a `waiting_approval` row leaves that
--      status only by a signed-in owner or branch manager, either approved (`queued`, send_after =
--      greatest(old send_after, now())) or discarded (`cancelled`), with approval_decided_by = the
--      caller and approval_decided_at = now(), nothing else changed. For every role: the worker and
--      definers cannot release or drop a waiting message. The new columns are not delivery columns,
--      so they never change otherwise.
--   3. message_update (restrictive) = 0096's plus the decision: the old row is waiting for
--      approval, the new one is queued or cancelled and decided by the caller. tenant_branch_isolation
--      still limits a branch manager to their branches.
--   4. iem_app gets UPDATE on the three decision columns (the guard decides who sets what).
--
-- Templates need no schema change: message_template (0030) already keeps versioned overrides
-- (a new wording or Zalo template id is a new revision, the previous one switched off; going back
-- to the built-in text switches the override off), written by the owner only (insert and
-- `active`, message_template_owner_insert / _owner_update), with the text of a stored revision
-- fixed by message_template_guard. Parameter and length checks are the app's (catalog.ts,
-- params.ts, limits.ts; ADR 0011 §3i). message_setting (0030) already has its owner-only writes.
--
-- No backfill: rows filed before 0143 keep rule_* NULL and the worker reads app_message_rules for
-- them, as before; no row has a decision.
--
-- Functions this migration replaces (whoever lands a later migration that also replaces one of
-- them must carry the "0143" lines into its body, and its down script restores these bodies):
--   message_guard()  (0096's body + "0143")
-- and the policy message_update (0096's + "0143").
-- Rollback: drizzle/down/0143_message_templates_approval.sql.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "rule_sending_mode" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "rule_enabled" boolean;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "approval_decision" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "approval_decided_by" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "approval_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_approval_decided_by_fk" FOREIGN KEY ("tenant_id","approval_decided_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_tenant_branch_waiting_idx" ON "message" USING btree ("tenant_id","branch_id","created_at","id") WHERE "message"."status" = 'waiting_approval';--> statement-breakpoint
CREATE INDEX "message_tenant_approval_decided_by_idx" ON "message" USING btree ("tenant_id","approval_decided_by") WHERE "message"."approval_decided_by" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_rule_check" CHECK (("message"."rule_sending_mode" is null) = ("message"."rule_enabled" is null) and ("message"."rule_sending_mode" is null or "message"."rule_sending_mode" in ('automatic', 'staff_approval')));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_approval_check" CHECK (("message"."approval_decision" is null) = ("message"."approval_decided_by" is null) and ("message"."approval_decision" is null) = ("message"."approval_decided_at" is null) and ("message"."approval_decision" is null or "message"."approval_decision" in ('approved', 'discarded')) and ("message"."approval_decision" is distinct from 'discarded' or "message"."status" = 'cancelled') and ("message"."approval_decision" is distinct from 'approved' or "message"."status" <> 'waiting_approval'));
--> statement-breakpoint

-- ===== #130 hand-written part ==================================================================
-- ===== 1. message_rules_filed: the rules as they were when the message was filed (AC3) =========
-- Invoker (no definer): every context that may insert a message reads message_setting of its
-- tenant (tenant_isolation only, 0030), including the anonymous portal definer's. The EXISTS reads
-- `message` under the caller's own policies: the worker (system) sees the request it fans out; a
-- staff context that sees no message row (teachers, accountants, sales) gets the current settings,
-- like every other insert. The request is found by the idempotency key minus the recipient
-- (message_idempotency_key).
CREATE FUNCTION message_rules_filed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_mode text;
  v_enabled boolean;
BEGIN
  IF NEW.rule_sending_mode IS NOT NULL AND NEW.rule_enabled IS NOT NULL
     AND NEW.recipient_kind = 'guardian'
     AND EXISTS (SELECT 1 FROM public.message r
                  WHERE r.tenant_id = NEW.tenant_id AND r.related_type = NEW.related_type
                    AND r.related_id = NEW.related_id AND r.message_type = NEW.message_type
                    AND r.occasion = NEW.occasion AND r.recipient_kind = 'student'
                    AND r.student_id = NEW.student_id AND r.guardian_id IS NULL
                    AND r.branch_id = NEW.branch_id
                    AND r.rule_sending_mode = NEW.rule_sending_mode
                    AND r.rule_enabled = NEW.rule_enabled) THEN
    RETURN NEW;
  END IF;
  SELECT s.sending_mode, s.enabled INTO v_mode, v_enabled
    FROM public.message_setting s
   WHERE s.tenant_id = NEW.tenant_id AND s.message_type = NEW.message_type;
  NEW.rule_sending_mode := coalesce(v_mode, 'automatic');
  NEW.rule_enabled := coalesce(v_enabled, true);
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION message_rules_filed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER message_rules_filed BEFORE INSERT ON message
  FOR EACH ROW EXECUTE FUNCTION message_rules_filed();
--> statement-breakpoint

-- ===== 2. message_guard: 0096's, plus the approval decision ====================================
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
  -- 0143 (#130 AC4): a message waiting for approval leaves that status only by a decision of the
  -- owner or a branch manager (of its branch: tenant_branch_isolation), for every role: approved
  -- (back to `queued`, not before its own send_after) or discarded (`cancelled`), decided by the
  -- caller now, nothing else changed. The worker never moves such a row on.
  IF OLD.status = 'waiting_approval' AND NEW.status IS DISTINCT FROM 'waiting_approval' THEN
    IF NOT (coalesce(app_current_actor_type() = 'user', false)
            AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
            AND OLD.approval_decision IS NULL
            AND NEW.approval_decided_by IS NOT DISTINCT FROM app_current_user_id()
            AND NEW.approval_decided_at IS NOT DISTINCT FROM now()
            AND ((NEW.status = 'queued' AND NEW.approval_decision = 'approved'
                  AND NEW.send_after IS NOT DISTINCT FROM greatest(OLD.send_after, now()))
                 OR (NEW.status = 'cancelled' AND NEW.approval_decision = 'discarded'
                     AND NEW.send_after IS NOT DISTINCT FROM OLD.send_after))
            AND (to_jsonb(NEW) - 'status' - 'send_after' - 'approval_decision' - 'approval_decided_by'
                   - 'approval_decided_at' - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'send_after' - 'approval_decision' - 'approval_decided_by'
                   - 'approval_decided_at' - 'updated_at')) THEN
      RAISE EXCEPTION 'message % leaves waiting for approval only when the owner or a branch manager approves or discards it', OLD.id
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

-- ===== 3. message_update: the system actor, the retry by hand, or the approval decision ========
-- USING sees the old row, WITH CHECK the new one; message_guard admits only the exact transitions.
-- A row outside the caller's branches is not seen (tenant_branch_isolation), so the UPDATE matches
-- nothing; a second decision matches nothing either (the row is no longer waiting).
DROP POLICY message_update ON message;
--> statement-breakpoint
CREATE POLICY message_update ON message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false)
         OR coalesce(app_current_actor_type() = 'user'
                     AND app_current_role() IN ('owner', 'branch_manager')
                     AND status = 'failed' AND retried_at IS NULL AND last_error_code <> 'send_unknown', false)
         OR coalesce(app_current_actor_type() = 'user'
                     AND app_current_role() IN ('owner', 'branch_manager')
                     AND status = 'waiting_approval', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false)
              OR coalesce(app_current_actor_type() = 'user'
                          AND app_current_role() IN ('owner', 'branch_manager')
                          AND status = 'queued' AND retried_by = app_current_user_id(), false)
              OR coalesce(app_current_actor_type() = 'user'
                          AND app_current_role() IN ('owner', 'branch_manager')
                          AND status IN ('queued', 'cancelled')
                          AND approval_decided_by = app_current_user_id(), false));
--> statement-breakpoint

-- ===== 4. Grants ================================================================================
GRANT UPDATE (approval_decision, approval_decided_by, approval_decided_at) ON message TO iem_app;
