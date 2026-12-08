-- Earned tuition (issue #124; architecture.md §4 "earned tuition"). One access helper, one invoker
-- reader, and the transfer date repeated on transfer_amount (below). The reader returns, per
-- enrolment, the inputs of the earned-tuition rule as of two dates (the day before the period and
-- its last day); the rule itself (price per session x sessions used, or price per day x days
-- accrued, the caps and the shared rounding of defaults row 33) is pure TypeScript in
-- src/modules/records, so its edge cases are unit tested without a database (#124 AC5) and a
-- rounding setting never needs a migration.
--
-- Who: the owner, branch managers and accountants of the enrolment's branch (issue #124 "roles
-- allowed"). Sales are refused although they read tuition rows: finance totals are not theirs
-- (#124 "roles denied", roles.md "Typical use"); HR, teachers, the portal and the system actor
-- are refused too (42501 earned_tuition_role). The same roles are `finance_reports` in
-- src/lib/permissions/map.ts; tests/db/earned-tuition.test.ts keeps the two in agreement.
--
-- Rollback: drizzle/down/0052_earned_tuition.sql (restores 0050's app_transfer_enrolment and FK,
-- drops the column, the unique key and both functions; transfer_amount.transfer_on is a copy of
-- transfer.transfer_on, so nothing is lost).

-- ===== 1. transfer_amount.transfer_on ===========================================================
-- `transfer` is readable at the OLD branch only (0050 tenant_branch_isolation on branch_id), so a
-- reader joining transfer_amount to transfer loses the 'in' row for a user who holds only the new
-- branch (PR #253 review: the new branch's accountant saw 0 carried in). The date the money moves
-- is therefore stored on each amount row; transfer_amount_transfer_fk now covers it, so it always
-- equals transfer.transfer_on (the FK target is transfer_tenant_id_transfer_on_key). Widening the
-- `transfer` policy to to_branch_id was not chosen: every branch-scoped table is visible by its
-- own branch_id only, and tests/db/branch-isolation.test.ts holds every table to that.
ALTER TABLE "transfer_amount" DROP CONSTRAINT "transfer_amount_transfer_fk";
--> statement-breakpoint
ALTER TABLE "transfer_amount" ADD COLUMN "transfer_on" date;
--> statement-breakpoint
ALTER TABLE "transfer" ADD CONSTRAINT "transfer_tenant_id_transfer_on_key" UNIQUE("tenant_id","id","transfer_on");
--> statement-breakpoint
-- Backfill (FORCE RLS lifted for the owner in the migration's transaction only, as in 0015; the
-- append-only UPDATE policy of transfer_amount is a row policy and is lifted with it).
ALTER TABLE "transfer_amount" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "transfer" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE public.transfer_amount ta
   SET transfer_on = t.transfer_on
  FROM public.transfer t
 WHERE t.tenant_id = ta.tenant_id AND t.id = ta.transfer_id;
--> statement-breakpoint
ALTER TABLE "transfer" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "transfer_amount" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "transfer_amount" ALTER COLUMN "transfer_on" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "transfer_amount" ADD CONSTRAINT "transfer_amount_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id","transfer_on") REFERENCES "public"."transfer"("tenant_id","id","transfer_on") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- The only writer of transfer_amount: as 0050, plus transfer_on on both amount rows (same
-- signature, privileges kept by CREATE OR REPLACE).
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
  IF p_amount_carried_vnd > GREATEST(coalesce(v_m.paid_vnd, 0), 0) THEN
    RAISE EXCEPTION 'a transfer cannot carry more than was paid'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_carried_exceeds_paid',
            DETAIL = pg_catalog.format('paid_vnd=%s', coalesce(v_m.paid_vnd, 0));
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
--> statement-breakpoint

-- ===== 2. Earned tuition ========================================================================
-- Finance reports (earned tuition now; the monthly finance reports and the owner dashboard's money
-- block later): the tuition roles without sales, at the caller's branches.
CREATE FUNCTION app_can_read_finance(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                       AND public.app_branch_allowed(p_branch_id)
                       AND public.app_current_role() IN ('owner', 'branch_manager', 'accountant'), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_read_finance(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_finance(uuid) TO iem_app;
--> statement-breakpoint

-- Inputs of earned tuition for the period [p_from, p_to] (tenant calendar dates, both included).
-- "open" = as of the end of p_from - 1, "close" = as of the end of p_to; figures are cumulative
-- from the enrolment's start, so the TypeScript rule computes earned at both ends and the period's
-- earned is their difference (sums over consecutive periods equal the cumulative figure).
--
-- Rows: every enrolment (any status) of p_branch_ids (NULL = every branch of the context) that the
-- caller may read as finance (app_can_read_finance) and that starts on or before p_to, or starts
-- later but holds money or released price at either date (a course paid before it starts is
-- received, not earned: PR #253 review). A branch outside the context returns nothing; the
-- service refuses an explicitly named foreign branch first (requireBranchAccess). The service
-- drops rows with nothing to show.
--
-- Columns:
-- * billing_unit, start_date; agreed_price_vnd = the current agreed price (highest revision; NULL
--   = unknown price, the rule returns no figure). Figures for past periods follow later changes
--   (price revision, a voided payment, attendance corrected late): there is no period close yet.
-- * sessions_purchased (courses sold by sessions) = enrolment.sessions_purchased, else the
--   course's session count (defaults row 29). period_days (courses sold by months) = days from
--   start_date to start_date + month_count months (Postgres month arithmetic: Jan 31 + 1 month =
--   Feb 28/29), the length of the planned period; enrolment.end_date is not used, because a refund
--   or transfer rewrites it (app_enrolment_end).
-- * pauses = the active pauses, [{"startsOn": "YYYY-MM-DD", "endsOn": "YYYY-MM-DD"}, ...] by
--   start; cancelled pauses are left out.
-- * end_on, end_reason: the first day nothing more is earned: the effective date of an approved
--   refund that ends the enrolment ('refund'), or the transfer date of a transfer away from it
--   ('transfer'); the earlier one when both exist. NULL = no end event.
-- * attended_open / attended_close: attendance marks present, late or absent (unexcused) of the
--   enrolment, in any of its class places (regular now, make-up places later), on sessions that
--   are not cancelled, with the session's local date <= the as-of date and < end_on (defaults
--   row 29). Excused absences do not count.
-- * expired_credits_open / expired_credits_close: make-up credits of the enrolment that expired
--   unused by the as-of date and before end_on (defaults rows 5 and 29). Always 0 until slice B's
--   makeup_credit table exists; the migration that creates it replaces this function with the
--   count (same signature), so the TypeScript rule needs no change.
-- * paid_open_vnd / paid_close_vnd: the money rule of 0050 as of the date: payments not voided with
--   a local payment date <= as-of, minus approved refunds paid back by then (refund.paid_at), minus
--   money carried out and plus money carried in by transfers dated by then (transfer_amount.
--   transfer_on: the 'in' row is at the new branch, where `transfer` itself is not readable).
-- * released_open_vnd / released_close_vnd: price released by those refunds and transfers by then.
--
-- Errors: 42501 earned_tuition_role (not owner, branch manager or accountant, or not a signed-in
-- user); 22023 earned_tuition_filter (a NULL date, p_from > p_to, a NULL branch id, more than
-- 1000 branches).
CREATE FUNCTION app_earned_tuition_inputs(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
                 enrolment_status text, billing_unit text, start_date date,
                 agreed_price_vnd bigint, sessions_purchased integer, period_days integer,
                 pauses jsonb, end_on date, end_reason text,
                 attended_open integer, attended_close integer,
                 expired_credits_open integer, expired_credits_close integer,
                 paid_open_vnd bigint, paid_close_vnd bigint,
                 released_open_vnd bigint, released_close_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_open date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a period needs both dates in order, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_open := p_from - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH en AS (
    SELECT e.id, e.branch_id, e.student_id, e.course_id, e.status, c.billing_unit, e.start_date,
           CASE WHEN c.billing_unit = 'sessions'
                THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS sessions_purchased,
           CASE WHEN c.billing_unit = 'months'
                THEN ((e.start_date + pg_catalog.make_interval(months => c.month_count::integer))::date
                      - e.start_date) END AS period_days
      FROM public.enrolment e
      JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant
       AND (p_branch_ids IS NULL OR e.branch_id = ANY (p_branch_ids))
       AND public.app_can_read_finance(e.branch_id)
  ),
  ids AS (
    SELECT coalesce(pg_catalog.array_agg(en.id), '{}'::uuid[]) AS a FROM en
  ),
  pr AS (
    SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
      FROM public.enrolment_price ep, ids
     WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = ANY (ids.a)
     ORDER BY ep.enrolment_id, ep.revision DESC
  ),
  ev AS (
    SELECT DISTINCT ON (x.enrolment_id) x.enrolment_id, x.end_on, x.end_reason
      FROM (SELECT r.enrolment_id, r.effective_on AS end_on, 'refund'::text AS end_reason
              FROM public.refund r, ids
             WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a)
               AND r.status = 'approved' AND r.ends_enrolment
            UNION ALL
            SELECT t.from_enrolment_id, t.transfer_on, 'transfer'::text
              FROM public.transfer t, ids
             WHERE t.tenant_id = v_tenant AND t.from_enrolment_id = ANY (ids.a)) x
     ORDER BY x.enrolment_id, x.end_on, x.end_reason
  ),
  att AS (
    SELECT ce.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE s.local_day <= v_open)::integer AS attended_open,
           pg_catalog.count(*)::integer AS attended_close
      FROM public.attendance a
      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
      JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
      CROSS JOIN LATERAL (SELECT (cs.starts_at AT TIME ZONE v_tz)::date AS local_day) s
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = ce.enrolment_id
     WHERE a.tenant_id = v_tenant
       AND ce.tenant_id = v_tenant AND ce.enrolment_id = ANY (ids.a)
       AND a.status IN ('present', 'late', 'absent')
       AND cs.status <> 'cancelled'
       AND s.local_day <= p_to
       AND (ev.end_on IS NULL OR s.local_day < ev.end_on)
     GROUP BY ce.enrolment_id
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd AS (
    SELECT p.enrolment_id,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
     GROUP BY p.enrolment_id
  ),
  rf AS (
    SELECT r.enrolment_id,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_released,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_released
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
     GROUP BY r.enrolment_id
  ),
  -- No join to `transfer`: it is visible at the old branch only (section 1).
  tr AS (
    SELECT ta.enrolment_id,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= v_open) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= p_to) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= v_open) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= p_to) AS close_released
      FROM public.transfer_amount ta, ids
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id
  ),
  m AS (
    SELECT en.id,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      LEFT JOIN pd ON pd.enrolment_id = en.id
      LEFT JOIN rf ON rf.enrolment_id = en.id
      LEFT JOIN tr ON tr.enrolment_id = en.id
  )
  SELECT en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         0, 0,
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= p_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY en.branch_id, en.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_earned_tuition_inputs(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_earned_tuition_inputs(uuid[], date, date) TO iem_app;
