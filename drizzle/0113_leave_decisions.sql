ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined'));--> statement-breakpoint
-- ===== #105 hand-written part ==================================================================
-- Leave decisions (#105, slice C). Builds on 0086 (#76) and 0106 (#104): leave_request,
-- leave_request_part, their policies, guards, the decision/withdrawal lock, the busy-slot
-- projection, app_leave_request_parts() and the notification table are unchanged. A decision
-- stays the plain app UPDATE 0086 planned (leave_request_part SET status, note, version under
-- leave_request_part_decide = app_can_decide_leave(branch): the owner or a manager of that branch;
-- never back to pending; frozen once withdrawn).
--
-- In short:
-- 1. Audit action leave.decided (the CHECK above, generated from AUDIT_ACTIONS; entity
--    leave_request_part, branch of the part). Not restricted: app_audit_action_category unchanged.
-- 2. Notification kinds leave.approved and leave.declined (the CHECK above, NOTIFICATION_KINDS;
--    defaults row 248):
--    leave_request_part_decision_notify (AFTER UPDATE OF status, SECURITY DEFINER) tells the
--    teacher's own login (active profile, active login, never the decider) that a branch's part was
--    decided; entity = the part, so the screen shows that part's note under the part's policies.
-- 3. "Needs substitute" stays derived, not stored (0086's decision; defaults row 249): a session needs a substitute
--    while an approved part of an active request covers it at the part's branch and the leave's
--    teacher is still its effective teacher (substitute if set, else teacher), and it is neither
--    cancelled nor taught. Assigning a substitute (#106) takes it off the list; withdrawing the
--    request or moving the session out of the leave does too, with nothing to keep in step. Two
--    SECURITY INVOKER readers state the rule once (the caller's own policies apply to every table):
--    app_leave_part_sessions(part) for a part's detail (AC1, AC2) and
--    app_leave_needs_substitute(branches, from, to) for the branch's to-do list (AC2, #106).
--
-- Numbering: follows 0112 (#178, merged first; journal idx 88; 0111 is an unused number). The
-- audit action list above is 0112's (= 0110's; 0112 left it unchanged) plus leave.decided; the
-- notification kind list is 0112's (= 0106's; 0110 and 0112 left it unchanged) plus the two kinds.
--
-- Rollback: drizzle/down/0113_leave_decisions.sql. It refuses while audit_log holds a leave.decided
-- entry, deletes the leave.approved / leave.declined notifications (in-app notices only; the parts
-- keep their decisions), drops the trigger and the two readers and restores 0112's audit action
-- list and notification kind list verbatim. Deploy the previous app first: the #105 service calls
-- the readers.

-- ===== 2. The teacher is told of each decision (#105 AC3) ======================================
-- leave_request_part_decision_notify: when a part's status changes to approved or declined, one
-- notification (kind 'leave.' || status, entity the part) to the login linked to the part's teacher
-- when the profile is active and the login is active, unless the decider is that login. Nothing
-- for a teacher without a login. SECURITY DEFINER: the app has no INSERT on notification. It runs
-- only on an update the caller's own policies admitted (leave_request_part_decide), reads only the
-- teacher and login rows (tenant-level) and returns nothing.
CREATE FUNCTION leave_request_part_decision_notify() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved', 'declined') THEN
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    SELECT NEW.tenant_id, u.id, 'leave.' || NEW.status, 'leave_request_part', NEW.id
      FROM public.teacher t
      JOIN public.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.app_user_id
     WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.teacher_id AND t.is_active
       AND u.status = 'active' AND u.id IS DISTINCT FROM public.app_current_user_id();
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION leave_request_part_decision_notify() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leave_request_part_decision_notify AFTER UPDATE OF status ON leave_request_part
  FOR EACH ROW EXECUTE FUNCTION leave_request_part_decision_notify();
--> statement-breakpoint

-- ===== 3. Sessions of a part and the needs-substitute list (#105 AC1, AC2; #106) ===============
-- app_leave_part_sessions(part) -> (class_session_id, starts_at, ends_at, status,
--   substitute_teacher_id, needs_substitute), by start: the sessions at the part's branch that
--   overlap the leave (app_leave_bounds, part days included; back to back is not an overlap), not
--   cancelled, where the leave's teacher is the class teacher or the substitute. needs_substitute:
--   the part is approved, the request active, the session not taught and the leave's teacher still
--   its effective teacher. A session the teacher's class has handed to someone else is listed with
--   that substitute (covered). No rows when the caller cannot read the part. SECURITY INVOKER:
--   the part, the request and the sessions are read under the caller's own policies.
CREATE FUNCTION app_leave_part_sessions(p_leave_request_part_id uuid)
  RETURNS TABLE (class_session_id uuid, starts_at timestamptz, ends_at timestamptz, status text,
                 substitute_teacher_id uuid, needs_substitute boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT s.id, s.starts_at, s.ends_at, s.status, s.substitute_teacher_id,
               (p.status = 'approved' AND r.status = 'active' AND s.status <> 'taught'
                AND coalesce(s.substitute_teacher_id, s.teacher_id) = p.teacher_id)
          FROM public.leave_request_part p
          JOIN public.leave_request r ON r.tenant_id = p.tenant_id AND r.id = p.leave_request_id
          CROSS JOIN LATERAL public.app_leave_bounds(r.starts_on, r.ends_on, r.starts_time, r.ends_time) lb
          JOIN public.class_session s
            ON s.tenant_id = p.tenant_id AND s.branch_id = p.branch_id
           AND s.starts_at < lb.ends_at AND s.ends_at > lb.starts_at AND s.status <> 'cancelled'
           AND (s.teacher_id = p.teacher_id OR s.substitute_teacher_id = p.teacher_id)
         WHERE p.tenant_id = public.app_current_tenant_id() AND p.id = p_leave_request_part_id
         ORDER BY s.starts_at, s.id $$;
--> statement-breakpoint
-- app_leave_needs_substitute(branches, from, to) -> (class_session_id, branch_id,
--   leave_request_part_id, leave_request_id, teacher_id, starts_at, ends_at), by start: the
--   sessions of the given branches starting before `to` and ending after `from` that need a
--   substitute (the rule above: approved part of an active request at the session's branch, the
--   leave covers the session, not cancelled or taught, the leave's teacher still the effective
--   teacher). Only branches whose parts the caller reads count (SECURITY INVOKER: the owner and
--   managers of the branch; the service allows the owner and branch managers only). The request
--   filter on days (a day either side for the zone) keeps old leave out before the session join.
CREATE FUNCTION app_leave_needs_substitute(p_branch_ids uuid[], p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (class_session_id uuid, branch_id uuid, leave_request_part_id uuid,
                 leave_request_id uuid, teacher_id uuid, starts_at timestamptz, ends_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT s.id, s.branch_id, p.id, r.id, p.teacher_id, s.starts_at, s.ends_at
          FROM public.leave_request_part p
          JOIN public.leave_request r
            ON r.tenant_id = p.tenant_id AND r.id = p.leave_request_id AND r.status = 'active'
           AND r.ends_on >= (p_from AT TIME ZONE 'UTC')::date - 1
           AND r.starts_on <= (p_to AT TIME ZONE 'UTC')::date + 1
          CROSS JOIN LATERAL public.app_leave_bounds(r.starts_on, r.ends_on, r.starts_time, r.ends_time) lb
          JOIN public.class_session s
            ON s.tenant_id = p.tenant_id AND s.branch_id = p.branch_id
           AND s.starts_at < lb.ends_at AND s.ends_at > lb.starts_at
           AND s.starts_at < p_to AND s.ends_at > p_from
           AND s.status NOT IN ('cancelled', 'taught')
           AND (s.substitute_teacher_id = p.teacher_id
                OR (s.substitute_teacher_id IS NULL AND s.teacher_id = p.teacher_id))
         WHERE p.tenant_id = public.app_current_tenant_id() AND p.branch_id = ANY (p_branch_ids)
           AND p.status = 'approved'
         ORDER BY s.starts_at, s.id $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_part_sessions(uuid),
  app_leave_needs_substitute(uuid[], timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave_part_sessions(uuid),
  app_leave_needs_substitute(uuid[], timestamptz, timestamptz) TO iem_app;
