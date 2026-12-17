-- Rollback of 0149_referral_rewards (#149). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a rewarded referral, a referral follow-up task, a referral.rewarded notification or
-- a referral.* audit entry exists: a reward given (its voucher, task and history) is never deleted
-- or rewritten by a rollback, and 0055's referral_reward_check refuses a gift without a note (handle
-- those rows by hand, an owner decision, first; the reward vouchers stay as ordinary vouchers).
-- Then drops the reward job and the setting readers, restores 0055's referral_guard and voucher_insert
-- policy, 0136's follow_up_task_guard and 0148's app_audit_action_category verbatim, drops the new
-- constraints, indexes and columns, and restores the CHECKs of 0055 (referral_reward_check), 0050
-- (follow_up_task_kind_check), 0136 (notification_kind_check) and 0148 (audit_log_action_check),
-- verbatim. Deploy the previous app first: the #149 services and job write the new actions.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "referral" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "follow_up_task" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "notification" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "referral" WHERE "status" = 'rewarded' OR "reward_voucher_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'rewarded referrals exist; handle them by hand before rolling back 0149';
  END IF;
  IF EXISTS (SELECT 1 FROM "follow_up_task" WHERE "kind" = 'referral' OR "referral_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'referral follow-up tasks exist; remove them by hand before rolling back 0149';
  END IF;
  IF EXISTS (SELECT 1 FROM "notification" WHERE "kind" = 'referral.rewarded') THEN
    RAISE EXCEPTION 'referral notifications exist; remove them by hand before rolling back 0149';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('referral.recorded', 'referral.guardian_changed',
                                                          'referral.removed', 'referral.rewarded',
                                                          'referral.list_viewed')) THEN
    RAISE EXCEPTION 'audit_log has referral entries; remove them by hand before rolling back 0149';
  END IF;
END $$;
ALTER TABLE "referral" FORCE ROW LEVEL SECURITY;
ALTER TABLE "follow_up_task" FORCE ROW LEVEL SECURITY;
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_referral_reward_pending(integer);
DROP FUNCTION app_referral_reward_kind();
DROP FUNCTION app_referral_reward_discount_vnd();
DROP FUNCTION app_referral_reward_valid_days();

-- 0055's guard, verbatim.
CREATE OR REPLACE FUNCTION referral_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'recorded';
    NEW.reward_kind := NULL;
    NEW.reward_value_vnd := NULL;
    NEW.reward_note := NULL;
    NEW.rewarded_at := NULL;
    NEW.rewarded_by := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    -- Writers the policies refuse anyway are left to them (42501), so the guard's reads of rows they
    -- cannot see never turn a permission failure into a misleading check failure.
    IF NOT (public.app_can_write_student_records() AND public.app_branch_allowed(NEW.branch_id)) THEN
      RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.student s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'a referral is recorded at the referred student''s branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_student_branch';
    END IF;
  ELSE
    IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.student_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a referral''s student and branch never change'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_immutable';
    END IF;
    IF OLD.status = 'rewarded' THEN
      IF (NEW.status, NEW.referring_guardian_id, NEW.reward_kind, NEW.reward_value_vnd, NEW.reward_note)
         IS DISTINCT FROM (OLD.status, OLD.referring_guardian_id, OLD.reward_kind, OLD.reward_value_vnd, OLD.reward_note) THEN
        RAISE EXCEPTION 'a rewarded referral is final'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_rewarded_final';
      END IF;
      NEW.rewarded_at := OLD.rewarded_at;
      NEW.rewarded_by := OLD.rewarded_by;
      RETURN NEW;
    END IF;
    IF NEW.status = 'rewarded' THEN
      NEW.rewarded_at := pg_catalog.now();
      NEW.rewarded_by := public.app_current_user_id();
    ELSE
      NEW.rewarded_at := NULL;
      NEW.rewarded_by := NULL;
    END IF;
    IF NEW.referring_guardian_id IS NOT DISTINCT FROM OLD.referring_guardian_id THEN
      RETURN NEW;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.student_guardian sg
              WHERE sg.tenant_id = NEW.tenant_id AND sg.student_id = NEW.student_id
                AND sg.guardian_id = NEW.referring_guardian_id) THEN
    RAISE EXCEPTION 'a student''s own guardian cannot refer them'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_own_guardian';
  END IF;
  RETURN NEW;
END
$$;

-- 0055's policy, verbatim.
ALTER POLICY voucher_insert ON voucher
  WITH CHECK (app_current_role() = 'owner' AND app_current_actor_type() = 'user');

-- 0136's guard, verbatim.
CREATE OR REPLACE FUNCTION follow_up_task_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner'; -- 0063
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind = 'overdue' AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue tasks are opened by the overdue job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_kind';
  END IF;
  IF NEW.assigned_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT (CASE WHEN NEW.kind = 'renewal' THEN public.app_renewal_assignable(NEW.assigned_user_id, NEW.branch_id) -- 0063
                   ELSE public.app_follow_up_assignable(NEW.assigned_user_id, NEW.branch_id) END) THEN
    RAISE EXCEPTION 'a task is assigned to an active tuition role of its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_assignee';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- 0063: a renewal task follows up an open renewal.
    IF NEW.kind = 'renewal' AND NOT EXISTS (SELECT 1 FROM public.renewal r
                                             WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.renewal_id
                                               AND r.status IN ('due', 'reminded')) THEN
      RAISE EXCEPTION 'a renewal task follows up an open renewal'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_renewal_closed';
    END IF;
    NEW.status := 'open';
    NEW.outcome := NULL;
    NEW.outcome_at := NULL;
    NEW.outcome_by := NULL;
    NEW.done_at := NULL;
    NEW.done_by := NULL;
    NEW.closed_at := NULL;
    NEW.escalated_at := NULL; -- 0136
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.renewal_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.renewal_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a follow-up task keeps its enrolment and kind'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_immutable';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'a done or closed task does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_final';
  END IF;
  IF NEW.kind = 'overdue' AND NEW.status = 'done'
     AND NEW.overdue_since > (SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date
                                FROM public.tenant t WHERE t.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'an overdue task is not done before its instalment is overdue'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_not_yet_overdue';
  END IF;
  IF v_role = 'sales' AND NOT v_definer
     AND (NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
          OR NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.status = 'closed') THEN
    RAISE EXCEPTION 'sales record the outcome and mark their own task done only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  IF NEW.status = 'closed' AND NOT (v_system OR v_definer OR coalesce(v_role IN ('owner', 'branch_manager', 'accountant'), false)) THEN
    RAISE EXCEPTION 'tasks are closed by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  -- 0136: escalated_at is set once, by the escalation definer under the system actor (stamped
  -- here), and never changes afterwards.
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    IF NOT (OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL AND NEW.kind = 'overdue'
            AND v_definer AND v_system) THEN
      RAISE EXCEPTION 'an overdue task is escalated once, by the overdue job'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_escalation';
    END IF;
    NEW.escalated_at := pg_catalog.now();
  END IF;
  IF NEW.outcome IS DISTINCT FROM OLD.outcome THEN
    NEW.outcome_at := pg_catalog.now();
    NEW.outcome_by := public.app_current_user_id();
  ELSE
    NEW.outcome_at := OLD.outcome_at;
    NEW.outcome_by := OLD.outcome_by;
  END IF;
  NEW.done_at := CASE WHEN NEW.status = 'done' THEN pg_catalog.now() END;
  NEW.done_by := CASE WHEN NEW.status = 'done' THEN public.app_current_user_id() END;
  NEW.closed_at := CASE WHEN NEW.status = 'closed' THEN pg_catalog.now() END;
  RETURN NEW;
END
$$;

-- 0148's function, verbatim.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated',
                             'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'renewal.reminder_previewed', -- 0139
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled',
                             'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used',
                             'makeup_credit.released',
                             'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', -- 0148
                             'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed') -- 0148
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported')
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;

ALTER TABLE "follow_up_task" DROP CONSTRAINT "follow_up_task_referral_check";
DROP INDEX "follow_up_task_tenant_referral_key";
ALTER TABLE "follow_up_task" DROP CONSTRAINT "follow_up_task_referral_fk";
ALTER TABLE "follow_up_task" DROP COLUMN "referral_id";
ALTER TABLE "follow_up_task" DROP CONSTRAINT "follow_up_task_kind_check";
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_kind_check" CHECK ("follow_up_task"."kind" in ('overdue', 'renewal'));

ALTER TABLE "referral" DROP CONSTRAINT "referral_reward_check";
DROP INDEX "referral_tenant_recorded_idx";
DROP INDEX "referral_tenant_reward_voucher_key";
ALTER TABLE "referral" DROP CONSTRAINT "referral_reward_voucher_fk";
ALTER TABLE "referral" DROP COLUMN "reward_voucher_id";
-- 0055's check, verbatim.
ALTER TABLE "referral" ADD CONSTRAINT "referral_reward_check" CHECK (("referral"."reward_kind" is null or "referral"."reward_kind" in ('discount', 'gift'))
          and ("referral"."reward_value_vnd" is null or "referral"."reward_value_vnd" between 0 and 999999999999)
          and ("referral"."reward_note" is null or char_length("referral"."reward_note") between 1 and 500)
          and ("referral"."status" = 'rewarded'
               or ("referral"."reward_kind" is null and "referral"."reward_value_vnd" is null and "referral"."reward_note" is null))
          and ("referral"."status" = 'recorded' or "referral"."reward_kind" is not null)
          and ("referral"."reward_kind" is distinct from 'discount' or "referral"."reward_value_vnd" > 0)
          and ("referral"."reward_kind" is distinct from 'gift' or "referral"."reward_note" is not null));

-- 0136's notification kinds, verbatim.
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated'));

-- 0148's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed'));
