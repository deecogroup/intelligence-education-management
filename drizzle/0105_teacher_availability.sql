ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved'));--> statement-breakpoint
-- ===== #103 hand-written part ==================================================================
-- Teacher weekly availability (#103, slice C). Builds on 0086 (#76): teacher_availability, its
-- branch policy and app_can_write_availability() are unchanged.
--
-- In short:
-- 1. Audit action availability.saved (the CHECK above; generated from AUDIT_ACTIONS). Not
--    restricted, so app_audit_action_category is unchanged.
-- 2. teacher_availability_reader (TO iem_owner, SELECT, only while app.availability_reader =
--    'on'): lets the definer below read the teacher's rows at branches the caller does not hold.
--    Never applies to iem_app (the role is the boundary; any session can set the setting).
-- 3. app_teacher_availability_elsewhere(teacher, branch, from): the teacher's `available` ranges at
--    every OTHER branch still valid on or after `from`, for the cross-branch overlap and travel
--    buffer check of a save (AC2). A branch manager or HR of branch 1 cannot read the teacher's
--    branch-2 rows under the branch policy, yet must not save a week that collides with them. The
--    branch is returned only when the caller holds it (NULL otherwise: "another branch", like the
--    clash checker's `busy`); times and dates are returned, nothing else (no kind, id or version).
--
-- Rollback: drizzle/down/0105_teacher_availability.sql. It refuses while audit_log holds an
-- availability.saved entry (audit history is never deleted by a rollback), then drops the function
-- and the policy and restores 0104's audit action list verbatim. No table changes. Deploy the
-- previous app first: the #103 service calls the function and writes the entries.

-- ===== 2. Owner-role reader policy (marker, the 0086 leave_request_part_reader pattern) ========
CREATE POLICY teacher_availability_reader ON teacher_availability FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id()
         AND pg_catalog.current_setting('app.availability_reader', true) = 'on');
--> statement-breakpoint

-- ===== 3. The teacher's availability at the other branches (#103 AC2) ==========================
-- SECURITY DEFINER (owner role, pinned search_path), VOLATILE (it sets and restores the marker).
-- * Who: a signed-in user (`user` actor) for whom app_can_write_availability(teacher, branch) is
--   true: the teacher themself, or the owner, HR or a branch manager holding `branch`. Anyone else
--   (sales, accountant, another branch, the portal, jobs): 42501 availability_elsewhere_role.
-- * The teacher must teach at `branch` (teacher_branch): 23514 availability_teacher_branch.
-- * `from` NULL: 22023 availability_elsewhere_from.
-- * Rows: kind `available` only (a day off at another branch never collides), branch <> `branch`,
--   valid_to NULL or >= `from`. The restrictive teacher_availability_teacher_select still applies
--   (a teacher caller is the teacher, so it passes).
-- The marker is set to 'on' for this one query only and the caller's value is put back, so a value
-- set beforehand never widens what anyone reads, and nothing else in the transaction sees it on.
CREATE FUNCTION app_teacher_availability_elsewhere(p_teacher_id uuid, p_branch_id uuid, p_from date)
  RETURNS TABLE (branch_id uuid, weekday smallint, start_time time, end_time time,
                 valid_from date, valid_to date)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_reader text := pg_catalog.current_setting('app.availability_reader', true);
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_write_availability(p_teacher_id, p_branch_id) THEN
    RAISE EXCEPTION 'not allowed to check this teacher''s availability'
      USING ERRCODE = '42501', CONSTRAINT = 'availability_elsewhere_role';
  END IF;
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'a first day is required' USING ERRCODE = '22023', CONSTRAINT = 'availability_elsewhere_from';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.teacher_branch tb
                  WHERE tb.tenant_id = public.app_current_tenant_id()
                    AND tb.teacher_id = p_teacher_id AND tb.branch_id = p_branch_id) THEN
    RAISE EXCEPTION 'the teacher does not teach at this branch'
      USING ERRCODE = '23514', CONSTRAINT = 'availability_teacher_branch';
  END IF;
  PERFORM pg_catalog.set_config('app.availability_reader', 'on', true);
  RETURN QUERY
  SELECT CASE WHEN public.app_branch_allowed(a.branch_id) THEN a.branch_id END,
         a.weekday, a.start_time, a.end_time, a.valid_from, a.valid_to
    FROM public.teacher_availability a
   WHERE a.tenant_id = public.app_current_tenant_id()
     AND a.teacher_id = p_teacher_id
     AND a.branch_id <> p_branch_id
     AND a.kind = 'available'
     AND (a.valid_to IS NULL OR a.valid_to >= p_from)
   ORDER BY a.weekday, a.start_time, a.valid_from;
  PERFORM pg_catalog.set_config('app.availability_reader', coalesce(v_reader, ''), true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_teacher_availability_elsewhere(uuid, uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_teacher_availability_elsewhere(uuid, uuid, date) TO iem_app;
