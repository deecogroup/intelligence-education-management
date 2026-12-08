-- Rollback of 0032_payments. Applied by `pnpm db:rollback` as the owner role.
-- Drops the payment functions, guards and the five tables (payment_schedule, payment, receipt,
-- receipt_counter, commission_accrual_job) and restores 0031's list of audit actions (0028-0031
-- added none, so it equals 0027's). Refuses to run while any payment exists or audit_log holds
-- payment.recorded / payment.voided entries: money rows and audit history are never deleted by
-- a rollback, so they must be exported and removed by hand (an owner decision) first. Instalment
-- rows, receipt counters and accrual requests without payments are dropped with their tables.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "payment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "payment") THEN
    RAISE EXCEPTION 'payments exist; export and remove them by hand before rolling back 0032';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('payment.recorded', 'payment.voided')) THEN
    RAISE EXCEPTION 'audit_log has payment entries; remove them by hand before rolling back 0032';
  END IF;
END $$;
ALTER TABLE "payment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_tuition_status(uuid[]);
DROP FUNCTION IF EXISTS app_void_payment(uuid, text);
DROP FUNCTION IF EXISTS app_record_payment(uuid, bigint, text, timestamptz, uuid, uuid);
DROP FUNCTION IF EXISTS app_receipt_number(uuid, timestamptz);
DROP FUNCTION IF EXISTS app_payment_roles_setting(text, text[]);

-- Tables (their policies, grants and triggers go with them), children first.
DROP TABLE IF EXISTS "commission_accrual_job";
DROP TABLE IF EXISTS "receipt";
DROP TABLE IF EXISTS "receipt_counter";
DROP TABLE IF EXISTS "payment";
DROP TABLE IF EXISTS "payment_schedule";

DROP FUNCTION IF EXISTS commission_accrual_job_guard();
DROP FUNCTION IF EXISTS payment_guard();
DROP FUNCTION IF EXISTS payment_schedule_guard();

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected'));
