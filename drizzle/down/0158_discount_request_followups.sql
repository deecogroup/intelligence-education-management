-- Rollback of 0158_discount_request_followups (#487, #488, #489). Applied by `pnpm db:rollback` as
-- the owner role. Refuses while a closed discount request, a discount_request.closed notification
-- or a discount_request.closed audit entry exists: a closure and its history are not rewritten by a
-- rollback (turn closed requests into withdrawn ones by hand, an owner decision, first).
-- Then restores, verbatim: 0151's discount_request_guard, app_discount_request_may_propose,
-- discount_request_notify_decided trigger and update policy (every
-- role); 0055's status and decision checks; 0155's notification kinds; 0157's
-- app_audit_action_category and audit action list.
-- Drops the new functions, trigger and policy. Not undone: 'accountant' removed from stored
-- discounts.request_roles lists (it never had an effect; add it back by hand if wanted), and
-- stored discounts.allow_self_approval rows (ignored by the restored code). Deploy the previous app
-- first: the #487-#489 code reads the new setting and calls app_discount_requests_closed_here.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "discount_request" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "notification" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "discount_request" WHERE "status" = 'closed') THEN
    RAISE EXCEPTION 'closed discount requests exist; change them by hand before rolling back 0158';
  END IF;
  IF EXISTS (SELECT 1 FROM "notification" WHERE "kind" = 'discount_request.closed') THEN
    RAISE EXCEPTION 'discount_request.closed notifications exist; remove them by hand before rolling back 0158';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'discount_request.closed') THEN
    RAISE EXCEPTION 'discount_request.closed audit entries exist; the audit log is not rewritten by a rollback';
  END IF;
END
$$;
ALTER TABLE "discount_request" FORCE ROW LEVEL SECURITY;
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 3. Closing on enrolment end, the notice trigger and the update policies.
DROP FUNCTION IF EXISTS app_discount_requests_closed_here(uuid[]);
DROP TRIGGER IF EXISTS enrolment_discount_request_close ON enrolment;
DROP FUNCTION IF EXISTS discount_request_close_on_end();
DROP TRIGGER IF EXISTS discount_request_notify_decided ON discount_request;
CREATE TRIGGER discount_request_notify_decided AFTER UPDATE OF status ON discount_request
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status IN ('approved', 'declined'))
  EXECUTE FUNCTION discount_request_notify();
DROP POLICY IF EXISTS discount_request_owner_update ON discount_request;
ALTER POLICY discount_request_update ON discount_request TO public;

-- 0151's guard, verbatim.
CREATE OR REPLACE FUNCTION discount_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_user uuid := public.app_current_user_id();
  v_list bigint;    -- 0151
  v_agreed bigint;  -- 0151
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reason := pg_catalog.btrim(NEW.reason);
    NEW.status := 'pending';
    NEW.proposed_by := v_user;
    NEW.decided_by := NULL;
    NEW.decided_at := NULL;
    NEW.decided_amount_vnd := NULL;
    NEW.decision_note := NULL;
    NEW.price_revision := NULL;
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    -- 0151: who proposes (discounts.request_roles); sales only on enrolments credited to them.
    IF NOT public.app_discount_request_may_propose()
       OR (v_role = 'sales'
           AND NOT EXISTS (SELECT 1 FROM public.enrolment e
                            WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id
                              AND e.salesperson_user_id = v_user)) THEN
      RAISE EXCEPTION 'this role may not propose a manual discount here'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_propose_role';
    END IF;
    -- Only a visible enrolment that is not active is refused here; one at a branch the proposer
    -- cannot see is left to the policies (42501) and the composite foreign key.
    IF EXISTS (SELECT 1 FROM public.enrolment e
                WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status <> 'active') THEN
      RAISE EXCEPTION 'a discount is requested for an active enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_enrolment_not_active';
    END IF;
    -- 0151: a visible enrolment needs a current price with a list price, and the discount is at
    -- most the current agreed price (the approval checks both again).
    IF EXISTS (SELECT 1 FROM public.enrolment e WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id) THEN
      SELECT p.list_price_vnd, p.agreed_price_vnd INTO v_list, v_agreed
        FROM public.enrolment_price p
       WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
       ORDER BY p.revision DESC LIMIT 1;
      IF v_list IS NULL THEN
        RAISE EXCEPTION 'a manual discount needs a current price with a list price'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_no_price';
      END IF;
      IF NEW.requested_amount_vnd > v_agreed THEN
        RAISE EXCEPTION 'a manual discount is at most the current agreed price'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_exceeds_price',
                DETAIL = format('agreed_price_vnd=%s', v_agreed);
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.requested_amount_vnd, NEW.reason,
      NEW.proposed_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.requested_amount_vnd,
                       OLD.reason, OLD.proposed_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a discount request never changes; decide it or withdraw it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_immutable';
  END IF;
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'declined') THEN
    -- 0151: the owner, or a branch manager of the branch within discounts.manager_approve_max_vnd.
    IF NOT public.app_discount_request_may_decide(OLD.branch_id, OLD.requested_amount_vnd) THEN
      RAISE EXCEPTION 'only the owner decides a discount request'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_decide_role';
    END IF;
    IF NEW.status = 'approved' THEN
      NEW.decided_amount_vnd := coalesce(NEW.decided_amount_vnd, OLD.requested_amount_vnd);
      -- The owner may grant less than was asked, not more: a larger discount is a new request
      -- (its reason is what the owner approves).
      IF NEW.decided_amount_vnd > OLD.requested_amount_vnd THEN
        RAISE EXCEPTION 'an approved discount is at most the requested amount'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_decided_exceeds_requested';
      END IF;
    ELSE
      NEW.decided_amount_vnd := NULL;
    END IF;
    NEW.decision_note := NULLIF(pg_catalog.btrim(NEW.decision_note), '');
    NEW.decided_by := v_user;
    NEW.decided_at := pg_catalog.now();
    -- 0151: the price revision is set afterwards, once its manual line exists (below).
    IF NEW.price_revision IS NOT NULL THEN
      RAISE EXCEPTION 'the price revision is recorded after the decision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'withdrawn' THEN
    IF v_role IS DISTINCT FROM 'owner' AND v_user IS DISTINCT FROM OLD.proposed_by THEN
      RAISE EXCEPTION 'only the proposer or the owner withdraws a discount request'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_withdraw_role';
    END IF;
    IF NEW.decided_amount_vnd IS NOT NULL OR NEW.price_revision IS NOT NULL THEN
      RAISE EXCEPTION 'a withdrawn request has no decision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
    END IF;
    NEW.decision_note := NULLIF(pg_catalog.btrim(NEW.decision_note), '');
    NEW.decided_by := v_user;
    NEW.decided_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  -- No status change: only an approved request's price revision, set once, by its decider (0151:
  -- was the owner), to a revision that holds this request's own manual line.
  IF NEW.status IS DISTINCT FROM OLD.status
     OR (NEW.decided_amount_vnd, NEW.decision_note, NEW.decided_by, NEW.decided_at)
        IS DISTINCT FROM (OLD.decided_amount_vnd, OLD.decision_note, OLD.decided_by, OLD.decided_at)
     OR (NEW.price_revision IS DISTINCT FROM OLD.price_revision
         AND (OLD.status <> 'approved' OR OLD.price_revision IS NOT NULL OR v_user IS DISTINCT FROM OLD.decided_by)) THEN
    RAISE EXCEPTION 'a decided discount request is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
  END IF;
  -- 0151
  IF NEW.price_revision IS DISTINCT FROM OLD.price_revision
     AND NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                      WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
                        AND d.price_revision = NEW.price_revision AND d.discount_request_id = NEW.id
                        AND d.origin_revision IS NULL) THEN
    RAISE EXCEPTION 'the price revision of an approved discount must hold its discount line'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_price_revision';
  END IF;
  RETURN NEW;
END
$$;

DROP FUNCTION IF EXISTS app_discount_request_enrolment_ended(uuid);
DROP FUNCTION IF EXISTS app_discount_allow_self_approval();

-- 0151's proposer rule, verbatim.
CREATE OR REPLACE FUNCTION app_discount_request_may_propose() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_current_role() = ANY (
                              public.app_payment_roles_setting('discounts.request_roles', ARRAY['owner', 'branch_manager'])),
                        false) $$;

-- 0157's audit categories, verbatim.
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
                             'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', -- 0148
                             'referral.recorded', 'referral.guardian_changed', 'referral.removed', -- 0149
                             'referral.rewarded', 'referral.list_viewed') -- 0149
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported',
                             'pay_report.people_viewed') -- 0157
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported',
                             'commission_report.people_viewed') -- 0157
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
           WHEN p_action IN ('discount_request.proposed', 'discount_request.approved',     -- 0151
                             'discount_request.declined', 'discount_request.withdrawn')     -- 0151
             THEN 'discount'                                                                 -- 0151
         END $$;

-- 0055's status and decision checks, 0155's notification kinds and 0157's audit actions, verbatim.
ALTER TABLE "discount_request" DROP CONSTRAINT "discount_request_status_check";
ALTER TABLE "discount_request" DROP CONSTRAINT "discount_request_decision_check";
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_status_check" CHECK ("discount_request"."status" in ('pending', 'approved', 'declined', 'withdrawn'));
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_decision_check" CHECK (("discount_request"."status" = 'pending') = ("discount_request"."decided_at" is null)
          and ("discount_request"."status" = 'pending' or "discount_request"."decided_by" is not null)
          and ("discount_request"."status" = 'approved') = ("discount_request"."decided_amount_vnd" is not null)
          and ("discount_request"."decided_amount_vnd" is null or "discount_request"."decided_amount_vnd" between 1 and 999999999999)
          and ("discount_request"."decision_note" is null or char_length(btrim("discount_request"."decision_note")) between 1 and 500)
          and ("discount_request"."status" <> 'declined' or "discount_request"."decision_note" is not null)
          and ("discount_request"."price_revision" is null or "discount_request"."status" = 'approved'));
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'owner_alert.opened'));
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed'));
