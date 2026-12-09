-- Rollback of 0069_commission_statements (#153). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a commission_statement.* entry (audit history is never deleted or
-- rewritten; remove them by hand, an owner decision, first). Then restores 0055's
-- commission_statement_guard (no stale-tier check on approval), 0057's app_audit_action_category
-- and 0061's audit action list (0063, 0064 and 0067 do not touch audit_log), verbatim, and drops the build
-- function and the three indexes. Statements, their approval and the lines filed on them stay as
-- they are: commission history is not rewritten.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('commission_statement.built', 'commission_statement.discarded',
                                                         'commission_statement.approved', 'commission_statement.exported')) THEN
    RAISE EXCEPTION 'audit_log has commission_statement entries; remove them by hand before rolling back 0069';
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

-- 0057's definition, verbatim.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override')
             THEN 'tuition'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted')
             THEN 'commission'
         END $$;

DROP INDEX IF EXISTS "commission_line_tenant_unfiled_idx";
DROP INDEX IF EXISTS "commission_statement_tenant_branch_month_idx";
DROP INDEX IF EXISTS "commission_statement_tenant_draft_month_idx";

-- 0061's action list, verbatim (0067 is the migration before this one; 0063, 0064 and 0067 do not touch audit_log).
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned'));
