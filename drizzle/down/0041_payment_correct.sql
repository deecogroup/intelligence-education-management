-- Rollback of 0041_payment_correct. Applied by `pnpm db:rollback` as the owner role.
-- Drops app_correct_payment and app_enrolment_payments, restores 0038's payment_guard and
-- app_void_payment, and drops payment.corrects_payment_id with its foreign key and unique index.
-- Refuses while any payment corrects another: the link is part of the money record and is never
-- dropped by a rollback (export and decide by hand). Voids made through a correction stay voids
-- (valid 0038 rows). FORCE RLS applies to the owner too; lifted for the check.
ALTER TABLE "payment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "payment" WHERE "corrects_payment_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'payments correcting other payments exist; they cannot be rolled back past 0041';
  END IF;
END $$;
ALTER TABLE "payment" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_correct_payment(uuid, text, bigint, text, timestamptz, text, boolean, uuid);
DROP FUNCTION IF EXISTS app_enrolment_payments(uuid[]);

-- 0038's payment_guard, verbatim.
CREATE OR REPLACE FUNCTION payment_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.voided_at IS NOT NULL OR NEW.voided_by IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
      RAISE EXCEPTION 'a payment is recorded unvoided'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_void_check';
    END IF;
    NEW.created_at := now();
    NEW.last_write_xact := pg_current_xact_id();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.payment_schedule_id,
      NEW.amount_vnd, NEW.method, NEW.paid_at, NEW.recorded_by, NEW.idempotency_key,
      NEW.note, NEW.created_at, NEW.last_write_xact)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.payment_schedule_id,
      OLD.amount_vnd, OLD.method, OLD.paid_at, OLD.recorded_by, OLD.idempotency_key,
      OLD.note, OLD.created_at, OLD.last_write_xact) THEN
    RAISE EXCEPTION 'a payment is never changed; void it and record a new one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_immutable';
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'the payment is already voided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_already_voided';
  END IF;
  RETURN NEW;
END
$$;

-- 0038's app_void_payment, verbatim (grants unchanged by CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app_void_payment(p_payment_id uuid, p_reason text)
  RETURNS TABLE (payment_id uuid, enrolment_id uuid, branch_id uuid, amount_vnd bigint,
                 voided_at timestamptz, own_same_day boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_payment public.payment%ROWTYPE;
  v_enrolment uuid;
  v_time_zone text;
  v_any boolean;
  v_own boolean;
  v_reason text := pg_catalog.btrim(p_reason);
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'payments are voided by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  -- The enrolment lock first (as app_record_payment and app_replace_payment_schedule), then the row.
  SELECT p.enrolment_id INTO v_enrolment FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;
  IF FOUND THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
  END IF;
  SELECT * INTO v_payment FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'payment_not_found';
  END IF;
  IF v_payment.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'the payment is already voided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_already_voided';
  END IF;
  SELECT t.time_zone INTO v_time_zone FROM public.tenant t WHERE t.id = v_tenant;
  v_any := v_role = ANY (public.app_payment_roles_setting('payments.void_roles',
                                                          ARRAY['owner', 'branch_manager', 'accountant']));
  v_own := v_role = ANY (public.app_payment_roles_setting('payments.void_own_same_day_roles', ARRAY['sales']))
           AND v_payment.recorded_by = v_user
           AND (v_payment.created_at AT TIME ZONE v_time_zone)::date = (v_now AT TIME ZONE v_time_zone)::date;
  IF NOT public.app_can_write_tuition(v_payment.branch_id) OR NOT (coalesce(v_any, false) OR coalesce(v_own, false)) THEN
    RAISE EXCEPTION 'this role may not void this payment'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'a void needs a reason of 1 to 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_void_reason_check';
  END IF;

  UPDATE public.payment p SET voided_at = v_now, voided_by = v_user, void_reason = v_reason
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_payment.branch_id, v_payment.id, 'payment_voided');
  RETURN QUERY SELECT v_payment.id, v_payment.enrolment_id, v_payment.branch_id, v_payment.amount_vnd,
                      v_now, NOT coalesce(v_any, false);
END
$$;

DROP INDEX IF EXISTS "payment_tenant_corrects_payment_key";
ALTER TABLE "payment" DROP CONSTRAINT IF EXISTS "payment_corrects_payment_fk";
ALTER TABLE "payment" DROP COLUMN IF EXISTS "corrects_payment_id";
