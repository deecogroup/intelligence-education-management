-- Rollback of 0064_commission_reversal_fix (#264, #152). Applied by `pnpm db:rollback` as the
-- owner role. Refuses while a refund request's paid_before_vnd is above 0055's bound
-- (999 999 999 999; the old check could not be restored; such a refund needs an owner decision
-- first). Then restores 0057's app_commission_accrue_job verbatim and 0055's check, and drops
-- the unassigned-payments index. Lines written by 0064's body stay as they are (refund lines
-- with a fixed part, void lines reversing only the fixed amount still held): commission history
-- is not rewritten.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "commission_accrual_job" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "commission_accrual_job" WHERE "paid_before_vnd" > 999999999999) THEN
    RAISE EXCEPTION 'commission_accrual_job has paid_before_vnd above 999999999999; resolve by hand before rolling back 0064';
  END IF;
END $$;
ALTER TABLE "commission_accrual_job" FORCE ROW LEVEL SECURITY;

ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_paid_before_check";
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_paid_before_check" CHECK ("commission_accrual_job"."paid_before_vnd" is null
          or ("commission_accrual_job"."event" = 'refund_recorded' and "commission_accrual_job"."paid_before_vnd" between 1 and 999999999999));
DROP INDEX IF EXISTS "commission_accrual_job_tenant_branch_unassigned_idx";

-- 0057's definition, verbatim.
CREATE OR REPLACE FUNCTION app_commission_accrue_job(p_job_id uuid) RETURNS text
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_job public.commission_accrual_job%ROWTYPE;
  v_payment public.payment%ROWTYPE;
  v_refund public.refund%ROWTYPE;
  v_enrolment public.enrolment%ROWTYPE;
  v_line public.commission_line%ROWTYPE;
  v_tz text;
  v_month date;
  v_kind text;
  v_pct public.commission_rule%ROWTYPE;
  v_fixed public.commission_rule%ROWTYPE;
  v_pct_vnd bigint := 0;
  v_fixed_vnd bigint;
  v_paid numeric;
  v_held_base bigint;
  v_held_amount bigint;
  v_s record;
  v_base bigint;
  v_amount bigint;
  v_outcome text;
  v_pending uuid;
BEGIN
  SELECT * INTO v_job FROM public.commission_accrual_job j
   WHERE j.tenant_id = v_tenant AND j.id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission accrual request not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_job.status = 'done' THEN
    RETURN v_job.outcome;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  IF v_job.event = 'payment_recorded' THEN
    SELECT * INTO v_payment FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = v_job.payment_id;
    SELECT * INTO v_enrolment FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.id = v_payment.enrolment_id;
    IF v_enrolment.salesperson_user_id IS NULL THEN
      v_outcome := 'no_salesperson';
    ELSE
      v_month := pg_catalog.date_trunc('month', v_payment.paid_at AT TIME ZONE v_tz)::date;
      v_kind := public.app_commission_enrolment_kind(v_enrolment.id);
      v_pct := public.app_commission_rule_pick(v_payment.branch_id, 'percent', v_enrolment.course_id, v_kind, v_month); -- 0057
      IF v_pct.id IS NOT NULL THEN
        v_pct_vnd := public.app_commission_percent_vnd(v_payment.amount_vnd, v_pct.percent_bp); -- 0057
      END IF;
      v_fixed := public.app_commission_rule_pick(v_payment.branch_id, 'fixed_per_enrolment', v_enrolment.course_id, -- 0057
                                                 v_kind, v_month); -- 0057
      IF v_fixed.id IS NOT NULL AND coalesce((SELECT pg_catalog.sum(l.fixed_vnd) FROM public.commission_line l
                                               WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_enrolment.id), 0) <= 0 THEN
        v_fixed_vnd := v_fixed.amount_vnd;
      ELSE
        v_fixed.id := NULL;
        v_fixed_vnd := NULL;
      END IF;
      INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id,
                                          accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind,
                                          percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd)
      VALUES (v_tenant, v_payment.branch_id, v_enrolment.salesperson_user_id, v_enrolment.id, 'payment',
              v_payment.id, v_job.id, (v_payment.paid_at AT TIME ZONE v_tz)::date, v_payment.amount_vnd,
              v_pct_vnd + coalesce(v_fixed_vnd, 0), v_kind, v_pct.id, v_pct.percent_bp, v_fixed.id, v_fixed_vnd)
      ON CONFLICT DO NOTHING;
      v_outcome := 'accrued';
    END IF;

  ELSIF v_job.event = 'payment_voided' THEN
    -- The payment's own request first, if it is somehow still pending (one lock per tenant makes
    -- this rare: only a limit that cut the batch between the two).
    SELECT j.id INTO v_pending FROM public.commission_accrual_job j
     WHERE j.tenant_id = v_tenant AND j.payment_id = v_job.payment_id AND j.event = 'payment_recorded'
       AND j.status = 'pending';
    IF v_pending IS NOT NULL THEN
      PERFORM public.app_commission_accrue_job(v_pending);
    END IF;
    SELECT * INTO v_payment FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = v_job.payment_id;
    SELECT * INTO v_line FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.payment_id = v_job.payment_id AND l.kind = 'payment';
    IF NOT FOUND THEN
      v_outcome := 'nothing_to_reverse';
    ELSE
      -- What the salesperson still holds on the enrolment (earlier requests' lines, the payment's
      -- own included): a refund may already have taken part of this payment back.
      SELECT coalesce(pg_catalog.sum(l.base_vnd), 0), coalesce(pg_catalog.sum(l.amount_vnd), 0)
        INTO v_held_base, v_held_amount
        FROM public.commission_line l
        JOIN public.commission_accrual_job j ON j.tenant_id = l.tenant_id AND j.id = l.accrual_job_id
       WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_line.enrolment_id
         AND l.sales_user_id = v_line.sales_user_id AND j.seq < v_job.seq;
      INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id,
                                          accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind,
                                          percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd)
      VALUES (v_tenant, v_line.branch_id, v_line.sales_user_id, v_line.enrolment_id, 'payment_void',
              v_line.payment_id, v_job.id, (coalesce(v_payment.voided_at, pg_catalog.now()) AT TIME ZONE v_tz)::date,
              -LEAST(v_line.base_vnd, GREATEST(v_held_base, 0)), -LEAST(v_line.amount_vnd, GREATEST(v_held_amount, 0)),
              v_line.enrolment_kind, v_line.percent_rule_id, v_line.percent_bp, v_line.fixed_rule_id, -v_line.fixed_vnd)
      ON CONFLICT DO NOTHING;
      v_outcome := 'accrued';
    END IF;

  ELSE -- refund_recorded
    IF public.app_commission_refund_reversal() = 'none' THEN
      v_outcome := 'reversal_off';
    ELSE
      SELECT * INTO v_refund FROM public.refund r WHERE r.tenant_id = v_tenant AND r.id = v_job.refund_id;
      -- The money paid just before the refund, fixed when it was approved (section 10). Only a
      -- request queued before 0055 lacks it; for those, the paid total now plus this refund.
      v_paid := v_job.paid_before_vnd;
      IF v_paid IS NULL THEN
        SELECT m.paid_vnd INTO v_paid FROM public.app_enrolment_money_rows(ARRAY[v_refund.enrolment_id]) m;
        v_paid := coalesce(v_paid, 0) + v_refund.amount_vnd;
      END IF;
      v_outcome := 'nothing_to_reverse';
      IF v_paid > 0 AND v_refund.amount_vnd > 0 THEN
        v_kind := public.app_commission_enrolment_kind(v_refund.enrolment_id);
        FOR v_s IN
          SELECT l.sales_user_id, pg_catalog.sum(l.base_vnd) AS base_vnd, pg_catalog.sum(l.amount_vnd) AS amount_vnd
            FROM public.commission_line l
            JOIN public.commission_accrual_job j ON j.tenant_id = l.tenant_id AND j.id = l.accrual_job_id
           WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_refund.enrolment_id AND j.seq < v_job.seq
           GROUP BY l.sales_user_id
          HAVING pg_catalog.sum(l.base_vnd) > 0
           ORDER BY l.sales_user_id
        LOOP
          v_base := LEAST(v_s.base_vnd, ((v_s.base_vnd::numeric * v_refund.amount_vnd) / v_paid)::numeric(20, 0));
          v_amount := GREATEST(LEAST(v_s.amount_vnd, ((v_s.amount_vnd::numeric * v_refund.amount_vnd) / v_paid)::numeric(20, 0)), 0);
          INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, refund_id,
                                              accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind)
          VALUES (v_tenant, v_refund.branch_id, v_s.sales_user_id, v_refund.enrolment_id, 'refund', v_refund.id,
                  v_job.id, (coalesce(v_refund.paid_at, pg_catalog.now()) AT TIME ZONE v_tz)::date, -v_base, -v_amount,
                  v_kind)
          ON CONFLICT DO NOTHING;
          v_outcome := 'accrued';
        END LOOP;
      END IF;
    END IF;
  END IF;

  UPDATE public.commission_accrual_job j SET status = 'done', outcome = v_outcome
   WHERE j.tenant_id = v_tenant AND j.id = v_job.id;
  RETURN v_outcome;
END
$$;
