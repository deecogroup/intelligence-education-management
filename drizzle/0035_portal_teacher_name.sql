-- Portal teacher names without the legal name fallback (issue #218). 0015's portal readers
-- returned coalesce(teacher.display_name, teacher.full_name), so a family saw a teacher's full
-- legal name whenever the center had not set a display name. They now return
-- teacher.display_name only: NULL when it is not set (or when no teacher is assigned), and the
-- portal leaves the teacher out. Identical signatures and grants (CREATE OR REPLACE keeps the
-- owner, EXECUTE grants and the pinned search_path); only the teacher column changes.
-- No table or column changes (snapshot = 0034's with a new id); hand-written. Rollback:
-- drizzle/down/0035_portal_teacher_name.sql restores the 0015 bodies exactly (reversible, no
-- data involved). architecture.md §4 "Migrated: portal teacher names".

-- app_portal_student_classes: as 0015, teacher_display_name = the class teacher's display name
-- or NULL.
CREATE OR REPLACE FUNCTION app_portal_student_classes(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (class_id uuid, class_name text, course_name text, branch_name text, room_name text,
                 teacher_display_name text, class_status text, joined_on date, left_on date)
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
    SELECT c.id, c.name, co.name, b.name, r.name, tc.display_name,
           c.status, ce.joined_on, ce.left_on
      FROM public.class_enrolment ce
      JOIN public.tenant t ON t.id = ce.tenant_id
      JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
      JOIN public.course co ON co.tenant_id = c.tenant_id AND co.id = c.course_id
      JOIN public.branch b ON b.tenant_id = c.tenant_id AND b.id = c.branch_id
      LEFT JOIN public.room r ON r.tenant_id = c.tenant_id AND r.id = c.room_id
      LEFT JOIN public.teacher tc ON tc.tenant_id = c.tenant_id AND tc.id = c.teacher_id
     WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
       AND (ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date)
       AND c.status IN ('planned', 'open')
     ORDER BY c.start_date, c.name, c.id;
END
$$;
--> statement-breakpoint
-- app_portal_student_sessions: as 0015, teacher_display_name = the effective teacher's
-- (substitute if set) display name or NULL.
CREATE OR REPLACE FUNCTION app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, status text, branch_name text, room_name text,
                 teacher_display_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, c.id, c.name, s.starts_at, s.ends_at, s.status, b.name, r.name,
           tc.display_name
      FROM public.class_enrolment ce
      JOIN public.tenant t ON t.id = ce.tenant_id
      JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
      JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
      JOIN public.branch b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
      LEFT JOIN public.room r ON r.tenant_id = s.tenant_id AND r.id = s.room_id
      LEFT JOIN public.teacher tc
        ON tc.tenant_id = s.tenant_id AND tc.id = coalesce(s.substitute_teacher_id, s.teacher_id)
     WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
       AND s.ends_at > now()
       AND c.status IN ('planned', 'open')
       AND (ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date)
       AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
       AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
     ORDER BY s.starts_at, s.id
     LIMIT p_limit;
END
$$;
