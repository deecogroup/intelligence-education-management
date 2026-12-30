-- Owner alerts count a renewal in the month its course really ends (issue #653, follow-up to 0180; defaults rows
-- 137 and 380; architecture.md "Migrated: the month a course ended follows pauses").
--
-- app_owner_alert_measures (0155's body, "0181" lines): the month a course ended is taken from
-- app_renewal_end_dates (0180: after pauses, computed for a month course without a stored end date), else the
-- renewal's due_on. The same rule as getRenewalOutcomeMonths and the renewal list's `ended=` filter, so the
-- "renewals drop" alert and the overview keep showing the same figures.
--
-- Signature and grants stay. No data is written; an open alert follows at the next daily check. A later
-- migration replacing this function must carry the "0181" lines.
--
-- Tag 0181_owner_alert_renewal_end, journal idx 146, after 0180_last_lesson_day_renewal_end. No table change: the
-- snapshot equals 0180's. Rollback: drizzle/down/0181_owner_alert_renewal_end.sql.
CREATE OR REPLACE FUNCTION app_owner_alert_measures(p_today date, p_class_days_ahead integer)
  RETURNS TABLE (branch_id uuid,
                 sales_month_vnd bigint, sales_target_vnd bigint,
                 renewals_renewed_last integer, renewals_lost_last integer, renewals_open_last integer,
                 renewals_renewed_before integer, renewals_lost_before integer, renewals_open_before integer,
                 overdue_vnd bigint, overdue_count integer,
                 classes_under_minimum integer,
                 leavers_last integer, leavers_before integer,
                 approvals_waiting integer, approvals_oldest_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_zone text;
  v_today date;
  v_month date;   -- 1st of p_today's month
  v_last date;    -- 1st of the last complete month
  v_before date;  -- 1st of the month three months before v_last
BEGIN
  IF v_tenant IS NULL OR NOT coalesce(public.app_current_actor_type() = 'system', false) THEN
    RAISE EXCEPTION 'owner alert measures are read by the alerts job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'owner_alert_measures_actor';
  END IF;
  IF p_class_days_ahead IS NULL OR p_class_days_ahead < 0 OR p_class_days_ahead > 366 THEN
    RAISE EXCEPTION 'days before a class starts must be a whole number from 0 to 366'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT t.time_zone, (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_zone, v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  v_today := coalesce(p_today, v_today);
  v_month := pg_catalog.date_trunc('month', v_today)::date;
  v_last := (v_month - interval '1 month')::date;
  v_before := (v_month - interval '4 months')::date;

  RETURN QUERY
  WITH br AS (
    SELECT b.id FROM public.branch b
     WHERE b.tenant_id = v_tenant AND b.status = 'active' AND public.app_branch_allowed(b.id)
  ), sales AS (
    SELECT l.branch_id, pg_catalog.sum(l.base_vnd)::bigint AS v
      FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.earned_on >= v_month AND l.earned_on <= v_today
     GROUP BY l.branch_id
  ), targets AS (
    SELECT t.branch_id,
           coalesce(pg_catalog.max(t.revenue_target_vnd) FILTER (WHERE t.sales_user_id IS NULL),
                    pg_catalog.sum(t.revenue_target_vnd) FILTER (WHERE t.sales_user_id IS NOT NULL))::bigint AS v
      FROM public.sales_target t
     WHERE t.tenant_id = v_tenant AND t.month = v_month
     GROUP BY t.branch_id
  ), ren AS (
    SELECT g.branch_id,
           (pg_catalog.count(*) FILTER (WHERE g.m = v_last AND g.outcome = 'renewed'))::int AS renewed_last,
           (pg_catalog.count(*) FILTER (WHERE g.m = v_last AND g.outcome = 'lost'))::int AS lost_last,
           (pg_catalog.count(*) FILTER (WHERE g.m = v_last AND g.outcome = 'open'))::int AS open_last,
           (pg_catalog.count(*) FILTER (WHERE g.m < v_last AND g.outcome = 'renewed'))::int AS renewed_before,
           (pg_catalog.count(*) FILTER (WHERE g.m < v_last AND g.outcome = 'lost'))::int AS lost_before,
           (pg_catalog.count(*) FILTER (WHERE g.m < v_last AND g.outcome = 'open'))::int AS open_before
      FROM (SELECT r.branch_id, r.student_id,
                   pg_catalog.date_trunc('month', coalesce(x.ends_on, r.due_on))::date AS m,  -- 0181
                   CASE WHEN pg_catalog.bool_or(r.status = 'renewed') THEN 'renewed'
                        WHEN pg_catalog.bool_or(r.status IN ('due', 'reminded')) THEN 'open'
                        ELSE 'lost' END AS outcome
              FROM public.renewal r
              JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id AND e.branch_id = r.branch_id
              -- 0181: the end after pauses, as the renewal list shows it.
              LEFT JOIN public.app_renewal_end_dates(ARRAY(SELECT o.enrolment_id FROM public.renewal o
                                                            WHERE o.tenant_id = v_tenant AND o.status <> 'closed')) x
                     ON x.enrolment_id = e.id
             WHERE r.tenant_id = v_tenant AND r.status <> 'closed'
               AND coalesce(x.ends_on, r.due_on) >= v_before AND coalesce(x.ends_on, r.due_on) < v_month
             GROUP BY r.branch_id, r.student_id, pg_catalog.date_trunc('month', coalesce(x.ends_on, r.due_on))) g
     GROUP BY g.branch_id
  ), od AS (
    SELECT o.branch_id, pg_catalog.sum(o.overdue_vnd)::bigint AS v, (pg_catalog.count(*))::int AS n
      FROM (SELECT coalesce(pg_catalog.array_agg(st.enrolment_id), '{}'::uuid[]) AS a
              FROM public.enrolment_overdue_state st
             WHERE st.tenant_id = v_tenant AND st.enrolment_status = 'active'
               AND st.oldest_unpaid_due_date < public.app_tuition_overdue_before(v_today)) ids
     CROSS JOIN LATERAL public.app_tuition_overdue_rows(ids.a, v_today) o
     GROUP BY o.branch_id
  ), cls AS (
    SELECT c.branch_id, (pg_catalog.count(*))::int AS n
      FROM public.class c
     WHERE c.tenant_id = v_tenant AND c.min_students IS NOT NULL
       AND (c.status = 'open' OR (c.status = 'planned' AND c.start_date <= v_today + p_class_days_ahead))
       AND (SELECT pg_catalog.count(*) FROM public.class_enrolment ce
             WHERE ce.tenant_id = c.tenant_id AND ce.class_id = c.id AND ce.tag = 'regular'
               AND ce.joined_on <= greatest(v_today, c.start_date)
               AND (ce.left_on IS NULL OR ce.left_on >= greatest(v_today, c.start_date))) < c.min_students
     GROUP BY c.branch_id
  ), lv AS (
    SELECT x.branch_id,
           (pg_catalog.count(*) FILTER (WHERE x.m = v_last))::int AS last_n,
           (pg_catalog.count(*) FILTER (WHERE x.m < v_last))::int AS before_n
      FROM (SELECT DISTINCT l.branch_id, l.student_id,
                   pg_catalog.date_trunc('month', l.left_at AT TIME ZONE v_zone)::date AS m
              FROM public.student_leaving l
             WHERE l.tenant_id = v_tenant
               AND l.left_at >= (v_before::timestamp AT TIME ZONE v_zone)
               AND l.left_at < (v_month::timestamp AT TIME ZONE v_zone)) x
     GROUP BY x.branch_id
  )
  SELECT br.id,
         coalesce(sales.v, 0)::bigint, targets.v,
         coalesce(ren.renewed_last, 0), coalesce(ren.lost_last, 0), coalesce(ren.open_last, 0),
         coalesce(ren.renewed_before, 0), coalesce(ren.lost_before, 0), coalesce(ren.open_before, 0),
         coalesce(od.v, 0)::bigint, coalesce(od.n, 0),
         coalesce(cls.n, 0),
         coalesce(lv.last_n, 0), coalesce(lv.before_n, 0),
         NULL::integer, NULL::timestamptz
    FROM br
    LEFT JOIN sales ON sales.branch_id = br.id
    LEFT JOIN targets ON targets.branch_id = br.id
    LEFT JOIN ren ON ren.branch_id = br.id
    LEFT JOIN od ON od.branch_id = br.id
    LEFT JOIN cls ON cls.branch_id = br.id
    LEFT JOIN lv ON lv.branch_id = br.id
  UNION ALL
  SELECT NULL::uuid,
         NULL::bigint, NULL::bigint,
         NULL::integer, NULL::integer, NULL::integer, NULL::integer, NULL::integer, NULL::integer,
         NULL::bigint, NULL::integer, NULL::integer, NULL::integer, NULL::integer,
         (pg_catalog.count(*))::int, pg_catalog.min(a.at)
    FROM (SELECT d.created_at AS at FROM public.discount_request d
           WHERE d.tenant_id = v_tenant AND d.status = 'pending'
          UNION ALL
          SELECT f.created_at FROM public.refund f
           WHERE f.tenant_id = v_tenant AND f.status = 'requested'
          UNION ALL
          SELECT s.updated_at FROM public.commission_statement s
           WHERE s.tenant_id = v_tenant AND s.status = 'draft' AND s.period_month < v_month
          UNION ALL
          SELECT p.updated_at FROM public.payroll_period p
           WHERE p.tenant_id = v_tenant AND p.status = 'in_review'
          UNION ALL
          SELECT pr.created_at FROM public.promotion pr
           WHERE pr.tenant_id = v_tenant AND pr.status = 'draft') a;
END
$$;
