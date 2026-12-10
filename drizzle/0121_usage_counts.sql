CREATE TABLE "active_student_count" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"month" date NOT NULL,
	"student_count" integer NOT NULL,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "active_student_count_tenant_branch_month_key" UNIQUE("tenant_id","branch_id","month"),
	CONSTRAINT "active_student_count_month_check" CHECK ("active_student_count"."month" = date_trunc('month', "active_student_count"."month")::date),
	CONSTRAINT "active_student_count_student_count_check" CHECK ("active_student_count"."student_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "active_student_count" ADD CONSTRAINT "active_student_count_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "active_student_count" ADD CONSTRAINT "active_student_count_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "active_student_count_tenant_month_idx" ON "active_student_count" USING btree ("tenant_id","month");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'usage.recalculated'));--> statement-breakpoint
-- ===== #182 hand-written part ===================================================================
-- Active students per branch and month, for billing the plan (issue #182; architecture.md §4
-- "Migrated: active-student usage counts"; ADR 0006 amendment of 2026-12-10). Generated above from
-- src/db/schema.ts: the table active_student_count and the audit action usage.recalculated
-- (AUDIT_ACTIONS). Hand-written below:
--
--   1. active_student_count: RLS (tenant and branch), read by the owner and the `system` actor
--      only, written only by the definer below (the app role has SELECT only), updated_at trigger.
--   2. app_usage_recalculate_month(p_month): the only writer; `system` actor only. Counts, per
--      branch, the distinct students with an enrolment at the branch at any time during the
--      tenant-calendar month, and upserts one row per branch (idempotent; a branch that had a row
--      and now counts nobody keeps its row with 0). Returns each branch's previous and new count,
--      so the job can audit a change to a month that has ended.
--
-- Counting rule (defaults row 256, a guess): an enrolment of the branch counts for a month when
-- it is not `cancelled`, starts on or before the month's last day, and its last day is on or
-- after the month's first day. Its last day is `end_date` when set; an `active` enrolment without
-- an end date is open (counts every month from its start); a `finished` one without an end date
-- counts in its start month only (when it ended is unknown). Pauses do not change the count (a
-- paused student is still enrolled). A student counts once per branch and month however many
-- enrolments they have there; a student at two branches in one month (a branch transfer, or two
-- courses) counts at both, so the center's total is the sum of its branches.
--
-- Platform read (no platform-admin concept exists yet; #185 is undecided): there is NO
-- cross-tenant read path. The platform usage report loops over listActiveTenantIds() and reads
-- each center's rows as that center's `system` actor (withSystemActor), as ADR 0003 and ADR 0006
-- §4 require for billing counts. When the platform admin (#185) exists, its `platform` actor is
-- added to the SELECT policy below in that issue's migration.
--
-- Numbering: 0121 at journal idx 95, after 0119_portal_payments (idx 94, #132). 0120 is claimed by
-- another open PR; whichever merges second rechains (journal order, `when`, snapshot prevId and
-- the audit action list). The audit action list is 0119's (= 0118's) plus usage.recalculated.
--
-- Rollback: drizzle/down/0121_usage_counts.sql (see its header).

-- ===== 1. active_student_count: RLS, grants, trigger ===========================================
ALTER TABLE active_student_count ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE active_student_count FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON active_student_count
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- Readers: the center's owner (a signed-in `user` with the owner role) and the `system` actor (the
-- usage job and the platform report). Branch managers, accountants, sales, HR, teachers, the
-- portal (anonymous) and the `platform` placeholder read nothing.
CREATE POLICY active_student_count_select ON active_student_count AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner'), false));
--> statement-breakpoint
-- Writers: app_usage_recalculate_month() only (it runs as iem_owner), for the `system` actor. The
-- app role has no INSERT or UPDATE grant, so these also hold if a grant were added by mistake.
CREATE POLICY active_student_count_insert ON active_student_count AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY active_student_count_update ON active_student_count AS RESTRICTIVE FOR UPDATE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- No DELETE by anyone but the tenant cascade (offboarding): no grant, and a restrictive false.
CREATE POLICY active_student_count_delete ON active_student_count AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT ON active_student_count TO iem_app;
--> statement-breakpoint
CREATE TRIGGER active_student_count_touch_updated_at BEFORE UPDATE ON active_student_count
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 2. app_usage_recalculate_month ===========================================================
-- Recalculates one tenant-calendar month of the context's center (p_month = its first day).
-- `system` actor only (42501 otherwise), with every branch of the center in the context
-- (withSystemActor sets them; a partial list would undercount, 42501). p_month must be the first
-- day of a month that has started in the center's time zone (22023 otherwise: no future months).
-- One run per center and month at a time (advisory lock), so `previous_count` is what the run
-- replaced. Returns one row per branch written: branch_id, previous_count (NULL when the branch
-- had no row for the month), student_count. Counts only; no student ids leave the function.
CREATE FUNCTION app_usage_recalculate_month(p_month date)
  RETURNS TABLE (branch_id uuid, previous_count integer, student_count integer)
  LANGUAGE plpgsql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_last date;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'only the usage job (system actor) recalculates usage counts'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'active_student_count_actor';
  END IF;
  IF EXISTS (SELECT 1 FROM public.branch b
              WHERE b.tenant_id = v_tenant AND NOT coalesce(public.app_branch_allowed(b.id), false)) THEN
    RAISE EXCEPTION 'the usage job needs every branch of the center in its context'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'active_student_count_branches';
  END IF;
  IF p_month IS NULL OR p_month <> pg_catalog.date_trunc('month', p_month)::date THEN
    RAISE EXCEPTION 'the month must be given as its first day'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'active_student_count_month_check';
  END IF;
  IF p_month > pg_catalog.date_trunc('month', public.app_tenant_today())::date THEN
    RAISE EXCEPTION 'a month that has not started cannot be counted'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'active_student_count_month_future';
  END IF;
  v_last := (p_month + interval '1 month' - interval '1 day')::date;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('active_student_count:' || v_tenant::text || ':' || p_month::text, 0));

  RETURN QUERY
  WITH counted AS (
    SELECT e.branch_id, count(DISTINCT e.student_id)::integer AS n
      FROM public.enrolment e
     WHERE e.tenant_id = v_tenant
       AND e.status <> 'cancelled'
       AND e.start_date <= v_last
       AND CASE WHEN e.end_date IS NOT NULL THEN e.end_date
                WHEN e.status = 'active' THEN 'infinity'::date
                ELSE e.start_date END >= p_month
     GROUP BY e.branch_id
  ), stored AS (
    SELECT c.branch_id, c.student_count
      FROM public.active_student_count c
     WHERE c.tenant_id = v_tenant AND c.month = p_month
  ), target AS (
    SELECT coalesce(n.branch_id, s.branch_id) AS branch_id, s.student_count AS previous_count,
           coalesce(n.n, 0) AS student_count
      FROM counted n FULL JOIN stored s ON s.branch_id = n.branch_id
  ), written AS (
    INSERT INTO public.active_student_count AS a (tenant_id, branch_id, month, student_count, calculated_at)
    SELECT v_tenant, t.branch_id, p_month, t.student_count, pg_catalog.now() FROM target t
    ON CONFLICT ON CONSTRAINT active_student_count_tenant_branch_month_key
      DO UPDATE SET student_count = EXCLUDED.student_count, calculated_at = EXCLUDED.calculated_at
    RETURNING a.branch_id
  )
  SELECT t.branch_id, t.previous_count, t.student_count
    FROM target t JOIN written w ON w.branch_id = t.branch_id
   ORDER BY t.branch_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_usage_recalculate_month(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_usage_recalculate_month(date) TO iem_app;
