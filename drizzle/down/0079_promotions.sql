-- Rollback of 0079_promotions (#110). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a promotion.* entry (audit history is never deleted or rewritten:
-- remove them by hand, an owner decision, first). Then restores 0077's app_audit_action_category
-- and audit action list and 0034's app_can_read_audit_category verbatim, and drops the fee check
-- (three constraint triggers and their function) and the read helpers. No data is lost: the
-- promotion tables are 0051's. Deploy the previous app first: the promotions screen and the
-- price calculator call app_promotions_applicable and app_promotion_state.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" LIKE 'promotion.%') THEN
    RAISE EXCEPTION 'audit_log has promotion entries; remove them by hand before rolling back 0079';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP TRIGGER promotion_amount_within_fees ON promotion_course;
DROP TRIGGER promotion_amount_within_fees ON promotion_branch;
DROP TRIGGER promotion_amount_within_fees ON promotion;
DROP FUNCTION app_promotion_check_fees();
DROP FUNCTION app_promotions_applicable(uuid, uuid);
DROP FUNCTION app_promotion_state(text, date, date, integer, integer, date);
DROP FUNCTION app_tenant_today();

-- 0034's read rule, verbatim.
CREATE OR REPLACE FUNCTION app_can_read_audit_category(p_category text, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_category IS NULL THEN true
           WHEN p_category = 'tuition' AND p_branch_id IS NOT NULL
             THEN public.app_can_read_tuition(p_branch_id)
           WHEN p_branch_id IS NOT NULL AND NOT coalesce(public.app_branch_allowed(p_branch_id), false)
             THEN false
           WHEN public.app_current_actor_type() IS DISTINCT FROM 'user' THEN false
           WHEN p_branch_id IS NULL AND coalesce(cardinality(public.app_current_branch_ids()), 0) = 0
             THEN false
           ELSE coalesce(public.app_current_role() = ANY (CASE p_category
                  WHEN 'tuition' THEN ARRAY['owner', 'branch_manager', 'accountant', 'sales']
                  WHEN 'pay' THEN ARRAY['owner', 'branch_manager', 'accountant', 'hr']
                  WHEN 'commission' THEN ARRAY['owner', 'branch_manager', 'accountant']
                END), false)
         END $$;

-- 0077's category function, verbatim.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'student_report.list_viewed', 'student_report.exported')
             THEN 'tuition'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared')
             THEN 'commission'
         END $$;

-- 0077's action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported'));
