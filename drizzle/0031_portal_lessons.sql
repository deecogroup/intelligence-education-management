-- Portal lessons (issue #95): parents and students see the lesson reports, exercises and
-- syllabus progress of the student's classes in the portal. Hand-written; no table, column,
-- index or audit action changes (the snapshot is a copy chained after 0030's).
-- architecture.md §4, "Migrated: portal lessons".
-- Rollback: drizzle/down/0031_portal_lessons.sql (reversible; drops the three functions and the
-- owner-role policies and restores the 0022/0015 select policies exactly).
--
-- Who reads what (ADR 0010, architecture.md §5 "Student care in the portal"): portal pages run
-- in the anonymous context of the tenant and get family data only from definer functions that
-- check the account's eligible links (app_portal_account_student_ids). The definer (iem_owner)
-- is bound by FORCE RLS. lesson_report, exercise and attendance have branch-scoped permissive
-- policies (the anonymous actor has no branch) and restrictive SELECT policies for all roles
-- (staff roles only), so, as 0009 did for guardian and student_guardian:
-- * the restrictive SELECT policies are narrowed TO iem_app, unchanged;
-- * a restrictive *_owner_select TO iem_owner keeps the same staff rule OR the anonymous actor
--   (seed and provisioning, which run as iem_owner with a staff context, keep their rules);
-- * a permissive *_portal_read TO iem_owner (SELECT, current tenant, anonymous actor), the shape
--   of class_session_portal_read (0015).
-- The app role gains nothing: its anonymous context still reads no report, exercise or
-- attendance row. The functions never return attendance.note (defaults row 92: notes are for
-- staff only), attendance.recorded_by/updated_by, lesson_report.saved_by, other students' rows,
-- staff names or money.

-- ===== Owner-role read policies ================================================================
DROP POLICY lesson_report_select ON lesson_report;
--> statement-breakpoint
CREATE POLICY lesson_report_select ON lesson_report AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_lesson_report(class_session_id));
--> statement-breakpoint
CREATE POLICY lesson_report_owner_select ON lesson_report AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_lesson_report(class_session_id) OR app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY lesson_report_portal_read ON lesson_report FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
DROP POLICY exercise_select ON exercise;
--> statement-breakpoint
CREATE POLICY exercise_select ON exercise AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_lesson_report(class_session_id));
--> statement-breakpoint
CREATE POLICY exercise_owner_select ON exercise AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_lesson_report(class_session_id) OR app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY exercise_portal_read ON exercise FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
DROP POLICY attendance_select ON attendance;
--> statement-breakpoint
CREATE POLICY attendance_select ON attendance AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records()
         OR coalesce(app_current_role() = 'hr', false)
         OR (app_current_role() = 'teacher' AND EXISTS (
               SELECT 1 FROM class_session s
               WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                 AND app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id))));
--> statement-breakpoint
CREATE POLICY attendance_owner_select ON attendance AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_student_records()
         OR coalesce(app_current_role() = 'hr', false)
         OR (app_current_role() = 'teacher' AND EXISTS (
               SELECT 1 FROM class_session s
               WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                 AND app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id)))
         OR app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY attendance_portal_read ON attendance FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint

-- ===== Lessons list (#95 AC1, AC4) =============================================================
-- app_portal_student_lessons(account, student, before_starts_at, before_session_id, limit): the
-- sessions that have a saved lesson report, of any class the student was on the roster of on
-- the session's local date (tenant time zone; joined_on <= day, left_on NULL or >= day; finished
-- classes included: it is the child's history), newest first (starts_at DESC, id DESC).
-- Keyset paging: pass the last row's (starts_at, class_session_id) to get the rows after it;
-- both NULL = first page; a starts_at with a NULL id = rows that start strictly earlier.
-- p_limit 1-50 (NULL or < 1: none; more: 54000). The student's own attendance status, NULL when
-- not taken (AC4: an absent student still sees the report). Empty when the student is not one
-- of the account's eligible students (AC5: the page answers 404).
CREATE FUNCTION app_portal_student_lessons(p_portal_account_id uuid, p_student_id uuid,
                                           p_before_starts_at timestamptz, p_before_session_id uuid,
                                           p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, topic text,
                 coverage text, exercise_count integer, attendance_status text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 lessons per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, c.id, c.code, c.name, s.starts_at, s.ends_at,
           (s.starts_at AT TIME ZONE t.time_zone)::date, lr.topic, lr.coverage,
           (SELECT count(*)::integer FROM public.exercise x
             WHERE x.tenant_id = lr.tenant_id AND x.lesson_report_id = lr.id),
           a.status
      FROM public.lesson_report lr
      JOIN public.tenant t ON t.id = lr.tenant_id
      JOIN public.class_session s ON s.tenant_id = lr.tenant_id AND s.id = lr.class_session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      LEFT JOIN public.attendance a
        ON a.tenant_id = s.tenant_id AND a.class_session_id = s.id AND a.student_id = p_student_id
     WHERE lr.tenant_id = v_tenant
       AND lr.class_id IN (SELECT ce.class_id FROM public.class_enrolment ce
                            WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id)
       AND EXISTS (SELECT 1 FROM public.class_enrolment ce
                    WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id AND ce.class_id = s.class_id
                      AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
                      AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date))
       AND (p_before_starts_at IS NULL
            OR (s.starts_at, s.id) < (p_before_starts_at,
                                      coalesce(p_before_session_id, '00000000-0000-0000-0000-000000000000'::uuid)))
     ORDER BY s.starts_at DESC, s.id DESC
     LIMIT p_limit;
END
$$;
--> statement-breakpoint

-- ===== Lesson detail (#95 AC2, AC4, AC5) =======================================================
-- app_portal_student_lesson(account, student, session): one row for a session with a saved
-- report that the student was on the roster of that day (same rule as the list), else none
-- (another family's session, a session before the child joined or after they left, no report,
-- unknown id: the page answers 404). The report's content: topic, coverage, covered_content
-- (vocabulary, grammar, skills...), carry_over (what is taught again next time; only when
-- partial), materials, teacher_note (the #92 form tells the teacher the whole class's parents
-- read it), saved_at; the syllabus lesson the report covered (number and title, NULL without
-- one); the student's own attendance status (NULL when not taken); exercises as a jsonb array
-- in sort order: [{"exercise_id", "sort_order", "title", "instructions", "link", "due_date"
-- (YYYY-MM-DD)}], [] when none. Never saved_by, attendance notes or other students' rows.
CREATE FUNCTION app_portal_student_lesson(p_portal_account_id uuid, p_student_id uuid, p_class_session_id uuid)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text, course_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, topic text, coverage text,
                 covered_content jsonb, carry_over jsonb, materials jsonb, teacher_note text,
                 syllabus_lesson_id uuid, lesson_sequence_no smallint, lesson_title text,
                 attendance_status text, saved_at timestamptz, exercises jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_student_id IS NULL OR p_class_session_id IS NULL OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, c.id, c.code, c.name, co.name, s.starts_at, s.ends_at,
           (s.starts_at AT TIME ZONE t.time_zone)::date, lr.topic, lr.coverage, lr.covered_content,
           lr.carry_over, lr.materials, lr.teacher_note, l.id, l.sequence_no, l.title, a.status,
           lr.saved_at,
           coalesce((SELECT jsonb_agg(jsonb_build_object(
                              'exercise_id', x.id, 'sort_order', x.sort_order, 'title', x.title,
                              'instructions', x.instructions, 'link', x.link, 'due_date', x.due_date)
                              ORDER BY x.sort_order, x.id)
                       FROM public.exercise x
                      WHERE x.tenant_id = lr.tenant_id AND x.lesson_report_id = lr.id), '[]'::jsonb)
      FROM public.lesson_report lr
      JOIN public.tenant t ON t.id = lr.tenant_id
      JOIN public.class_session s ON s.tenant_id = lr.tenant_id AND s.id = lr.class_session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      JOIN public.course co ON co.tenant_id = c.tenant_id AND co.id = c.course_id
      LEFT JOIN public.syllabus_lesson l ON l.tenant_id = lr.tenant_id AND l.id = lr.syllabus_lesson_id
      LEFT JOIN public.attendance a
        ON a.tenant_id = s.tenant_id AND a.class_session_id = s.id AND a.student_id = p_student_id
     WHERE lr.tenant_id = v_tenant AND lr.class_session_id = p_class_session_id
       AND EXISTS (SELECT 1 FROM public.class_enrolment ce
                    WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id AND ce.class_id = s.class_id
                      AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
                      AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date));
END
$$;
--> statement-breakpoint

-- ===== Syllabus progress (#95 AC3) =============================================================
-- app_portal_student_syllabus_progress(account, student): per current class of the student (as
-- app_portal_student_classes: planned or open, roster row not left before today) and per lesson
-- of the syllabus of its course, a mark. One set of rows per class, so two classes of the same
-- course each show their own progress. Join with app_portal_student_syllabus (content, per
-- course) on syllabus_lesson_id.
-- * 'done': the class has a lesson report with coverage 'full' whose syllabus lesson is this one
--   (the report's own link: the lesson the teacher says was covered). done_on = the local date
--   of the latest such session.
-- * 'next': otherwise, the lesson linked (class_session.syllabus_lesson_id, the 0026 walk) to the
--   class's first session in walk order (starts_at, sequence_no, id) that is neither taught nor
--   cancelled and has a lesson. In 0026's meaning that is the lesson the class teaches next: a
--   partly covered lesson is linked again to the following session, so it stays 'next'; a
--   session whose time has passed without saved attendance is not taught yet, so its lesson
--   stays 'next' until attendance is saved. At most one per class; none when no such session
--   exists (sessions not generated that far, syllabus finished) or when that lesson is done.
-- * 'upcoming': every other lesson (also lessons skipped or taught without a full report).
-- Class-level progress: it does not depend on the student's own attendance or join date.
-- Empty when the student is not one of the account's eligible students.
CREATE FUNCTION app_portal_student_syllabus_progress(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (class_id uuid, class_code text, class_name text, course_id uuid, course_name text,
                 syllabus_lesson_id uuid, sequence_no smallint, title text, mark text, done_on date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_student_id IS NULL OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    WITH cls AS (
      SELECT DISTINCT c.id, c.code, c.name, c.course_id, c.start_date, t.time_zone
        FROM public.class_enrolment ce
        JOIN public.tenant t ON t.id = ce.tenant_id
        JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
       WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
         AND (ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date)
         AND c.status IN ('planned', 'open')
    ), done AS (
      SELECT lr.class_id, lr.syllabus_lesson_id,
             max((s.starts_at AT TIME ZONE cls.time_zone)::date) AS done_on
        FROM cls
        JOIN public.lesson_report lr ON lr.tenant_id = v_tenant AND lr.class_id = cls.id
        JOIN public.class_session s ON s.tenant_id = lr.tenant_id AND s.id = lr.class_session_id
       WHERE lr.coverage = 'full' AND lr.syllabus_lesson_id IS NOT NULL
       GROUP BY lr.class_id, lr.syllabus_lesson_id
    ), nxt AS (
      SELECT DISTINCT ON (s.class_id) s.class_id, s.syllabus_lesson_id
        FROM cls
        JOIN public.class_session s ON s.tenant_id = v_tenant AND s.class_id = cls.id
       WHERE s.status IN ('scheduled', 'moved') AND s.syllabus_lesson_id IS NOT NULL
       ORDER BY s.class_id, s.starts_at, s.sequence_no, s.id
    )
    SELECT cls.id, cls.code, cls.name, co.id, co.name, l.id, l.sequence_no, l.title,
           CASE WHEN d.syllabus_lesson_id IS NOT NULL THEN 'done'
                WHEN n.syllabus_lesson_id IS NOT NULL THEN 'next'
                ELSE 'upcoming' END,
           d.done_on
      FROM cls
      JOIN public.course co ON co.tenant_id = v_tenant AND co.id = cls.course_id
      JOIN public.syllabus_lesson l ON l.tenant_id = v_tenant AND l.course_id = cls.course_id
      LEFT JOIN done d ON d.class_id = cls.id AND d.syllabus_lesson_id = l.id
      LEFT JOIN nxt n ON n.class_id = cls.id AND n.syllabus_lesson_id = l.id
     ORDER BY cls.start_date, cls.name, cls.id, l.sequence_no;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_lessons(uuid, uuid, timestamptz, uuid, integer),
  app_portal_student_lesson(uuid, uuid, uuid), app_portal_student_syllabus_progress(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_lessons(uuid, uuid, timestamptz, uuid, integer),
  app_portal_student_lesson(uuid, uuid, uuid), app_portal_student_syllabus_progress(uuid, uuid) TO iem_app;
