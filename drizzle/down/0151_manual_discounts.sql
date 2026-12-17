-- Rollback of 0151_manual_discounts (#147). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a manual or copied discount line exists, a discount request has been decided (or
-- withdrawn), a discount_request notification exists or audit_log holds a discount_request.* entry:
-- a price decision and audit history are never deleted or rewritten by a rollback (re-price or
-- remove those enrolments by hand, an owner decision, first). Pending requests stay (0055's table).
-- Then restores, verbatim: 0055's discount_request_guard and insert/update policies and the read
-- policy for every role; 0148's enrolment_discount_guard; 0149's app_audit_action_category; 0051's
-- enrolment_discount_stamp, enrolment_discount_agreed_check and enrolment_discount_release; 0004's
-- enrolment_price_revision_guard; 0079's app_can_read_audit_category; 0148's source check, 0149's
-- notification kinds, 0136's notification entity types and 0149's audit action list. Drops the new functions, triggers, policy,
-- constraints, index and the two columns. Deploy the previous app first: the #147 services call
-- app_discount_request_decide and write the new audit actions.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "enrolment_discount" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "discount_request" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "notification" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "enrolment_discount" WHERE "discount_request_id" IS NOT NULL OR "origin_revision" IS NOT NULL) THEN
    RAISE EXCEPTION 'manual or copied discount lines exist; re-price or remove their enrolments by hand before rolling back 0151';
  END IF;
  IF EXISTS (SELECT 1 FROM "discount_request" WHERE "status" <> 'pending') THEN
    RAISE EXCEPTION 'decided discount requests exist; remove them by hand before rolling back 0151';
  END IF;
  IF EXISTS (SELECT 1 FROM "notification" WHERE "entity_type" = 'discount_request') THEN
    RAISE EXCEPTION 'discount request notifications exist; remove them by hand before rolling back 0151';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('discount_request.proposed', 'discount_request.approved',
                                                          'discount_request.declined', 'discount_request.withdrawn')) THEN
    RAISE EXCEPTION 'audit_log has discount_request entries; remove them by hand before rolling back 0151';
  END IF;
END $$;
ALTER TABLE "enrolment_discount" FORCE ROW LEVEL SECURITY;
ALTER TABLE "discount_request" FORCE ROW LEVEL SECURITY;
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_discount_request_decide(uuid, integer, text, bigint, text);
DROP FUNCTION IF EXISTS app_enrolment_discount_pending(uuid[]);
DROP TRIGGER IF EXISTS discount_request_notify_proposed ON discount_request;
DROP TRIGGER IF EXISTS discount_request_notify_decided ON discount_request;
DROP FUNCTION IF EXISTS discount_request_notify();
DROP TRIGGER IF EXISTS discount_request_priced ON discount_request;
DROP FUNCTION IF EXISTS discount_request_priced_check();
DROP TRIGGER IF EXISTS enrolment_price_manual_discount ON enrolment_price;
DROP FUNCTION IF EXISTS enrolment_price_manual_discount_check();

-- 0055's policies, verbatim (the read policy back to every role).
DROP POLICY IF EXISTS discount_request_owner_select ON discount_request;
ALTER POLICY discount_request_select ON discount_request TO public;
DROP POLICY discount_request_insert ON discount_request;
CREATE POLICY discount_request_insert ON discount_request AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'));
DROP POLICY discount_request_update ON discount_request;
CREATE POLICY discount_request_update ON discount_request AS RESTRICTIVE FOR UPDATE
  USING (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'))
  WITH CHECK (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'));

-- 0055's guard, verbatim.
CREATE OR REPLACE FUNCTION discount_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_user uuid := public.app_current_user_id();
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
    -- Only a visible enrolment that is not active is refused here; one at a branch the proposer
    -- cannot see is left to the policies (42501) and the composite foreign key.
    IF EXISTS (SELECT 1 FROM public.enrolment e
                WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status <> 'active') THEN
      RAISE EXCEPTION 'a discount is requested for an active enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_enrolment_not_active';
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
    IF v_role IS DISTINCT FROM 'owner' THEN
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
    IF NEW.price_revision IS NOT NULL AND NEW.status <> 'approved' THEN
      RAISE EXCEPTION 'only an approved request has a price revision'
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
  -- No status change: only an approved request's price revision, set once, by the owner.
  IF NEW.status IS DISTINCT FROM OLD.status
     OR (NEW.decided_amount_vnd, NEW.decision_note, NEW.decided_by, NEW.decided_at)
        IS DISTINCT FROM (OLD.decided_amount_vnd, OLD.decision_note, OLD.decided_by, OLD.decided_at)
     OR (NEW.price_revision IS DISTINCT FROM OLD.price_revision
         AND (OLD.status <> 'approved' OR OLD.price_revision IS NOT NULL OR v_role IS DISTINCT FROM 'owner')) THEN
    RAISE EXCEPTION 'a decided discount request is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
  END IF;
  RETURN NEW;
END
$$;

-- 0004's revision guard, verbatim.
CREATE OR REPLACE FUNCTION enrolment_price_revision_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.revision > 1 THEN
    IF public.app_current_role() IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'only the owner may change an enrolment agreed price'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.enrolment_price p
      WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
        AND p.revision = NEW.revision - 1
    ) THEN
      RAISE EXCEPTION 'enrolment price revisions must be consecutive'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- 0051's stamp, deferred check and release, verbatim.
CREATE OR REPLACE FUNCTION enrolment_discount_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  NEW.created_by := public.app_current_user_id();
  NEW.created_at := now();
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION enrolment_discount_agreed_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_list bigint;
  v_agreed bigint;
  v_sum bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                  WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT p.list_price_vnd, p.agreed_price_vnd INTO v_list, v_agreed
    FROM public.enrolment_price p
   WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
     AND p.revision = NEW.price_revision;
  SELECT coalesce(sum(d.amount_vnd), 0) INTO v_sum
    FROM public.enrolment_discount d
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision;
  IF v_list IS NULL OR v_agreed IS DISTINCT FROM v_list - v_sum THEN
    RAISE EXCEPTION 'the agreed price must be the list price less the discount lines'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_agreed_price',
            DETAIL = format('list_price_vnd=%s agreed_price_vnd=%s discounts_vnd=%s', v_list, v_agreed, v_sum);
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION enrolment_discount_release() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  UPDATE public.promotion SET times_used = greatest(times_used - 1, 0)
   WHERE tenant_id = OLD.tenant_id AND id = OLD.promotion_id;
  RETURN NULL;
END
$$;

-- 0148's guard, verbatim.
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

-- 0149's categories and 0079's category reader, verbatim.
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
                  WHEN 'promotion' THEN ARRAY['owner']
                END), false)
         END $$;

DROP FUNCTION IF EXISTS app_discount_request_may_decide(uuid, bigint);
DROP FUNCTION IF EXISTS app_discount_request_may_propose();
DROP FUNCTION IF EXISTS app_discount_manager_approve_max_vnd();

ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_origin_revision_check";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_request_condition_check";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_source_check";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_tenant_price_request_key";
DROP INDEX "enrolment_discount_tenant_request_idx";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_request_fk";
ALTER TABLE "discount_request" DROP CONSTRAINT "discount_request_tenant_id_enrolment_key";
ALTER TABLE "enrolment_discount" DROP COLUMN "origin_revision";
ALTER TABLE "enrolment_discount" DROP COLUMN "discount_request_id";
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_source_check" CHECK (("enrolment_discount"."promotion_id" is null) <> ("enrolment_discount"."voucher_id" is null));

-- 0149's notification kinds and 0136's entity types, verbatim.
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded'));
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class', 'follow_up_task'));

-- 0149's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed'));
