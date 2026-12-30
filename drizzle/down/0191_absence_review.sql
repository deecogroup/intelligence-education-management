-- Rollback of 0191_absence_review (#134). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a staff note, a conversation with reason `questions_off` or an audit entry of a new action exists
-- (history is never deleted by a rollback). Restores the functions of 0063, 0187 and 0188 and the policies, and drops the
-- rest. Absences staff recorded, their conversations and their confirmations stay. Deploy the previous app first.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "absence_conversation" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "inbound_message" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "absence_conversation" WHERE "review_note" IS NOT NULL)
     OR EXISTS (SELECT 1 FROM "inbound_message" WHERE "review_note" IS NOT NULL) THEN
    RAISE EXCEPTION 'staff notes of the absence review queue exist; remove them by hand before rolling back 0191';
  END IF;
  IF EXISTS (SELECT 1 FROM "absence_conversation" WHERE "review_reason" = 'questions_off') THEN
    RAISE EXCEPTION 'absence conversations with reason questions_off exist; change them by hand before rolling back 0191';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('absence_review.list_viewed', 'absence_review.viewed', 'absence_review.dismissed')) THEN
    RAISE EXCEPTION 'audit_log has absence review entries; remove them by hand before rolling back 0191';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "inbound_message" FORCE ROW LEVEL SECURITY;
ALTER TABLE "absence_conversation" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_absence_review_record(uuid, integer, uuid, uuid[], uuid, date, date, text);
DROP FUNCTION app_session_absence_flags(uuid);
DROP POLICY absence_conversation_owner_select ON absence_conversation;
ALTER POLICY absence_conversation_select ON absence_conversation TO PUBLIC;
DROP POLICY absence_conversation_owner_insert ON absence_conversation;
ALTER POLICY absence_conversation_insert ON absence_conversation TO PUBLIC;
ALTER POLICY student_guardian_owner_select ON student_guardian
  USING (app_can_see_student_records() OR app_current_actor_type() IN ('anonymous', 'system'));

-- The functions as before 0191.
CREATE OR REPLACE FUNCTION public.absence_conversation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := public.app_current_user_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.resolved_by := NULL;
    NEW.closed_at := CASE WHEN NEW.state IN ('completed', 'cancelled') THEN pg_catalog.now() END;
    RETURN NEW;
  END IF;
  IF v_user IS NOT NULL
     AND (NEW.extracted, NEW.follow_ups_asked, NEW.review_reason, NEW.last_message_at, NEW.review_due_at)
         IS DISTINCT FROM (OLD.extracted, OLD.follow_ups_asked, OLD.review_reason, OLD.last_message_at, OLD.review_due_at) THEN
    RAISE EXCEPTION 'staff set the state, the student and the absence report only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'absence_conversation_staff';
  END IF;
  IF NEW.follow_ups_asked < OLD.follow_ups_asked THEN
    RAISE EXCEPTION 'the follow-up count only grows'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_follow_ups';
  END IF;
  IF NEW.state IN ('completed', 'cancelled') THEN
    IF OLD.state NOT IN ('completed', 'cancelled') THEN
      NEW.closed_at := pg_catalog.now();
      NEW.resolved_by := v_user;
    ELSE
      NEW.closed_at := OLD.closed_at;
      NEW.resolved_by := OLD.resolved_by;
    END IF;
  ELSE
    NEW.closed_at := NULL;
    NEW.resolved_by := NULL;
  END IF;
  RETURN NEW;
END
$function$
;
CREATE OR REPLACE FUNCTION public.inbound_message_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND public.app_current_user_id() IS NOT NULL THEN
    NEW.reviewed_by := public.app_current_user_id();
    NEW.reviewed_at := pg_catalog.now();
  ELSE
    NEW.reviewed_by := OLD.reviewed_by;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END
$function$
;
CREATE OR REPLACE FUNCTION public.app_message_type_allowed(p_message_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT coalesce(public.app_current_actor_type() = 'user' AND CASE public.app_current_role()
           WHEN 'owner' THEN p_message_type <> 'zalo_follow_invite' -- 0187: the job files it
           WHEN 'branch_manager' THEN p_message_type <> 'zalo_follow_invite' -- 0187
           WHEN 'accountant' THEN p_message_type IN ('payment_reminder', 'overdue_reminder')
           WHEN 'sales' THEN p_message_type IN ('absence_confirmation', 'makeup_confirmation', 'makeup_reminder',
                                                'payment_reminder', 'overdue_reminder', 'renewal_reminder',
                                                'consent_request', 'trial_confirmation', 'class_change')
           WHEN 'teacher' THEN p_message_type IN ('absent_notice', 'lesson_report_ready', 'homework_reminder',
                                                  'makeup_confirmation', 'makeup_reminder', 'schedule_change')
           ELSE false
         END, false) $function$
;

ALTER TABLE "message_setting" DROP CONSTRAINT "message_setting_automatic_only_check";
ALTER TABLE "absence_conversation" DROP CONSTRAINT "absence_conversation_review_note_check";
ALTER TABLE "absence_conversation" DROP COLUMN "review_note";
ALTER TABLE "inbound_message" DROP CONSTRAINT "inbound_message_review_note_check";
ALTER TABLE "inbound_message" DROP COLUMN "review_note";
DROP INDEX "inbound_message_tenant_review_idx";
ALTER TABLE "absence_conversation" DROP CONSTRAINT "absence_conversation_review_reason_check";
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_review_reason_check" CHECK (("absence_conversation"."review_reason" is null or "absence_conversation"."review_reason" in ('no_answer', 'follow_ups_used', 'no_consent', 'no_child', 'several_absences', 'in_past', 'session_started', 'session_marked', 'no_sessions', 'too_far_ahead', 'ai_timeout', 'ai_error', 'internal_error'))
          and ("absence_conversation"."state" <> 'needs_review' or "absence_conversation"."review_reason" is not null));
-- The audit action list before 0191 (0187's).
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.teacher_linked', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited', 'student_field.created', 'student_field.updated', 'student_field.archived', 'student_field.restored', 'inbound_message.list_viewed', 'inbound_message.reviewed', 'guardian.channel_linked', 'guardian.channel_unlinked', 'guardian.link_code_created'));
