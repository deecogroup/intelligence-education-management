-- Rollback of 0097_pay_statement_approve (#143; first numbered 0095, a retired number). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a pay_statement.approved / .adjustment_added / .adjustment_removed /
-- .exported entry (audit history is never deleted or rewritten by a rollback; remove them by hand,
-- an owner decision, first). Then drops app_pay_approve_statements and restores 0087's
-- pay_statement_guard (without the rate-pick and rounding check), 0096's audit action list and
-- 0093's app_audit_action_category (unchanged by 0094 and 0096) verbatim. Statements, lines and
-- approvals stay as they are (0097 changes no table). Deploy the previous app first: the #143 service calls
-- app_pay_approve_statements and writes these entries.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('pay_statement.approved', 'pay_statement.adjustment_added',
                                                     'pay_statement.adjustment_removed', 'pay_statement.exported')) THEN
    RAISE EXCEPTION 'audit_log has pay statement approval, adjustment or export entries; remove them by hand before rolling back 0097';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_pay_approve_statements(uuid[], integer[]);

-- 0087's pay_statement_guard, verbatim (no migration between 0087 and 0097 replaces it).
CREATE OR REPLACE FUNCTION pay_statement_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_period text;
  v_tz text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- A cascade (tenant offboarding) runs inside the foreign key's trigger: not checked.
    IF pg_catalog.pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'an approved pay statement is locked'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_locked';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'draft';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    SELECT p.status INTO v_period FROM public.payroll_period p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id
       FOR SHARE;
    IF FOUND AND v_period = 'approved' THEN
      RAISE EXCEPTION 'the payroll period is approved; add corrections to a later period'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'pay_statement_period_locked';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.period_id, NEW.teacher_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.period_id, OLD.teacher_id, OLD.created_by,
                       OLD.created_at) THEN
    RAISE EXCEPTION 'a pay statement''s branch, period and teacher never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_immutable';
  END IF;
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'an approved pay statement is locked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_locked';
  END IF;
  IF NEW.status = 'approved' THEN
    SELECT p.status INTO v_period FROM public.payroll_period p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id
       FOR SHARE;
    IF FOUND AND v_period = 'approved' THEN
      RAISE EXCEPTION 'the payroll period is approved'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'pay_statement_period_locked';
    END IF;
    PERFORM 1 FROM public.pay_rate r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.id IN (SELECT l.pay_rate_id FROM public.pay_statement_line l
                     WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id AND l.pay_rate_id IS NOT NULL)
     ORDER BY r.id
       FOR SHARE OF r;
    -- Then the sessions of its session lines (after the pay rows: session writers never lock pay
    -- rows, so the order cannot cycle). A row lock needs the class_session UPDATE policy
    -- (planners), so it holds for the owner; for accountants and HR row security leaves the rows
    -- unlocked and a session change committed during the approval counts as a change after it
    -- (architecture.md §5, follow-ups of 0087). The check below reads them either way.
    PERFORM 1 FROM public.class_session cs
     WHERE cs.tenant_id = NEW.tenant_id
       AND cs.id IN (SELECT l.class_session_id FROM public.pay_statement_line l
                      WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id AND l.kind = 'session')
     ORDER BY cs.id
       FOR SHARE OF cs;
    IF EXISTS (SELECT 1 FROM public.pay_statement_line l
                WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id
                  AND l.kind = 'session' AND l.amount_vnd IS NULL) THEN
      RAISE EXCEPTION 'a session on this statement has no pay rate'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_unpriced';
    END IF;
    SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = NEW.tenant_id;
    IF EXISTS (SELECT 1 FROM public.pay_statement_line l
                 JOIN public.pay_rate r ON r.tenant_id = l.tenant_id AND r.id = l.pay_rate_id
                 JOIN public.class_session cs ON cs.tenant_id = l.tenant_id AND cs.id = l.class_session_id
                WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id
                  AND ((r.unit, r.amount_vnd) IS DISTINCT FROM (l.unit, l.rate_vnd)
                       OR r.effective_from > (cs.starts_at AT TIME ZONE coalesce(v_tz, 'Asia/Ho_Chi_Minh'))::date)) THEN
      RAISE EXCEPTION 'a pay rate on this statement changed since it was calculated; calculate it again'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_rate_stale';
    END IF;
    -- Each session line's session as the line guard checked it on insert: still taught, still
    -- taught by the statement's teacher (as teacher or substitute, defaults row 40), still on a
    -- day of the period, and for an hourly line still as many minutes long as the line pays. A
    -- session the caller cannot read counts as changed (fails closed).
    IF EXISTS (SELECT 1 FROM public.pay_statement_line l
                 JOIN public.payroll_period p ON p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id
                 LEFT JOIN public.class_session cs ON cs.tenant_id = l.tenant_id AND cs.id = l.class_session_id
                WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id AND l.kind = 'session'
                  AND (cs.id IS NULL
                       OR cs.status <> 'taught'
                       OR coalesce(cs.substitute_teacher_id, cs.teacher_id) IS DISTINCT FROM NEW.teacher_id
                       OR (cs.starts_at AT TIME ZONE coalesce(v_tz, 'Asia/Ho_Chi_Minh'))::date
                          NOT BETWEEN p.starts_on AND p.ends_on
                       OR (l.unit = 'per_hour'
                           AND l.quantity IS DISTINCT FROM
                               pg_catalog.floor((EXTRACT(EPOCH FROM cs.ends_at) - EXTRACT(EPOCH FROM cs.starts_at)) / 60)::integer))) THEN
      RAISE EXCEPTION 'a session on this statement changed since it was calculated; calculate it again'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_session_stale';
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


-- 0096's audit action list, verbatim (0097 lands after 0096_message_log).
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled'));

-- 0093's app_audit_action_category, verbatim (neither 0094 nor 0096 replaces it).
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
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled')
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded')
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;
