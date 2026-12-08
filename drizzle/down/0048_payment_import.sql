-- Rollback of 0048_payment_import. Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a payment import job or saved mapping exists, or a payment has method 'other'
-- (an imported payment can only leave through its import's undo, and an undone job is removed by
-- the owner by hand; a payment, its method and its import trail are never cut down by a
-- rollback). Then restores 0041's payment_guard, app_void_payment and app_enrolment_payments, 0019's
-- import_job_status_guard, 0025's import_row_result_guard and app_import_used_records, the
-- always-false DELETE policy of payment (0032), drops the tuition policies of the import tables
-- and the three new functions, the new columns with their constraints and indexes, and
-- 'payments' / 'other' from the kind and method checks.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "import_job" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "payment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "import_job" WHERE "kind" = 'payments')
     OR EXISTS (SELECT 1 FROM "import_mapping" WHERE "kind" = 'payments') THEN
    RAISE EXCEPTION 'payment import jobs or saved mappings exist; remove them by hand before rolling back 0048';
  END IF;
  IF EXISTS (SELECT 1 FROM "payment" WHERE "method" = 'other' OR "import_job_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'payments with method other or from an import exist; 0048 cannot be rolled back';
  END IF;
END $$;
ALTER TABLE "import_job" FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" FORCE ROW LEVEL SECURITY;
ALTER TABLE "payment" FORCE ROW LEVEL SECURITY;

-- 0041's app_void_payment, verbatim (every void queues payment_voided again).
CREATE OR REPLACE FUNCTION app_void_payment(p_payment_id uuid, p_reason text)
  RETURNS TABLE (payment_id uuid, enrolment_id uuid, branch_id uuid, amount_vnd bigint,
                 voided_at timestamptz, own_same_day boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_payment public.payment%ROWTYPE;
  v_enrolment uuid;
  v_time_zone text;
  v_any_roles text[];
  v_own_roles text[];
  v_any boolean;
  v_own boolean;
  v_reason text := pg_catalog.btrim(p_reason);
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'payments are voided by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  v_any_roles := public.app_payment_roles_setting('payments.void_roles', ARRAY['owner', 'branch_manager', 'accountant']);
  v_own_roles := public.app_payment_roles_setting('payments.void_own_same_day_roles', ARRAY['sales']);
  IF NOT coalesce(v_role = ANY (v_any_roles) OR v_role = ANY (v_own_roles), false) THEN
    RAISE EXCEPTION 'this role may not void payments'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  -- The enrolment lock first (as app_record_payment and app_replace_payment_schedule), then the row.
  SELECT p.enrolment_id INTO v_enrolment FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;
  IF FOUND THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
  END IF;
  SELECT * INTO v_payment FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'payment_not_found';
  END IF;
  IF v_payment.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'the payment is already voided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_already_voided';
  END IF;
  SELECT t.time_zone INTO v_time_zone FROM public.tenant t WHERE t.id = v_tenant;
  v_any := v_role = ANY (v_any_roles);
  v_own := v_role = ANY (v_own_roles)
           AND v_payment.recorded_by = v_user
           AND (v_payment.created_at AT TIME ZONE v_time_zone)::date = (v_now AT TIME ZONE v_time_zone)::date;
  IF NOT public.app_can_write_tuition(v_payment.branch_id) OR NOT (coalesce(v_any, false) OR coalesce(v_own, false)) THEN
    RAISE EXCEPTION 'this role may not void this payment'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'a void needs a reason of 1 to 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_void_reason_check';
  END IF;

  UPDATE public.payment p SET voided_at = v_now, voided_by = v_user, void_reason = v_reason
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_payment.branch_id, v_payment.id, 'payment_voided');
  RETURN QUERY SELECT v_payment.id, v_payment.enrolment_id, v_payment.branch_id, v_payment.amount_vnd,
                      v_now, NOT coalesce(v_any, false);
END
$$;

DROP FUNCTION IF EXISTS app_import_payment(uuid, uuid, bigint, text, timestamptz, text, text);
DROP FUNCTION IF EXISTS app_import_undo_payments(uuid);

-- 0041's app_enrolment_payments, verbatim (the return type changes back: DROP and CREATE).
DROP FUNCTION IF EXISTS app_enrolment_payments(uuid[]);
CREATE FUNCTION app_enrolment_payments(p_enrolment_ids uuid[])
  RETURNS TABLE (payment_id uuid, enrolment_id uuid, branch_id uuid, amount_vnd bigint, method text,
                 paid_at timestamptz, note text, created_at timestamptz,
                 recorded_by uuid, recorded_by_name text, receipt_id uuid, receipt_number text,
                 voided_at timestamptz, voided_by uuid, voided_by_name text, void_reason text,
                 corrects_payment_id uuid, corrected_by_payment_id uuid)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT p.id, p.enrolment_id, p.branch_id, p.amount_vnd, p.method, p.paid_at, p.note, p.created_at,
         p.recorded_by, ru.full_name, r.id, r.receipt_number,
         p.voided_at, p.voided_by, vu.full_name, p.void_reason,
         p.corrects_payment_id, c.id
    FROM public.payment p
    LEFT JOIN public.receipt r ON r.tenant_id = p.tenant_id AND r.payment_id = p.id
    LEFT JOIN public.payment c ON c.tenant_id = p.tenant_id AND c.corrects_payment_id = p.id
    LEFT JOIN public.app_user ru ON ru.tenant_id = p.tenant_id AND ru.id = p.recorded_by
    LEFT JOIN public.app_user vu ON vu.tenant_id = p.tenant_id AND vu.id = p.voided_by
   WHERE p.tenant_id = public.app_current_tenant_id()
     AND p.enrolment_id = ANY (p_enrolment_ids)
     AND public.app_can_read_tuition(p.branch_id)
   ORDER BY p.enrolment_id, p.paid_at, p.created_at, p.id;
END
$$;

REVOKE ALL ON FUNCTION app_enrolment_payments(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_enrolment_payments(uuid[]) TO iem_app;

-- 0025's app_import_used_records, verbatim (grants are kept by CREATE OR REPLACE).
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
  v_course uuid;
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
  SELECT j.kind, j.committed_xact, j.course_id INTO v_kind, v_xact, v_course
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = p_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import job not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- A syllabus job is checked (and so undone) only by its course's syllabus editors (#91 AC5),
  -- judged with the caller's own branches, before the widening below.
  IF v_kind = 'syllabus' AND NOT coalesce(public.app_can_manage_course(v_course), false) THEN
    RAISE EXCEPTION 'a syllabus import is undone only by a user who may edit the course''s syllabus'
      USING ERRCODE = 'insufficient_privilege';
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

  ELSIF v_kind = 'syllabus' THEN
    -- The syllabus row first (the lock the editor takes too), then the job's lessons.
    PERFORM 1 FROM public.syllabus s
      WHERE s.tenant_id = v_tenant AND s.course_id = v_course FOR UPDATE;
    PERFORM 1 FROM public.syllabus_lesson l
      WHERE l.tenant_id = v_tenant
        AND l.id IN (SELECT r.syllabus_lesson_id FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.syllabus_lesson_id IS NOT NULL)
      ORDER BY l.id FOR UPDATE;

    RETURN QUERY
    WITH
    syl AS (
      SELECT s.id, s.last_write_xact FROM public.syllabus s
       WHERE s.tenant_id = v_tenant AND s.course_id = v_course
    ),
    created AS (
      SELECT l.id, l.last_write_xact FROM public.import_row r
        JOIN public.syllabus_lesson l ON l.tenant_id = r.tenant_id AND l.id = r.syllabus_lesson_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
    ),
    used AS (
      SELECT 'syllabus'::text AS k, s.id AS rid, NULL::uuid AS sid, 'edited'::text AS why
        FROM syl s WHERE s.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'syllabus', s.id, NULL, 'edited' FROM syl s
       WHERE EXISTS (SELECT 1 FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.status = 'imported' AND r.syllabus_lesson_id IS NULL)
      UNION ALL
      SELECT 'course', v_course, NULL, 'edited' WHERE NOT EXISTS (SELECT 1 FROM syl)
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'edited' FROM created c
       WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'taught' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_session cs
                     WHERE cs.tenant_id = v_tenant AND cs.syllabus_lesson_id = c.id AND cs.status = 'taught')
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'lesson_report' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.lesson_report lr
                     WHERE lr.tenant_id = v_tenant AND lr.syllabus_lesson_id = c.id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;
  END IF;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN;
END
$$;


-- 0025's import_row_result_guard, verbatim.
CREATE OR REPLACE FUNCTION import_row_result_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_tenant uuid;
  v_job uuid;
  v_branch uuid;
  v_status text;
  v_same_xact boolean;
  v_kind text;
  v_course uuid;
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

  SELECT j.status, public.app_xact_wrote(j.last_write_xact), j.kind, j.course_id
    INTO v_status, v_same_xact, v_kind, v_course
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = v_job AND j.branch_id = v_branch;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF v_kind = 'syllabus' AND pg_catalog.pg_trigger_depth() = 1
     AND NOT coalesce(public.app_can_manage_course(v_course), false) THEN
    RAISE EXCEPTION 'rows of a syllabus import are written only by a user who may edit the course''s syllabus'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_status IN ('committed', 'undone') AND NOT v_same_xact THEN
    IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE'
       AND pg_catalog.pg_trigger_depth() > 1
       AND (to_jsonb(NEW) - 'student_id' - 'guardian_id' - 'enrolment_id' - 'syllabus_lesson_id' - 'updated_at')
           = (to_jsonb(OLD) - 'student_id' - 'guardian_id' - 'enrolment_id' - 'syllabus_lesson_id' - 'updated_at')
       AND (NEW.student_id IS NULL OR NEW.student_id = OLD.student_id)
       AND (NEW.guardian_id IS NULL OR NEW.guardian_id = OLD.guardian_id)
       AND (NEW.enrolment_id IS NULL OR NEW.enrolment_id = OLD.enrolment_id)
       AND (NEW.syllabus_lesson_id IS NULL OR NEW.syllabus_lesson_id = OLD.syllabus_lesson_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'rows of a committed or undone import job change only in the transaction that commits or undoes it'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF NEW.syllabus_lesson_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.syllabus_lesson_id IS DISTINCT FROM OLD.syllabus_lesson_id)
     AND (v_kind IS DISTINCT FROM 'syllabus'
          OR NOT EXISTS (SELECT 1 FROM public.syllabus_lesson l
                         WHERE l.tenant_id = v_tenant AND l.id = NEW.syllabus_lesson_id
                           AND l.course_id = v_course)) THEN
    RAISE EXCEPTION 'an import row records only a lesson of its syllabus import''s course'
      USING ERRCODE = 'check_violation';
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
          OR NEW.syllabus_lesson_id IS NOT NULL OR NEW.undo_data IS NOT NULL) THEN
    RAISE EXCEPTION 'import results are written only by the transaction that commits the job'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;


-- 0019's import_job_status_guard, verbatim; then the helper it no longer calls.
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
    NEW.undone_xact := NULL;
    IF NEW.status = 'committed' THEN
      NEW.committed_at := now();
      NEW.committed_by := public.app_current_user_id();
      NEW.committed_xact := pg_current_xact_id();
    END IF;
    RETURN NEW;
  END IF;

  v_same_xact := public.app_xact_wrote(OLD.last_write_xact);
  -- undone_xact is the guard's alone: kept on every update, stamped only at the move to 'undone'.
  NEW.undone_xact := OLD.undone_xact;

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
      NEW.undone_xact := pg_current_xact_id();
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

DROP FUNCTION IF EXISTS app_import_job_saver(text, uuid);

-- 0041's payment_guard, verbatim.
CREATE OR REPLACE FUNCTION payment_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.voided_at IS NOT NULL OR NEW.voided_by IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
      RAISE EXCEPTION 'a payment is recorded unvoided'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_void_check';
    END IF;
    IF NEW.corrects_payment_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.payment o
                        WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.corrects_payment_id
                          AND o.enrolment_id = NEW.enrolment_id AND o.voided_at = now()) THEN
      RAISE EXCEPTION 'a correction names a payment of the same enrolment voided in the same transaction'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_correction_link';
    END IF;
    NEW.created_at := now();
    NEW.last_write_xact := pg_current_xact_id();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.payment_schedule_id,
      NEW.amount_vnd, NEW.method, NEW.paid_at, NEW.recorded_by, NEW.idempotency_key,
      NEW.note, NEW.corrects_payment_id, NEW.created_at, NEW.last_write_xact)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.payment_schedule_id,
      OLD.amount_vnd, OLD.method, OLD.paid_at, OLD.recorded_by, OLD.idempotency_key,
      OLD.note, OLD.corrects_payment_id, OLD.created_at, OLD.last_write_xact) THEN
    RAISE EXCEPTION 'a payment is never changed; void it and record a new one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_immutable';
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'the payment is already voided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_already_voided';
  END IF;
  RETURN NEW;
END
$$;


-- 0032's DELETE policy of payment: strictly append-only again.
DROP POLICY IF EXISTS append_only_delete ON payment;
CREATE POLICY append_only_delete ON payment AS RESTRICTIVE FOR DELETE
  USING (false);
DROP POLICY IF EXISTS import_job_payments_tuition ON import_job;
DROP POLICY IF EXISTS import_mapping_payments_tuition ON import_mapping;
DROP POLICY IF EXISTS import_row_payments_tuition ON import_row;

ALTER TABLE "payment" DROP CONSTRAINT IF EXISTS "payment_method_check";
ALTER TABLE "payment" DROP CONSTRAINT IF EXISTS "payment_import_job_check";
ALTER TABLE "payment" DROP CONSTRAINT IF EXISTS "payment_external_receipt_number_check";
ALTER TABLE "import_mapping" DROP CONSTRAINT IF EXISTS "import_mapping_kind_check";
ALTER TABLE "import_job" DROP CONSTRAINT IF EXISTS "import_job_kind_check";
DROP INDEX IF EXISTS "payment_tenant_branch_external_receipt_idx";
DROP INDEX IF EXISTS "payment_tenant_import_job_idx";
DROP INDEX IF EXISTS "import_row_tenant_payment_idx";
ALTER TABLE "payment" DROP CONSTRAINT IF EXISTS "payment_import_job_fk";
ALTER TABLE "import_row" DROP CONSTRAINT IF EXISTS "import_row_payment_fk";
ALTER TABLE "payment" DROP COLUMN IF EXISTS "external_receipt_number";
ALTER TABLE "payment" DROP COLUMN IF EXISTS "import_job_id";
ALTER TABLE "import_row" DROP COLUMN IF EXISTS "payment_id";
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_kind_check" CHECK ("import_job"."kind" in ('students', 'enrolments', 'syllabus'));
ALTER TABLE "import_mapping" ADD CONSTRAINT "import_mapping_kind_check" CHECK ("import_mapping"."kind" in ('students', 'enrolments', 'syllabus'));
ALTER TABLE "payment" ADD CONSTRAINT "payment_method_check" CHECK ("payment"."method" in ('cash', 'bank_transfer', 'card'));
