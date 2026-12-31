-- A lesson note written with AI help is marked for parents and students (issue #699 item 5, ADR 0031 §9).
-- lesson_report.ai_assisted, and the two portal functions that return the note return it too.
-- Journal idx 159 (`when` 1800560000000), tag 0195_lesson_report_ai_assisted, after 0194_support_access.
-- Existing reports: false. FEATURE_LESSON_SUMMARY was never on, so no stored note was written with AI help.
-- Row security, policies and audit actions are unchanged. No index: nothing filters on the column.
-- Rollback: drizzle/down/0195_lesson_report_ai_assisted.sql (refuses while a marked note exists).
ALTER TABLE "lesson_report" ADD COLUMN "ai_assisted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- The mark belongs to a note: a report without one cannot carry it.
ALTER TABLE "lesson_report" ADD CONSTRAINT "lesson_report_ai_assisted_check" CHECK (not "lesson_report"."ai_assisted" or btrim(coalesce("lesson_report"."teacher_note", '')) <> '');
--> statement-breakpoint
-- lesson_report has column grants for UPDATE (0022); SELECT and INSERT are on the whole table.
GRANT UPDATE (ai_assisted) ON lesson_report TO iem_app;
--> statement-breakpoint
-- The result gains a last column, so both are dropped and created again, with their grants. Otherwise verbatim:
-- app_portal_student_lesson from 0031, app_portal_student_attendance from 0086.
DROP FUNCTION app_portal_student_lesson(uuid, uuid, uuid);
--> statement-breakpoint
CREATE FUNCTION app_portal_student_lesson(p_portal_account_id uuid, p_student_id uuid, p_class_session_id uuid)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text, course_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, topic text, coverage text,
                 covered_content jsonb, carry_over jsonb, materials jsonb, teacher_note text,
                 syllabus_lesson_id uuid, lesson_sequence_no smallint, lesson_title text,
                 attendance_status text, saved_at timestamptz, exercises jsonb,
                 ai_assisted boolean)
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
                      WHERE x.tenant_id = lr.tenant_id AND x.lesson_report_id = lr.id), '[]'::jsonb),
           lr.ai_assisted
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
-- ai_assisted is false for a session without a report the family may see (teacher_note NULL).
DROP FUNCTION app_portal_student_attendance(uuid, uuid, timestamptz, uuid, integer);
--> statement-breakpoint
CREATE FUNCTION app_portal_student_attendance(p_portal_account_id uuid, p_student_id uuid,
                                              p_before_starts_at timestamptz, p_before_session_id uuid,
                                              p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, session_status text,
                 attendance_status text, is_makeup boolean, has_report boolean, teacher_note text,
                 ai_assisted boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_tz text;
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
    WITH expected AS (
      SELECT s.id AS session_id
        FROM public.class_enrolment ce
        JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
       WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
         AND s.starts_at <= pg_catalog.now()
         AND ce.joined_on <= (s.starts_at AT TIME ZONE v_tz)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE v_tz)::date)
         AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE v_tz)::date)
      UNION
      SELECT m.scheduled_class_session_id
        FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.student_id = p_student_id
         AND m.status IN ('scheduled', 'used') AND m.scheduled_class_session_id IS NOT NULL
    )
    SELECT s.id, c.id, c.code, c.name, s.starts_at, s.ends_at, (s.starts_at AT TIME ZONE v_tz)::date,
           s.status, a.status,
           EXISTS (SELECT 1 FROM public.makeup_credit m
                    WHERE m.tenant_id = s.tenant_id AND m.student_id = p_student_id
                      AND m.scheduled_class_session_id = s.id AND m.status IN ('scheduled', 'used'))
           OR EXISTS (SELECT 1 FROM public.class_enrolment ce
                       WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
                         AND ce.student_id = p_student_id AND ce.tag = 'makeup'
                         AND ce.joined_on = (s.starts_at AT TIME ZONE v_tz)::date),
           lr.id IS NOT NULL, lr.teacher_note, coalesce(lr.ai_assisted, false)
      FROM expected x
      JOIN public.class_session s ON s.tenant_id = v_tenant AND s.id = x.session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      LEFT JOIN public.attendance a
        ON a.tenant_id = s.tenant_id AND a.class_session_id = s.id AND a.student_id = p_student_id
      CROSS JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM public.class_enrolment ce
                        WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
                          AND ce.student_id = p_student_id
                          AND ce.joined_on <= (s.starts_at AT TIME ZONE v_tz)::date
                          AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE v_tz)::date))
          AS on_roster) r
      LEFT JOIN public.lesson_report lr
        ON lr.tenant_id = s.tenant_id AND lr.class_session_id = s.id AND r.on_roster
     WHERE s.starts_at <= pg_catalog.now()
       AND (p_before_starts_at IS NULL
            OR (s.starts_at, s.id) < (p_before_starts_at,
                                      coalesce(p_before_session_id, '00000000-0000-0000-0000-000000000000'::uuid)))
     ORDER BY s.starts_at DESC, s.id DESC
     LIMIT p_limit;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_lesson(uuid, uuid, uuid),
  app_portal_student_attendance(uuid, uuid, timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_lesson(uuid, uuid, uuid),
  app_portal_student_attendance(uuid, uuid, timestamptz, uuid, integer) TO iem_app;
