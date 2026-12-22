-- Earned months read each class session once (issue #501, slice A; docs/runbooks/overview-load-time.md).
-- Journal idx 125 (`when` 1797680000000), tag 0160_earned_months_sessions_once, after
-- 0158_discount_request_followups (idx 124; snapshot chained after 0158's). 0159 (#493, merged
-- records) is held by other open work and is not on main: whichever lands later rechains (journal
-- idx, a later `when` than the one before it, snapshot prevId, the test rollback chain). The two
-- touch no common object.
--
-- app_earned_tuition_inputs_months (0103, body as of 0132) takes nearly all the database time of
-- the owner overview pages: it looked up class_session by primary key once per attendance mark
-- (about 97,000 lookups for 3,456 sessions at pilot size) and evaluated class_session's row
-- security on every lookup. Same signature, same rule, same result; only the `att_m` step
-- changes: the center's sessions that are not cancelled are read once into the MATERIALIZED step
-- `cs` (id, local day), and the marks are joined to it. MATERIALIZED is needed: a step used once
-- is inlined otherwise, back to one lookup per mark.
-- Row security is unchanged: still SECURITY INVOKER, `cs` reads class_session through the caller's
-- policies (tenant, branch, teacher), and so does every other table. CREATE OR REPLACE keeps the
-- owner and the grants (EXECUTE for the app role only).
--
-- Not done, measured: covering indexes on attendance (tenant_id, class_enrolment_id) and
-- class_session (tenant_id, id) gained nothing (the time is row security per row, not page reads).
--
-- Function only: no table, column, index, policy or grant changes.
-- Rollback: drizzle/down/0160_earned_months_sessions_once.sql restores 0132's body verbatim
-- (reversible, no data involved; no app deploy order needed).
CREATE OR REPLACE FUNCTION app_earned_tuition_inputs_months(p_branch_ids uuid[], p_from date, p_to date)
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
  -- 0132 (#126): the single-month function's rule (marks on places other than make-up places
  -- booked from a credit, plus credits used for an excused absence, dated by used_at).
  -- 0160 (#501): each session once, not once per mark (row security is evaluated per row read).
  cs AS MATERIALIZED (
    SELECT s.id, (s.starts_at AT TIME ZONE v_tz)::date AS local_day
      FROM public.class_session s
     WHERE s.tenant_id = v_tenant AND s.status <> 'cancelled'
  ),
  att_m AS (
    SELECT u.enrolment_id, (u.local_day - (pg_catalog.date_part('day', u.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
      FROM (SELECT ce.enrolment_id, cs.local_day
              FROM public.attendance a
              JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
              JOIN cs ON cs.id = a.class_session_id
              CROSS JOIN ids
             WHERE a.tenant_id = v_tenant
               AND ce.tenant_id = v_tenant AND ce.enrolment_id = ANY (ids.a)
               AND a.status IN ('present', 'late', 'absent')
               AND (ce.tag = 'regular' OR ce.makeup_credit_id IS NULL)
            UNION ALL
            SELECT mc.enrolment_id, (mc.used_at AT TIME ZONE v_tz)::date AS local_day
              FROM public.makeup_credit mc
              CROSS JOIN ids
             WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
               AND mc.status = 'used'
               AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')) u
      LEFT JOIN ev ON ev.enrolment_id = u.enrolment_id
     WHERE u.local_day <= v_last
       AND (ev.end_on IS NULL OR u.local_day < ev.end_on)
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
