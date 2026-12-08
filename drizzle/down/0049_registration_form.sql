-- Rollback of 0049_registration_form. Applied by `pnpm db:rollback` as the owner role.
-- Drops app_registration_form_detail, restores 0044's app_audit_action_category and the
-- 0047/0048 list of audit actions (no data change). Refuses while audit_log holds
-- registration_form.printed entries: audit history is never deleted by a rollback, so they must
-- be exported and removed by hand (an owner decision) first. A stored
-- registration_form.policy_text setting is left in place (tenant_setting accepts any key; the
-- code that reads it goes with the code rollback). FORCE RLS applies to the owner too; lifted
-- for the check.
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'registration_form.printed') THEN
    RAISE EXCEPTION 'audit_log has registration_form.printed entries; remove them by hand before rolling back 0049';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_registration_form_detail(uuid);

-- 0044's app_audit_action_category.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported')
             THEN 'tuition'
         END $$;

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed'));
