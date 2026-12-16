-- Rollback of 0147_placement_tests (#165). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a placement test exists or audit_log holds a placement_test.* entry: lead history,
-- results and audit history are never deleted or rewritten by a rollback (remove them by hand, an
-- owner decision, first; a result with placement_test_id goes with them). Then drops
-- app_teacher_placement_tests, the triggers room_booking_placement_test, assessment_placement_test,
-- placement_test_check and placement_test_stamp with their functions, restores 0063's
-- assessment_insert / assessment_update / assessment_delete and 0116's assessment_select /
-- assessment_owner_select verbatim, drops app_teacher_placement_writer, the column
-- assessment.placement_test_id (its key, index and CHECK go with it) and the table placement_test,
-- and restores the audit action list of 0143_message_templates_approval (#130; 0144 and 0146 add
-- no action), verbatim. Room bookings with purpose placement_test and the stages leads moved to
-- stay (0086 bookings, 0051 stages). Deploy the previous app first: the #165 services write
-- placement_test and call app_teacher_placement_tests.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "placement_test" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "placement_test") THEN
    RAISE EXCEPTION 'placement tests exist; remove them (and their results) by hand before rolling back 0147';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('placement_test.booked', 'placement_test.cancelled',
                                                          'placement_test.result_saved', 'placement_test.result_removed')) THEN
    RAISE EXCEPTION 'audit_log has placement_test entries; remove them by hand before rolling back 0147';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_teacher_placement_tests(timestamptz, timestamptz);
DROP TRIGGER room_booking_placement_test ON room_booking;
DROP FUNCTION room_booking_placement_test();
DROP TRIGGER assessment_placement_test ON assessment;
DROP FUNCTION assessment_placement_test();

-- 0063's write policies and 0116's read policies on assessment, verbatim.
DROP POLICY assessment_select ON assessment;
CREATE POLICY assessment_select ON assessment AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_assessment(student_id));
DROP POLICY assessment_owner_select ON assessment;
CREATE POLICY assessment_owner_select ON assessment AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_assessment(student_id) OR app_current_actor_type() = 'anonymous');
DROP POLICY assessment_insert ON assessment;
CREATE POLICY assessment_insert ON assessment AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_assessment(kind, class_id, student_id));
DROP POLICY assessment_update ON assessment;
CREATE POLICY assessment_update ON assessment AS RESTRICTIVE FOR UPDATE
  USING (app_can_change_assessment(kind, class_id, student_id, entered_by))
  WITH CHECK (app_can_change_assessment(kind, class_id, student_id, entered_by));
DROP POLICY assessment_delete ON assessment;
CREATE POLICY assessment_delete ON assessment AS RESTRICTIVE FOR DELETE
  USING (app_can_change_assessment(kind, class_id, student_id, entered_by));
DROP FUNCTION app_teacher_placement_writer(uuid, uuid);

ALTER TABLE "assessment" DROP COLUMN "placement_test_id";
DROP TABLE "placement_test";
DROP FUNCTION placement_test_check();
DROP FUNCTION placement_test_stamp();

-- 0143's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded'));
