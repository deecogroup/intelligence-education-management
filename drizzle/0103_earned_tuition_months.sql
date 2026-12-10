-- ===== #323 hand-written migration =============================================================
-- Earned and outstanding as charts (issue #323, slice A; docs/specs/reports.md §10, spec of #124
-- earned tuition; architecture.md §4 "Migrated: earned tuition for several month ends (#323)").
-- Journal idx 82 (`when` 1796803000000), tag 0103_earned_tuition_months, after
-- 0099_pay_commission_report (#170, idx 81; snapshot chained after 0099's, schema unchanged).
-- 0100 to 0102 are reserved for other threads and are not on main.
--
-- Why: the trend of #323 needs earned tuition, received-not-earned and outstanding at six month
-- ends. Calling app_earned_tuition_inputs (0052, body as of 0063) once per month end costs one full
-- pass over the tenant's attendance each time (about 0.9 s per call at pilot size, nearly all of it
-- the row security of attendance and class_session), so six calls take 5 to 6 s, and reports.md
-- §10 allows one query for the whole range, never one per month. No table, column, index, policy
-- or grant on a table changes; the indexes the single-month function uses serve this one too.
--
-- app_earned_tuition_inputs_months(p_branch_ids uuid[], p_from date, p_to date), SECURITY INVOKER,
-- STABLE: for every month from p_from to p_to (first days of months), the rows
-- app_earned_tuition_inputs(p_branch_ids, <first day>, <last day>) returns for that month, with
-- month_from / month_to in front, in one pass over each source table. Ordered by month_from, then
-- as the single-month function (branch_id, enrolment_id).
-- * Who: exactly as app_earned_tuition_inputs: a signed-in owner, branch manager or accountant
--   (42501 earned_tuition_role otherwise), then app_can_read_finance(branch) and the row security
--   of every table read, as the caller.
-- * Arguments: p_from and p_to are first days of months, p_from <= p_to, at most 24 months;
--   p_branch_ids NULL = every branch the caller reads, else at most 1000 ids without NULL (22023
--   earned_tuition_filter otherwise).
-- * Rule: the same as app_earned_tuition_inputs, month by month (tests/db/earned-tuition-months
--   compares the two for every month). The opening values of a month are the values as of the day
--   before it (the previous month's last day). Attendance and expired make-up credits are counted
--   per enrolment and tenant-calendar month once, then summed up to each month end; payments,
--   refunds and transfers are summed per month end with the same as-of dates. Price, pauses and
--   the end event are not dated (as in the single-month function).
-- * Keep the two together: a change to the earned-tuition inputs changes both functions in the
--   same migration, and the equality test must keep passing.
--
-- Rollback: drizzle/down/0103_earned_tuition_months.sql drops the function. Deploy the previous
-- app first (the #323 service calls it).

CREATE FUNCTION app_earned_tuition_inputs_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (month_from date, month_to date,
                 enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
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
  v_last date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 23))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'months need first days in order, at most 24 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_last := (p_to + pg_catalog.make_interval(months => 1))::date - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH mo AS (
    -- Month starts as dates (date + interval is a timestamp without time zone: no session zone).
    SELECT (p_from + pg_catalog.make_interval(months => k))::date AS month_from,
           ((p_from + pg_catalog.make_interval(months => k + 1))::date - 1) AS month_to,
           ((p_from + pg_catalog.make_interval(months => k))::date - 1) AS open_day
      FROM pg_catalog.generate_series(0, ((pg_catalog.date_part('year', p_to) - pg_catalog.date_part('year', p_from)) * 12
                                          + pg_catalog.date_part('month', p_to) - pg_catalog.date_part('month', p_from))::integer) k
  ),
  en AS (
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
  -- Sessions used per enrolment and tenant-calendar month (bucket = first day of the local month),
  -- with the single-month function's conditions; one pass over attendance for the whole range.
  att_m AS (
    SELECT ce.enrolment_id, (s.local_day - (pg_catalog.date_part('day', s.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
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
       AND s.local_day <= v_last
       AND (ev.end_on IS NULL OR s.local_day < ev.end_on)
     GROUP BY 1, 2
  ),
  att AS (
    SELECT am.enrolment_id, mo.month_from,
           coalesce(pg_catalog.sum(am.n) FILTER (WHERE am.bucket < mo.month_from), 0)::integer AS attended_open,
           pg_catalog.sum(am.n)::integer AS attended_close
      FROM att_m am JOIN mo ON am.bucket <= mo.month_from
     GROUP BY am.enrolment_id, mo.month_from
  ),
  -- Expired make-up credits: the single-month function's rule (0063 §8b), per local month of
  -- expired_at, then summed up to each month end as att.
  ex_m AS (
    SELECT mc.enrolment_id, (x.local_day - (pg_catalog.date_part('day', x.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
      FROM public.makeup_credit mc
      CROSS JOIN LATERAL (SELECT (mc.expired_at AT TIME ZONE v_tz)::date AS local_day) x
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = mc.enrolment_id
     WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
       AND mc.status = 'expired'
       AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')
       AND x.local_day <= v_last
       AND (ev.end_on IS NULL OR x.local_day < ev.end_on)
     GROUP BY 1, 2
  ),
  ex AS (
    SELECT xm.enrolment_id, mo.month_from,
           coalesce(pg_catalog.sum(xm.n) FILTER (WHERE xm.bucket < mo.month_from), 0)::integer AS expired_open,
           pg_catalog.sum(xm.n)::integer AS expired_close
      FROM ex_m xm JOIN mo ON xm.bucket <= mo.month_from
     GROUP BY xm.enrolment_id, mo.month_from
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd_d AS (
    SELECT p.enrolment_id, (p.paid_at AT TIME ZONE v_tz)::date AS d, p.amount_vnd
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
  ),
  pd AS (
    SELECT pd_d.enrolment_id, mo.month_from,
           pg_catalog.sum(pd_d.amount_vnd) FILTER (WHERE pd_d.d <= mo.open_day) AS open_amount,
           pg_catalog.sum(pd_d.amount_vnd) AS close_amount
      FROM pd_d JOIN mo ON pd_d.d <= mo.month_to
     GROUP BY pd_d.enrolment_id, mo.month_from
  ),
  rf_d AS (
    SELECT r.enrolment_id, (r.paid_at AT TIME ZONE v_tz)::date AS d, r.amount_vnd, r.price_released_vnd
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
  ),
  rf AS (
    SELECT rf_d.enrolment_id, mo.month_from,
           pg_catalog.sum(rf_d.amount_vnd) FILTER (WHERE rf_d.d <= mo.open_day) AS open_amount,
           pg_catalog.sum(rf_d.amount_vnd) AS close_amount,
           pg_catalog.sum(rf_d.price_released_vnd) FILTER (WHERE rf_d.d <= mo.open_day) AS open_released,
           pg_catalog.sum(rf_d.price_released_vnd) AS close_released
      FROM rf_d JOIN mo ON rf_d.d <= mo.month_to
     GROUP BY rf_d.enrolment_id, mo.month_from
  ),
  -- No join to `transfer`: it is visible at the old branch only (0052 section 1).
  tr AS (
    SELECT ta.enrolment_id, mo.month_from,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= mo.open_day) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= mo.open_day) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) AS close_released
      FROM public.transfer_amount ta
      CROSS JOIN ids
      JOIN mo ON ta.transfer_on <= mo.month_to
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id, mo.month_from
  ),
  m AS (
    SELECT en.id, mo.month_from, mo.month_to,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      CROSS JOIN mo
      LEFT JOIN pd ON pd.enrolment_id = en.id AND pd.month_from = mo.month_from
      LEFT JOIN rf ON rf.enrolment_id = en.id AND rf.month_from = mo.month_from
      LEFT JOIN tr ON tr.enrolment_id = en.id AND tr.month_from = mo.month_from
  )
  SELECT m.month_from, m.month_to,
         en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         coalesce(ex.expired_open, 0), coalesce(ex.expired_close, 0),
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id AND att.month_from = m.month_from
    LEFT JOIN ex ON ex.enrolment_id = en.id AND ex.month_from = m.month_from
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= m.month_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY m.month_from, en.branch_id, en.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_earned_tuition_inputs_months(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_earned_tuition_inputs_months(uuid[], date, date) TO iem_app;
