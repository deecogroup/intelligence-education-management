-- Rollback of 0016_enrolment_import. Applied by `pnpm db:rollback` as the owner role.
-- Restores the 0005 import job status guard and enrolment DELETE policy, the table-level
-- UPDATE grant on import_job, the 0014 list of audit actions (0014 runs after 0015), and drops
-- import_job.kind, import_mapping.kind (the mapping key goes back to tenant, branch, header signature),
-- enrolment.end_date, and the transaction stamps import_job.committed_xact and
-- enrolment_price.last_write_xact with the enrolment_price_stamp trigger (bookkeeping only:
-- the restored policy does not read them). Refuses to run while any of these would lose or change data:
-- import.student_enrolled audit entries (audit history is never deleted or rewritten), import
-- jobs or saved mappings of kind 'enrolments' (they would turn into student imports), or
-- enrolments with an end date. Such rows must be exported and removed by hand (an owner
-- decision) before rolling back. An enrolment without a price row stays as it is; with the old
-- policy only the owner can delete it.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_job" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'import.student_enrolled') THEN
    RAISE EXCEPTION 'audit_log has import.student_enrolled entries; remove them by hand before rolling back 0016';
  END IF;
  IF EXISTS (SELECT 1 FROM "import_job" WHERE "kind" <> 'students')
     OR EXISTS (SELECT 1 FROM "import_mapping" WHERE "kind" <> 'students') THEN
    RAISE EXCEPTION 'enrolment import jobs or saved mappings exist; remove them by hand before rolling back 0016';
  END IF;
  IF EXISTS (SELECT 1 FROM "enrolment" WHERE "end_date" IS NOT NULL) THEN
    RAISE EXCEPTION 'enrolments with an end date exist; remove the end dates by hand before rolling back 0016';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_job" FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment" FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION import_job_status_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_same_xact boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'undone' THEN
      RAISE EXCEPTION 'only a committed import job can be undone'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'committed' THEN
      NEW.committed_at := now();
      NEW.committed_by := public.app_current_user_id();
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
  END IF;
  RETURN NEW;
END
$$;

DROP POLICY IF EXISTS restricted_student_records_delete ON enrolment;
CREATE POLICY restricted_student_records_delete ON enrolment AS RESTRICTIVE FOR DELETE
  USING (app_can_see_student_records()
         AND (app_current_role() = 'owner'
              OR (source = 'import'
                  AND EXISTS (SELECT 1 FROM import_job j
                              WHERE j.tenant_id = enrolment.tenant_id AND j.id = enrolment.import_job_id
                                AND j.branch_id = enrolment.branch_id AND j.status = 'undone'
                                AND app_xact_wrote(j.last_write_xact))
                  AND (SELECT max(p.revision) FROM enrolment_price p
                       WHERE p.tenant_id = enrolment.tenant_id AND p.enrolment_id = enrolment.id) = 1)));

-- The stamps go after the policy that read them is replaced.
DROP TRIGGER IF EXISTS enrolment_price_stamp ON enrolment_price;
DROP FUNCTION IF EXISTS enrolment_price_stamp();
ALTER TABLE "enrolment_price" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "import_job" DROP COLUMN IF EXISTS "committed_xact";

REVOKE UPDATE (id, tenant_id, branch_id, created_by, status, file_key, file_name, headers,
  total_rows, mapping, summary, error_file_key, created_at, updated_at) ON "import_job" FROM iem_app;
GRANT UPDATE ON "import_job" TO iem_app;

ALTER TABLE "enrolment" DROP CONSTRAINT IF EXISTS "enrolment_end_date_check";
ALTER TABLE "enrolment" DROP COLUMN IF EXISTS "end_date";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_kind_check";
ALTER TABLE "import_job" DROP COLUMN IF EXISTS "kind";
ALTER TABLE "import_mapping" DROP CONSTRAINT IF EXISTS "import_mapping_kind_check";
ALTER TABLE "import_mapping" DROP CONSTRAINT IF EXISTS "import_mapping_pkey";
ALTER TABLE "import_mapping" DROP COLUMN IF EXISTS "kind";
ALTER TABLE "import_mapping" ADD CONSTRAINT "import_mapping_pkey" PRIMARY KEY("tenant_id","branch_id","header_signature");

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed'));
