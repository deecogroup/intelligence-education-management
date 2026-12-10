-- Rollback of 0106_leave_requests (#104). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a leave.requested or leave.withdrawn entry (audit history is never
-- deleted or rewritten by a rollback; remove them by hand, an owner decision, first) or while a
-- part-day leave request exists (without its times it would silently become whole days; withdraw
-- or remove it by hand first). Then drops the withdrawal triggers, the preview and helper
-- functions, the six-argument submit and the four-argument app_leave_bounds, restores 0086's
-- app_leave_request_submit and leave_request_part_busy_sync verbatim, drops the notification table
-- **with its rows** (in-app notices only; the requests and parts they point at stay) and the two
-- time columns, and restores 0105's audit action list verbatim. Deploy the previous app first:
-- the #104 service calls the six-argument submit and reads notifications.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "leave_request" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('leave.requested', 'leave.withdrawn')) THEN
    RAISE EXCEPTION 'audit_log has leave.requested or leave.withdrawn entries; remove them by hand before rolling back 0106';
  END IF;
  IF EXISTS (SELECT 1 FROM "leave_request" WHERE "starts_time" IS NOT NULL OR "ends_time" IS NOT NULL) THEN
    RAISE EXCEPTION 'part-day leave requests exist; remove them by hand before rolling back 0106';
  END IF;
END $$;
ALTER TABLE "leave_request" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP TRIGGER leave_request_withdraw_notify ON leave_request;
DROP FUNCTION leave_request_withdraw_notify();
DROP FUNCTION app_leave_request_submit(uuid, date, date, time, time, text);
DROP FUNCTION app_leave_request_sessions(uuid, date, date, time, time);
DROP FUNCTION app_leave_request_check(uuid, date, date, time, time);
DROP FUNCTION app_leave_sessions(uuid, timestamptz, timestamptz);
DROP FUNCTION app_notify_branch_managers(uuid, text, text, uuid);

-- 0086's app_leave_request_submit, verbatim.
CREATE FUNCTION app_leave_request_submit(p_teacher_id uuid, p_starts_on date, p_ends_on date, p_reason text)
  RETURNS TABLE (leave_request_id uuid, leave_request_part_id uuid, branch_id uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_home uuid;
  v_active boolean;
  v_request uuid := gen_random_uuid();
  v_from timestamptz;
  v_to timestamptz;
  v_branches uuid[];
  v_branch uuid;
  v_part uuid;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'leave is requested by a signed-in user'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'leave_submit_role';
  END IF;
  SELECT t.home_branch_id, t.is_active INTO v_home, v_active
    FROM public.teacher t WHERE t.tenant_id = v_tenant AND t.id = p_teacher_id;
  IF NOT FOUND OR NOT v_active THEN
    RAISE EXCEPTION 'the teacher was not found or is not active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'leave_submit_teacher';
  END IF;
  -- coalesce: app_current_teacher_id() is NULL for every other role, and NOT (NULL OR false) is NULL.
  IF NOT coalesce(p_teacher_id = public.app_current_teacher_id() OR public.app_can_manage_teacher(v_home), false) THEN
    RAISE EXCEPTION 'leave is requested by the teacher, or by the owner, HR or a manager of the home branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'leave_submit_role';
  END IF;
  IF p_starts_on IS NULL OR p_ends_on IS NULL OR p_ends_on < p_starts_on OR p_ends_on - p_starts_on >= 366 THEN
    RAISE EXCEPTION 'a leave request needs a first and a last day, in order, less than a year apart'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'leave_submit_dates';
  END IF;
  SELECT lb.starts_at, lb.ends_at INTO v_from, v_to FROM public.app_leave_bounds(p_starts_on, p_ends_on) lb;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT b.branch_id), '{}'::uuid[]) INTO v_branches
    FROM public.teacher_busy_slot b
   WHERE b.tenant_id = v_tenant AND b.teacher_id = p_teacher_id AND b.source_type = 'class_session'
     AND b.starts_at < v_to AND b.ends_at > v_from;
  IF pg_catalog.cardinality(v_branches) = 0 THEN
    v_branches := ARRAY[v_home];
  END IF;
  INSERT INTO public.leave_request (id, tenant_id, teacher_id, home_branch_id, starts_on, ends_on, reason, created_by)
  VALUES (v_request, v_tenant, p_teacher_id, v_home, p_starts_on, p_ends_on,
          NULLIF(pg_catalog.btrim(p_reason), ''), public.app_current_user_id());
  FOREACH v_branch IN ARRAY v_branches LOOP
    v_part := gen_random_uuid();
    INSERT INTO public.leave_request_part (id, tenant_id, leave_request_id, teacher_id, home_branch_id, branch_id)
    VALUES (v_part, v_tenant, v_request, p_teacher_id, v_home, v_branch);
    leave_request_id := v_request;
    leave_request_part_id := v_part;
    branch_id := v_branch;
    RETURN NEXT;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION app_leave_request_submit(uuid, date, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_leave_request_submit(uuid, date, date, text) TO iem_app;

-- 0086's leave_request_part_busy_sync, verbatim (whole local days).
CREATE OR REPLACE FUNCTION leave_request_part_busy_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM public.teacher_busy_slot b
     WHERE b.tenant_id = OLD.tenant_id AND b.source_type = 'leave_request_part' AND b.source_id = OLD.id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'approved' THEN
    SELECT lb.starts_at, lb.ends_at INTO v_from, v_to
      FROM public.leave_request r
      CROSS JOIN LATERAL public.app_leave_bounds(r.starts_on, r.ends_on) lb
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.leave_request_id AND r.status = 'active';
    IF v_from IS NOT NULL THEN
      INSERT INTO public.teacher_busy_slot
        (tenant_id, teacher_id, branch_id, starts_at, ends_at, source_type, source_id)
      VALUES (NEW.tenant_id, NEW.teacher_id, NEW.branch_id, v_from, v_to, 'leave_request_part', NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
DROP FUNCTION app_leave_bounds(date, date, time, time);

DROP TABLE "notification";
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_times_check";
ALTER TABLE "leave_request" DROP COLUMN "starts_time";
ALTER TABLE "leave_request" DROP COLUMN "ends_time";

-- 0105's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved'));
