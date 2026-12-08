-- Earned tuition (issue #124; architecture.md §4 "earned tuition"). No table, column or index
-- change: one access helper and one invoker reader. The reader returns, per enrolment, the inputs
-- of the earned-tuition rule as of two dates (the day before the period and its last day); the
-- rule itself (price per session x sessions used, or price per day x days accrued, the caps and
-- the shared rounding of defaults row 33) is pure TypeScript in src/modules/records, so its edge
-- cases are unit tested without a database (#124 AC5) and a rounding setting never needs a
-- migration.
--
-- Who: the owner, branch managers and accountants of the enrolment's branch (issue #124 "roles
-- allowed"). Sales are refused although they read tuition rows: finance totals are not theirs
-- (#124 "roles denied", roles.md "Typical use"); HR, teachers, the portal and the system actor
-- are refused too (42501 earned_tuition_role). The same roles are `finance_reports` in
-- src/lib/permissions/map.ts; tests/db/earned-tuition.test.ts keeps the two in agreement.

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
-- caller may read as finance (app_can_read_finance) and that starts on or before p_to. A branch
-- outside the context returns nothing; the service refuses an explicitly named foreign branch
-- first (requireBranchAccess). The service drops rows with nothing to show.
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
--   money carried out and plus money carried in by transfers dated by then (transfer.transfer_on).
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
       AND e.start_date <= p_to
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
  tr AS (
    SELECT ta.enrolment_id,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE t.transfer_on <= v_open) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE t.transfer_on <= p_to) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE t.transfer_on <= v_open) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE t.transfer_on <= p_to) AS close_released
      FROM public.transfer_amount ta
      JOIN public.transfer t ON t.tenant_id = ta.tenant_id AND t.id = ta.transfer_id
      CROSS JOIN ids
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id
  )
  SELECT en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         0, 0,
         (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint,
         (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint,
         (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint,
         (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint
    FROM en
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id
    LEFT JOIN pa ON pa.enrolment_id = en.id
    LEFT JOIN pd ON pd.enrolment_id = en.id
    LEFT JOIN rf ON rf.enrolment_id = en.id
    LEFT JOIN tr ON tr.enrolment_id = en.id
   ORDER BY en.branch_id, en.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_earned_tuition_inputs(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_earned_tuition_inputs(uuid[], date, date) TO iem_app;
