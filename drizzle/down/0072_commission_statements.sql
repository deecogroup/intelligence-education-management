-- Rollback of 0072_commission_statements (#153). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a commission_statement.* entry (audit history is never deleted or
-- rewritten; remove them by hand, an owner decision, first). Then restores 0055's
-- commission_statement_guard (no stale-tier check on approval) and commission_line_guard (no
-- FOR SHARE on the statements), 0070's app_audit_action_category
-- and 0070's audit action list (0070 is the migration before this one), verbatim, and drops the build
-- function and the three indexes. Statements, their approval and the lines filed on them stay as
-- they are: commission history is not rewritten.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('commission_statement.built', 'commission_statement.discarded',
                                                         'commission_statement.approved', 'commission_statement.exported')) THEN
    RAISE EXCEPTION 'audit_log has commission_statement entries; remove them by hand before rolling back 0072';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_commission_build_statements(uuid, date);

-- 0055's definition, verbatim.
CREATE OR REPLACE FUNCTION commission_statement_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.tier_rule_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.tier_rule_id IS DISTINCT FROM OLD.tier_rule_id)
     AND EXISTS (SELECT 1 FROM public.commission_rule r
                  WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.tier_rule_id AND r.kind <> 'tier_bonus') THEN
    RAISE EXCEPTION 'a statement''s tier bonus comes from a tier bonus rule'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_statement_tier_rule_kind';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'draft';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.sales_user_id, NEW.period_month, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.sales_user_id, OLD.period_month,
                       OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a statement''s branch, salesperson and month never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_statement_immutable';
  END IF;
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'an approved commission statement is locked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_statement_locked';
  END IF;
  IF NEW.status = 'approved' THEN
    IF public.app_current_role() IS DISTINCT FROM 'owner' OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
      RAISE EXCEPTION 'only the owner approves a commission statement'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_statement_approve_role';
    END IF;
    NEW.approved_by := public.app_current_user_id();
    NEW.approved_at := pg_catalog.now();
  ELSE
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

-- 0055's commission_line_guard, verbatim (no row locks on the statements).
CREATE OR REPLACE FUNCTION commission_line_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_status text;
  v_month date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
      RAISE EXCEPTION 'commission lines are written by the accrual job only'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_line_system_only';
    END IF;
    NEW.statement_id := NULL;
    NEW.created_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.sales_user_id, NEW.enrolment_id, NEW.kind, NEW.payment_id,
      NEW.refund_id, NEW.accrual_job_id, NEW.earned_on, NEW.base_vnd, NEW.amount_vnd, NEW.enrolment_kind,
      NEW.percent_rule_id, NEW.percent_bp, NEW.fixed_rule_id, NEW.fixed_vnd, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.sales_user_id, OLD.enrolment_id, OLD.kind,
                       OLD.payment_id, OLD.refund_id, OLD.accrual_job_id, OLD.earned_on, OLD.base_vnd,
                       OLD.amount_vnd, OLD.enrolment_kind, OLD.percent_rule_id, OLD.percent_bp, OLD.fixed_rule_id,
                       OLD.fixed_vnd, OLD.created_at) THEN
    RAISE EXCEPTION 'a commission line only changes its statement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_immutable';
  END IF;
  IF NEW.statement_id IS NOT DISTINCT FROM OLD.statement_id THEN
    RETURN NEW;
  END IF;
  IF OLD.statement_id IS NOT NULL THEN
    SELECT s.status INTO v_status FROM public.commission_statement s
     WHERE s.tenant_id = OLD.tenant_id AND s.id = OLD.statement_id;
    IF FOUND AND v_status <> 'draft' THEN
      RAISE EXCEPTION 'a line of an approved statement never moves'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_statement_locked';
    END IF;
  END IF;
  IF NEW.statement_id IS NOT NULL THEN
    SELECT s.status, s.period_month INTO v_status, v_month FROM public.commission_statement s
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.statement_id;
    IF NOT FOUND OR v_status <> 'draft' THEN
      RAISE EXCEPTION 'lines join a draft statement only'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_statement_locked';
    END IF;
    IF NEW.earned_on >= (v_month + INTERVAL '1 month')::date THEN
      RAISE EXCEPTION 'a line joins the statement of its month or a later one'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_statement_month';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- 0070's definition, verbatim.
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
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted')
             THEN 'commission'
         END $$;

DROP INDEX IF EXISTS "commission_line_tenant_unfiled_idx";
DROP INDEX IF EXISTS "commission_statement_tenant_branch_month_idx";
DROP INDEX IF EXISTS "commission_statement_tenant_draft_month_idx";

-- 0070's action list, verbatim (0070 is the migration before this one).
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated'));
