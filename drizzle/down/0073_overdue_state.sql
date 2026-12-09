-- Rollback of 0073_overdue_state (#257). Applied by `pnpm db:rollback` as the owner role.
-- Drops the stored overdue state (derived data: nothing is lost), its triggers, the functions
-- added by 0073 and enrolment.created_xact (a lock-avoidance stamp, nothing else reads it);
-- restores verbatim app_follow_up_overdue_sync (0050, tenant-wide lock, full scan),
-- app_tuition_ledger (0044, without the overdue columns), app_tuition_ledger_rows (0067, without
-- the 'overdue' status) and the follow_up_task policies (0050 follow_up_task_insert for every role,
-- 0063 owner-role twins). Tasks opened or closed by 0073's functions stay as they are. After a
-- rollback the app must not call app_follow_up_overdue_sync_enrolments or app_tuition_overdue_page
-- (roll the app back first).
DROP TRIGGER payment_overdue_state_ins ON payment;
DROP TRIGGER payment_overdue_state_upd ON payment;
DROP TRIGGER payment_overdue_state_del ON payment;
DROP TRIGGER payment_schedule_overdue_state_ins ON payment_schedule;
DROP TRIGGER payment_schedule_overdue_state_upd ON payment_schedule;
DROP TRIGGER payment_schedule_overdue_state_del ON payment_schedule;
DROP TRIGGER refund_overdue_state_ins ON refund;
DROP TRIGGER refund_overdue_state_upd ON refund;
DROP TRIGGER refund_overdue_state_del ON refund;
DROP TRIGGER transfer_amount_overdue_state_ins ON transfer_amount;
DROP TRIGGER transfer_amount_overdue_state_upd ON transfer_amount;
DROP TRIGGER transfer_amount_overdue_state_del ON transfer_amount;
DROP TRIGGER enrolment_price_overdue_state_ins ON enrolment_price;
DROP TRIGGER enrolment_price_overdue_state_upd ON enrolment_price;
DROP TRIGGER enrolment_price_overdue_state_del ON enrolment_price;
DROP TRIGGER enrolment_stamp_created_xact ON enrolment;
DROP POLICY follow_up_task_owner_insert ON follow_up_task;
ALTER POLICY follow_up_task_insert ON follow_up_task TO public;
ALTER POLICY follow_up_task_owner_select ON follow_up_task
  USING (app_can_see_follow_up(branch_id, assigned_user_id, false)
         OR (kind = 'renewal' AND app_can_write_renewal(branch_id)));
ALTER POLICY follow_up_task_owner_update ON follow_up_task
  USING (app_can_see_follow_up(branch_id, assigned_user_id, true)
         OR (kind = 'renewal' AND app_can_write_renewal(branch_id)))
  WITH CHECK (app_can_see_follow_up(branch_id, assigned_user_id, true)
              OR (kind = 'renewal' AND app_can_write_renewal(branch_id)));
-- 0050's definition, verbatim.
CREATE OR REPLACE FUNCTION app_follow_up_overdue_sync(p_as_of date)
  RETURNS TABLE (follow_up_task_id uuid, enrolment_id uuid, branch_id uuid, change text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_actor text := public.app_current_actor_type();
  v_as_of date;
  v_today date;
  v_ids uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT (coalesce(v_actor = 'system', false)
                              OR (coalesce(v_actor = 'user', false)
                                  AND coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'accountant'), false))) THEN
    RAISE EXCEPTION 'overdue follow-ups are synced by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_sync_role';
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  IF p_as_of IS NOT NULL AND p_as_of IS DISTINCT FROM v_today AND v_actor <> 'system' THEN
    RAISE EXCEPTION 'only the overdue job syncs follow-ups as of another day'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_sync_as_of';
  END IF;
  v_as_of := coalesce(p_as_of, v_today);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('follow_up_overdue:' || v_tenant::text, 0));
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND public.app_branch_allowed(e.branch_id)
     AND (v_actor = 'system' OR public.app_can_write_tuition(e.branch_id));
  RETURN QUERY
  WITH od AS (
    SELECT o.enrolment_id, o.overdue_since FROM public.app_tuition_overdue_rows(v_ids, v_as_of) o
  ), created AS (
    INSERT INTO public.follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id,
                                       due_on, overdue_since)
    SELECT v_tenant, e.branch_id, e.id, e.student_id, 'overdue',
           coalesce(CASE WHEN public.app_follow_up_assignable(e.salesperson_user_id, e.branch_id)
                         THEN e.salesperson_user_id END,
                    (SELECT u.id FROM public.app_user u
                       JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
                      WHERE u.tenant_id = v_tenant AND u.role = 'branch_manager' AND u.status = 'active'
                        AND ub.branch_id = e.branch_id
                      ORDER BY u.id LIMIT 1)),
           least(v_as_of, v_today), od.overdue_since
      FROM od
      JOIN public.enrolment e ON e.tenant_id = v_tenant AND e.id = od.enrolment_id
     WHERE NOT EXISTS (SELECT 1 FROM public.follow_up_task t
                        WHERE t.tenant_id = v_tenant AND t.enrolment_id = e.id AND t.kind = 'overdue'
                          AND t.status <> 'closed'
                          AND (t.status = 'open' OR t.overdue_since = od.overdue_since))
    ON CONFLICT DO NOTHING
    RETURNING id, enrolment_id, branch_id
  ), closed AS (
    UPDATE public.follow_up_task t SET status = 'closed'
     WHERE t.tenant_id = v_tenant AND t.kind = 'overdue' AND t.status = 'open'
       AND public.app_branch_allowed(t.branch_id)
       AND (v_actor = 'system' OR public.app_can_write_tuition(t.branch_id))
       AND NOT EXISTS (SELECT 1 FROM od WHERE od.enrolment_id = t.enrolment_id)
    RETURNING t.id, t.enrolment_id, t.branch_id
  )
  SELECT c.id, c.enrolment_id, c.branch_id, 'created' FROM created c
  UNION ALL
  SELECT d.id, d.enrolment_id, d.branch_id, 'closed' FROM closed d;
END
$$;
DROP FUNCTION app_tuition_ledger(uuid[], text[], text[], uuid, uuid, date, date, text, uuid, uuid, integer);
-- 0044's definition, verbatim.
CREATE FUNCTION app_tuition_ledger(p_branch_ids uuid[], p_statuses text[], p_enrolment_statuses text[],
                                   p_course_id uuid, p_salesperson_id uuid,
                                   p_due_from date, p_due_to date,
                                   p_after_sort_name text, p_after_student_id uuid, p_after_enrolment_id uuid,
                                   p_limit integer)
  RETURNS TABLE (enrolment_id uuid, enrolment_status text, start_date date,
                 student_id uuid, student_code text, student_name text, sort_name text,
                 course_id uuid, course_name text, branch_id uuid, branch_name text,
                 salesperson_id uuid, salesperson_name text,
                 agreed_price_vnd bigint, paid_vnd bigint, balance_vnd bigint, status text,
                 next_due_date date, next_due_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'limit must be 1 to 10000'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'tuition_ledger_limit';
  END IF;
  IF NOT ((p_after_sort_name IS NULL AND p_after_student_id IS NULL AND p_after_enrolment_id IS NULL)
          OR (p_after_sort_name IS NOT NULL AND p_after_student_id IS NOT NULL AND p_after_enrolment_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'a cursor has a sort name, a student id and an enrolment id'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'tuition_ledger_cursor';
  END IF;
  RETURN QUERY
  WITH pg AS MATERIALIZED (
    SELECT r.*
      FROM public.app_tuition_ledger_rows(p_branch_ids, p_statuses, p_enrolment_statuses, p_course_id,
                                          p_salesperson_id, p_due_from, p_due_to) r
     WHERE p_after_sort_name IS NULL
        OR (r.sort_name COLLATE "C", r.student_id, r.enrolment_id)
           > (p_after_sort_name COLLATE "C", p_after_student_id, p_after_enrolment_id)
     ORDER BY r.sort_name COLLATE "C", r.student_id, r.enrolment_id
     LIMIT p_limit
  ), nd AS (
    SELECT n.enrolment_id AS eid, n.due_date AS due, n.open_vnd
      FROM public.app_enrolment_next_due(
             (SELECT coalesce(pg_catalog.array_agg(pg.enrolment_id), '{}'::uuid[]) FROM pg)) n
  )
  SELECT pg.enrolment_id, pg.enrolment_status, pg.start_date, pg.student_id, pg.student_code,
         pg.student_name, pg.sort_name, pg.course_id, pg.course_name, pg.branch_id, pg.branch_name,
         pg.salesperson_id, pg.salesperson_name, pg.agreed_price_vnd, pg.paid_vnd, pg.balance_vnd,
         pg.status, nd.due, nd.open_vnd
    FROM pg
    LEFT JOIN nd ON nd.eid = pg.enrolment_id
   ORDER BY pg.sort_name COLLATE "C", pg.student_id, pg.enrolment_id;
END
$$;
REVOKE ALL ON FUNCTION app_tuition_ledger(uuid[], text[], text[], uuid, uuid, date, date, text, uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_tuition_ledger(uuid[], text[], text[], uuid, uuid, date, date, text, uuid, uuid, integer) TO iem_app;
-- 0067's definition, verbatim.
CREATE OR REPLACE FUNCTION app_tuition_ledger_rows(p_branch_ids uuid[], p_statuses text[], p_enrolment_statuses text[],
                                        p_course_id uuid, p_salesperson_id uuid,
                                        p_due_from date, p_due_to date)
  RETURNS TABLE (enrolment_id uuid, enrolment_status text, start_date date,
                 student_id uuid, student_code text, student_name text, sort_name text,
                 course_id uuid, course_name text, branch_id uuid, branch_name text,
                 salesperson_id uuid, salesperson_name text,
                 agreed_price_vnd bigint, paid_vnd bigint, balance_vnd bigint, status text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_due boolean := p_due_from IS NOT NULL OR p_due_to IS NOT NULL;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_statuses) AS x(v)
              WHERE x.v IS NULL OR x.v NOT IN ('paid', 'partly_paid', 'unpaid', 'no_price'))
     OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_enrolment_statuses) AS x(v)
                 WHERE x.v IS NULL OR x.v NOT IN ('active', 'finished', 'cancelled'))
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000
     OR p_due_from > p_due_to THEN
    RAISE EXCEPTION 'unknown status, empty branch, more than 1000 branches, or a date range that ends before it starts'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'tuition_ledger_filter';
  END IF;
  RETURN QUERY
  WITH c AS (
    SELECT e.tenant_id, e.id, e.status, e.start_date, e.branch_id, e.student_id, e.course_id,
           e.salesperson_user_id
      FROM public.enrolment e
     WHERE e.tenant_id = public.app_current_tenant_id()
       AND (p_branch_ids IS NULL OR e.branch_id = ANY (p_branch_ids))
       AND (p_enrolment_statuses IS NULL OR e.status = ANY (p_enrolment_statuses))
       AND (p_course_id IS NULL OR e.course_id = p_course_id)
       AND (p_salesperson_id IS NULL OR e.salesperson_user_id = p_salesperson_id)
       AND public.app_can_read_tuition(e.branch_id)
  ), ids AS (
    SELECT coalesce(pg_catalog.array_agg(c.id), '{}'::uuid[]) AS a FROM c
  ), ts AS (
    SELECT t.enrolment_id AS eid, t.agreed_price_vnd AS price, t.paid_vnd AS paid,
           t.balance_vnd AS balance, t.status AS tstatus
      FROM ids CROSS JOIN LATERAL public.app_tuition_status_rows(ids.a) t
  ), nd AS (
    SELECT n.enrolment_id AS eid
      FROM ids CROSS JOIN LATERAL public.app_enrolment_next_due(CASE WHEN v_due THEN ids.a ELSE '{}'::uuid[] END) n
     WHERE (p_due_from IS NULL OR n.due_date >= p_due_from)
       AND (p_due_to IS NULL OR n.due_date <= p_due_to)
  )
  SELECT c.id, c.status, c.start_date,
         c.student_id, coalesce(s.student_code, f.student_code), coalesce(s.full_name, f.full_name),
         coalesce(public.app_fold_text(coalesce(s.full_name, f.full_name)), ''),
         c.course_id, co.name, c.branch_id, b.name,
         c.salesperson_user_id, u.full_name,
         ts.price, ts.paid, ts.balance, ts.tstatus
    FROM c
    JOIN ts ON ts.eid = c.id
    LEFT JOIN public.student s ON s.tenant_id = c.tenant_id AND s.id = c.student_id
    -- 0067: a student who moved away: the code and name kept at this row's branch (0060), read
    -- only by the finance roles of that branch (its row policy).
    LEFT JOIN public.student_former_branch f
      ON f.tenant_id = c.tenant_id AND f.branch_id = c.branch_id AND f.student_id = c.student_id
    LEFT JOIN public.course co ON co.tenant_id = c.tenant_id AND co.id = c.course_id
    LEFT JOIN public.branch b ON b.tenant_id = c.tenant_id AND b.id = c.branch_id
    LEFT JOIN public.app_user u ON u.tenant_id = c.tenant_id AND u.id = c.salesperson_user_id
   WHERE (p_statuses IS NULL OR ts.tstatus = ANY (p_statuses))
     AND (NOT v_due OR c.id IN (SELECT nd.eid FROM nd));
END
$$;
DROP FUNCTION app_tuition_overdue_page(uuid[], integer, integer, date, uuid, integer);
DROP FUNCTION app_follow_up_overdue_sync_enrolments(uuid[]);
DROP FUNCTION app_follow_up_overdue_apply(uuid[], date, date);
DROP FUNCTION app_enrolment_overdue_state_sync();
DROP FUNCTION app_enrolment_overdue_state_refresh(uuid[], boolean);
DROP FUNCTION app_enrolment_overdue_state_write(uuid, uuid[]);
DROP FUNCTION app_enrolment_money_lock(uuid, uuid[], boolean);
DROP FUNCTION app_tuition_overdue_before(date);
DROP TABLE "enrolment_overdue_state";
ALTER TABLE "enrolment" DROP CONSTRAINT "enrolment_tenant_id_id_branch_id_status_key";
DROP FUNCTION app_stamp_created_xact();
ALTER TABLE "enrolment" DROP COLUMN "created_xact";
