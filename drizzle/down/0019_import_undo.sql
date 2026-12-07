-- Rollback of 0019_import_undo. Applied by `pnpm db:rollback` as the owner role.
-- Drops app_import_used_records and app_import_student_stamp_excused, the guardian label
-- (guardian.import_job_id, its guard, foreign key and index), the "written by" stamps of student
-- (with previous_write_xact), student_guardian and enrolment with their triggers, and the
-- import_row copies of the student's previous stamp with their trigger (bookkeeping only:
-- nothing else reads them once the policies below are back),
-- restores the 0005 app_can_see_unlinked_guardian (no undo exception), the 0016 enrolment DELETE
-- policy (without the enrolment stamp), the 0016 import_job_status_guard (without undone_xact,
-- which is dropped), the table-wide UPDATE grant on student_guardian (0004) and the 0018 list of
-- audit actions. Refuses to run while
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
DROP FUNCTION IF EXISTS app_import_student_stamp_excused(uuid, uuid, uuid, xid8);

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

CREATE OR REPLACE FUNCTION import_job_status_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_same_xact boolean;
BEGIN
  IF NEW.status = 'committed' AND (TG_OP = 'INSERT' OR OLD.status <> 'committed')
     AND (public.app_current_actor_type() IS DISTINCT FROM 'user'
          OR public.app_current_role() IS NULL
          OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'sales')) THEN
    RAISE EXCEPTION 'only the owner, a branch manager or sales may save an import'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'undone' THEN
      RAISE EXCEPTION 'only a committed import job can be undone'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.committed_at := NULL;
    NEW.committed_by := NULL;
    NEW.committed_xact := NULL;
    NEW.undone_at := NULL;
    NEW.undone_by := NULL;
    IF NEW.status = 'committed' THEN
      NEW.committed_at := now();
      NEW.committed_by := public.app_current_user_id();
      NEW.committed_xact := pg_current_xact_id();
    END IF;
    RETURN NEW;
  END IF;

  v_same_xact := public.app_xact_wrote(OLD.last_write_xact);

  IF OLD.status = 'undone' THEN
    IF NEW.status <> 'undone' OR NOT v_same_xact THEN
      RAISE EXCEPTION 'an undone import job cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'committed' THEN
    IF NEW.status = 'undone' THEN
      IF public.app_current_role() IS NULL
         OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'sales') THEN
        RAISE EXCEPTION 'only the owner, a branch manager or sales may undo an import'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF (to_jsonb(NEW) - 'status' - 'undone_at' - 'undone_by' - 'updated_at' - 'last_write_xact')
         IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'undone_at' - 'undone_by' - 'updated_at' - 'last_write_xact') THEN
        RAISE EXCEPTION 'undoing an import changes only its status'
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.undone_at := now();
      NEW.undone_by := public.app_current_user_id();
    ELSIF NEW.status <> 'committed' OR NOT v_same_xact THEN
      RAISE EXCEPTION 'a committed import job can only be undone'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status = 'undone' THEN
    RAISE EXCEPTION 'only a committed import job can be undone'
      USING ERRCODE = 'check_violation';
  ELSIF NEW.status = 'committed' THEN
    NEW.committed_at := now();
    NEW.committed_by := public.app_current_user_id();
    NEW.committed_xact := pg_current_xact_id();
  END IF;
  RETURN NEW;
END
$$;

REVOKE UPDATE (relationship, is_primary) ON student_guardian FROM iem_app;
GRANT UPDATE ON student_guardian TO iem_app;

DROP TRIGGER IF EXISTS guardian_import_job_guard ON guardian;
DROP FUNCTION IF EXISTS guardian_import_job_guard();
DROP TRIGGER IF EXISTS student_guardian_stamp_student ON student_guardian;
DROP FUNCTION IF EXISTS student_guardian_stamp_student();
DROP TRIGGER IF EXISTS enrolment_stamp_write_xact ON enrolment;
DROP TRIGGER IF EXISTS student_guardian_stamp_write_xact ON student_guardian;
DROP TRIGGER IF EXISTS student_stamp_write_xact ON student;
DROP FUNCTION IF EXISTS student_stamp_write_xact();
DROP TRIGGER IF EXISTS import_row_stamp_student_previous ON import_row;
DROP FUNCTION IF EXISTS import_row_stamp_student_previous();

DROP INDEX IF EXISTS "guardian_tenant_import_job_idx";
ALTER TABLE "guardian" DROP CONSTRAINT IF EXISTS "guardian_import_job_fk";
ALTER TABLE "guardian" DROP COLUMN IF EXISTS "import_job_id";
ALTER TABLE "student_guardian" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "student" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "student" DROP COLUMN IF EXISTS "previous_write_xact";
ALTER TABLE "import_row" DROP COLUMN IF EXISTS "commit_previous_student_xact";
ALTER TABLE "import_row" DROP COLUMN IF EXISTS "undo_previous_student_xact";
ALTER TABLE "enrolment" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "import_job" DROP COLUMN IF EXISTS "undone_xact";

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded'));
