-- Rollback of 0172_sibling_enrolment_order (#112). Applied by `pnpm db:rollback` as the owner role.
-- Never refuses: restores 0138's app_promotion_conditions_core verbatim (siblings ranked by course
-- start date first). No data to undo: recorded prices and discount lines are not touched.
CREATE OR REPLACE FUNCTION app_promotion_conditions_core(p_student_id uuid, p_branch_id uuid,
                                              p_exclude_enrolment_id uuid, p_as_of date)
  RETURNS TABLE (sibling_enrolment_id uuid, sibling_student_id uuid,
                 current_enrolment_id uuid, current_ends_on date)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_caller_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_x_start date;
  v_x_created timestamptz;
  v_x_id uuid;
BEGIN
  IF v_tenant IS NULL OR p_student_id IS NULL OR p_branch_id IS NULL OR p_as_of IS NULL THEN
    RETURN;
  END IF;
  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches
    FROM public.branch b WHERE b.tenant_id = v_tenant;
  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);

  -- The student's own rank: its earliest active enrolment, the one being priced excluded.
  SELECT e.start_date, e.created_at, e.id INTO v_x_start, v_x_created, v_x_id
    FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.status = 'active'
     AND e.id IS DISTINCT FROM p_exclude_enrolment_id
   ORDER BY e.start_date, e.created_at, e.id
   LIMIT 1;

  SELECT e.id, e.student_id INTO sibling_enrolment_id, sibling_student_id
    FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND e.student_id <> p_student_id
     AND e.id IS DISTINCT FROM p_exclude_enrolment_id
     AND EXISTS (SELECT 1
                   FROM public.student_guardian a
                   JOIN public.student_guardian b ON b.tenant_id = a.tenant_id AND b.guardian_id = a.guardian_id
                  WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND b.student_id = e.student_id)
     AND (v_x_id IS NULL OR (e.start_date, e.created_at, e.id) < (v_x_start, v_x_created, v_x_id))
   ORDER BY e.start_date, e.created_at, e.id
   LIMIT 1;

  SELECT c.id, c.ends_on INTO current_enrolment_id, current_ends_on
    FROM (SELECT e.id,
                 coalesce(e.end_date, CASE WHEN co.billing_unit = 'months'
                                           THEN (e.start_date + pg_catalog.make_interval(months => co.month_count::integer))::date - 1
                                      END) AS ends_on
            FROM public.enrolment e
            JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
           WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.branch_id = p_branch_id
             AND e.status = 'active' AND e.id IS DISTINCT FROM p_exclude_enrolment_id) c
   WHERE c.ends_on IS NOT NULL AND c.ends_on >= p_as_of
   ORDER BY c.ends_on, c.id
   LIMIT 1;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN NEXT;
END
$$;
