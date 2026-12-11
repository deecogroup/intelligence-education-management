-- Rollback of 0055_commission_referrals (#117). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any referral, voucher, gift, discount request, sales target, commission rule,
-- statement or line exists: money rows, rules a center set and pipeline history are never deleted
-- by a rollback; remove them by hand (an owner decision) first. Then restores 0050's
-- commission_accrual_job_guard verbatim, drops the outcome, seq and paid_before_vnd columns of
-- commission_accrual_job (the requests stay done; which ones had no salesperson is lost, which is
-- why lines are checked first; a pending refund request falls back to 0050's handling)
-- and its new unique key, and drops the functions, policies, triggers and the eight tables.
-- FORCE RLS applies to the owner too; lifted for the check only.
ALTER TABLE "referral" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "voucher" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment_gift" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "discount_request" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "sales_target" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "commission_rule" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "commission_statement" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "commission_line" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "referral") OR EXISTS (SELECT 1 FROM "voucher")
     OR EXISTS (SELECT 1 FROM "enrolment_gift") OR EXISTS (SELECT 1 FROM "discount_request")
     OR EXISTS (SELECT 1 FROM "sales_target") OR EXISTS (SELECT 1 FROM "commission_rule")
     OR EXISTS (SELECT 1 FROM "commission_statement") OR EXISTS (SELECT 1 FROM "commission_line") THEN
    RAISE EXCEPTION 'referrals, vouchers, gifts, discount requests, targets or commission rows exist; remove them by hand before rolling back 0055';
  END IF;
END $$;

-- 0050's definition, verbatim (the trigger is kept by CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION commission_accrual_job_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.processed_at := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.payment_id, NEW.refund_id, NEW.event, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.payment_id, OLD.refund_id, OLD.event, OLD.created_at) THEN
    RAISE EXCEPTION 'a commission accrual request only changes its status'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_accrual_job_immutable';
  END IF;
  IF OLD.status = 'done' AND NEW.status = 'pending' THEN
    RAISE EXCEPTION 'a done commission accrual request stays done'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_accrual_job_status_transition';
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'done' THEN
    NEW.processed_at := now();
  ELSE
    NEW.processed_at := OLD.processed_at;
  END IF;
  RETURN NEW;
END
$$;

DROP FUNCTION IF EXISTS app_sales_leaderboard(date, uuid[]);
DROP FUNCTION IF EXISTS app_commission_accrue_pending(integer);
DROP FUNCTION IF EXISTS app_commission_accrue_job(uuid);
DROP FUNCTION IF EXISTS app_commission_enrolment_kind(uuid);

-- Tables go with their policies, grants and triggers; children first.
DROP TABLE IF EXISTS "commission_line";
DROP TABLE IF EXISTS "commission_statement";
DROP TABLE IF EXISTS "commission_rule";
DROP TABLE IF EXISTS "sales_target";
DROP TABLE IF EXISTS "discount_request";
DROP TABLE IF EXISTS "enrolment_gift";
DROP TABLE IF EXISTS "voucher";
DROP TABLE IF EXISTS "referral";

ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_outcome_check";
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_paid_before_check";
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_tenant_id_id_branch_id_key";
ALTER TABLE "commission_accrual_job" DROP COLUMN IF EXISTS "outcome";
ALTER TABLE "commission_accrual_job" DROP COLUMN IF EXISTS "seq";
ALTER TABLE "commission_accrual_job" DROP COLUMN IF EXISTS "paid_before_vnd";

DROP FUNCTION IF EXISTS commission_line_guard();
DROP FUNCTION IF EXISTS commission_statement_guard();
DROP FUNCTION IF EXISTS commission_rule_guard();
DROP FUNCTION IF EXISTS sales_target_guard();
DROP FUNCTION IF EXISTS discount_request_guard();
DROP FUNCTION IF EXISTS enrolment_gift_guard();
DROP FUNCTION IF EXISTS voucher_guard();
DROP FUNCTION IF EXISTS referral_guard();
DROP FUNCTION IF EXISTS app_can_read_discount_request(uuid, uuid);
DROP FUNCTION IF EXISTS app_can_set_sales_target(uuid);
DROP FUNCTION IF EXISTS app_can_read_commission_rule(uuid);
DROP FUNCTION IF EXISTS app_commission_refund_reversal();
DROP FUNCTION IF EXISTS app_sales_targets_branch_manager_edit();
DROP FUNCTION IF EXISTS app_commission_sales_see_rules();
DROP FUNCTION IF EXISTS app_can_write_commission(uuid);
DROP FUNCTION IF EXISTS app_can_read_commission(uuid, uuid);
