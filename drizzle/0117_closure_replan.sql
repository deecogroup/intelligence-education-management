-- ===== #102 closure re-plan ======================================================================
-- When a closure (holiday) is added after sessions were generated, the planner previews and confirms
-- moving the affected sessions to the end; a removed closure offers to put them back (issue #102,
-- slice C; defaults rows 20, 28, 252, 253; architecture.md §4 "Migrated: closure re-plan (#102)").
-- Journal idx 91 (`when` 1796913000000), tag 0117_closure_replan, after 0115_substitutes (#106,
-- idx 90; snapshot chained after 0115's). 0116 is held by #173 (open PR): whichever of the two lands
-- later rechains after the newest snapshot on main and, if it changes the audit action list, writes
-- the union.
--
-- What already existed and is reused unchanged: the cancel-with-replacement of #101 (status
-- `cancelled`, schedule_change `cancelled` + `replacement`, reason code center_closed),
-- schedule_change_guard (0104/0115: write the session first, then its log row), the room backstop
-- app_room_clash_check (0086: cancelled sessions never clash), class_session_busy_sync (0008),
-- app_relink_class_lessons (0026), the holiday table and its write policies (0015, row 20).
--
-- Generated part (drizzle-kit, from src/db/schema.ts), the whole migration (no hand-written SQL):
-- 1. class_session.clash_flagged_at (timestamptz, NULL): the "needs fixing" flag of AC3. Set by the
--    re-plan service on a replacement (or a put-back session) created although it clashes, or
--    without the class's room or teacher; cleared by a move, a cancel or clearSessionFlag. Written
--    under the existing class_session policies (planners; a teacher's update may change only the
--    status, class_session_guard compares the whole row). Partial index
--    class_session_tenant_flagged_idx (tenant_id, class_id) WHERE clash_flagged_at IS NOT NULL for the
--    class list count and the class detail.
-- 2. class_session_tenant_class_starts_key becomes a partial UNIQUE INDEX (same name, so the 23505
--    mapping by constraint name is unchanged) that leaves cancelled sessions out: a session can be
--    put back at the time of one cancelled for a closure (AC4) without un-cancelling it, so the
--    cancelled row and its schedule_change history stay as they are.
-- 3. schedule_change_reason_code_check gains `closure_removed` (the reason of a put-back move or
--    one-off add, AC4).
-- 4. The audit action list = 0115's plus holiday.sessions_replanned, holiday.sessions_restored and
--    class_session.flag_cleared (not restricted: no figure; app_audit_action_category unchanged).
--
-- Rollback: drizzle/down/0117_closure_replan.sql. Refuses while audit_log holds one of the three
-- actions, schedule_change holds a `closure_removed` row, a session is flagged, or two sessions of a
-- class share a start (a put-back next to its cancelled original); then restores 0115's constraint,
-- reason list and audit action list verbatim and drops the column. Deploy the previous app first.

ALTER TABLE "class_session" DROP CONSTRAINT "class_session_tenant_class_starts_key";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_reason_code_check";--> statement-breakpoint
ALTER TABLE "class_session" ADD COLUMN "clash_flagged_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "class_session_tenant_class_starts_key" ON "class_session" USING btree ("tenant_id","class_id","starts_at") WHERE "class_session"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "class_session_tenant_flagged_idx" ON "class_session" USING btree ("tenant_id","class_id") WHERE "class_session"."clash_flagged_at" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared'));--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_reason_code_check" CHECK ("schedule_change"."reason_code" is null or "schedule_change"."reason_code" in ('teacher_unavailable', 'room_unavailable', 'center_closed', 'family_request', 'low_attendance', 'other', 'closure_removed'));