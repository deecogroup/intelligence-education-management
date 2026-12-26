-- Sibling discount: the first student of the family to ENROL pays full price (issue #112 AC1;
-- defaults row 335, first part answered by the owner 2026-12-26; architecture.md "Migrated: sibling
-- ranking by enrolment order"). 0138 ranked siblings by course start date first, so a student who
-- enrolled first for a course starting later ranked second and got the discount.
--
-- Only app_promotion_conditions_core changes (0138's body plus the "0172" lines; same signature, so
-- its grants stay and its callers need nothing: app_promotion_conditions, the renewal reminder offer
-- of 0139 and enrolment_discount_guard of 0151). Siblings are now ordered by
--   (enrolled_at, start_date, created_at, id), where enrolled_at is
--   * manual enrolment: created_at, the moment staff saved it;
--   * imported enrolment (source = 'import'): created_at is only the upload time, equal for a whole
--     file and dependent on the order files were uploaded, so the earlier of created_at and the start
--     of start_date in the center's time zone (the family enrolled no later than that).
-- Equal enrolled_at (one file, one transaction) falls back to 0138's key.
--
-- Unchanged: only enrolments with status 'active' count, on both sides (ended ones do not; that part of
-- row 335 is still open. A pause is a row of "pause" and leaves the status 'active', so a paused
-- enrolment counts, as under 0138); every branch of the center counts (row 336); the enrolment being
-- priced is excluded; the early-renewal half of the function.
--
-- No data is written: recorded prices and discount lines stay as they are, and a line copied to a
-- later price revision is compared with the previous revision, not ranked again (0151).
--
-- Tag 0172_sibling_enrolment_order, journal idx 137, after 0171_portal_request_limit (#591). No table
-- change: the snapshot equals 0171's. Rollback: drizzle/down/0172_sibling_enrolment_order.sql.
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
  v_zone text;
  v_x_enrolled timestamptz;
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

  SELECT t.time_zone INTO v_zone FROM public.tenant t WHERE t.id = v_tenant;

  -- 0172: ranked by when the family enrolled (enrolled_at), then by 0138's key.
  -- The student's own rank: its first active enrolment, the one being priced excluded.
  SELECT k.enrolled_at, e.start_date, e.created_at, e.id INTO v_x_enrolled, v_x_start, v_x_created, v_x_id
    FROM public.enrolment e
   CROSS JOIN LATERAL (SELECT CASE WHEN e.source = 'import'
                                   THEN least(e.created_at, e.start_date::timestamp AT TIME ZONE v_zone)
                                   ELSE e.created_at END AS enrolled_at) k
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.status = 'active'
     AND e.id IS DISTINCT FROM p_exclude_enrolment_id
   ORDER BY k.enrolled_at, e.start_date, e.created_at, e.id
   LIMIT 1;

  SELECT e.id, e.student_id INTO sibling_enrolment_id, sibling_student_id
    FROM public.enrolment e
   CROSS JOIN LATERAL (SELECT CASE WHEN e.source = 'import'
                                   THEN least(e.created_at, e.start_date::timestamp AT TIME ZONE v_zone)
                                   ELSE e.created_at END AS enrolled_at) k
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND e.student_id <> p_student_id
     AND e.id IS DISTINCT FROM p_exclude_enrolment_id
     AND EXISTS (SELECT 1
                   FROM public.student_guardian a
                   JOIN public.student_guardian b ON b.tenant_id = a.tenant_id AND b.guardian_id = a.guardian_id
                  WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND b.student_id = e.student_id)
     AND (v_x_id IS NULL
          OR (k.enrolled_at, e.start_date, e.created_at, e.id) < (v_x_enrolled, v_x_start, v_x_created, v_x_id))
   ORDER BY k.enrolled_at, e.start_date, e.created_at, e.id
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
