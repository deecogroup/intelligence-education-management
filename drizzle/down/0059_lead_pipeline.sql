-- Rollback of 0059_lead_pipeline (#108). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a lead.created / lead.moved / lead.list_viewed entry (audit history
-- is never deleted or rewritten; remove them by hand, an owner decision, first), and while any lead
-- has a note (dropping the column would lose what staff wrote; clear the notes by hand first).
-- Then revokes the column grant, drops lead_note_check and lead.note, and restores 0057's audit
-- action list verbatim (0059's is 0057's plus the three lead actions). app_audit_action_category
-- was not changed by 0059.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "lead" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('lead.created', 'lead.moved', 'lead.list_viewed')) THEN
    RAISE EXCEPTION 'audit_log has lead entries; remove them by hand before rolling back 0059';
  END IF;
  IF EXISTS (SELECT 1 FROM "lead" WHERE "note" IS NOT NULL) THEN
    RAISE EXCEPTION 'leads have notes; clear them by hand before rolling back 0059';
  END IF;
END $$;
ALTER TABLE "lead" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

REVOKE UPDATE ("note") ON "lead" FROM iem_app;
ALTER TABLE "lead" DROP CONSTRAINT IF EXISTS "lead_note_check";
ALTER TABLE "lead" DROP COLUMN IF EXISTS "note";

-- 0057's action list, verbatim (0057 is the migration before this one).
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted'));
