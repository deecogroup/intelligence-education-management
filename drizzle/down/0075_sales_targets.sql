-- Rollback of 0075_sales_targets (#150). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a sales_target.* entry (audit history is never deleted or
-- rewritten; remove them by hand, an owner decision, first). Then restores 0055's
-- sales_target_guard (any active user of the branch may have a target), 0072's
-- app_audit_action_category and 0072's audit action list (0073, the migration before this one, changes neither),
-- verbatim. Targets stay as they are: every row 0075 accepts, 0055's guard accepts too.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('sales_target.set', 'sales_target.cleared')) THEN
    RAISE EXCEPTION 'audit_log has sales_target entries; remove them by hand before rolling back 0075';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0055's definition, verbatim.
CREATE OR REPLACE FUNCTION sales_target_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  NEW.updated_by := public.app_current_user_id();
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    IF NEW.sales_user_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.app_user u
          WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.sales_user_id AND u.status = 'active'
            AND (u.role = 'owner'
                 OR EXISTS (SELECT 1 FROM public.user_branch ub
                             WHERE ub.tenant_id = u.tenant_id AND ub.user_id = u.id AND ub.branch_id = NEW.branch_id))) THEN
      RAISE EXCEPTION 'a salesperson''s target names an active user of the branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_target_user';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.month, NEW.sales_user_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.month, OLD.sales_user_id, OLD.created_at) THEN
    RAISE EXCEPTION 'a target''s branch, month and salesperson never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_target_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- 0072's definition, verbatim.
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
                             'renewal.closed', 'renewal.contacted', 'renewal.updated')
             THEN 'tuition'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported')
             THEN 'commission'
         END $$;

-- 0072's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported'));
