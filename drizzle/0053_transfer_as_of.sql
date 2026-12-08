-- Transfers as of their date (issue #122; review of PR #253, comment on #122). No table change:
-- one invoker reader and app_transfer_enrolment replaced (same signature, privileges kept by
-- CREATE OR REPLACE).
--
-- 0050 checked the money carried against what is paid NOW, so a transfer dated in the past could
-- carry out a payment made after its date. Now:
-- * carried <= app_transfer_carry_limit(enrolment, transfer_on): the money held as of the transfer
--   date, by the as-of rule of app_earned_tuition_inputs (0052): payments not voided by their
--   payment date, approved refunds by the date the money was paid back, money carried in and out
--   by transfer_amount.transfer_on, all in the tenant's time zone; and never more than the money
--   held on any LATER date, so the enrolment's paid figure is never below zero from the transfer
--   date on (a refund paid back after the transfer date counts against it too). Never below 0.
--   NULL when the caller cannot read the enrolment's tuition (row security, as
--   app_enrolment_money_rows);
-- * released <= due now (unchanged): released price only accumulates, so due now is the least
--   due on any date from the transfer date on;
-- * the transfer date is from 2000-01-01 and not later than today in the tenant's time zone
--   (23514 transfer_on_check, DETAIL today=; defaults row 134). Back-dating is allowed.
--
-- The reader is also the #122 form's cap and proposal input (EXECUTE for iem_app), so the screen
-- and the database agree on one figure.
--
-- Rollback: drizzle/down/0053_transfer_as_of.sql restores 0052's app_transfer_enrolment verbatim
-- and drops the reader (nothing stored).
CREATE FUNCTION app_transfer_carry_limit(p_enrolment_id uuid, p_transfer_on date) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  WITH e AS (
    SELECT en.id, t.time_zone AS tz
      FROM public.enrolment en
      JOIN public.tenant t ON t.id = en.tenant_id
     WHERE en.tenant_id = public.app_current_tenant_id() AND en.id = p_enrolment_id
       AND p_transfer_on IS NOT NULL
       AND public.app_can_read_tuition(en.branch_id)
  ),
  ev AS (
    SELECT (p.paid_at AT TIME ZONE e.tz)::date AS day, p.amount_vnd AS delta
      FROM public.payment p, e
     WHERE p.tenant_id = public.app_current_tenant_id() AND p.enrolment_id = e.id AND p.voided_at IS NULL
    UNION ALL
    SELECT (r.paid_at AT TIME ZONE e.tz)::date, -r.amount_vnd
      FROM public.refund r, e
     WHERE r.tenant_id = public.app_current_tenant_id() AND r.enrolment_id = e.id AND r.status = 'approved'
    UNION ALL
    SELECT ta.transfer_on, CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END
      FROM public.transfer_amount ta, e
     WHERE ta.tenant_id = public.app_current_tenant_id() AND ta.enrolment_id = e.id
  ),
  daily AS (
    SELECT ev.day, pg_catalog.sum(ev.delta) AS delta FROM ev GROUP BY ev.day
  ),
  running AS (
    SELECT d.day, pg_catalog.sum(d.delta) OVER (ORDER BY d.day) AS paid FROM daily d
  )
  SELECT GREATEST(LEAST((SELECT coalesce(pg_catalog.sum(d.delta), 0) FROM daily d WHERE d.day <= p_transfer_on),
                        (SELECT pg_catalog.min(r.paid) FROM running r WHERE r.day > p_transfer_on)),
                  0)::bigint
    FROM e
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_transfer_carry_limit(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_transfer_carry_limit(uuid, date) TO iem_app;
--> statement-breakpoint
-- The only writer of transfers: as 0052, plus the date check and the carry limit (marked 0053).
CREATE OR REPLACE FUNCTION app_transfer_enrolment(p_from_enrolment_id uuid, p_to_course_id uuid, p_to_branch_id uuid,
                                       p_transfer_on date, p_start_date date, p_sessions_purchased integer,
                                       p_agreed_price_vnd bigint, p_salesperson_user_id uuid,
                                       p_amount_carried_vnd bigint, p_price_released_vnd bigint,
                                       p_sessions_carried integer, p_reason text, p_idempotency_key uuid)
  RETURNS TABLE (transfer_id uuid, to_enrolment_id uuid, kind text, branch_id uuid, to_branch_id uuid,
                 replayed boolean, from_balance_vnd bigint, to_balance_vnd bigint)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_reason text := NULLIF(pg_catalog.btrim(p_reason), '');
  v_t public.transfer%ROWTYPE;
  v_e public.enrolment%ROWTYPE;
  v_to_branch uuid;
  v_kind text;
  v_student_branch uuid;
  v_course public.course%ROWTYPE;
  v_sessions integer;
  v_fee bigint;
  v_agreed bigint;
  v_m record;
  v_new uuid;
  v_transfer uuid;
  v_same boolean;
  v_today date;
  v_cap bigint;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role IN ('owner', 'branch_manager'), false) THEN
    RAISE EXCEPTION 'transfers are made by the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'transfer_role';
  END IF;
  IF p_from_enrolment_id IS NULL OR p_to_course_id IS NULL OR p_transfer_on IS NULL OR p_start_date IS NULL
     OR p_amount_carried_vnd IS NULL OR p_price_released_vnd IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'enrolment, course, dates, amounts and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_carried_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount carried must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_amount_amount_vnd_check';
  END IF;
  IF p_price_released_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the price released must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_amount_price_released_vnd_check';
  END IF;
  IF p_agreed_price_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the agreed price must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_price_agreed_price_vnd_check';
  END IF;
  IF p_sessions_carried NOT BETWEEN 0 AND 32767 THEN
    RAISE EXCEPTION 'sessions carried must be 0 or more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_sessions_carried_check';
  END IF;
  IF p_sessions_purchased NOT BETWEEN 1 AND 32767 THEN
    RAISE EXCEPTION 'sessions purchased must be 1 or more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_sessions_purchased_check';
  END IF;
  IF pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'a reason is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_reason_check';
  END IF;
  -- 0053: no future date (defaults row 134). A replay passes: its date was not later than the
  -- day it was first made.
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today FROM public.tenant t WHERE t.id = v_tenant;
  IF p_transfer_on < DATE '2000-01-01' OR p_transfer_on > v_today THEN
    RAISE EXCEPTION 'the transfer date must be from 2000 and not later than today'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_on_check',
            DETAIL = pg_catalog.format('today=%s', v_today);
  END IF;

  SELECT * INTO v_t FROM public.transfer t WHERE t.tenant_id = v_tenant AND t.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT (v_t.from_enrolment_id, v_t.transfer_on, v_t.sessions_carried::integer, v_t.reason, v_t.created_by,
            e.course_id, e.branch_id, e.start_date, o.amount_vnd, o.price_released_vnd)
           IS NOT DISTINCT FROM
           (p_from_enrolment_id, p_transfer_on, p_sessions_carried, v_reason, v_user,
            p_to_course_id, coalesce(p_to_branch_id, v_t.branch_id), p_start_date, p_amount_carried_vnd,
            p_price_released_vnd)
      INTO v_same
      FROM public.enrolment e
      LEFT JOIN public.transfer_amount o
        ON o.tenant_id = v_tenant AND o.transfer_id = v_t.id AND o.direction = 'out'
     WHERE e.tenant_id = v_tenant AND e.id = v_t.to_enrolment_id;
    IF coalesce(v_same, false) THEN
      RETURN QUERY SELECT v_t.id, v_t.to_enrolment_id, v_t.kind, v_t.branch_id, v_t.to_branch_id, true,
                          (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_t.from_enrolment_id]) m),
                          (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_t.to_enrolment_id]) m);
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another transfer'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'transfer_idempotency_mismatch';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_from_enrolment_id::text, 0));
  SELECT * INTO v_e FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_from_enrolment_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'enrolment not found' USING ERRCODE = 'no_data_found', CONSTRAINT = 'transfer_enrolment_not_found';
  END IF;
  v_to_branch := coalesce(p_to_branch_id, v_e.branch_id);
  v_kind := CASE WHEN v_to_branch = v_e.branch_id THEN 'course' ELSE 'branch' END;
  IF NOT public.app_branch_allowed(v_e.branch_id) OR NOT public.app_branch_allowed(v_to_branch) THEN
    RAISE EXCEPTION 'a transfer needs rights at both branches'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'transfer_role';
  END IF;
  IF v_e.status <> 'active' THEN
    RAISE EXCEPTION 'only an active enrolment can be transferred'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_enrolment_not_active';
  END IF;
  IF v_kind = 'course' AND p_to_course_id = v_e.course_id THEN
    RAISE EXCEPTION 'a transfer changes the course or the branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_unchanged';
  END IF;
  SELECT * INTO v_course FROM public.course c WHERE c.tenant_id = v_tenant AND c.id = p_to_course_id;
  IF NOT FOUND OR v_course.status <> 'active'
     OR NOT EXISTS (SELECT 1 FROM public.course_branch cb
                     WHERE cb.tenant_id = v_tenant AND cb.course_id = p_to_course_id AND cb.branch_id = v_to_branch) THEN
    RAISE EXCEPTION 'the course is not offered at the new branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_course_not_offered';
  END IF;
  IF v_course.billing_unit = 'sessions' THEN
    v_sessions := coalesce(p_sessions_purchased, v_course.session_count);
  ELSIF p_sessions_purchased IS NOT NULL THEN
    RAISE EXCEPTION 'courses sold by months have no sessions purchased'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_sessions_purchased_check';
  END IF;

  SELECT m.paid_vnd, m.due_vnd INTO v_m FROM public.app_enrolment_money_rows(ARRAY[p_from_enrolment_id]) m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this role may not transfer tuition at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'transfer_role';
  END IF;
  -- 0053: money paid as of the transfer date, and never more than is held on any later date
  -- (app_transfer_carry_limit), instead of what is paid now. The release check stays on what is
  -- owed now: the released part only grows, so what is owed now is the least it is owed on any
  -- date from the transfer date on.
  v_cap := coalesce(public.app_transfer_carry_limit(p_from_enrolment_id, p_transfer_on), 0);
  IF p_amount_carried_vnd > v_cap THEN
    RAISE EXCEPTION 'a transfer cannot carry more than was paid by its date'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_carried_exceeds_paid',
            DETAIL = pg_catalog.format('paid_vnd=%s', v_cap);
  END IF;
  IF p_price_released_vnd > 0 AND (v_m.due_vnd IS NULL OR p_price_released_vnd > v_m.due_vnd) THEN
    RAISE EXCEPTION 'a transfer cannot release more than is still owed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_release_exceeds_due',
            DETAIL = pg_catalog.format('due_vnd=%s', coalesce(v_m.due_vnd::text, ''));
  END IF;

  SELECT s.branch_id INTO v_student_branch FROM public.student s
   WHERE s.tenant_id = v_tenant AND s.id = v_e.student_id FOR NO KEY UPDATE;
  IF v_student_branch IS DISTINCT FROM v_e.branch_id THEN
    RAISE EXCEPTION 'the student is no longer at this enrolment''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_student_branch';
  END IF;
  IF v_kind = 'branch' THEN
    IF EXISTS (SELECT 1 FROM public.enrolment o
                WHERE o.tenant_id = v_tenant AND o.student_id = v_e.student_id AND o.branch_id = v_e.branch_id
                  AND o.status = 'active' AND o.id <> v_e.id) THEN
      RAISE EXCEPTION 'the student has other active enrolments at this branch; transfer or end them first'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_other_active_enrolments';
    END IF;
    UPDATE public.student s SET branch_id = v_to_branch WHERE s.tenant_id = v_tenant AND s.id = v_e.student_id;
  END IF;

  INSERT INTO public.enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status,
                                salesperson_user_id, source)
  VALUES (v_tenant, v_to_branch, v_e.student_id, p_to_course_id, p_start_date, v_sessions, 'active',
          p_salesperson_user_id, 'manual')
  RETURNING id INTO v_new;
  SELECT f.fee_vnd INTO v_fee FROM public.course_fee f
   WHERE f.tenant_id = v_tenant AND f.course_id = p_to_course_id AND f.branch_id = v_to_branch;
  v_agreed := coalesce(p_agreed_price_vnd, v_fee);
  IF v_agreed IS NULL THEN
    RAISE EXCEPTION 'the course has no fee at the new branch; the owner gives the agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_price_required';
  END IF;
  INSERT INTO public.enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd,
                                      created_by)
  VALUES (v_tenant, v_to_branch, v_new, 1, v_fee, v_agreed, v_user);

  INSERT INTO public.transfer (tenant_id, branch_id, to_branch_id, from_enrolment_id, to_enrolment_id, kind,
                               transfer_on, sessions_carried, reason, created_by, idempotency_key)
  VALUES (v_tenant, v_e.branch_id, v_to_branch, v_e.id, v_new, v_kind, p_transfer_on, p_sessions_carried,
          v_reason, v_user, p_idempotency_key)
  RETURNING id INTO v_transfer;
  INSERT INTO public.transfer_amount (tenant_id, branch_id, transfer_id, transfer_on, enrolment_id, direction,
                                      amount_vnd, price_released_vnd)
  VALUES (v_tenant, v_e.branch_id, v_transfer, p_transfer_on, v_e.id, 'out', p_amount_carried_vnd, p_price_released_vnd),
         (v_tenant, v_to_branch, v_transfer, p_transfer_on, v_new, 'in', p_amount_carried_vnd, 0);

  PERFORM public.app_enrolment_end(v_e.id, p_transfer_on);

  RETURN QUERY SELECT v_transfer, v_new, v_kind, v_e.branch_id, v_to_branch, false,
                      (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_e.id]) m),
                      (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_new]) m);
END
$$;
