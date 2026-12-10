-- ===== #144 moving a student to another class of the same course ===========================
-- Issue #144 (slice C; spec 03 "Classes"; defaults rows 24, 41, 89, 255-259; architecture.md §4
-- "Migrated: moving a student to another class (#144)"). Journal idx 94 (`when` 1796916000000),
-- tag 0120_class_move, after 0118_staff_invitations (#77, idx 93; snapshot chained after 0118's).
-- 0119 is held by another thread (portal payments): whichever lands second rechains its journal
-- entry and snapshot after the other and writes the union of the audit action lists.
--
-- Generated part (drizzle-kit, from src/db/schema.ts): class_enrolment.moved_from_id (nullable
-- uuid), its key to the old roster row of the same tenant (edited by hand to ON DELETE SET NULL
-- ("moved_from_id"), as schedule_change_session_fk in 0104), the partial unique index
-- class_enrolment_tenant_moved_from_key (a row is moved out of at most once; also the "moved to"
-- lookup from the old row), CHECK class_enrolment_moved_from_check (only a regular place, never
-- itself), and the audit action list = 0118's plus class.student_moved (not restricted: ids,
-- dates and a lesson offset, no figure; app_audit_action_category is unchanged).
--
-- No new table: a move is the old regular row's left_on set to the day before, plus a new
-- regular row in the other class whose moved_from_id names the old row, written together by
-- C's moveStudentToClass in one transaction. Who and when: the class.student_moved audit entry.
-- The per-session schedule_change log (0104) is not used: it describes a session that changed,
-- not one student's place. Lessons skipped or repeated are derived at read time from the
-- sessions' syllabus links (as pauses derive the end date, 0054); the figure shown and confirmed
-- is kept in the audit entry only.
--
-- Hand-written part (below the generated statements):
-- 1. class_enrolment_move_guard (AFTER INSERT, so row security refuses first; SECURITY INVOKER,
--    reads under the caller's row security; 23514 class_enrolment_move_check): a row with
--    moved_from_id names a regular row the caller can see, of the same enrolment and student, in
--    another class, whose left_on is the day before the new row's joined_on. Same course and
--    branch follow from the same enrolment (class_enrolment_course_guard and
--    class_enrolment_enrolment_fk). The app role has no UPDATE grant on moved_from_id (0005's
--    column grant list is unchanged), so the link is written only on INSERT; only the key's SET
--    NULL action clears it. The link records the move as it was made: a later correction of the
--    old row's left date (only earlier, #39) leaves a gap and the link stays.
-- No definer, no policy change: class_enrolment_plan_insert (owner, branch manager, sales;
-- defaults row 41) already governs the insert, class_enrolment_plan_update the left date.
--
-- Rollback: drizzle/down/0120_class_move.sql. Refuses while audit_log holds class.student_moved
-- (audit history is not rewritten by a rollback); then drops the guard, the column with its key,
-- index and CHECK (the roster rows stay; only the link goes) and restores 0118's audit list.

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD COLUMN "moved_from_id" uuid;--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_moved_from_fk" FOREIGN KEY ("tenant_id","moved_from_id") REFERENCES "public"."class_enrolment"("tenant_id","id") ON DELETE SET NULL ("moved_from_id") ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "class_enrolment_tenant_moved_from_key" ON "class_enrolment" USING btree ("tenant_id","moved_from_id") WHERE "class_enrolment"."moved_from_id" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved'));--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_moved_from_check" CHECK ("class_enrolment"."moved_from_id" is null or ("class_enrolment"."tag" = 'regular' and "class_enrolment"."moved_from_id" <> "class_enrolment"."id"));
--> statement-breakpoint

-- ===== 1. class_enrolment_move_guard ==========================================================
CREATE FUNCTION class_enrolment_move_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.moved_from_id IS NULL THEN
    RETURN NULL;
  END IF;
  -- Under the caller's row security: a row they cannot see is "not found".
  IF NOT EXISTS (
    SELECT 1 FROM public.class_enrolment o
     WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.moved_from_id
       AND o.tag = 'regular'
       AND o.enrolment_id = NEW.enrolment_id AND o.student_id = NEW.student_id
       AND o.class_id <> NEW.class_id
       AND o.left_on IS NOT NULL AND o.left_on = NEW.joined_on - 1
  ) THEN
    RAISE EXCEPTION 'a moved place names the regular place of the same enrolment in another class, left the day before it joins'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'class_enrolment_move_check';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_enrolment_move_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_enrolment_move_guard AFTER INSERT ON class_enrolment
  FOR EACH ROW EXECUTE FUNCTION class_enrolment_move_guard();
