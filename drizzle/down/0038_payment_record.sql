-- Rollback of 0038_payment_record. Applied by `pnpm db:rollback` as the owner role.
-- Restores 0036's six-argument app_record_payment, payment_schedule_guard and
-- app_replace_payment_schedule, and 0032's payment_guard and app_void_payment; drops
-- app_payment_allocation, app_payment_allocated, app_payment_backdate_note_days and the
-- payment.note column. Payments recorded under 0038 name no instalment, which is a valid 0032/0036 row (they then count for
-- the enrolment's balance but for no instalment). Refuses while any payment has a note: a note
-- is part of a money record and is never dropped by a rollback (export and decide by hand).
-- FORCE RLS applies to the owner too; lifted for the check.
ALTER TABLE "payment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "payment" WHERE "note" IS NOT NULL) THEN
    RAISE EXCEPTION 'payments with a note exist; they cannot be rolled back past 0038';
  END IF;
END $$;
ALTER TABLE "payment" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_record_payment(uuid, bigint, text, timestamptz, text, boolean, uuid);
DROP FUNCTION IF EXISTS app_payment_backdate_note_days();

-- 0036's app_record_payment, verbatim.
CREATE FUNCTION app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text,
                                   p_paid_at timestamptz, p_payment_schedule_id uuid,
                                   p_idempotency_key uuid)
  RETURNS TABLE (payment_id uuid, receipt_id uuid, receipt_number text, branch_id uuid, replayed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_existing public.payment%ROWTYPE;
  v_branch uuid;
  v_schedule_status text;
  v_now timestamptz := pg_catalog.now();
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

  SELECT * INTO v_existing FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.enrolment_id, v_existing.amount_vnd, v_existing.method, v_existing.paid_at,
        v_existing.payment_schedule_id, v_existing.recorded_by)
       IS NOT DISTINCT FROM (p_enrolment_id, p_amount_vnd, p_method, p_paid_at, p_payment_schedule_id, v_user) THEN
      RETURN QUERY SELECT v_existing.id, r.id, r.receipt_number, v_existing.branch_id, true
                     FROM public.receipt r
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
  IF p_payment_schedule_id IS NOT NULL THEN
    -- FOR SHARE: a schedule save (FOR UPDATE on the enrolment's due rows) waits for this payment,
    -- or this payment waits for the save and then sees the saved schedule.
    SELECT s.status INTO v_schedule_status FROM public.payment_schedule s
     WHERE s.tenant_id = v_tenant AND s.id = p_payment_schedule_id AND s.enrolment_id = p_enrolment_id
     FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the instalment must belong to the payment''s enrolment'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_schedule_fk';
    END IF;
    IF v_schedule_status <> 'due' THEN
      RAISE EXCEPTION 'the instalment was cancelled'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_cancelled';
    END IF;
    -- AC4 (#83): the schedule must still add up to the current agreed price.
    IF (SELECT coalesce(pg_catalog.sum(s.amount_vnd), 0) FROM public.payment_schedule s
         WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.status = 'due')
       IS DISTINCT FROM
       (SELECT ep.agreed_price_vnd FROM public.enrolment_price ep
         WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = p_enrolment_id
         ORDER BY ep.revision DESC LIMIT 1) THEN
      RAISE EXCEPTION 'the payment schedule no longer matches the agreed price; adjust it first'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_mismatch';
    END IF;
  END IF;

  INSERT INTO public.payment (tenant_id, branch_id, enrolment_id, payment_schedule_id, amount_vnd,
                              method, paid_at, recorded_by, idempotency_key)
    VALUES (v_tenant, v_branch, p_enrolment_id, p_payment_schedule_id, p_amount_vnd,
            p_method, p_paid_at, v_user, p_idempotency_key)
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
  RETURN QUERY SELECT v_payment, v_receipt, v_number, v_branch, false;
END
$$;
REVOKE ALL ON FUNCTION app_record_payment(uuid, bigint, text, timestamptz, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_record_payment(uuid, bigint, text, timestamptz, uuid, uuid) TO iem_app;

-- 0032's app_void_payment, verbatim (grants unchanged by CREATE OR REPLACE).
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

-- 0036's app_replace_payment_schedule, verbatim (grants unchanged).
CREATE OR REPLACE FUNCTION app_replace_payment_schedule(p_enrolment_id uuid, p_expected_stamp text, p_instalments jsonb)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, schedule_stamp text, instalment_count integer,
                 total_vnd bigint, added integer, changed integer, removed integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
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
$$;

-- 0036's payment_schedule_guard, verbatim.
CREATE OR REPLACE FUNCTION payment_schedule_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_paid bigint;
BEGIN
  IF pg_catalog.current_setting('app.payment_schedule_replace', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'instalments are written only by app_replace_payment_schedule()'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_schedule_writer';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'due' THEN
      RAISE EXCEPTION 'a new instalment is due'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_status_transition';
    END IF;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'an instalment stays on its enrolment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'due' AND NEW.status = 'cancelled') THEN
    RAISE EXCEPTION 'an instalment only moves from due to cancelled'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_status_transition';
  END IF;
  IF (NEW.sequence, NEW.due_date, NEW.amount_vnd) IS DISTINCT FROM (OLD.sequence, OLD.due_date, OLD.amount_vnd)
     AND NOT (OLD.status = 'due' AND NEW.status = 'due') THEN
    RAISE EXCEPTION 'only a due instalment changes its date, amount or position'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_immutable';
  END IF;
  IF (OLD.status = 'due' AND NEW.status = 'cancelled') OR NEW.amount_vnd < OLD.amount_vnd THEN
    SELECT coalesce(pg_catalog.sum(p.amount_vnd), 0)::bigint INTO v_paid
      FROM public.payment p
     WHERE p.tenant_id = OLD.tenant_id AND p.payment_schedule_id = OLD.id AND p.voided_at IS NULL;
    IF NEW.status = 'cancelled' AND v_paid > 0 THEN
      RAISE EXCEPTION 'an instalment with payments cannot be removed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_paid_removed';
    END IF;
    IF NEW.amount_vnd < OLD.amount_vnd AND NEW.amount_vnd < v_paid THEN
      RAISE EXCEPTION 'an instalment''s amount cannot go below what was paid on it'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_below_paid',
              DETAIL = pg_catalog.format('paid_vnd=%s', v_paid);
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP FUNCTION IF EXISTS app_payment_allocation(uuid[]);
DROP FUNCTION IF EXISTS app_payment_allocated(bigint, bigint, bigint);

-- 0032's payment_guard, verbatim.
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
      NEW.created_at, NEW.last_write_xact)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.payment_schedule_id,
      OLD.amount_vnd, OLD.method, OLD.paid_at, OLD.recorded_by, OLD.idempotency_key,
      OLD.created_at, OLD.last_write_xact) THEN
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

ALTER TABLE "payment" DROP CONSTRAINT IF EXISTS "payment_note_check";
ALTER TABLE "payment" DROP COLUMN IF EXISTS "note";
