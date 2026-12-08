-- Rollback of 0050_refunds_transfers_pauses (#114). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any refund, transfer, transfer amount, pause or follow-up task exists, while a
-- refund commission request exists, or while audit_log holds entries of the actions added by 0050:
-- money history and audit history are never deleted by a rollback; they must be exported and
-- removed by hand (an owner decision) first. FORCE RLS applies to the owner too; lifted for the
-- check. Then restores, verbatim from 0049: the tuition readers (app_tuition_status_rows,
-- app_payment_allocation_rows, app_payment_allocation, app_enrolment_next_due), the payment
-- writers (app_record_payment, app_correct_payment, app_replace_payment_schedule),
-- commission_accrual_job_guard, app_audit_action_category, the audit action list, the public
-- restricted_tuition_select policies of enrolment_price / payment / payment_schedule / receipt and
-- the public class_enrolment plan policies. Stored settings (refunds.*, pauses.max_days) are left
-- in place: tenant_setting accepts any key; the code that reads them goes with the code rollback.
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "refund" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "transfer" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "transfer_amount" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "pause" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "follow_up_task" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "commission_accrual_job" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "refund") OR EXISTS (SELECT 1 FROM "transfer")
     OR EXISTS (SELECT 1 FROM "transfer_amount") OR EXISTS (SELECT 1 FROM "pause")
     OR EXISTS (SELECT 1 FROM "follow_up_task") THEN
    RAISE EXCEPTION 'refunds, transfers, pauses or follow-up tasks exist; export and remove them by hand before rolling back 0050';
  END IF;
  IF EXISTS (SELECT 1 FROM "commission_accrual_job" WHERE "refund_id" IS NOT NULL OR "event" = 'refund_recorded') THEN
    RAISE EXCEPTION 'commission_accrual_job has refund requests; remove them by hand before rolling back 0050';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('refund.requested', 'refund.approved', 'refund.rejected',
               'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created',
               'follow_up_task.updated', 'follow_up_task.closed')) THEN
    RAISE EXCEPTION 'audit_log has entries of actions added by 0050; remove them by hand before rolling back 0050';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "commission_accrual_job" FORCE ROW LEVEL SECURITY;

-- Policies on existing tables.
DROP POLICY IF EXISTS enrolment_portal_read ON enrolment;
DROP POLICY IF EXISTS enrolment_price_portal_read ON enrolment_price;
DROP POLICY IF EXISTS payment_portal_read ON payment;
DROP POLICY IF EXISTS payment_schedule_portal_read ON payment_schedule;
DROP POLICY IF EXISTS receipt_portal_read ON receipt;
DROP POLICY IF EXISTS restricted_tuition_owner_select ON enrolment_price;
DROP POLICY IF EXISTS restricted_tuition_owner_select ON payment;
DROP POLICY IF EXISTS restricted_tuition_owner_select ON payment_schedule;
DROP POLICY IF EXISTS restricted_tuition_owner_select ON receipt;
DROP POLICY IF EXISTS restricted_tuition_select ON enrolment_price;
CREATE POLICY restricted_tuition_select ON enrolment_price AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id));
DROP POLICY IF EXISTS restricted_tuition_select ON payment;
CREATE POLICY restricted_tuition_select ON payment AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id));
DROP POLICY IF EXISTS restricted_tuition_select ON payment_schedule;
CREATE POLICY restricted_tuition_select ON payment_schedule AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id));
DROP POLICY IF EXISTS restricted_tuition_select ON receipt;
CREATE POLICY restricted_tuition_select ON receipt AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id));
DROP POLICY IF EXISTS class_enrolment_owner_update ON class_enrolment;
DROP POLICY IF EXISTS class_enrolment_owner_delete ON class_enrolment;
DROP POLICY IF EXISTS class_enrolment_plan_update ON class_enrolment;
CREATE POLICY class_enrolment_plan_update ON class_enrolment AS RESTRICTIVE FOR UPDATE
  USING (app_can_plan_schedule())
  WITH CHECK (app_can_plan_schedule());
DROP POLICY IF EXISTS class_enrolment_plan_delete ON class_enrolment;
CREATE POLICY class_enrolment_plan_delete ON class_enrolment AS RESTRICTIVE FOR DELETE
  USING (app_can_plan_schedule());

-- 0049's payment writers.
CREATE OR REPLACE FUNCTION public.app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)
 RETURNS TABLE(payment_id uuid, receipt_id uuid, receipt_number text, branch_id uuid, replayed boolean, balance_vnd bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_existing public.payment%ROWTYPE;
  v_branch uuid;
  v_note text := NULLIF(pg_catalog.btrim(p_note), '');
  v_now timestamptz := pg_catalog.now();
  v_time_zone text;
  v_days integer;
  v_price bigint;
  v_paid bigint;
  v_payment uuid;
  v_receipt uuid;
  v_number text;
  v_attempt integer;
  v_constraint text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'payments are recorded by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;
  IF p_enrolment_id IS NULL OR p_amount_vnd IS NULL OR p_method IS NULL OR p_paid_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'enrolment, amount, method, paid at and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_vnd NOT BETWEEN 1 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount must be 1 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_amount_vnd_check';
  END IF;
  IF pg_catalog.char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'a note is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_check';
  END IF;
  IF p_paid_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_paid_at > v_now + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'the payment date must be from 2000 and not in the future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_paid_at_check';
  END IF;

  SELECT * INTO v_existing FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.enrolment_id, v_existing.amount_vnd, v_existing.method, v_existing.paid_at,
        v_existing.note, v_existing.recorded_by)
       IS NOT DISTINCT FROM (p_enrolment_id, p_amount_vnd, p_method, p_paid_at, v_note, v_user) THEN
      RETURN QUERY SELECT v_existing.id, r.id, r.receipt_number, v_existing.branch_id, true, ts.balance_vnd
                     FROM public.receipt r
                     LEFT JOIN public.app_tuition_status(ARRAY[v_existing.enrolment_id]) ts ON true
                    WHERE r.tenant_id = v_tenant AND r.payment_id = v_existing.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another payment'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'payment_idempotency_mismatch';
  END IF;

  SELECT e.branch_id INTO v_branch FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment of a payment must exist in the caller''s branches'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_enrolment_fk';
  END IF;
  IF NOT public.app_can_write_tuition(v_branch)
     OR NOT (v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                                           ARRAY['owner', 'branch_manager', 'accountant', 'sales']))) THEN
    RAISE EXCEPTION 'this role may not record payments at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_enrolment_id::text, 0));

  -- AC5: backdated more than the setting's days (calendar dates in the tenant's time zone).
  SELECT t.time_zone INTO v_time_zone FROM public.tenant t WHERE t.id = v_tenant;
  v_days := public.app_payment_backdate_note_days();
  IF v_note IS NULL
     AND (v_now AT TIME ZONE v_time_zone)::date - (p_paid_at AT TIME ZONE v_time_zone)::date > v_days THEN
    RAISE EXCEPTION 'a payment dated more than % days ago needs a note', v_days
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_required',
            DETAIL = pg_catalog.format('backdate_note_days=%s', v_days);
  END IF;

  -- AC2: more than the balance needs the caller's confirmation.
  SELECT ep.agreed_price_vnd INTO v_price FROM public.enrolment_price ep
   WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = p_enrolment_id
   ORDER BY ep.revision DESC LIMIT 1;
  SELECT coalesce(pg_catalog.sum(p.amount_vnd), 0)::bigint INTO v_paid
    FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.enrolment_id = p_enrolment_id AND p.voided_at IS NULL;
  IF v_price IS NOT NULL AND v_paid + p_amount_vnd > v_price AND p_allow_overpayment IS NOT TRUE THEN
    RAISE EXCEPTION 'the payment is more than the balance; confirm to keep the surplus as a credit'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_overpayment',
            DETAIL = pg_catalog.format('balance_vnd=%s', v_price - v_paid);
  END IF;

  INSERT INTO public.payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at,
                              recorded_by, idempotency_key, note)
    VALUES (v_tenant, v_branch, p_enrolment_id, p_amount_vnd, p_method, p_paid_at,
            v_user, p_idempotency_key, v_note)
    RETURNING id INTO v_payment;
  FOR v_attempt IN 1..1000 LOOP
    v_number := public.app_receipt_number(v_branch, v_now);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.receipt r
                           WHERE r.tenant_id = v_tenant AND r.receipt_number = v_number);
    BEGIN
      INSERT INTO public.receipt (tenant_id, branch_id, payment_id, receipt_number, issued_at)
        VALUES (v_tenant, v_branch, v_payment, v_number, v_now)
        RETURNING id INTO v_receipt;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'receipt_tenant_receipt_number_key' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  IF v_receipt IS NULL THEN
    RAISE EXCEPTION 'no free receipt number after 1000 attempts; change the receipt number format'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'receipt_tenant_receipt_number_key';
  END IF;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_branch, v_payment, 'payment_recorded');
  RETURN QUERY SELECT v_payment, v_receipt, v_number, v_branch, false, v_price - v_paid - p_amount_vnd;
END
$function$;

CREATE OR REPLACE FUNCTION public.app_correct_payment(p_payment_id uuid, p_reason text, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)
 RETURNS TABLE(voided_payment_id uuid, voided_amount_vnd bigint, voided_at timestamp with time zone, payment_id uuid, receipt_id uuid, receipt_number text, enrolment_id uuid, branch_id uuid, replayed boolean, balance_vnd bigint, own_same_day boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_original public.payment%ROWTYPE;
  v_existing public.payment%ROWTYPE;
  v_enrolment uuid;
  v_branch uuid;
  v_voided_at timestamptz;
  v_own boolean;
  v_note text := NULLIF(pg_catalog.btrim(p_note), '');
  v_now timestamptz := pg_catalog.now();
  v_time_zone text;
  v_days integer;
  v_price bigint;
  v_paid bigint;
  v_payment uuid;
  v_receipt uuid;
  v_number text;
  v_attempt integer;
  v_constraint text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role = ANY (public.app_payment_roles_setting('payments.void_roles',
                                     ARRAY['owner', 'branch_manager', 'accountant']))
                     OR v_role = ANY (public.app_payment_roles_setting('payments.void_own_same_day_roles',
                                     ARRAY['sales'])), false) THEN
    RAISE EXCEPTION 'this role may not correct payments'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  IF p_payment_id IS NULL OR p_amount_vnd IS NULL OR p_method IS NULL OR p_paid_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'payment, amount, method, paid at and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_vnd NOT BETWEEN 1 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount must be 1 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_amount_vnd_check';
  END IF;
  IF pg_catalog.char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'a note is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_check';
  END IF;
  IF p_paid_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_paid_at > v_now + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'the payment date must be from 2000 and not in the future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_paid_at_check';
  END IF;

  SELECT p.enrolment_id INTO v_enrolment FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'payment_not_found';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
  SELECT * INTO v_original FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;

  -- Replay (ADR 0007), under the lock: a double submit waits for the first, then gets its result.
  SELECT * INTO v_existing FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.corrects_payment_id, v_existing.amount_vnd, v_existing.method, v_existing.paid_at,
        v_existing.note, v_existing.recorded_by, v_original.void_reason)
       IS NOT DISTINCT FROM (p_payment_id, p_amount_vnd, p_method, p_paid_at, v_note, v_user,
                             pg_catalog.btrim(p_reason)) THEN
      RETURN QUERY SELECT v_original.id, v_original.amount_vnd, v_original.voided_at, v_existing.id, r.id,
                          r.receipt_number, v_existing.enrolment_id, v_existing.branch_id, true,
                          ts.balance_vnd, false
                     FROM public.receipt r
                     LEFT JOIN public.app_tuition_status(ARRAY[v_existing.enrolment_id]) ts ON true
                    WHERE r.tenant_id = v_tenant AND r.payment_id = v_existing.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another payment'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'payment_idempotency_mismatch';
  END IF;

  -- The void, with all of its checks and effects (accrual request included).
  SELECT v.branch_id, v.voided_at, v.own_same_day INTO v_branch, v_voided_at, v_own
    FROM public.app_void_payment(p_payment_id, p_reason) v;
  IF NOT coalesce(v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                ARRAY['owner', 'branch_manager', 'accountant', 'sales'])), false) THEN
    RAISE EXCEPTION 'this role may not record payments at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;
  IF (p_amount_vnd, p_method, p_paid_at, v_note)
     IS NOT DISTINCT FROM (v_original.amount_vnd, v_original.method, v_original.paid_at, v_original.note) THEN
    RAISE EXCEPTION 'a correction changes the amount, method, date or note'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_correction_unchanged';
  END IF;

  SELECT t.time_zone INTO v_time_zone FROM public.tenant t WHERE t.id = v_tenant;
  v_days := public.app_payment_backdate_note_days();
  IF v_note IS NULL AND p_paid_at IS DISTINCT FROM v_original.paid_at
     AND (v_now AT TIME ZONE v_time_zone)::date - (p_paid_at AT TIME ZONE v_time_zone)::date > v_days THEN
    RAISE EXCEPTION 'a payment dated more than % days ago needs a note', v_days
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_required',
            DETAIL = pg_catalog.format('backdate_note_days=%s', v_days);
  END IF;

  -- Overpayment, with the original already out of the balance.
  SELECT ep.agreed_price_vnd INTO v_price FROM public.enrolment_price ep
   WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = v_enrolment
   ORDER BY ep.revision DESC LIMIT 1;
  SELECT coalesce(pg_catalog.sum(p.amount_vnd), 0)::bigint INTO v_paid
    FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.enrolment_id = v_enrolment AND p.voided_at IS NULL;
  IF v_price IS NOT NULL AND v_paid + p_amount_vnd > v_price AND p_allow_overpayment IS NOT TRUE THEN
    RAISE EXCEPTION 'the payment is more than the balance; confirm to keep the surplus as a credit'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_overpayment',
            DETAIL = pg_catalog.format('balance_vnd=%s', v_price - v_paid);
  END IF;

  INSERT INTO public.payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at,
                              recorded_by, idempotency_key, note, corrects_payment_id)
    VALUES (v_tenant, v_branch, v_enrolment, p_amount_vnd, p_method, p_paid_at,
            v_user, p_idempotency_key, v_note, p_payment_id)
    RETURNING id INTO v_payment;
  -- The receipt, as in app_record_payment (0032 section 8): taken numbers are skipped.
  FOR v_attempt IN 1..1000 LOOP
    v_number := public.app_receipt_number(v_branch, v_now);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.receipt r
                           WHERE r.tenant_id = v_tenant AND r.receipt_number = v_number);
    BEGIN
      INSERT INTO public.receipt (tenant_id, branch_id, payment_id, receipt_number, issued_at)
        VALUES (v_tenant, v_branch, v_payment, v_number, v_now)
        RETURNING id INTO v_receipt;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'receipt_tenant_receipt_number_key' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  IF v_receipt IS NULL THEN
    RAISE EXCEPTION 'no free receipt number after 1000 attempts; change the receipt number format'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'receipt_tenant_receipt_number_key';
  END IF;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_branch, v_payment, 'payment_recorded');
  RETURN QUERY SELECT v_original.id, v_original.amount_vnd, v_voided_at, v_payment, v_receipt, v_number,
                      v_enrolment, v_branch, false, v_price - v_paid - p_amount_vnd, coalesce(v_own, false);
END
$function$;

CREATE OR REPLACE FUNCTION public.app_replace_payment_schedule(p_enrolment_id uuid, p_expected_stamp text, p_instalments jsonb)
 RETURNS TABLE(enrolment_id uuid, branch_id uuid, schedule_stamp text, instalment_count integer, total_vnd bigint, added integer, changed integer, removed integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_setting jsonb;
  v_max integer := 6;
  v_n integer;
  v_item jsonb;
  v_ids uuid[] := '{}';
  v_dates date[] := '{}';
  v_amounts bigint[] := '{}';
  v_date date;
  v_amount numeric;
  v_branch uuid;
  v_stamp text;
  v_price bigint;
  v_total bigint;
  v_added integer;
  v_changed integer;
  v_removed integer;
  v_paid_total bigint;
  v_paid bigint;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role = ANY (public.app_payment_roles_setting('payments.schedule_roles',
                                   ARRAY['owner', 'branch_manager', 'accountant', 'sales'])), false) THEN
    RAISE EXCEPTION 'this role may not change payment schedules'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_schedule_role';
  END IF;
  IF p_enrolment_id IS NULL OR p_expected_stamp IS NULL OR p_instalments IS NULL THEN
    RAISE EXCEPTION 'enrolment, expected stamp and instalments are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;

  -- Input shape.
  IF pg_catalog.jsonb_typeof(p_instalments) <> 'array' THEN
    RAISE EXCEPTION 'instalments must be a JSON array'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
  END IF;
  SELECT s.value INTO v_setting FROM public.tenant_setting s
   WHERE s.tenant_id = v_tenant AND s.key = 'payments.max_instalments';
  IF v_setting IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(v_setting) = 'number' THEN
      IF (v_setting #>> '{}') ~ '^[0-9]{1,2}$' THEN
        v_max := (v_setting #>> '{}')::integer;
      END IF;
    END IF;
    IF pg_catalog.jsonb_typeof(v_setting) <> 'number' OR (v_setting #>> '{}') !~ '^[0-9]{1,2}$' OR v_max < 1 THEN
      RAISE EXCEPTION 'tenant setting payments.max_instalments must be a whole number from 1 to 99'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_n := pg_catalog.jsonb_array_length(p_instalments);
  IF v_n > v_max THEN
    RAISE EXCEPTION 'at most % instalments', v_max
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_max_instalments';
  END IF;
  FOR v_item IN SELECT e.v FROM pg_catalog.jsonb_array_elements(p_instalments) WITH ORDINALITY AS e(v, n) ORDER BY e.n LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(v_item) AS k(k) WHERE k.k NOT IN ('id', 'dueDate', 'amountVnd'))
       OR pg_catalog.jsonb_typeof(v_item -> 'id') NOT IN ('string', 'null')
       OR (pg_catalog.jsonb_typeof(v_item -> 'id') = 'string'
           AND (v_item ->> 'id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
       OR pg_catalog.jsonb_typeof(v_item -> 'dueDate') IS DISTINCT FROM 'string'
       OR (v_item ->> 'dueDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR pg_catalog.jsonb_typeof(v_item -> 'amountVnd') IS DISTINCT FROM 'number'
       OR (v_item ->> 'amountVnd') !~ '^-?[0-9]{1,30}$' THEN
      RAISE EXCEPTION 'each instalment is {"id"?, "dueDate": "YYYY-MM-DD", "amountVnd": whole number}'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
    END IF;
    BEGIN
      v_date := (v_item ->> 'dueDate')::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      RAISE EXCEPTION 'not a calendar date'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
    END;
    v_amount := (v_item ->> 'amountVnd')::numeric;
    IF v_amount NOT BETWEEN 1 AND 999999999999 THEN
      RAISE EXCEPTION 'an instalment amount is 1 to 999 999 999 999 VND'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_amount_vnd_check';
    END IF;
    IF v_date NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31' THEN
      RAISE EXCEPTION 'a due date is from 2000 to 2099'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_due_date_check';
    END IF;
    IF pg_catalog.cardinality(v_dates) > 0 AND v_date < v_dates[pg_catalog.cardinality(v_dates)] THEN
      RAISE EXCEPTION 'instalments are in due date order'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_due_date_order';
    END IF;
    v_ids := v_ids || (v_item ->> 'id')::uuid;
    v_dates := v_dates || v_date;
    v_amounts := v_amounts || v_amount::bigint;
  END LOOP;
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.unnest(v_ids) AS i(id) WHERE i.id IS NOT NULL)
     <> (SELECT pg_catalog.count(DISTINCT i.id) FROM pg_catalog.unnest(v_ids) AS i(id)) THEN
    RAISE EXCEPTION 'an instalment id is given twice'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
  END IF;

  -- The enrolment, rights at its branch, then the lock.
  SELECT e.branch_id INTO v_branch FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment must exist in the caller''s branches'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_schedule_enrolment_fk';
  END IF;
  IF NOT public.app_can_write_tuition(v_branch) THEN
    RAISE EXCEPTION 'this role may not change payment schedules at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_schedule_role';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_enrolment_id::text, 0));
  PERFORM 1 FROM public.payment_schedule s
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.status = 'due'
   FOR UPDATE;

  v_stamp := public.app_payment_schedule_stamp(p_enrolment_id);
  IF v_stamp IS DISTINCT FROM p_expected_stamp THEN
    RAISE EXCEPTION 'the payment schedule was changed by someone else; reload it'
      USING ERRCODE = 'serialization_failure', CONSTRAINT = 'payment_schedule_stale';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(v_ids) AS i(id)
              WHERE i.id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.payment_schedule s
                                 WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id
                                   AND s.id = i.id AND s.status = 'due')) THEN
    RAISE EXCEPTION 'a kept instalment must be a due instalment of this enrolment'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_schedule_fk';
  END IF;
  SELECT ep.agreed_price_vnd INTO v_price FROM public.enrolment_price ep
   WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = p_enrolment_id
   ORDER BY ep.revision DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment has no agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_no_price';
  END IF;
  v_total := coalesce((SELECT pg_catalog.sum(a.a) FROM pg_catalog.unnest(v_amounts) AS a(a)), 0)::bigint;
  IF v_total <> v_price THEN
    RAISE EXCEPTION 'the instalments must add up to the agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_sum_mismatch',
            DETAIL = pg_catalog.format('agreed_price_vnd=%s total_vnd=%s', v_price, v_total);
  END IF;

  -- AC3 of #83, with the allocation rule of app_payment_allocation() (0038, #84).
  SELECT coalesce(pg_catalog.sum(p.amount_vnd), 0)::bigint INTO v_paid_total
    FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.enrolment_id = p_enrolment_id AND p.voided_at IS NULL;
  IF v_paid_total < v_total THEN
    IF EXISTS (SELECT 1 FROM public.app_payment_allocation(ARRAY[p_enrolment_id]) a
                WHERE a.paid_vnd > 0 AND NOT (a.payment_schedule_id = ANY (pg_catalog.array_remove(v_ids, NULL)))) THEN
      RAISE EXCEPTION 'an instalment with payments cannot be removed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_paid_removed';
    END IF;
    -- Paid after the save: the paid total spread oldest first over the new list, in order.
    SELECT a.paid_vnd INTO v_paid
      FROM public.app_payment_allocation(ARRAY[p_enrolment_id]) a
      JOIN (SELECT n.id,
                   public.app_payment_allocated(v_paid_total,
                     coalesce(pg_catalog.sum(n.amount) OVER (ORDER BY n.pos
                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::bigint,
                     n.amount) AS paid_after
              FROM unnest(v_ids, v_amounts) WITH ORDINALITY AS n(id, amount, pos)) n
        ON n.id = a.payment_schedule_id
     WHERE n.paid_after < a.paid_vnd
     ORDER BY a.sequence
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'an instalment''s amount cannot go below what was paid on it'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_below_paid',
              DETAIL = pg_catalog.format('paid_vnd=%s', v_paid);
    END IF;
  END IF;

  -- Write. The marker lets payment_schedule_guard accept the rows; it is cleared below (and
  -- reverted with the transaction or savepoint if anything fails).
  PERFORM pg_catalog.set_config('app.payment_schedule_replace', 'on', true);
  UPDATE public.payment_schedule s SET status = 'cancelled', version = s.version + 1
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.status = 'due'
     AND NOT (s.id = ANY (pg_catalog.array_remove(v_ids, NULL)));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  UPDATE public.payment_schedule s SET sequence = (n.pos + 100)::smallint
    FROM pg_catalog.unnest(v_ids) WITH ORDINALITY AS n(id, pos)
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.id = n.id
     AND s.sequence <> n.pos;
  UPDATE public.payment_schedule s
     SET sequence = n.pos::smallint, due_date = n.d, amount_vnd = n.a, version = s.version + 1
    FROM unnest(v_ids, v_dates, v_amounts) WITH ORDINALITY AS n(id, d, a, pos)
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.id = n.id
     AND (s.sequence, s.due_date, s.amount_vnd) IS DISTINCT FROM (n.pos::smallint, n.d, n.a);
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  INSERT INTO public.payment_schedule (tenant_id, branch_id, enrolment_id, sequence, due_date, amount_vnd)
    SELECT v_tenant, v_branch, p_enrolment_id, n.pos::smallint, n.d, n.a
      FROM unnest(v_ids, v_dates, v_amounts) WITH ORDINALITY AS n(id, d, a, pos)
     WHERE n.id IS NULL;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  PERFORM pg_catalog.set_config('app.payment_schedule_replace', 'off', true);

  RETURN QUERY SELECT p_enrolment_id, v_branch, public.app_payment_schedule_stamp(p_enrolment_id), v_n,
                      v_total, v_added, v_changed, v_removed;
END
$function$;

-- 0049's tuition readers (allocation without released_vnd).
DROP FUNCTION IF EXISTS app_payment_allocation(uuid[]);
DROP FUNCTION IF EXISTS app_payment_allocation_rows(uuid[]);
CREATE OR REPLACE FUNCTION public.app_payment_allocation_rows(p_enrolment_ids uuid[])
 RETURNS TABLE(enrolment_id uuid, payment_schedule_id uuid, sequence smallint, due_date date, amount_vnd bigint, paid_vnd bigint, status text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT a.enrolment_id, a.id, a.sequence, a.due_date, a.amount_vnd, a.paid,
         CASE WHEN a.paid >= a.amount_vnd THEN 'paid'
              WHEN a.paid > 0 THEN 'partly_paid'
              ELSE 'unpaid' END
    FROM (SELECT s.enrolment_id, s.id, s.sequence, s.due_date, s.amount_vnd,
                 public.app_payment_allocated(coalesce(pd.paid, 0)::bigint, coalesce(pg_catalog.sum(s.amount_vnd) OVER (
                                     PARTITION BY s.enrolment_id ORDER BY s.sequence, s.id
                                     ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::bigint,
                                   s.amount_vnd) AS paid
            FROM public.enrolment e
            JOIN public.payment_schedule s
              ON s.tenant_id = e.tenant_id AND s.enrolment_id = e.id AND s.status = 'due'
            LEFT JOIN (SELECT p.enrolment_id, pg_catalog.sum(p.amount_vnd) AS paid
                         FROM public.payment p
                        WHERE p.tenant_id = public.app_current_tenant_id()
                          AND p.enrolment_id = ANY (p_enrolment_ids)
                          AND p.voided_at IS NULL
                        GROUP BY p.enrolment_id) pd ON pd.enrolment_id = e.id
           WHERE e.tenant_id = public.app_current_tenant_id()
             AND e.id = ANY (p_enrolment_ids)
             AND public.app_can_read_tuition(e.branch_id)) a
$function$;

REVOKE ALL ON FUNCTION app_payment_allocation_rows(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_payment_allocation_rows(uuid[]) TO iem_app;
CREATE OR REPLACE FUNCTION public.app_payment_allocation(p_enrolment_ids uuid[])
 RETURNS TABLE(enrolment_id uuid, payment_schedule_id uuid, sequence smallint, due_date date, amount_vnd bigint, paid_vnd bigint, status text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT a.enrolment_id, a.payment_schedule_id, a.sequence, a.due_date, a.amount_vnd, a.paid_vnd, a.status
    FROM public.app_payment_allocation_rows(p_enrolment_ids) a
   ORDER BY a.enrolment_id, a.sequence;
END
$function$;

REVOKE ALL ON FUNCTION app_payment_allocation(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_payment_allocation(uuid[]) TO iem_app;
CREATE OR REPLACE FUNCTION public.app_enrolment_next_due(p_enrolment_ids uuid[])
 RETURNS TABLE(enrolment_id uuid, due_date date, open_vnd bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT DISTINCT ON (a.enrolment_id) a.enrolment_id, a.due_date, a.amount_vnd - a.paid_vnd
    FROM public.app_payment_allocation_rows(p_enrolment_ids) a
   WHERE a.status <> 'paid'
   ORDER BY a.enrolment_id, a.sequence
$function$;

CREATE OR REPLACE FUNCTION public.app_tuition_status_rows(p_enrolment_ids uuid[])
 RETURNS TABLE(enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, paid_vnd bigint, balance_vnd bigint, status text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT e.id, e.branch_id, pr.agreed_price_vnd, coalesce(pd.paid, 0)::bigint,
         pr.agreed_price_vnd - coalesce(pd.paid, 0)::bigint,
         CASE WHEN pr.agreed_price_vnd IS NULL THEN 'no_price'
              WHEN coalesce(pd.paid, 0) >= pr.agreed_price_vnd THEN 'paid'
              WHEN coalesce(pd.paid, 0) > 0 THEN 'partly_paid'
              ELSE 'unpaid' END
    FROM public.enrolment e
    LEFT JOIN (SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
                 FROM public.enrolment_price ep
                WHERE ep.tenant_id = public.app_current_tenant_id()
                  AND ep.enrolment_id = ANY (p_enrolment_ids)
                ORDER BY ep.enrolment_id, ep.revision DESC) pr ON pr.enrolment_id = e.id
    LEFT JOIN (SELECT p.enrolment_id, pg_catalog.sum(p.amount_vnd) AS paid
                 FROM public.payment p
                WHERE p.tenant_id = public.app_current_tenant_id()
                  AND p.enrolment_id = ANY (p_enrolment_ids)
                  AND p.voided_at IS NULL
                GROUP BY p.enrolment_id) pd ON pd.enrolment_id = e.id
   WHERE e.tenant_id = public.app_current_tenant_id()
     AND e.id = ANY (p_enrolment_ids)
     AND public.app_can_read_tuition(e.branch_id)
$function$;

-- 0049's commission guard and audit category.
CREATE OR REPLACE FUNCTION public.commission_accrual_job_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.processed_at := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.payment_id, NEW.event, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.payment_id, OLD.event, OLD.created_at) THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.app_audit_action_category(p_action text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'registration_form.printed')
             THEN 'tuition'
         END $function$;

-- commission_accrual_job back to payments only.
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_subject_check";
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_event_check";
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_tenant_refund_event_key";
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT IF EXISTS "commission_accrual_job_refund_fk";
ALTER TABLE "commission_accrual_job" DROP COLUMN IF EXISTS "refund_id";
ALTER TABLE "commission_accrual_job" ALTER COLUMN "payment_id" SET NOT NULL;
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_event_check" CHECK ("commission_accrual_job"."event" in ('payment_recorded', 'payment_voided'));

-- The new tables (their policies, triggers and indexes go with them), then the new functions.
DROP TABLE IF EXISTS "follow_up_task";
DROP TABLE IF EXISTS "pause";
DROP TABLE IF EXISTS "transfer_amount";
DROP TABLE IF EXISTS "transfer";
DROP TABLE IF EXISTS "refund";
DROP FUNCTION IF EXISTS app_can_see_follow_up(p_branch_id uuid, p_assigned_user_id uuid, p_write boolean);
DROP FUNCTION IF EXISTS app_follow_up_assignable(p_user_id uuid, p_branch_id uuid);
DROP FUNCTION IF EXISTS app_decide_refund(p_refund_id uuid, p_approve boolean, p_method text, p_paid_at timestamp with time zone, p_note text);
DROP FUNCTION IF EXISTS app_enrolment_end(p_enrolment_id uuid, p_from date);
DROP FUNCTION IF EXISTS app_enrolment_ended_here(p_enrolment_id uuid);
DROP FUNCTION IF EXISTS app_enrolment_money_rows(p_enrolment_ids uuid[]);
DROP FUNCTION IF EXISTS app_enrolment_paused_on(p_enrolment_id uuid, p_on date);
DROP FUNCTION IF EXISTS app_follow_up_overdue_sync(p_as_of date);
DROP FUNCTION IF EXISTS app_portal_student_instalments(p_portal_account_id uuid, p_student_id uuid);
DROP FUNCTION IF EXISTS app_portal_student_payments(p_portal_account_id uuid, p_student_id uuid);
DROP FUNCTION IF EXISTS app_portal_student_tuition(p_portal_account_id uuid, p_student_id uuid);
DROP FUNCTION IF EXISTS app_portal_students_see_payments();
DROP FUNCTION IF EXISTS app_portal_tuition_allowed(p_portal_account_id uuid, p_student_id uuid);
DROP FUNCTION IF EXISTS app_refund_approval_required();
DROP FUNCTION IF EXISTS app_refund_allow_self_approval();
DROP FUNCTION IF EXISTS app_refund_approve(p_refund_id uuid, p_method text, p_paid_at timestamp with time zone, p_note text);
DROP FUNCTION IF EXISTS app_request_refund(p_enrolment_id uuid, p_amount_vnd bigint, p_price_released_vnd bigint, p_sessions_returned integer, p_ends_enrolment boolean, p_effective_on date, p_reason text, p_method text, p_paid_at timestamp with time zone, p_idempotency_key uuid);
DROP FUNCTION IF EXISTS app_transfer_enrolment(p_from_enrolment_id uuid, p_to_course_id uuid, p_to_branch_id uuid, p_transfer_on date, p_start_date date, p_sessions_purchased integer, p_agreed_price_vnd bigint, p_salesperson_user_id uuid, p_amount_carried_vnd bigint, p_price_released_vnd bigint, p_sessions_carried integer, p_reason text, p_idempotency_key uuid);
DROP FUNCTION IF EXISTS app_tuition_breakdown(p_enrolment_ids uuid[]);
DROP FUNCTION IF EXISTS app_tuition_definer_read();
DROP FUNCTION IF EXISTS app_tuition_overdue(p_enrolment_ids uuid[], p_as_of date);
DROP FUNCTION IF EXISTS app_tuition_overdue_rows(p_enrolment_ids uuid[], p_as_of date);
DROP FUNCTION IF EXISTS follow_up_task_guard();
DROP FUNCTION IF EXISTS pause_guard();
DROP FUNCTION IF EXISTS pause_stamp();
DROP FUNCTION IF EXISTS refund_guard();

-- 0049's audit action list.
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed'));
