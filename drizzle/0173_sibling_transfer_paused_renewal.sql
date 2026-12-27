-- Sibling discount: a transfer keeps the student's place in the family's enrolment order; early
-- renewal: not for a paused enrolment (issue #629; defaults rows 335 and 337, answered by the owner
-- 2026-12-27; architecture.md "Migrated: transfers in the sibling ranking, paused early renewal").
--
-- 1. app_enrolment_first_of_transfers(enrolment) (new, internal): walks "transfer" back from an
--    enrolment to the one the family first made (itself without a transfer). Read, not stored: the
--    transfer rows are append-only and complete, so past transfers count without a backfill and
--    nothing can drift. Each step is one lookup in transfer_tenant_to_enrolment_key. The chain ends:
--    app_transfer_enrolment, the only writer, always creates the new enrolment.
-- 2. app_promotion_conditions_core (0172's body plus the "0173" lines; same signature, so its grants
--    stay and its callers need nothing: app_promotion_conditions, app_renewal_offer_inputs of 0139,
--    enrolment_discount_guard of 0151):
--    * the rank of an active enrolment is 0172's key read from the first enrolment of its transfers,
--      for the student and for every sibling. sibling_enrolment_id stays the ACTIVE enrolment.
--    * A transfer cannot be cancelled or undone (append-only). If the enrolment it created has ended
--      (finished or cancelled), the student has no place left through it, like any ended enrolment.
--      How the old enrolment ended (finished or cancelled) does not matter.
--    * the student's current enrolment for early renewal is skipped while an active pause of it covers
--      p_as_of (both days included), 0139's rule for reminders (row 138). A cancelled pause, one not
--      begun and one that is over do not count; another running course of the student still does.
--
-- Unchanged: a paused enrolment counts for the sibling ranking; an ended one does not, so the next
-- sibling becomes the first (confirmed by the owner 2026-12-27).
-- No data is written: recorded prices and discount lines stay as they are, and a line copied to a
-- later price revision is compared with the previous revision, not checked again (0151).
--
-- Tag 0173_sibling_transfer_paused_renewal, journal idx 138, after 0172_sibling_enrolment_order. No table
-- change: the snapshot equals 0172's. Rollback: drizzle/down/0173_sibling_transfer_paused_renewal.sql.
CREATE FUNCTION app_enrolment_first_of_transfers(p_enrolment_id uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ WITH RECURSIVE chain(id) AS (
          SELECT p_enrolment_id
          UNION
          SELECT t.from_enrolment_id
            FROM chain c
            JOIN public.transfer t ON t.tenant_id = public.app_current_tenant_id() AND t.to_enrolment_id = c.id)
        SELECT c.id FROM chain c
         WHERE NOT EXISTS (SELECT 1 FROM public.transfer t
                            WHERE t.tenant_id = public.app_current_tenant_id() AND t.to_enrolment_id = c.id) $$;
--> statement-breakpoint
-- Internal: it sees the branches in the caller's context, which the core has widened to the center.
REVOKE ALL ON FUNCTION app_enrolment_first_of_transfers(uuid) FROM PUBLIC;
--> statement-breakpoint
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
  -- 0173: the key is read from f, the enrolment the active one e descends from by transfers (e itself
  -- without a transfer), so a class, course or branch transfer keeps the student's place.
  -- OFFSET 0 (here and in the sibling query) stops the planner inlining r: under row-level security the
  -- call would otherwise be a filter no index can serve, and every enrolment of the tenant is read.
  -- The student's own rank: its first active enrolment, the one being priced excluded unless a
  -- transfer created it (0173: it then already has a place).
  SELECT k.enrolled_at, f.start_date, f.created_at, f.id INTO v_x_enrolled, v_x_start, v_x_created, v_x_id
    FROM public.enrolment e
   CROSS JOIN LATERAL (SELECT public.app_enrolment_first_of_transfers(e.id) AS id OFFSET 0) r
    JOIN public.enrolment f ON f.tenant_id = v_tenant AND f.id = r.id
   CROSS JOIN LATERAL (SELECT CASE WHEN f.source = 'import'
                                   THEN least(f.created_at, f.start_date::timestamp AT TIME ZONE v_zone)
                                   ELSE f.created_at END AS enrolled_at) k
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.status = 'active'
     AND (e.id IS DISTINCT FROM p_exclude_enrolment_id OR f.id <> e.id)
   ORDER BY k.enrolled_at, f.start_date, f.created_at, f.id
   LIMIT 1;

  SELECT e.id, e.student_id INTO sibling_enrolment_id, sibling_student_id
    FROM public.enrolment e
   CROSS JOIN LATERAL (SELECT public.app_enrolment_first_of_transfers(e.id) AS id OFFSET 0) r
    JOIN public.enrolment f ON f.tenant_id = v_tenant AND f.id = r.id
   CROSS JOIN LATERAL (SELECT CASE WHEN f.source = 'import'
                                   THEN least(f.created_at, f.start_date::timestamp AT TIME ZONE v_zone)
                                   ELSE f.created_at END AS enrolled_at) k
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND e.student_id <> p_student_id
     AND e.id IS DISTINCT FROM p_exclude_enrolment_id
     AND EXISTS (SELECT 1
                   FROM public.student_guardian a
                   JOIN public.student_guardian b ON b.tenant_id = a.tenant_id AND b.guardian_id = a.guardian_id
                  WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND b.student_id = e.student_id)
     AND (v_x_id IS NULL
          OR (k.enrolled_at, f.start_date, f.created_at, f.id) < (v_x_enrolled, v_x_start, v_x_created, v_x_id))
   ORDER BY k.enrolled_at, f.start_date, f.created_at, f.id
   LIMIT 1;

  SELECT c.id, c.ends_on INTO current_enrolment_id, current_ends_on
    FROM (SELECT e.id,
                 coalesce(e.end_date, CASE WHEN co.billing_unit = 'months'
                                           THEN (e.start_date + pg_catalog.make_interval(months => co.month_count::integer))::date - 1
                                      END) AS ends_on
            FROM public.enrolment e
            JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
           WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.branch_id = p_branch_id
             AND e.status = 'active' AND e.id IS DISTINCT FROM p_exclude_enrolment_id
             -- 0173: an enrolment paused on the day asked about gives no early renewal.
             AND NOT EXISTS (SELECT 1 FROM public.pause p
                              WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id AND p.status = 'active'
                                AND p_as_of BETWEEN p.starts_on AND p.ends_on)) c
   WHERE c.ends_on IS NOT NULL AND c.ends_on >= p_as_of
   ORDER BY c.ends_on, c.id
   LIMIT 1;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN NEXT;
END
$$;
