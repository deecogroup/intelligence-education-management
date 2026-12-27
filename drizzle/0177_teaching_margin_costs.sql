-- ===== #159 hand-written =======================================================================
-- Owner → Business performance → Costs and margin (issue #159, slice D; ADR 0024; architecture.md
-- "Migrated: known costs and teaching margin"; roles.md "Owner costs and teaching margin").
-- No table, column, index or grant on a table changes: functions and one policy split only.
--
-- 1. app_teaching_margin_roles(): the tenant setting reports.teaching_margin_roles, i.e. who besides
--    the owner sees the costs and the teaching margin. Owner decision (2026-12-27): nobody by
--    default. A missing or invalid stored value reads as the default, so it can only close the
--    figures, never open them.
-- 2. app_teaching_cost_months(branches, from, to): teacher pay and commission per branch, course and
--    month. SECURITY INVOKER: row security as the caller (restricted_pay_select,
--    restricted_commission_select).
-- 3. message, owner-role read twin: message_select (0030) stays unchanged for the app role; inside
--    definers (iem_owner) an accountant whom the setting admits is let through too.
-- 4. app_message_cost_months(branches, from, to): message costs per branch, course and month.
--    SECURITY DEFINER because accountants do not read messages (0096); returns sums and counts only,
--    never a message, recipient or text. Row security still applies inside it (FORCE), so tenant
--    and branches are the caller's.
--
-- Both cost functions refuse everyone but the owner and the roles of the setting (42501
-- teaching_margin_role), so a hidden margin cannot be rebuilt through them.
--
-- course_id NULL = a cost that belongs to the branch but to no single course; nothing is spread by a
-- key (ADR 0024 section 3).
--
-- Numbering: journal idx 140 (`when` 1799040000000) after 0174_trial_confirmation_per_booking. 0175 is
-- left for #177 and 0176 is taken by #162 (`when` 1798960000000); whichever merges later is rechained
-- (architecture.md "Renumbering a migration").
-- Rollback: drizzle/down/0177_teaching_margin_costs.sql (never refuses, no data involved).

-- ===== 1. Setting reader =======================================================================
CREATE FUNCTION app_teaching_margin_roles() RETURNS text[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'reports.teaching_margin_roles';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'array'
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_value) AS e(v)
                 WHERE pg_catalog.jsonb_typeof(e.v) <> 'string'
                    OR (e.v #>> '{}') NOT IN ('branch_manager', 'accountant'))
     OR (SELECT pg_catalog.count(DISTINCT e.v) FROM pg_catalog.jsonb_array_elements(v_value) AS e(v))
        <> pg_catalog.jsonb_array_length(v_value) THEN
    RETURN ARRAY[]::text[];
  END IF;
  RETURN ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_value));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_teaching_margin_roles() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_teaching_margin_roles() TO iem_app;
--> statement-breakpoint

-- ===== 2. Teacher pay and commission per branch, course and month ==============================
-- * Who: a signed-in owner, or a branch manager or accountant in reports.teaching_margin_roles.
-- * Arguments: two first days of months in order, at most 24 months; NULL branches = every branch
--   the caller reads (22023 teaching_margin_filter otherwise).
-- * Months and amounts exactly as app_pay_report_months / app_commission_report_months (0099), so the
--   sum over courses (NULL included) equals those functions' branch figures.
-- * Course: a session line = the course of its class; an adjustment that corrects a session line =
--   that line's course; any other adjustment = NULL. A commission line = the course of its enrolment;
--   a statement's tier bonus = NULL.
CREATE FUNCTION app_teaching_cost_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (branch_id uuid, course_id uuid, month date,
                 pay_approved_vnd bigint, pay_draft_vnd bigint,
                 commission_approved_vnd bigint, commission_draft_vnd bigint, commission_unfiled_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL OR v_role IS NULL
     OR NOT (v_role = 'owner' OR (v_role IN ('branch_manager', 'accountant')
                                  AND v_role = ANY (public.app_teaching_margin_roles()))) THEN
    RAISE EXCEPTION 'teaching costs are read by the owner and the roles in reports.teaching_margin_roles only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'teaching_margin_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 23))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a month range needs two first days of months in order, at most 24 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'teaching_margin_filter';
  END IF;

  RETURN QUERY
  WITH ps AS (
    SELECT s.id, s.branch_id AS b, s.status AS st,
           pg_catalog.date_trunc('month', p.starts_on)::date AS m
      FROM public.pay_statement s
      JOIN public.payroll_period p ON p.tenant_id = s.tenant_id AND p.id = s.period_id
     WHERE s.tenant_id = v_tenant
       AND p.starts_on >= p_from
       AND p.starts_on < (p_to + pg_catalog.make_interval(months => 1))::date
       AND (p_branch_ids IS NULL OR s.branch_id = ANY (p_branch_ids))
  ), pay AS (
    SELECT ps.b, c.course_id AS c, ps.m,
           coalesce(pg_catalog.sum(l.amount_vnd) FILTER (WHERE ps.st = 'approved'), 0) AS pa,
           coalesce(pg_catalog.sum(l.amount_vnd) FILTER (WHERE ps.st = 'draft'), 0) AS pd
      FROM ps
      JOIN public.pay_statement_line l ON l.tenant_id = v_tenant AND l.statement_id = ps.id
      LEFT JOIN public.pay_statement_line o ON o.tenant_id = v_tenant AND o.id = l.corrects_line_id
      LEFT JOIN public.class_session cs ON cs.tenant_id = v_tenant
                                       AND cs.id = coalesce(l.class_session_id, o.class_session_id)
      LEFT JOIN public.class c ON c.tenant_id = v_tenant AND c.id = cs.class_id
     GROUP BY 1, 2, 3
  ), st AS (
    SELECT s.id, s.branch_id AS b, s.status AS st, s.period_month AS m, s.tier_bonus_vnd AS bonus
      FROM public.commission_statement s
     WHERE s.tenant_id = v_tenant
       AND s.period_month >= p_from AND s.period_month <= p_to
       AND (p_branch_ids IS NULL OR s.branch_id = ANY (p_branch_ids))
  ), filed AS (
    SELECT st.b, e.course_id AS c, st.m,
           coalesce(pg_catalog.sum(l.amount_vnd) FILTER (WHERE st.st = 'approved'), 0) AS ca,
           coalesce(pg_catalog.sum(l.amount_vnd) FILTER (WHERE st.st = 'draft'), 0) AS cd
      FROM st
      JOIN public.commission_line l ON l.tenant_id = v_tenant AND l.statement_id = st.id
      LEFT JOIN public.enrolment e ON e.tenant_id = v_tenant AND e.id = l.enrolment_id
     GROUP BY 1, 2, 3
  ), bonus AS (
    SELECT st.b, st.m,
           coalesce(pg_catalog.sum(st.bonus) FILTER (WHERE st.st = 'approved'), 0) AS ca,
           coalesce(pg_catalog.sum(st.bonus) FILTER (WHERE st.st = 'draft'), 0) AS cd
      FROM st
     GROUP BY 1, 2
  ), unfiled AS (
    SELECT l.branch_id AS b, e.course_id AS c, pg_catalog.date_trunc('month', l.earned_on)::date AS m,
           coalesce(pg_catalog.sum(l.amount_vnd), 0) AS cu
      FROM public.commission_line l
      LEFT JOIN public.enrolment e ON e.tenant_id = v_tenant AND e.id = l.enrolment_id
     WHERE l.tenant_id = v_tenant AND l.statement_id IS NULL
       AND l.earned_on >= p_from
       AND l.earned_on < (p_to + pg_catalog.make_interval(months => 1))::date
       AND (p_branch_ids IS NULL OR l.branch_id = ANY (p_branch_ids))
     GROUP BY 1, 2, 3
  ), u AS (
    SELECT pay.b, pay.c, pay.m, pay.pa, pay.pd, 0::numeric AS ca, 0::numeric AS cd, 0::numeric AS cu FROM pay
    UNION ALL
    SELECT filed.b, filed.c, filed.m, 0, 0, filed.ca, filed.cd, 0 FROM filed
    UNION ALL
    SELECT bonus.b, NULL::uuid, bonus.m, 0, 0, bonus.ca, bonus.cd, 0 FROM bonus
    UNION ALL
    SELECT unfiled.b, unfiled.c, unfiled.m, 0, 0, 0, 0, unfiled.cu FROM unfiled
  )
  SELECT u.b, u.c, u.m,
         pg_catalog.sum(u.pa)::bigint, pg_catalog.sum(u.pd)::bigint,
         pg_catalog.sum(u.ca)::bigint, pg_catalog.sum(u.cd)::bigint, pg_catalog.sum(u.cu)::bigint
    FROM u
   GROUP BY u.b, u.c, u.m
  HAVING pg_catalog.sum(u.pa) <> 0 OR pg_catalog.sum(u.pd) <> 0 OR pg_catalog.sum(u.ca) <> 0
      OR pg_catalog.sum(u.cd) <> 0 OR pg_catalog.sum(u.cu) <> 0
   ORDER BY u.b, u.m, u.c NULLS LAST;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_teaching_cost_months(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_teaching_cost_months(uuid[], date, date) TO iem_app;
--> statement-breakpoint

-- ===== 3. message: owner-role read twin ========================================================
-- 0030's rule, now for the app role; definers (owner role) also admit an accountant whom the setting
-- admits. The sub-select runs the setting reader once per statement, not once per message.
ALTER POLICY message_select ON message TO iem_app;
--> statement-breakpoint
CREATE POLICY message_owner_select ON message AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'))
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'accountant'
                      AND 'accountant' = ANY ((SELECT app_teaching_margin_roles())::text[])), false));
--> statement-breakpoint

-- ===== 4. Message costs per branch, course and month ===========================================
-- * Who and arguments: as app_teaching_cost_months.
-- * A sent message counts in the tenant-calendar month of sent_at, with the cost stored on the row.
--   No cost is stored for one-time codes (message_send_log) and staff emails belong to no branch:
--   neither is here. zero_cost_count = sent on a real channel with cost 0: free, or a provider that
--   does not report its price (Zalo, ADR 0020 section 7), so the screen can say the cost may be
--   incomplete.
-- * Course: the related enrolment's; the class of the related session, lesson report, exercise,
--   absence report (when it names a session) or class place. Consent requests (about a student) and
--   schedule notices (may cover several classes) = NULL.
CREATE FUNCTION app_message_cost_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (branch_id uuid, course_id uuid, month date,
                 cost_vnd bigint, message_count integer, zero_cost_count integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_tz text;
  v_lo timestamptz;
  v_hi timestamptz;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL OR v_role IS NULL
     OR NOT (v_role = 'owner' OR (v_role IN ('branch_manager', 'accountant')
                                  AND v_role = ANY (public.app_teaching_margin_roles()))) THEN
    RAISE EXCEPTION 'message costs are read by the owner and the roles in reports.teaching_margin_roles only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'teaching_margin_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 23))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a month range needs two first days of months in order, at most 24 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'teaching_margin_filter';
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  v_lo := p_from::timestamp AT TIME ZONE v_tz;
  v_hi := (p_to + pg_catalog.make_interval(months => 1)) AT TIME ZONE v_tz;

  RETURN QUERY
  WITH m AS (
    -- One row per related record first: a lesson's many messages look its class up once.
    SELECT x.branch_id AS b, pg_catalog.date_trunc('month', x.sent_at AT TIME ZONE v_tz)::date AS mo,
           x.related_type AS rt, x.related_id AS rid,
           pg_catalog.sum(x.cost_vnd) AS c, pg_catalog.count(*) AS n,
           pg_catalog.count(*) FILTER (WHERE x.cost_vnd = 0 AND x.channel <> 'fake') AS z
      FROM public.message x
     WHERE x.tenant_id = v_tenant AND x.sent_at IS NOT NULL AND x.sent_at >= v_lo AND x.sent_at < v_hi
       AND public.app_branch_allowed(x.branch_id)
       AND (p_branch_ids IS NULL OR x.branch_id = ANY (p_branch_ids))
     GROUP BY 1, 2, 3, 4
  )
  SELECT m.b, coalesce(e.course_id, c.course_id), m.mo,
         pg_catalog.sum(m.c)::bigint, pg_catalog.sum(m.n)::integer, pg_catalog.sum(m.z)::integer
    FROM m
    LEFT JOIN public.enrolment e ON m.rt = 'enrolment' AND e.tenant_id = v_tenant AND e.id = m.rid
    LEFT JOIN public.lesson_report lr ON m.rt = 'lesson_report' AND lr.tenant_id = v_tenant AND lr.id = m.rid
    LEFT JOIN public.exercise ex ON m.rt = 'exercise' AND ex.tenant_id = v_tenant AND ex.id = m.rid
    LEFT JOIN public.absence_report ar ON m.rt = 'absence_report' AND ar.tenant_id = v_tenant AND ar.id = m.rid
    LEFT JOIN public.class_enrolment ce ON m.rt = 'class_enrolment' AND ce.tenant_id = v_tenant AND ce.id = m.rid
    LEFT JOIN public.class_session cs ON cs.tenant_id = v_tenant
          AND cs.id = CASE m.rt WHEN 'class_session' THEN m.rid
                                WHEN 'lesson_report' THEN lr.class_session_id
                                WHEN 'exercise' THEN ex.class_session_id
                                WHEN 'absence_report' THEN ar.class_session_id END
    LEFT JOIN public.class c ON c.tenant_id = v_tenant AND c.id = coalesce(ce.class_id, cs.class_id)
   GROUP BY 1, 2, 3
   ORDER BY 1, 3, 2 NULLS LAST;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_cost_months(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_message_cost_months(uuid[], date, date) TO iem_app;
