ALTER TABLE "staff_message" DROP CONSTRAINT "staff_message_message_type_check";--> statement-breakpoint
ALTER TABLE "staff_message" ADD COLUMN "period_start" date;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_message_tenant_user_period_key" ON "staff_message" USING btree ("tenant_id","user_id","message_type","period_start") WHERE "staff_message"."period_start" is not null;--> statement-breakpoint
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_period_check" CHECK (("staff_message"."message_type" = 'owner_weekly_summary') = ("staff_message"."period_start" is not null) and ("staff_message"."period_start" is null or extract(isodow from "staff_message"."period_start") = 1));--> statement-breakpoint
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_message_type_check" CHECK ("staff_message"."message_type" in ('staff_invitation', 'password_reset', 'data_export_ready', 'owner_weekly_summary'));--> statement-breakpoint
-- ===== #162 hand-written part ==================================================================
-- Weekly summary for the owner, by email (issue #162, slice D; ADR 0023; defaults rows 72, 430 and
-- 431; architecture.md §4 "Migrated: weekly owner summary").
--
-- Generated above from src/db/schema.ts:
--   * staff_message.period_start: the Monday of the summarised week, for owner_weekly_summary only
--     (staff_message_period_check); one summary per login and week
--     (staff_message_tenant_user_period_key), so the job can run again. staff_message_guard already
--     refuses to change it (it is not a delivery column);
--   * staff_message_message_type_check gains owner_weekly_summary. staff_message_insert already lets
--     only the `system` actor file it (an owner files invitations only).
--
-- Hand-written below:
--   1. pay_statement: 0087's read rule split by role, as 0155 did for payroll_period. The app role
--      keeps it unchanged; definers (owner role) also admit the system actor, for drafts only. A
--      system job still reads no pay statement directly.
--   2. app_staff_message_recipient = 0152's plus owner_weekly_summary: an active owner only.
--   3. app_owner_weekly_summary_measures(p_week_start): definer, system actor only.
--
-- Functions this migration replaces (a later migration that also replaces one must carry the
-- "0176" lines): app_staff_message_recipient(uuid).
--
-- Numbering: journal idx 140 (`when` 1798960000000), after 0174_trial_confirmation_per_booking.
-- 0175 is left for #177. Rollback: drizzle/down/0176_owner_weekly_summary.sql (deletes the summary
-- rows: delivery facts only, no figure).

-- ===== 1. pay_statement: the system actor in definers ==========================================
ALTER POLICY restricted_pay_select ON pay_statement TO iem_app;
--> statement-breakpoint
CREATE POLICY restricted_pay_owner_select ON pay_statement AS RESTRICTIVE FOR SELECT TO iem_owner
  USING ((status = 'approved' AND app_can_read_own_pay(teacher_id))
         OR (app_current_role() IS DISTINCT FROM 'teacher' AND app_can_read_pay(branch_id, teacher_id))
         OR (status = 'draft' AND coalesce(app_current_actor_type() = 'system', false)));
--> statement-breakpoint

-- ===== 2. app_staff_message_recipient(): 0152's, plus owner_weekly_summary =====================
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'
                 AND NOT EXISTS (SELECT 1 FROM public.password_reset_token t
                                  WHERE t.tenant_id = m.tenant_id AND t.user_id = m.user_id
                                    AND t.end_reason = 'used' AND t.used_at >= m.created_at))
             -- 0152 (#181): the data export link, to an active owner while the export can be downloaded.
             OR (m.message_type = 'data_export_ready' AND u.status = 'active' AND u.role = 'owner'
                 AND EXISTS (SELECT 1 FROM public.data_export e
                              WHERE e.tenant_id = m.tenant_id AND e.staff_message_id = m.id
                                AND e.status = 'ready' AND e.expires_at > now()))
             -- 0176 (#162): the weekly summary, to a login that is still an active owner.
             OR (m.message_type = 'owner_weekly_summary' AND u.status = 'active' AND u.role = 'owner'),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled')
       FOR SHARE OF u;
END
$$;
--> statement-breakpoint

-- ===== 3. app_owner_weekly_summary_measures ====================================================
-- One row of center-wide figures for the week p_week_start (a Monday) to the Sunday after it, in the
-- tenant's calendar; the *_before columns are the week before it. Counted as the overview counts
-- them, over the center's active branches:
--   collected_vnd       payments not voided, by local paid_at day (getCashMonths);
--   new_enrolments      enrolments started in the week of kind "new" (defaults row 181,
--                       enrolmentKinds: not cancelled, not a transfer, not a renewal, and the
--                       student's first);
--   leavers             students who left a branch (row 182), once per branch and week;
--   marks / attended    attendance of regular and make-up places in sessions not cancelled;
--                       present or late counts as attended (getCareMonths).
-- As of now, not of the week: overdue_vnd / overdue_count (app_owner_alert_measures), renewals_open
-- (renewals due or reminded), and approvals_*: what waits in the owner's inbox (#163), by type and
-- counted as its list counts (pay statements once per period and branch).
-- Aggregates only: no name, no id. Answers the system actor alone; never a signed-in user.
CREATE FUNCTION app_owner_weekly_summary_measures(p_week_start date)
  RETURNS TABLE (collected_vnd bigint, collected_before_vnd bigint,
                 new_enrolments integer, new_enrolments_before integer,
                 leavers integer, leavers_before integer,
                 marks integer, attended integer, marks_before integer, attended_before integer,
                 overdue_vnd bigint, overdue_count integer,
                 renewals_open integer,
                 approvals_discount integer, approvals_refund integer,
                 approvals_commission_statement integer, approvals_pay_statement integer,
                 approvals_promotion_draft integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_zone text;
  v_today date;
  v_from date;             -- the Monday of the week before
  v_to date;               -- the Monday after the week (exclusive)
  v_from_at timestamptz;
  v_week_at timestamptz;
  v_to_at timestamptz;
  v_branches uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT coalesce(public.app_current_actor_type() = 'system', false) THEN
    RAISE EXCEPTION 'weekly summary measures are read by the message worker only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'owner_weekly_summary_actor';
  END IF;
  SELECT t.time_zone, (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_zone, v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  IF p_week_start IS NULL OR extract(isodow FROM p_week_start) <> 1 OR p_week_start + 7 > v_today THEN
    RAISE EXCEPTION 'a weekly summary covers a whole week that has ended, from its Monday'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_from := p_week_start - 7;
  v_to := p_week_start + 7;
  v_from_at := v_from::timestamp AT TIME ZONE v_zone;
  v_week_at := p_week_start::timestamp AT TIME ZONE v_zone;
  v_to_at := v_to::timestamp AT TIME ZONE v_zone;
  v_branches := ARRAY(SELECT b.id FROM public.branch b
                       WHERE b.tenant_id = v_tenant AND b.status = 'active' AND public.app_branch_allowed(b.id));

  RETURN QUERY
  WITH cash AS (
    SELECT coalesce(pg_catalog.sum(p.amount_vnd) FILTER (WHERE p.paid_at >= v_week_at), 0)::bigint AS v,
           coalesce(pg_catalog.sum(p.amount_vnd) FILTER (WHERE p.paid_at < v_week_at), 0)::bigint AS b
      FROM public.payment p
     WHERE p.tenant_id = v_tenant AND p.branch_id = ANY (v_branches) AND p.voided_at IS NULL
       AND p.paid_at >= v_from_at AND p.paid_at < v_to_at
  ), enr AS (
    SELECT (pg_catalog.count(*) FILTER (WHERE e.start_date >= p_week_start))::int AS v,
           (pg_catalog.count(*) FILTER (WHERE e.start_date < p_week_start))::int AS b
      FROM public.enrolment e
     CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.min(p.created_at), 'infinity'::timestamptz) AS at
                           FROM public.payment p
                          WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id AND p.import_job_id IS NULL) ep
     WHERE e.tenant_id = v_tenant AND e.branch_id = ANY (v_branches) AND e.status <> 'cancelled'
       AND e.start_date >= v_from AND e.start_date < v_to
       AND NOT EXISTS (SELECT 1 FROM public.transfer_amount ta
                        WHERE ta.tenant_id = e.tenant_id AND ta.enrolment_id = e.id AND ta.direction = 'in')
       AND NOT EXISTS (SELECT 1 FROM public.renewal r
                        WHERE r.tenant_id = e.tenant_id AND r.renewed_enrolment_id = e.id AND r.status = 'renewed')
       AND NOT EXISTS (SELECT 1 FROM public.enrolment o
                        CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.min(p.created_at), 'infinity'::timestamptz) AS at
                                              FROM public.payment p
                                             WHERE p.tenant_id = o.tenant_id AND p.enrolment_id = o.id
                                               AND p.import_job_id IS NULL) op
                        WHERE o.tenant_id = e.tenant_id AND o.student_id = e.student_id AND o.id <> e.id
                          AND o.status <> 'cancelled'
                          AND (o.start_date, o.created_at, op.at, o.id) < (e.start_date, e.created_at, ep.at, e.id))
  ), lv AS (
    SELECT (pg_catalog.count(DISTINCT (l.branch_id, l.student_id)) FILTER (WHERE l.left_at >= v_week_at))::int AS v,
           (pg_catalog.count(DISTINCT (l.branch_id, l.student_id)) FILTER (WHERE l.left_at < v_week_at))::int AS b
      FROM public.student_leaving l
     WHERE l.tenant_id = v_tenant AND l.branch_id = ANY (v_branches)
       AND l.left_at >= v_from_at AND l.left_at < v_to_at
  ), att AS (
    SELECT (pg_catalog.count(*) FILTER (WHERE s.starts_at >= v_week_at))::int AS m,
           (pg_catalog.count(*) FILTER (WHERE s.starts_at >= v_week_at AND a.status IN ('present', 'late')))::int AS p,
           (pg_catalog.count(*) FILTER (WHERE s.starts_at < v_week_at))::int AS mb,
           (pg_catalog.count(*) FILTER (WHERE s.starts_at < v_week_at AND a.status IN ('present', 'late')))::int AS pb
      FROM public.class_session s
      JOIN public.attendance a ON a.tenant_id = s.tenant_id AND a.class_session_id = s.id
      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
     WHERE s.tenant_id = v_tenant AND s.branch_id = ANY (v_branches) AND s.status <> 'cancelled'
       AND s.starts_at >= v_from_at AND s.starts_at < v_to_at
       AND ce.tag IN ('regular', 'makeup')
  ), od AS (
    SELECT coalesce(pg_catalog.sum(m.overdue_vnd), 0)::bigint AS v, coalesce(pg_catalog.sum(m.overdue_count), 0)::int AS n
      FROM public.app_owner_alert_measures(NULL, 0) m
     WHERE m.branch_id IS NOT NULL
  )
  SELECT cash.v, cash.b, enr.v, enr.b, lv.v, lv.b, att.m, att.p, att.mb, att.pb, od.v, od.n,
         (SELECT pg_catalog.count(*) FROM public.renewal r
           WHERE r.tenant_id = v_tenant AND r.branch_id = ANY (v_branches) AND r.status IN ('due', 'reminded'))::int,
         (SELECT pg_catalog.count(*) FROM public.discount_request d
           WHERE d.tenant_id = v_tenant AND d.status = 'pending')::int,
         (SELECT pg_catalog.count(*) FROM public.refund f
           WHERE f.tenant_id = v_tenant AND f.status = 'requested')::int,
         (SELECT pg_catalog.count(*) FROM public.commission_statement s
           WHERE s.tenant_id = v_tenant AND s.status = 'draft'
             AND s.period_month < pg_catalog.date_trunc('month', v_today)::date)::int,
         (SELECT pg_catalog.count(DISTINCT (s.period_id, s.branch_id)) FROM public.pay_statement s
            JOIN public.payroll_period p ON p.tenant_id = s.tenant_id AND p.id = s.period_id
           WHERE s.tenant_id = v_tenant AND s.status = 'draft' AND p.status = 'in_review')::int,
         (SELECT pg_catalog.count(*) FROM public.promotion pr
           WHERE pr.tenant_id = v_tenant AND pr.status = 'draft')::int
    FROM cash CROSS JOIN enr CROSS JOIN lv CROSS JOIN att CROSS JOIN od;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_owner_weekly_summary_measures(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_owner_weekly_summary_measures(date) TO iem_app;
