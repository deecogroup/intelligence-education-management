-- Rollback of 0019_import_undo. Applied by `pnpm db:rollback` as the owner role.
-- Drops app_import_used_records, the guardian label (guardian.import_job_id, its guard, foreign
-- key and index) and the "written by" stamps of student, student_guardian and enrolment with
-- their triggers (bookkeeping only: nothing else reads them once the policies below are back),
-- restores the 0005 app_can_see_unlinked_guardian (no undo exception), the 0016 enrolment DELETE
-- policy (without the enrolment stamp) and the 0018 list of audit actions. Refuses to run while
-- audit_log holds import.undone entries: audit history is never deleted or rewritten, so such
-- entries must be exported and removed by hand (an owner decision) before rolling back.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'import.undone') THEN
    RAISE EXCEPTION 'audit_log has import.undone entries; remove them by hand before rolling back 0019';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION app_import_used_records(uuid) FROM iem_app;
DROP FUNCTION IF EXISTS app_import_used_records(uuid);

DROP POLICY IF EXISTS restricted_student_records_delete ON enrolment;
CREATE POLICY restricted_student_records_delete ON enrolment AS RESTRICTIVE FOR DELETE
  USING (app_can_see_student_records()
         AND (app_current_role() = 'owner'
              OR (source = 'import'
                  AND app_can_read_tuition(branch_id)
                  AND EXISTS (SELECT 1 FROM import_job j
                              WHERE j.tenant_id = enrolment.tenant_id AND j.id = enrolment.import_job_id
                                AND j.branch_id = enrolment.branch_id AND j.status = 'undone'
                                AND app_xact_wrote(j.last_write_xact)
                                AND NOT EXISTS (SELECT 1 FROM enrolment_price p
                                                WHERE p.tenant_id = enrolment.tenant_id
                                                  AND p.enrolment_id = enrolment.id
                                                  AND (p.revision > 1
                                                       OR coalesce(p.last_write_xact <> j.committed_xact, true)))))));

CREATE OR REPLACE FUNCTION app_can_see_unlinked_guardian(p_guardian_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT public.app_guardian_is_unlinked(p_guardian_id)
          AND (public.app_current_role() = 'owner'
               OR NOT EXISTS (SELECT 1 FROM public.guardian g
                              WHERE g.tenant_id = public.app_current_tenant_id()
                                AND g.id = p_guardian_id
                                AND NOT public.app_xact_wrote(g.last_write_xact))) $$;

DROP TRIGGER IF EXISTS guardian_import_job_guard ON guardian;
DROP FUNCTION IF EXISTS guardian_import_job_guard();
DROP TRIGGER IF EXISTS student_guardian_stamp_student ON student_guardian;
DROP FUNCTION IF EXISTS student_guardian_stamp_student();
DROP TRIGGER IF EXISTS enrolment_stamp_write_xact ON enrolment;
DROP TRIGGER IF EXISTS student_guardian_stamp_write_xact ON student_guardian;
DROP TRIGGER IF EXISTS student_stamp_write_xact ON student;

DROP INDEX IF EXISTS "guardian_tenant_import_job_idx";
ALTER TABLE "guardian" DROP CONSTRAINT IF EXISTS "guardian_import_job_fk";
ALTER TABLE "guardian" DROP COLUMN IF EXISTS "import_job_id";
ALTER TABLE "student_guardian" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "student" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "enrolment" DROP COLUMN IF EXISTS "last_write_xact";

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded'));
