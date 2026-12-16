ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "enrolment_discount" ALTER COLUMN "promotion_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD COLUMN "voucher_id" uuid;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_voucher_fk" FOREIGN KEY ("tenant_id","voucher_id","branch_id") REFERENCES "public"."voucher"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrolment_discount_tenant_voucher_idx" ON "enrolment_discount" USING btree ("tenant_id","voucher_id") WHERE "enrolment_discount"."voucher_id" is not null;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_tenant_price_voucher_key" UNIQUE("tenant_id","enrolment_id","price_revision","voucher_id");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed'));--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_source_check" CHECK (("enrolment_discount"."promotion_id" is null) <> ("enrolment_discount"."voucher_id" is null));--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_voucher_condition_check" CHECK ("enrolment_discount"."voucher_id" is null or ("enrolment_discount"."condition_enrolment_id" is null and "enrolment_discount"."pay_by" is null));--> statement-breakpoint
-- ===== #148 hand-written part ==================================================================
-- Vouchers applied at enrolment (issue #148, slice D; spec 05 "Vouchers"; defaults rows 56 and
-- 142; architecture.md §4 "Migrated: voucher discount lines (#148)"). Above: generated by
-- drizzle-kit from src/db/schema.ts:
--   * enrolment_discount.promotion_id becomes nullable and enrolment_discount.voucher_id is added,
--     FK (tenant_id, voucher_id, branch_id) -> voucher (tenant_id, id, branch_id), so a voucher
--     line is always at the voucher's own branch (= the enrolment's branch, enrolment FK);
--   * enrolment_discount_source_check: exactly one of promotion_id / voucher_id;
--   * enrolment_discount_voucher_condition_check: a voucher line has no condition enrolment and
--     no pay-by date (those belong to sibling / early-renewal promotions, 0138);
--   * enrolment_discount_tenant_price_voucher_key UNIQUE (tenant_id, enrolment_id, price_revision,
--     voucher_id): one line per voucher and price revision (NULLs distinct, so promotion lines
--     never collide; the promotion key of 0051 likewise ignores voucher lines);
--   * enrolment_discount_tenant_voucher_idx (tenant_id, voucher_id) WHERE voucher_id IS NOT NULL;
--   * the audit action list: 0147's plus voucher.created | updated | withdrawn | deleted and
--     enrolment_gift.recorded | given | removed (#148's own writes; all `tuition`, section 2).
-- Existing lines are all promotion lines: promotion_id stays set on every one, no backfill.
--
-- Hand-written below:
--   1. enrolment_discount_guard: 0138's body ("0138" lines kept) plus a voucher branch ("0148"
--      lines). A voucher line (23514 unless noted):
--        * enrolment_discount_voucher_unavailable: the voucher is not visible to the caller, not
--          `active`, or past its expiry date (tenant time zone, the expiry day itself still
--          counts, as voucher_guard);
--        * enrolment_discount_voucher_used_up: used_count >= usage_limit (the voucher row is
--          locked FOR UPDATE first, so two enrolments cannot both take the last use);
--        * enrolment_discount_over_voucher_value: more than the voucher gives on the revision's
--          list price, with exactly the promotion cap (amount: least(amount, list); percent:
--          least(ceil(list x bp / 10^7) x 1000, list), 0084's rounding to the next 1,000 đồng);
--        * a voucher at another branch never gets this far: the composite FK refuses it (23503
--          enrolment_discount_voucher_fk; RI triggers fire before this one);
--        * combinable (defaults row 142, a guess): a voucher combines with every promotion that
--          is combinable and with other vouchers; a promotion marked not combinable stays alone,
--          whichever line came first (enrolment_discount_not_combinable, unchanged name);
--        * the total of the revision's lines never exceeds the list price
--          (enrolment_discount_over_list_price, unchanged);
--        * one use is counted in the same statement: voucher.used_count + 1. That UPDATE runs
--          under the caller's policies (voucher_update: tuition writers of the branch) and
--          voucher_guard (+1 only, active, not expired); voucher_usage_check backs the limit.
--      Promotion lines: unchanged, except that the combinable and sum query now LEFT JOINs
--      promotion, so voucher lines on the same revision count (as combinable) towards the
--      combinable rule and the list-price total. A promotion line whose promotion the caller
--      cannot read counts as not combinable (fails closed; it cannot happen in practice, the
--      promotion was written by this transaction).
--      The deferred enrolment_discount_agreed_price (0051) and enrolment_price_agreed_fee (0084)
--      need no change: they sum every line of the revision, so a non-owner's price stays exactly
--      list - sum(promotion and voucher lines).
--   2. app_audit_action_category: 0139's body plus the seven #148 actions as `tuition` ("0148").
--
-- Unchanged on purpose: enrolment_discount_release (0051) gives a promotion use back when a line
-- goes with its enrolment; for a voucher line its UPDATE matches no promotion and nothing happens,
-- so a voucher use is never given back (defaults row 142; voucher_guard refuses used_count going
-- down anyway). The voucher table, its policies and voucher_guard (0055) are not touched. The
-- release function, enrolment_discount_stamp and the two deferred checks are not replaced.
--
-- Numbering: journal idx 115 (`when` 1796954000000), tag 0148_voucher_discounts, after
-- 0147_placement_tests (idx 114); snapshot 0148_snapshot.json chained after 0147_snapshot.json.
-- 0147 replaces none of the functions here. Rollback: drizzle/down/0148_voucher_discounts.sql
-- (refuses while a voucher line or a #148 audit entry exists).
--
-- Functions this migration replaces (a later migration that replaces one carries the "0148"
-- lines into its body; its down script restores this body):
--   enrolment_discount_guard()        (0138's body + "0148")
--   app_audit_action_category(text)   (0139's body + "0148")

-- 1. -------------------------------------------------------------------------------------------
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
  v_voucher public.voucher%ROWTYPE;  -- 0148
  v_combinable boolean;              -- 0148: this line's own flag (a voucher: true)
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
  IF NEW.voucher_id IS NOT NULL THEN
    -- 0148 (#148): a voucher line. Locked, so concurrent enrolments take its uses one by one.
    SELECT * INTO v_voucher
      FROM public.voucher v
     WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id AND v.branch_id = NEW.branch_id
       FOR UPDATE;
    IF NOT FOUND OR v_voucher.status <> 'active' OR v_today > v_voucher.expires_on THEN
      RAISE EXCEPTION 'the voucher cannot be used for this enrolment today'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_voucher_unavailable';
    END IF;
    IF v_voucher.used_count >= v_voucher.usage_limit THEN
      RAISE EXCEPTION 'the voucher''s usage limit is reached'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_voucher_used_up';
    END IF;
    -- 0148: the promotion cap of 0084, on the voucher's value.
    v_cap := CASE v_voucher.discount_type
               WHEN 'amount' THEN least(v_voucher.amount_vnd, v_list)
               ELSE least(((v_list * v_voucher.percent_bp + 9999999) / 10000000) * 1000, v_list)
             END;
    IF NEW.amount_vnd > v_cap THEN
      RAISE EXCEPTION 'the discount is more than the voucher gives on this list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_voucher_value',
              DETAIL = format('amount_vnd=%s max_vnd=%s', NEW.amount_vnd, v_cap);
    END IF;
    v_combinable := true;
  ELSE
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
    v_combinable := v_promo.combinable;
  END IF;
  -- 0148: LEFT JOIN, so voucher lines count (combinable) and add to the total; a promotion line
  -- whose promotion is not readable counts as not combinable.
  SELECT count(*), coalesce(bool_and(coalesce(p.combinable, d.voucher_id IS NOT NULL)), true),
         coalesce(sum(d.amount_vnd), 0)
    INTO v_others, v_others_combinable, v_sum
    FROM public.enrolment_discount d
    LEFT JOIN public.promotion p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
  IF v_others > 0 AND NOT (v_combinable AND v_others_combinable) THEN
    RAISE EXCEPTION 'these promotions cannot be combined'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_not_combinable';
  END IF;
  IF v_sum + NEW.amount_vnd > v_list THEN
    RAISE EXCEPTION 'the discounts exceed the list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
  END IF;
  IF NEW.voucher_id IS NOT NULL THEN
    -- 0148: one use, under the caller's voucher policies and voucher_guard.
    UPDATE public.voucher SET used_count = used_count + 1
     WHERE tenant_id = NEW.tenant_id AND id = NEW.voucher_id;
  ELSE
    UPDATE public.promotion SET times_used = times_used + 1
     WHERE tenant_id = NEW.tenant_id AND id = NEW.promotion_id;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- 2. -------------------------------------------------------------------------------------------
-- 0139's function plus the #148 voucher and gift actions (tuition: their readers are the tuition
-- readers of the voucher's or the gift's branch).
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
