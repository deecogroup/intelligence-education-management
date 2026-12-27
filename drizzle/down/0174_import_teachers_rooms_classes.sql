-- Rollback of 0174_import_teachers_rooms_classes (#177). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while an import job or saved mapping of kind teachers, rooms or classes, a teacher contact,
-- or an import.teacher_linked audit entry exists: contact details, the undo trail and audit history are
-- never cut down by a rollback (remove them by hand, an owner decision, first). Then restores 0026's
-- app_relink_class_lessons, 0048's import_row_result_guard and app_import_job_saver, 0122's
-- app_import_used_records, 0004's policies on the import tables and 0172's audit action list, and
-- drops what 0174 added. Deploy the previous app first.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "import_job" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "teacher_contact" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "import_job" WHERE "kind" IN ('teachers', 'rooms', 'classes'))
     OR EXISTS (SELECT 1 FROM "import_mapping" WHERE "kind" IN ('teachers', 'rooms', 'classes')) THEN
    RAISE EXCEPTION 'teacher, room or class import jobs or saved mappings exist; remove them by hand before rolling back 0174';
  END IF;
  IF EXISTS (SELECT 1 FROM "teacher_contact") THEN
    RAISE EXCEPTION 'teacher contacts exist; remove them by hand before rolling back 0174';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'import.teacher_linked') THEN
    RAISE EXCEPTION 'audit_log has import.teacher_linked entries; remove them by hand before rolling back 0174';
  END IF;
END $$;
ALTER TABLE "import_job" FORCE ROW LEVEL SECURITY;
ALTER TABLE "import_mapping" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0026's, verbatim.
CREATE OR REPLACE FUNCTION app_relink_class_lessons(p_class_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_course uuid;
  v_syllabus uuid;
  v_next integer := 1;
  v_target uuid;
  v_changed integer := 0;
  r record;
BEGIN
  IF v_tenant IS NULL
     OR NOT coalesce(public.app_can_plan_schedule() AND public.app_can_see_student_records(), false) THEN
    RAISE EXCEPTION 'only the owner, branch managers and sales of the class''s branch re-link its lessons'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.course_id INTO v_course
    FROM public.class c
   WHERE c.tenant_id = v_tenant AND c.id = p_class_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'class not found' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT s.id INTO v_syllabus
    FROM public.syllabus s
   WHERE s.tenant_id = v_tenant AND s.course_id = v_course;

  PERFORM 1 FROM public.class_session s
    WHERE s.tenant_id = v_tenant AND s.class_id = p_class_id
    ORDER BY s.starts_at, s.sequence_no, s.id
    FOR NO KEY UPDATE;

  FOR r IN
    SELECT s.id, s.status, s.syllabus_lesson_id, l.sequence_no AS lesson_no,
           coalesce(lr.coverage = 'partial', false) AS partial
      FROM public.class_session s
      LEFT JOIN public.syllabus_lesson l ON l.tenant_id = s.tenant_id AND l.id = s.syllabus_lesson_id
      LEFT JOIN public.lesson_report lr ON lr.tenant_id = s.tenant_id AND lr.class_session_id = s.id
     WHERE s.tenant_id = v_tenant AND s.class_id = p_class_id
     ORDER BY s.starts_at, s.sequence_no, s.id
  LOOP
    IF r.status = 'taught' THEN
      IF r.lesson_no IS NOT NULL THEN
        v_next := r.lesson_no + CASE WHEN r.partial THEN 0 ELSE 1 END;
      ELSIF NOT r.partial THEN
        v_next := v_next + 1;
      END IF;
      CONTINUE;
    END IF;

    v_target := NULL;
    IF r.status <> 'cancelled' THEN
      IF v_syllabus IS NOT NULL THEN
        SELECT l.id INTO v_target
          FROM public.syllabus_lesson l
         WHERE l.tenant_id = v_tenant AND l.syllabus_id = v_syllabus AND l.sequence_no = v_next;
      END IF;
      v_next := v_next + 1;
    END IF;

    IF r.syllabus_lesson_id IS DISTINCT FROM v_target THEN
      UPDATE public.class_session s SET syllabus_lesson_id = v_target
       WHERE s.tenant_id = v_tenant AND s.id = r.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'a session of this class cannot be written by the current user'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      v_changed := v_changed + 1;
    END IF;
  END LOOP;
  RETURN v_changed;
END
$$;
-- 0122's, verbatim.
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
  v_branch uuid;
  v_enrolment uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'sales', 'accountant') THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The job, under the caller's own branches (and tuition rights for a payment import, 0048).
  SELECT j.kind, j.committed_xact, j.course_id, j.branch_id INTO v_kind, v_xact, v_course, v_branch
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = p_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import job not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- Payment imports (#87): the importer's rights (a tuition writer of the job's branch whose role
  -- is in payments.record_roles); the accountant for this kind only.
  IF v_kind = 'payments' THEN
    IF NOT public.app_can_write_tuition(v_branch)
       OR NOT (v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                                             ARRAY['owner', 'branch_manager', 'accountant', 'sales']))) THEN
      RAISE EXCEPTION 'a payment import is undone by the roles that may import payments at its branch'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_import_role';
    END IF;
  ELSIF v_role = 'accountant' THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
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
      SELECT 'student', c.id, c.id, 'lead' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'waiting_list' FROM created c -- 0122
       WHERE EXISTS (SELECT 1 FROM public.waiting_list_entry w WHERE w.tenant_id = v_tenant AND w.student_id = c.id)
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
      SELECT 'enrolment', c.id, c.student_id, 'payment' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.payment p WHERE p.tenant_id = v_tenant AND p.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a
                       JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                      WHERE a.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'renewal' FROM created c -- 0063
       WHERE EXISTS (SELECT 1 FROM public.renewal rn
                     WHERE rn.tenant_id = v_tenant AND (rn.enrolment_id = c.id OR rn.renewed_enrolment_id = c.id))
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

  ELSIF v_kind = 'payments' THEN
    -- The enrolment locks of 0038 first, in enrolment order (the order every multi-enrolment
    -- caller uses), then the job's payments, so a concurrent void or correction either finished
    -- before (and is reported) or waits for the undo.
    FOR v_enrolment IN SELECT DISTINCT p.enrolment_id FROM public.payment p
                        WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id
                        ORDER BY p.enrolment_id LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
    END LOOP;
    PERFORM 1 FROM public.payment p
      WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id ORDER BY p.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT p.id, e.student_id, p.voided_at, p.last_write_xact FROM public.payment p
        JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
       WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id
    ),
    used AS (
      SELECT 'payment'::text AS k, c.id AS rid, c.student_id AS sid, 'voided'::text AS why
        FROM created c WHERE c.voided_at IS NOT NULL
      UNION ALL
      SELECT 'payment', c.id, c.student_id, 'edited' FROM created c
       WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;
  END IF;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN;
END
$$;
DROP FUNCTION app_import_used_schedule_records(uuid, uuid, text, uuid, xid8);
DROP FUNCTION app_import_undo_teacher_links(uuid);
DROP FUNCTION app_import_link_teacher(uuid, integer, text, text);
DROP FUNCTION app_import_match_teachers(uuid, text[], text[]);
-- 0048's, verbatim.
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
       AND (to_jsonb(NEW) - 'student_id' - 'guardian_id' - 'enrolment_id' - 'syllabus_lesson_id' - 'payment_id' - 'updated_at')
           = (to_jsonb(OLD) - 'student_id' - 'guardian_id' - 'enrolment_id' - 'syllabus_lesson_id' - 'payment_id' - 'updated_at')
       AND (NEW.student_id IS NULL OR NEW.student_id = OLD.student_id)
       AND (NEW.guardian_id IS NULL OR NEW.guardian_id = OLD.guardian_id)
       AND (NEW.enrolment_id IS NULL OR NEW.enrolment_id = OLD.enrolment_id)
       AND (NEW.syllabus_lesson_id IS NULL OR NEW.syllabus_lesson_id = OLD.syllabus_lesson_id)
       AND (NEW.payment_id IS NULL OR NEW.payment_id = OLD.payment_id) THEN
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

  IF NEW.payment_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.payment_id IS DISTINCT FROM OLD.payment_id)
     AND (v_kind IS DISTINCT FROM 'payments'
          OR NOT EXISTS (SELECT 1 FROM public.payment p
                         WHERE p.tenant_id = v_tenant AND p.id = NEW.payment_id
                           AND p.import_job_id = v_job)) THEN
    RAISE EXCEPTION 'an import row records only a payment of its own payment import'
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
          OR NEW.syllabus_lesson_id IS NOT NULL OR NEW.payment_id IS NOT NULL OR NEW.undo_data IS NOT NULL) THEN
    RAISE EXCEPTION 'import results are written only by the transaction that commits the job'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER class_import_label_guard ON class;
DROP TRIGGER room_import_label_guard ON room;
DROP TRIGGER teacher_import_label_guard ON teacher;
DROP FUNCTION app_import_label_guard();
DROP TRIGGER class_enrolment_stamp_write_xact ON class_enrolment;
DROP TRIGGER class_stamp_write_xact ON class;
DROP TRIGGER room_stamp_write_xact ON room;
DROP TRIGGER teacher_stamp_write_xact ON teacher;

DROP TABLE "teacher_contact";
DROP FUNCTION app_can_write_teacher_contact(uuid);
DROP FUNCTION app_can_read_teacher_contact(uuid);

CREATE OR REPLACE FUNCTION app_import_job_saver(p_kind text, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND CASE WHEN p_kind = 'payments' THEN public.app_can_write_tuition(p_branch_id)
                                 ELSE public.app_current_role() IN ('owner', 'branch_manager', 'sales') END, false) $$;
DROP POLICY restricted_import_kind ON import_row;
CREATE POLICY restricted_student_records ON import_row AS RESTRICTIVE
  USING (app_can_see_student_records())
  WITH CHECK (app_can_see_student_records());
DROP POLICY restricted_import_kind ON import_mapping;
CREATE POLICY restricted_student_records ON import_mapping AS RESTRICTIVE
  USING (app_can_see_student_records())
  WITH CHECK (app_can_see_student_records());
DROP POLICY restricted_import_kind ON import_job;
CREATE POLICY restricted_student_records ON import_job AS RESTRICTIVE
  USING (app_can_see_student_records())
  WITH CHECK (app_can_see_student_records());
DROP FUNCTION app_can_use_import_kind(text, uuid);

-- The columns take their foreign keys, indexes and checks with them.
ALTER TABLE "class" DROP COLUMN "sessions_from";
ALTER TABLE "class" DROP COLUMN "prior_session_count";
ALTER TABLE "class" DROP COLUMN "last_write_xact";
ALTER TABLE "class" DROP COLUMN "import_job_id";
ALTER TABLE "room" DROP COLUMN "last_write_xact";
ALTER TABLE "room" DROP COLUMN "import_job_id";
ALTER TABLE "teacher" DROP COLUMN "last_write_xact";
ALTER TABLE "teacher" DROP COLUMN "import_job_id";
ALTER TABLE "class_enrolment" DROP COLUMN "last_write_xact";
ALTER TABLE "import_row" DROP COLUMN "corrections";
ALTER TABLE "import_row" DROP COLUMN "class_enrolment_id";
ALTER TABLE "import_row" DROP COLUMN "class_id";
ALTER TABLE "import_row" DROP COLUMN "room_id";
ALTER TABLE "import_row" DROP COLUMN "teacher_id";

ALTER TABLE "import_job" DROP CONSTRAINT "import_job_kind_check";
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_kind_check" CHECK ("import_job"."kind" in ('students', 'enrolments', 'syllabus', 'payments'));
ALTER TABLE "import_mapping" DROP CONSTRAINT "import_mapping_kind_check";
ALTER TABLE "import_mapping" ADD CONSTRAINT "import_mapping_kind_check" CHECK ("import_mapping"."kind" in ('students', 'enrolments', 'syllabus', 'payments'));
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited'));
