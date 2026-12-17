-- Rollback of 0152_data_export (#181). Applied by `pnpm db:rollback` as the owner role. Refuses
-- while an export is queued, running or ready (a file the owner was told about would vanish, or
-- a job would fail mid-run), while a data_export_ready staff message exists (0112's type list
-- cannot hold it; staff message history is never rewritten by a rollback) or while audit_log holds
-- a data_export.* entry (0151's action list cannot hold them; remove them by hand, an owner
-- decision, first). Failed and expired exports are bookkeeping only and go with the table. Then
-- restores 0130's app_staff_message_recipient verbatim, drops data_export (its triggers, policies
-- and grants go with it) and its guard function, restores 0151's audit action list and
-- 0112's staff message type list verbatim. Files of expired exports were already deleted by the
-- cleanup job. Deploy the previous app first: the #181 code writes data_export.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "staff_message" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "data_export" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('data_export.requested', 'data_export.completed',
                                                         'data_export.failed', 'data_export.downloaded')) THEN
    RAISE EXCEPTION 'audit_log has #181 data_export.* entries; remove them by hand before rolling back 0152';
  END IF;
  IF EXISTS (SELECT 1 FROM "staff_message" WHERE "message_type" = 'data_export_ready') THEN
    RAISE EXCEPTION 'data_export_ready staff messages exist; remove them by hand before rolling back 0152';
  END IF;
  IF EXISTS (SELECT 1 FROM "data_export" WHERE "status" IN ('queued', 'running', 'ready')) THEN
    RAISE EXCEPTION 'a data export is queued, running or ready; wait until it has expired before rolling back 0152';
  END IF;
END $$;
ALTER TABLE "data_export" FORCE ROW LEVEL SECURITY;
ALTER TABLE "staff_message" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0130's app_staff_message_recipient, verbatim (it reads data_export, so it goes back first).
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'
                 AND NOT EXISTS (SELECT 1 FROM public.password_reset_token t
                                  WHERE t.tenant_id = m.tenant_id AND t.user_id = m.user_id
                                    AND t.end_reason = 'used' AND t.used_at >= m.created_at)),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled')
       FOR SHARE OF u;
END
$$;


DROP TABLE "data_export";
DROP FUNCTION data_export_guard();

-- 0112's staff message type list, verbatim.
ALTER TABLE "staff_message" DROP CONSTRAINT "staff_message_message_type_check";
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_message_type_check" CHECK ("staff_message"."message_type" in ('staff_invitation', 'password_reset'));

-- 0151's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn'));
