-- Rollback of 0025_syllabus_import. Applied by `pnpm db:rollback` as the owner role. Refuses
-- while an import job or a saved mapping of kind 'syllabus' exists (their rows, created-lesson
-- links and undo data would be lost, and the kind checks could not be restored); remove them by
-- hand (an owner decision) first. Then restores app_import_used_records() of 0019 and
-- import_row_result_guard() of 0012, drops import_job_syllabus_guard, the syllabus stamps with
-- their triggers and grants (bookkeeping only), the new import_job and import_row columns with
-- their constraints and indexes, and the 'syllabus' kind from the kind checks.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "import_job" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "import_job" WHERE "kind" = 'syllabus')
     OR EXISTS (SELECT 1 FROM "import_mapping" WHERE "kind" = 'syllabus') THEN
    RAISE EXCEPTION 'syllabus import jobs or saved mappings exist; remove them by hand before rolling back 0025';
  END IF;
END $$;
ALTER TABLE "import_job" FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_import_used_records(p_job_id uuid)
  RETURNS TABLE (record_kind text, record_id uuid, student_id uuid, reason text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_caller_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_kind text;
  v_xact xid8;
BEGIN
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'sales') THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The job, under the caller's own branches.
  SELECT j.kind, j.committed_xact INTO v_kind, v_xact
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = p_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import job not found' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches
    FROM public.branch b WHERE b.tenant_id = v_tenant;
  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);

  IF v_kind = 'students' THEN
    PERFORM 1 FROM public.student s
      WHERE s.tenant_id = v_tenant
        AND (s.import_job_id = p_job_id
             OR s.id IN (SELECT r.student_id FROM public.import_row r
                         WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                           AND r.student_id IS NOT NULL
                           AND pg_catalog.jsonb_typeof(r.undo_data -> 'filled') = 'array'
                           AND pg_catalog.jsonb_array_length(r.undo_data -> 'filled') > 0))
      ORDER BY s.id FOR UPDATE;
    PERFORM 1 FROM public.guardian g
      WHERE g.tenant_id = v_tenant AND g.import_job_id = p_job_id ORDER BY g.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT s.id, s.last_write_xact FROM public.student s
       WHERE s.tenant_id = v_tenant AND s.import_job_id = p_job_id
    ),
    filled AS (
      SELECT DISTINCT s.id, s.last_write_xact FROM public.import_row r
        JOIN public.student s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
         AND pg_catalog.jsonb_typeof(r.undo_data -> 'filled') = 'array'
         AND pg_catalog.jsonb_array_length(r.undo_data -> 'filled') > 0
    ),
    -- Guardians the undo deletes: created by the job, linked to no student outside it.
    doomed AS (
      SELECT g.id, g.last_write_xact FROM public.guardian g
       WHERE g.tenant_id = v_tenant AND g.import_job_id = p_job_id
         AND NOT EXISTS (SELECT 1 FROM public.student_guardian sg
                         WHERE sg.tenant_id = g.tenant_id AND sg.guardian_id = g.id
                           AND sg.student_id NOT IN (SELECT c.id FROM created c))
    ),
    doomed_students AS (
      SELECT d.id AS guardian_id, sg.student_id FROM doomed d
        LEFT JOIN public.student_guardian sg ON sg.tenant_id = v_tenant AND sg.guardian_id = d.id
    ),
    used AS (
      SELECT 'student'::text AS k, c.id AS rid, c.id AS sid, 'edited'::text AS why
        FROM created c
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, c.id, c.last_write_xact)
      UNION ALL
      SELECT 'student', c.id, c.id, 'edited' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.student_guardian sg
                     WHERE sg.tenant_id = v_tenant AND sg.student_id = c.id
                       AND (sg.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL))
      UNION ALL
      SELECT 'student', c.id, c.id, 'enrolment' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'class' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_enrolment ce WHERE ce.tenant_id = v_tenant AND ce.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a WHERE a.tenant_id = v_tenant AND a.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'consent' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.consent_record cr WHERE cr.tenant_id = v_tenant AND cr.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'portal_account' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.portal_account pa WHERE pa.tenant_id = v_tenant AND pa.student_id = c.id)
          OR EXISTS (SELECT 1 FROM public.portal_account_student ps WHERE ps.tenant_id = v_tenant AND ps.student_id = c.id)
      UNION ALL
      SELECT 'student', f.id, f.id, 'edited' FROM filled f
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, f.id, f.last_write_xact)
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'edited' FROM doomed d JOIN doomed_students ds ON ds.guardian_id = d.id
       WHERE d.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL OR ds.student_id IS NULL
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'consent' FROM doomed_students ds
       WHERE EXISTS (SELECT 1 FROM public.consent_record cr WHERE cr.tenant_id = v_tenant AND cr.guardian_id = ds.guardian_id)
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'portal_account' FROM doomed_students ds
       WHERE EXISTS (SELECT 1 FROM public.portal_account pa WHERE pa.tenant_id = v_tenant AND pa.guardian_id = ds.guardian_id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'enrolments' THEN
    PERFORM 1 FROM public.enrolment e
      WHERE e.tenant_id = v_tenant AND e.import_job_id = p_job_id ORDER BY e.id FOR UPDATE;
    PERFORM 1 FROM public.student s
      WHERE s.tenant_id = v_tenant
        AND s.id IN (SELECT r.student_id FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.student_id IS NOT NULL AND r.undo_data ? 'previousStudentStatus')
      ORDER BY s.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT e.id, e.student_id, e.last_write_xact FROM public.enrolment e
       WHERE e.tenant_id = v_tenant AND e.import_job_id = p_job_id
    ),
    restored AS (
      SELECT DISTINCT s.id, s.last_write_xact FROM public.import_row r
        JOIN public.student s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id AND r.undo_data ? 'previousStudentStatus'
    ),
    used AS (
      SELECT 'enrolment'::text AS k, c.id AS rid, c.student_id AS sid, 'edited'::text AS why
        FROM created c WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'price_changed' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.enrolment_price p
                     WHERE p.tenant_id = v_tenant AND p.enrolment_id = c.id
                       AND (p.revision > 1 OR p.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL))
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'class' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_enrolment ce WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a
                       JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                      WHERE a.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'student', r.id, r.id, 'edited' FROM restored r
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, r.id, r.last_write_xact)
      UNION ALL
      SELECT 'student', r.id, r.id, 'enrolment' FROM restored r
       WHERE EXISTS (SELECT 1 FROM public.enrolment e
                     WHERE e.tenant_id = v_tenant AND e.student_id = r.id AND e.status = 'active'
                       AND e.import_job_id IS DISTINCT FROM p_job_id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;
  END IF;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN;
END
$$;

CREATE OR REPLACE FUNCTION import_row_result_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_tenant uuid;
  v_job uuid;
  v_branch uuid;
  v_status text;
  v_same_xact boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_tenant := OLD.tenant_id;
    v_job := OLD.import_job_id;
    v_branch := OLD.branch_id;
  ELSE
    v_tenant := NEW.tenant_id;
    v_job := NEW.import_job_id;
    v_branch := NEW.branch_id;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.import_job_id IS DISTINCT FROM OLD.import_job_id THEN
    RAISE EXCEPTION 'an import row stays with its import job'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT j.status, public.app_xact_wrote(j.last_write_xact) INTO v_status, v_same_xact
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = v_job AND j.branch_id = v_branch;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF v_status IN ('committed', 'undone') AND NOT v_same_xact THEN
    IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE'
       AND pg_catalog.pg_trigger_depth() > 1
       AND (to_jsonb(NEW) - 'student_id' - 'guardian_id' - 'enrolment_id' - 'updated_at')
           = (to_jsonb(OLD) - 'student_id' - 'guardian_id' - 'enrolment_id' - 'updated_at')
       AND (NEW.student_id IS NULL OR NEW.student_id = OLD.student_id)
       AND (NEW.guardian_id IS NULL OR NEW.guardian_id = OLD.guardian_id)
       AND (NEW.enrolment_id IS NULL OR NEW.enrolment_id = OLD.enrolment_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'rows of a committed or undone import job change only in the transaction that commits or undoes it'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF v_status = 'undone' THEN
    RETURN NEW; -- undone by this transaction (above)
  END IF;
  IF NEW.status = 'undone' THEN
    RAISE EXCEPTION 'an import row is undone only with its job'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (v_status = 'committed')
     AND (NEW.status = 'imported' OR NEW.guardian_id IS NOT NULL OR NEW.enrolment_id IS NOT NULL
          OR NEW.undo_data IS NOT NULL) THEN
    RAISE EXCEPTION 'import results are written only by the transaction that commits the job'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;


DROP TRIGGER IF EXISTS import_job_syllabus_guard ON import_job;
DROP FUNCTION IF EXISTS import_job_syllabus_guard();
REVOKE UPDATE (syllabus_mode, undo_data) ON import_job FROM iem_app;
REVOKE UPDATE (last_write_xact) ON syllabus FROM iem_app;
DROP TRIGGER IF EXISTS syllabus_lesson_stamp_syllabus ON syllabus_lesson;
DROP FUNCTION IF EXISTS syllabus_lesson_stamp_syllabus();
DROP TRIGGER IF EXISTS syllabus_lesson_stamp_write_xact ON syllabus_lesson;
DROP TRIGGER IF EXISTS syllabus_stamp_write_xact ON syllabus;

ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_kind_check";
ALTER TABLE "import_mapping" DROP CONSTRAINT IF EXISTS "import_mapping_kind_check";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_course_check";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_syllabus_mode_check";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_syllabus_mode_committed_check";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_undo_data_check";
DROP INDEX IF EXISTS "import_job_tenant_course_idx";
DROP INDEX IF EXISTS "import_row_tenant_syllabus_lesson_idx";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_course_fk";
ALTER TABLE "import_row" DROP CONSTRAINT IF EXISTS "import_row_syllabus_lesson_fk";
ALTER TABLE "import_job" DROP COLUMN IF EXISTS "course_id";
ALTER TABLE "import_job" DROP COLUMN IF EXISTS "syllabus_mode";
ALTER TABLE "import_job" DROP COLUMN IF EXISTS "undo_data";
ALTER TABLE "import_row" DROP COLUMN IF EXISTS "syllabus_lesson_id";
ALTER TABLE "syllabus" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "syllabus_lesson" DROP COLUMN IF EXISTS "last_write_xact";
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_kind_check" CHECK ("import_job"."kind" in ('students', 'enrolments'));
ALTER TABLE "import_mapping" ADD CONSTRAINT "import_mapping_kind_check" CHECK ("import_mapping"."kind" in ('students', 'enrolments'));
