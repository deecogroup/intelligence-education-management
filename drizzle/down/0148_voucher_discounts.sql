-- Rollback of 0148_voucher_discounts (#148). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a voucher discount line exists or audit_log holds a voucher.* or enrolment_gift.*
-- entry: a price decision and audit history are never deleted or rewritten by a rollback, and
-- enrolment_discount.promotion_id cannot become NOT NULL again while a voucher line has none
-- (remove or re-price those enrolments by hand, an owner decision, first; the vouchers' used_count
-- stays as it is, uses are never given back). Then restores 0138's enrolment_discount_guard and
-- 0139's app_audit_action_category verbatim, drops the two CHECKs, the voucher key, index, foreign
-- key and column, makes promotion_id NOT NULL again, and restores the audit action list of
-- 0147_placement_tests (#165), verbatim. Deploy the previous app first: the #148 services write
-- voucher lines and the new audit actions.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "enrolment_discount" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "enrolment_discount" WHERE "voucher_id" IS NOT NULL OR "promotion_id" IS NULL) THEN
    RAISE EXCEPTION 'voucher discount lines exist; remove or re-price their enrolments by hand before rolling back 0148';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('voucher.created', 'voucher.updated', 'voucher.withdrawn',
                                                          'voucher.deleted', 'enrolment_gift.recorded',
                                                          'enrolment_gift.given', 'enrolment_gift.removed')) THEN
    RAISE EXCEPTION 'audit_log has voucher or enrolment_gift entries; remove them by hand before rolling back 0148';
  END IF;
END $$;
ALTER TABLE "enrolment_discount" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0138's guard, verbatim.
CREATE OR REPLACE FUNCTION enrolment_discount_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_stamp xid8;
  v_list bigint;
  v_course uuid;
  v_student uuid;
  v_today date;
  v_promo public.promotion%ROWTYPE;
  v_others integer;
  v_others_combinable boolean;
  v_sum bigint;
  v_cap bigint;
  v_cond record;
  v_met boolean;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'discount lines are written by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_discount_actor';
  END IF;
  SELECT p.last_write_xact, p.list_price_vnd INTO v_stamp, v_list
    FROM public.enrolment_price p
   WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
     AND p.revision = NEW.price_revision AND p.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the price revision of a discount must exist at the same branch'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'enrolment_discount_price_fk';
  END IF;
  IF NOT public.app_xact_wrote(v_stamp) THEN
    RAISE EXCEPTION 'a discount is written with its price revision, in the same transaction'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_price_decision';
  END IF;
  IF v_list IS NULL THEN
    RAISE EXCEPTION 'a discount needs a list price on its price revision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_no_list_price';
  END IF;
  -- 0138: the student too (the conditions of sibling and early-renewal promotions).
  SELECT e.course_id, e.student_id INTO v_course, v_student
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.branch_id = NEW.branch_id;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = NEW.tenant_id;
  SELECT * INTO v_promo
    FROM public.promotion p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.promotion_id
     FOR UPDATE;
  -- 0138: every kind (0084 allowed standard only); the condition is checked below.
  IF NOT FOUND OR v_promo.status <> 'active'
     OR v_today < v_promo.valid_from OR (v_promo.valid_to IS NOT NULL AND v_today > v_promo.valid_to)
     OR NOT EXISTS (SELECT 1 FROM public.promotion_branch pb
                     WHERE pb.tenant_id = NEW.tenant_id AND pb.promotion_id = NEW.promotion_id
                       AND pb.branch_id = NEW.branch_id)
     OR NOT (v_promo.all_courses
             OR EXISTS (SELECT 1 FROM public.promotion_course pc
                         WHERE pc.tenant_id = NEW.tenant_id AND pc.promotion_id = NEW.promotion_id
                           AND pc.course_id = v_course)) THEN
    RAISE EXCEPTION 'the promotion cannot be applied to this enrolment today'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_promotion_unavailable';
  END IF;
  -- 0138 (#112): the line's condition. A standard promotion has none; a sibling promotion names
  -- the sibling enrolment app_promotion_conditions_core finds; an early-renewal promotion names
  -- the current enrolment, its end date as pay_by, and today is inside the window.
  IF v_promo.kind = 'standard' THEN
    v_met := NEW.condition_enrolment_id IS NULL AND NEW.pay_by IS NULL;
  ELSE
    SELECT * INTO v_cond
      FROM public.app_promotion_conditions_core(v_student, NEW.branch_id, NEW.enrolment_id, v_today);
    IF v_promo.kind = 'sibling' THEN
      v_met := NEW.pay_by IS NULL AND NEW.condition_enrolment_id IS NOT NULL
               AND NEW.condition_enrolment_id IS NOT DISTINCT FROM v_cond.sibling_enrolment_id;
    ELSE
      v_met := NEW.condition_enrolment_id IS NOT NULL
               AND NEW.condition_enrolment_id IS NOT DISTINCT FROM v_cond.current_enrolment_id
               AND NEW.pay_by IS NOT DISTINCT FROM v_cond.current_ends_on
               AND v_today >= v_cond.current_ends_on - v_promo.renewal_window_days;
    END IF;
  END IF;
  IF NOT coalesce(v_met, false) THEN
    RAISE EXCEPTION 'the condition of this promotion is not met for this enrolment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_condition_not_met',
            DETAIL = format('kind=%s', v_promo.kind);
  END IF;
  IF v_promo.usage_limit IS NOT NULL AND v_promo.times_used >= v_promo.usage_limit THEN
    RAISE EXCEPTION 'the promotion''s usage limit is reached'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_usage_limit';
  END IF;
  -- list < 10^12 and percent_bp <= 10^4: the product (plus 10^7) fits a bigint. 0084: a percent
  -- line rounded up to the next 1,000 đồng (the coarsest money.rounding_unit_vnd), at most the list.
  v_cap := CASE v_promo.discount_type
             WHEN 'amount' THEN least(v_promo.amount_vnd, v_list)
             ELSE least(((v_list * v_promo.percent_bp + 9999999) / 10000000) * 1000, v_list)
           END;
  IF NEW.amount_vnd > v_cap THEN
    RAISE EXCEPTION 'the discount is more than the promotion gives on this list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_promotion_value',
            DETAIL = format('amount_vnd=%s max_vnd=%s', NEW.amount_vnd, v_cap);
  END IF;
  SELECT count(*), coalesce(bool_and(p.combinable), true), coalesce(sum(d.amount_vnd), 0)
    INTO v_others, v_others_combinable, v_sum
    FROM public.enrolment_discount d
    JOIN public.promotion p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
  IF v_others > 0 AND NOT (v_promo.combinable AND v_others_combinable) THEN
    RAISE EXCEPTION 'these promotions cannot be combined'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_not_combinable';
  END IF;
  IF v_sum + NEW.amount_vnd > v_list THEN
    RAISE EXCEPTION 'the discounts exceed the list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
  END IF;
  UPDATE public.promotion SET times_used = times_used + 1
   WHERE tenant_id = NEW.tenant_id AND id = NEW.promotion_id;
  RETURN NULL;
END
$$;

-- 0139's audit categories, verbatim.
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
                             'makeup_credit.released')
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

ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_voucher_condition_check";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_source_check";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_tenant_price_voucher_key";
DROP INDEX "enrolment_discount_tenant_voucher_idx";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_voucher_fk";
ALTER TABLE "enrolment_discount" DROP COLUMN "voucher_id";
ALTER TABLE "enrolment_discount" ALTER COLUMN "promotion_id" SET NOT NULL;

-- 0147's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed'));
