ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed'));
-- ===== #414 hand-written part ==================================================================
-- Reports → Pay and commission: per-person breakdown ("Theo giáo viên", "Theo tư vấn viên"; issue
-- #414, slice A; follow-up of #170 / 0099; roles.md "Pay and commission report"; defaults rows 34,
-- 240, 400, 401; architecture.md "Migrated: pay and commission report per person (#414)").
-- Above: generated by drizzle-kit from src/db/schema.ts (the audit action list = 0154's plus
-- pay_report.people_viewed and commission_report.people_viewed; 0155 and 0156 add none). Below:
-- hand-written. Journal idx 123 (`when` 1797440000000), tag 0157_pay_commission_report_people,
-- after 0156_portal_sign_in_index (#158, idx 122, `when` 1797360000000; snapshot
-- 0157_snapshot.json chained after 0156_snapshot.json).
--
-- No table, column, index, policy or grant change on a table. The two functions read the rows
-- 0099's functions read (0087's pay_statement / pay_statement_line / payroll_period, 0055's
-- commission_statement / commission_line), through their row security as the caller, on the same
-- tenant-scoped paths: payroll_period_tenant_starts_key, pay_statement_tenant_branch_period_idx,
-- pay_statement_line_tenant_statement_idx, commission_statement_tenant_branch_month_idx,
-- commission_line_tenant_statement_idx, commission_line_tenant_branch_earned_idx. Grouping by
-- person happens after those scans, so no new index is needed; names come from teacher / app_user
-- by primary key.
--
-- In short:
-- 1. Audit category: 0151's app_audit_action_category plus pay_report.people_viewed in `pay` and
--    commission_report.people_viewed in `commission`.
-- 2. Setting readers app_pay_report_people_roles() / app_commission_report_people_roles(): the
--    tenant settings pay.report_people_roles (default branch_manager, accountant, hr) and
--    commission.report_people_roles (default branch_manager, accountant), defaults row 400. A
--    missing or invalid stored value reads as the default (never raises: the owner's screen only
--    saves valid lists).
-- 3. app_pay_report_people(branches, from, to): teacher pay per teacher and month, approved and
--    draft kept apart. Same refusal as app_pay_report_months (42501 pay_report_role), plus 42501
--    pay_report_people_role for a pay reader other than the owner whose role the setting leaves
--    out.
-- 4. app_commission_report_people(branches, from, to): commission per salesperson and month,
--    approved, draft and unfiled kept apart. Same refusal as app_commission_report_months (42501
--    commission_report_role: HR, teachers, sales, the portal, jobs), plus 42501
--    commission_report_people_role for a commission reader other than the owner whose role the
--    setting leaves out.
--
-- Rollback: drizzle/down/0157_pay_commission_report_people.sql. It refuses while audit_log holds a
-- pay_report.people_viewed or commission_report.people_viewed entry (audit history is never
-- deleted by a rollback), then drops the four functions and restores 0151's category and 0154's
-- audit list verbatim. Stored values of the two settings stay in tenant_setting (the previous app
-- does not read them).

-- ===== 1. Restricted audit actions =============================================================
-- Mirrors AUDIT_RESTRICTED_ACTIONS (src/lib/audit/actions.ts); tests/db/audit-restricted.test.ts
-- keeps the two equal. 0151's function plus the two people views, each in its section's family.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated',
                             'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'renewal.reminder_previewed', -- 0139
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled',
                             'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used',
                             'makeup_credit.released',
                             'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', -- 0148
                             'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', -- 0148
                             'referral.recorded', 'referral.guardian_changed', 'referral.removed', -- 0149
                             'referral.rewarded', 'referral.list_viewed') -- 0149
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported',
                             'pay_report.people_viewed') -- 0157
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported',
                             'commission_report.people_viewed') -- 0157
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
           WHEN p_action IN ('discount_request.proposed', 'discount_request.approved',     -- 0151
                             'discount_request.declined', 'discount_request.withdrawn')     -- 0151
             THEN 'discount'                                                                 -- 0151
         END $$;
--> statement-breakpoint

-- ===== 2. Setting readers (defaults row 400) ===================================================
-- pay.report_people_roles: a JSON array of distinct roles among branch_manager, accountant, hr
-- (the owner always sees the breakdown and is not an option). Missing or invalid: the default,
-- every one of them (the registry's default; tests/db/tenant-settings.test.ts compares).
CREATE FUNCTION app_pay_report_people_roles() RETURNS text[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'pay.report_people_roles';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'array'
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_value) AS e(v)
                 WHERE pg_catalog.jsonb_typeof(e.v) <> 'string'
                    OR (e.v #>> '{}') NOT IN ('branch_manager', 'accountant', 'hr'))
     OR (SELECT pg_catalog.count(DISTINCT e.v) FROM pg_catalog.jsonb_array_elements(v_value) AS e(v))
        <> pg_catalog.jsonb_array_length(v_value) THEN
    RETURN ARRAY['branch_manager', 'accountant', 'hr'];
  END IF;
  RETURN ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_value));
END
$$;
--> statement-breakpoint
-- commission.report_people_roles: as above among branch_manager, accountant (HR never reads
-- commission). Missing or invalid: both.
CREATE FUNCTION app_commission_report_people_roles() RETURNS text[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'commission.report_people_roles';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'array'
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_value) AS e(v)
                 WHERE pg_catalog.jsonb_typeof(e.v) <> 'string'
                    OR (e.v #>> '{}') NOT IN ('branch_manager', 'accountant'))
     OR (SELECT pg_catalog.count(DISTINCT e.v) FROM pg_catalog.jsonb_array_elements(v_value) AS e(v))
        <> pg_catalog.jsonb_array_length(v_value) THEN
    RETURN ARRAY['branch_manager', 'accountant'];
  END IF;
  RETURN ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_value));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_pay_report_people_roles(), app_commission_report_people_roles() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_pay_report_people_roles(), app_commission_report_people_roles() TO iem_app;
--> statement-breakpoint

-- ===== 3. Teacher pay per teacher and month (#414) =============================================
-- app_pay_report_people(p_branch_ids uuid[], p_from date, p_to date), SECURITY INVOKER: every row
-- read is filtered by row security as the caller (restricted_pay_select: the pay readers of the
-- branch, drafts included; payroll_period_select), exactly as app_pay_report_months.
-- * Who: a signed-in owner, branch manager, accountant or HR (42501 pay_report_role otherwise),
--   and, unless the owner, a role in pay.report_people_roles (42501 pay_report_people_role
--   otherwise). Row security then limits the branches.
-- * Arguments: as app_pay_report_months (22023 pay_report_filter).
-- * One row per teacher and month with at least one statement part at the branches read, ordered
--   by teacher id then month. The teacher's parts at several of those branches are added up (a
--   branch manager sees only their branches' parts). Month and amounts as app_pay_report_months:
--   approved_* = approved parts (final), draft_* = draft parts (provisional), never added;
--   *_statement_count = parts; *_line_count = lines; unpriced_line_count = draft session lines
--   with no rate (not in draft_vnd). teacher_name = the teacher's display name, else full name
--   (NULL only if the teacher row is not readable).
CREATE FUNCTION app_pay_report_people(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (teacher_id uuid, teacher_name text, month date,
                 approved_vnd bigint, approved_statement_count integer, approved_line_count integer,
                 draft_vnd bigint, draft_statement_count integer, draft_line_count integer,
                 unpriced_line_count integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'accountant', 'hr') THEN
    RAISE EXCEPTION 'the pay report is read by the owner, branch managers, accountants and HR only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pay_report_role';
  END IF;
  IF v_role <> 'owner' AND NOT (v_role = ANY (public.app_pay_report_people_roles())) THEN
    RAISE EXCEPTION 'pay per teacher in the report is not shown to this role (tenant setting pay.report_people_roles)'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pay_report_people_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 119))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a month range needs two first days of months in order, at most 120 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'pay_report_filter';
  END IF;

  RETURN QUERY
  WITH st AS (
    SELECT s.id, s.teacher_id AS t, s.status AS st,
           pg_catalog.date_trunc('month', p.starts_on)::date AS m
      FROM public.pay_statement s
      JOIN public.payroll_period p ON p.tenant_id = s.tenant_id AND p.id = s.period_id
     WHERE s.tenant_id = v_tenant
       AND p.starts_on >= p_from
       AND p.starts_on < (p_to + pg_catalog.make_interval(months => 1))::date
       AND (p_branch_ids IS NULL OR s.branch_id = ANY (p_branch_ids))
  ), ln AS (
    SELECT l.statement_id AS sid,
           pg_catalog.count(*)::integer AS n,
           pg_catalog.count(*) FILTER (WHERE l.amount_vnd IS NULL)::integer AS unpriced,
           coalesce(pg_catalog.sum(l.amount_vnd), 0)::numeric AS amt
      FROM public.pay_statement_line l
     WHERE l.tenant_id = v_tenant AND l.statement_id IN (SELECT st.id FROM st)
     GROUP BY l.statement_id
  ), per AS (
    SELECT st.t, st.m,
           coalesce(pg_catalog.sum(ln.amt) FILTER (WHERE st.st = 'approved'), 0)::bigint AS a_amt,
           pg_catalog.count(*) FILTER (WHERE st.st = 'approved')::integer AS a_n,
           coalesce(pg_catalog.sum(ln.n) FILTER (WHERE st.st = 'approved'), 0)::integer AS a_l,
           coalesce(pg_catalog.sum(ln.amt) FILTER (WHERE st.st = 'draft'), 0)::bigint AS d_amt,
           pg_catalog.count(*) FILTER (WHERE st.st = 'draft')::integer AS d_n,
           coalesce(pg_catalog.sum(ln.n) FILTER (WHERE st.st = 'draft'), 0)::integer AS d_l,
           coalesce(pg_catalog.sum(ln.unpriced) FILTER (WHERE st.st = 'draft'), 0)::integer AS unpriced
      FROM st
      LEFT JOIN ln ON ln.sid = st.id
     GROUP BY st.t, st.m
  )
  SELECT per.t, coalesce(t.display_name, t.full_name), per.m,
         per.a_amt, per.a_n, per.a_l, per.d_amt, per.d_n, per.d_l, per.unpriced
    FROM per
    LEFT JOIN public.teacher t ON t.tenant_id = v_tenant AND t.id = per.t
   ORDER BY per.t, per.m;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_pay_report_people(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_pay_report_people(uuid[], date, date) TO iem_app;
--> statement-breakpoint

-- ===== 4. Commission per salesperson and month (#414; defaults row 34) =========================
-- app_commission_report_people(p_branch_ids uuid[], p_from date, p_to date), SECURITY INVOKER:
-- row security as the caller (restricted_commission_select), exactly as
-- app_commission_report_months.
-- * Who: a signed-in owner, branch manager or accountant (42501 commission_report_role otherwise:
--   HR, teachers, sales, the portal and jobs), and, unless the owner, a role in
--   commission.report_people_roles (42501 commission_report_people_role otherwise).
-- * Arguments: as app_commission_report_months (22023 commission_report_filter).
-- * One row per salesperson and month with a statement or an unfiled line at the branches read,
--   ordered by salesperson id then month; their statements at several of those branches are added
--   up. Months and amounts as app_commission_report_months: a statement counts in its
--   period_month with sum(lines) + tier_bonus_vnd; approved_* (final), draft_* and unfiled_*
--   (lines on no statement yet, in the month of earned_on; both provisional) are kept apart and a
--   late line counts once. sales_name = app_user.full_name (NULL only if not readable).
CREATE FUNCTION app_commission_report_people(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (sales_user_id uuid, sales_name text, month date,
                 approved_vnd bigint, approved_statement_count integer, approved_line_count integer,
                 draft_vnd bigint, draft_statement_count integer, draft_line_count integer,
                 unfiled_vnd bigint, unfiled_line_count integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'the commission report is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_report_role';
  END IF;
  IF v_role <> 'owner' AND NOT (v_role = ANY (public.app_commission_report_people_roles())) THEN
    RAISE EXCEPTION 'commission per salesperson in the report is not shown to this role (tenant setting commission.report_people_roles)'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_report_people_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 119))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a month range needs two first days of months in order, at most 120 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'commission_report_filter';
  END IF;

  RETURN QUERY
  WITH st AS (
    SELECT s.id, s.sales_user_id AS u, s.status AS st, s.period_month AS m, s.tier_bonus_vnd AS bonus
      FROM public.commission_statement s
     WHERE s.tenant_id = v_tenant
       AND s.period_month >= p_from AND s.period_month <= p_to
       AND (p_branch_ids IS NULL OR s.branch_id = ANY (p_branch_ids))
  ), ln AS (
    SELECT l.statement_id AS sid, pg_catalog.count(*)::integer AS n,
           coalesce(pg_catalog.sum(l.amount_vnd), 0)::numeric AS amt
      FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.statement_id IN (SELECT st.id FROM st)
     GROUP BY l.statement_id
  ), filed AS (
    SELECT st.u, st.m,
           coalesce(pg_catalog.sum(coalesce(ln.amt, 0) + st.bonus) FILTER (WHERE st.st = 'approved'), 0) AS a_amt,
           pg_catalog.count(*) FILTER (WHERE st.st = 'approved')::integer AS a_n,
           coalesce(pg_catalog.sum(ln.n) FILTER (WHERE st.st = 'approved'), 0)::integer AS a_l,
           coalesce(pg_catalog.sum(coalesce(ln.amt, 0) + st.bonus) FILTER (WHERE st.st = 'draft'), 0) AS d_amt,
           pg_catalog.count(*) FILTER (WHERE st.st = 'draft')::integer AS d_n,
           coalesce(pg_catalog.sum(ln.n) FILTER (WHERE st.st = 'draft'), 0)::integer AS d_l
      FROM st
      LEFT JOIN ln ON ln.sid = st.id
     GROUP BY st.u, st.m
  ), unfiled AS (
    SELECT l.sales_user_id AS u, pg_catalog.date_trunc('month', l.earned_on)::date AS m,
           coalesce(pg_catalog.sum(l.amount_vnd), 0) AS amt, pg_catalog.count(*)::integer AS n
      FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.statement_id IS NULL
       AND l.earned_on >= p_from
       AND l.earned_on < (p_to + pg_catalog.make_interval(months => 1))::date
       AND (p_branch_ids IS NULL OR l.branch_id = ANY (p_branch_ids))
     GROUP BY 1, 2
  ), per AS (
    SELECT coalesce(f.u, x.u) AS u, coalesce(f.m, x.m) AS m,
           coalesce(f.a_amt, 0)::bigint AS a_amt, coalesce(f.a_n, 0) AS a_n, coalesce(f.a_l, 0) AS a_l,
           coalesce(f.d_amt, 0)::bigint AS d_amt, coalesce(f.d_n, 0) AS d_n, coalesce(f.d_l, 0) AS d_l,
           coalesce(x.amt, 0)::bigint AS x_amt, coalesce(x.n, 0) AS x_n
      FROM filed f
      FULL JOIN unfiled x ON x.u = f.u AND x.m = f.m
  )
  SELECT per.u, usr.full_name, per.m,
         per.a_amt, per.a_n, per.a_l, per.d_amt, per.d_n, per.d_l, per.x_amt, per.x_n
    FROM per
    LEFT JOIN public.app_user usr ON usr.tenant_id = v_tenant AND usr.id = per.u
   ORDER BY per.u, per.m;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_commission_report_people(uuid[], date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_commission_report_people(uuid[], date, date) TO iem_app;
