-- Early renewal follows the end of a course after pauses, and the lessons left (issue #638; defaults row
-- 337, answered by the owner 2026-12-27; architecture.md "Migrated: early renewal by the real end").
--
-- 1. app_pause_extend_month_courses() (new, internal): SQL reader of pauses.extend_month_courses (true
--    without a row), so far read in TypeScript only.
-- 2. app_early_renewal_sessions_left() (new, internal): SQL reader of the new tenant setting
--    promotions.early_renewal_sessions_left (N, 1 to 50). NULL without a row: courses sold by sessions
--    are judged as before (a stored end date only). No default is chosen here.
-- 3. app_promotion_conditions_core (0173's body plus the "0176" lines): the last day of a course sold by
--    months moves with its active pauses; a course sold by sessions with 1 to N lessons left is open.
--    Lessons left = app_enrolment_sessions_left (0132), the number staff see: marks on lessons that took
--    place, so a cancelled lesson uses nothing and a lesson not marked yet is still left. None left = the
--    course is over. It is the state now, also when p_as_of is another day.
--    New column current_open_from: NULL = the promotion's days before current_ends_on decide; a day = open
--    since then whatever the promotion's days are (the lessons-left rule).
-- 4. Its callers take the column: app_promotion_conditions (0138), app_renewal_offer_inputs (0139;
--    condition_open_from, last column) and enrolment_discount_guard (0151's body, one condition).
--
-- A new result column needs DROP and CREATE (grants are set again); nothing else refers to the three
-- functions by dependency. No data is written: recorded prices and discount lines stay, and a line copied
-- to a later price revision is compared with the previous revision, not checked again (0151).
--
-- Tag 0176_early_renewal_pause_lessons_left, journal idx 141, after 0175_import_teachers_rooms_classes. No
-- table change: the snapshot equals 0175's. Rollback: drizzle/down/0176_early_renewal_pause_lessons_left.sql.
CREATE FUNCTION app_pause_extend_month_courses() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'pauses.extend_month_courses';
  IF v_value IS NULL THEN
    RETURN true;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RAISE EXCEPTION 'tenant setting pauses.extend_month_courses must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_pause_extend_month_courses() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION app_early_renewal_sessions_left() RETURNS integer
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'promotions.early_renewal_sessions_left';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN NULL;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'number'
     OR (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric)
     OR (v_value #>> '{}')::numeric NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'tenant setting promotions.early_renewal_sessions_left must be a whole number from 1 to 50'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN ((v_value #>> '{}')::numeric)::integer;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_early_renewal_sessions_left() FROM PUBLIC;
--> statement-breakpoint
DROP FUNCTION app_renewal_offer_inputs(uuid, date);
--> statement-breakpoint
DROP FUNCTION app_promotion_conditions(uuid, date);
--> statement-breakpoint
DROP FUNCTION app_promotion_conditions_core(uuid, uuid, uuid, date);
--> statement-breakpoint
CREATE FUNCTION app_promotion_conditions_core(p_student_id uuid, p_branch_id uuid,
                                              p_exclude_enrolment_id uuid, p_as_of date)
  RETURNS TABLE (sibling_enrolment_id uuid, sibling_student_id uuid,
                 current_enrolment_id uuid, current_ends_on date, current_open_from date)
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
  v_extend boolean;   -- 0176
  v_lessons integer;  -- 0176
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

  -- 0176: the current course and its last day. Sold by months: the stored end date, else start + months
  -- - 1 day, moved later by the days of its active pauses (setting pauses.extend_month_courses; the rule of
  -- plannedEndDate in src/modules/records/pause-model.ts). Sold by sessions: a stored end date as before;
  -- and, with N set, open from p_as_of while 1 to N lessons are left. Without a stored end date its last
  -- day is then the day of the last of those lessons still to come (planned, not cancelled, not marked, not
  -- in a pause; its real day when moved), p_as_of at the earliest.
  -- OFFSET 0 keeps the lessons-left call a value computed once per row of this one student's enrolments.
  v_extend := public.app_pause_extend_month_courses();
  v_lessons := public.app_early_renewal_sessions_left();
  SELECT c.id, c.ends_on, c.open_from INTO current_enrolment_id, current_ends_on, current_open_from
    FROM (SELECT e.id,
                 CASE WHEN co.billing_unit = 'months'
                      THEN coalesce(e.end_date, (e.start_date + pg_catalog.make_interval(months => co.month_count::integer))::date - 1)
                           + paused.days
                      ELSE coalesce(e.end_date, CASE WHEN sl.n BETWEEN 1 AND v_lessons THEN greatest(p_as_of, last.d) END)
                 END AS ends_on,
                 CASE WHEN sl.n BETWEEN 1 AND v_lessons THEN p_as_of END AS open_from
            FROM public.enrolment e
            JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
           CROSS JOIN LATERAL (SELECT coalesce(sum(p.ends_on - p.starts_on + 1), 0)::integer AS days
                                 FROM public.pause p
                                WHERE v_extend AND co.billing_unit = 'months'
                                  AND p.tenant_id = v_tenant AND p.enrolment_id = e.id AND p.status = 'active') paused
           CROSS JOIN LATERAL (SELECT CASE WHEN v_lessons IS NOT NULL AND co.billing_unit = 'sessions'
                                           THEN (SELECT l.sessions_left FROM public.app_enrolment_sessions_left(ARRAY[e.id]) l)
                                      END AS n OFFSET 0) sl
           CROSS JOIN LATERAL (SELECT max(q.d) AS d
                                 FROM (SELECT (cs.starts_at AT TIME ZONE v_zone)::date AS d
                                         FROM public.class_enrolment ce
                                         JOIN public.class_session cs ON cs.tenant_id = ce.tenant_id AND cs.class_id = ce.class_id
                                        WHERE sl.n BETWEEN 1 AND v_lessons AND e.end_date IS NULL
                                          AND ce.tenant_id = v_tenant AND ce.enrolment_id = e.id AND ce.tag = 'regular'
                                          AND cs.status <> 'cancelled'
                                          AND (cs.starts_at AT TIME ZONE v_zone)::date >= ce.joined_on
                                          AND (ce.left_on IS NULL OR (cs.starts_at AT TIME ZONE v_zone)::date <= ce.left_on)
                                          AND NOT EXISTS (SELECT 1 FROM public.attendance a
                                                           WHERE a.tenant_id = v_tenant AND a.class_session_id = cs.id
                                                             AND a.student_id = e.student_id)
                                          AND NOT EXISTS (SELECT 1 FROM public.pause p
                                                           WHERE p.tenant_id = v_tenant AND p.enrolment_id = e.id AND p.status = 'active'
                                                             AND (cs.starts_at AT TIME ZONE v_zone)::date BETWEEN p.starts_on AND p.ends_on)
                                        ORDER BY cs.starts_at, cs.id
                                        LIMIT greatest(sl.n, 0)) q) last
           WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id AND e.branch_id = p_branch_id
             AND e.status = 'active' AND e.id IS DISTINCT FROM p_exclude_enrolment_id
             -- 0173: an enrolment paused on the day asked about gives no early renewal.
             AND NOT EXISTS (SELECT 1 FROM public.pause p
                              WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id AND p.status = 'active'
                                AND p_as_of BETWEEN p.starts_on AND p.ends_on)) c
   WHERE c.ends_on IS NOT NULL AND c.ends_on >= p_as_of
   -- 0176: a course already open by its lessons first: every early-renewal promotion takes it, while one
   -- judged by days may still be outside a promotion's window.
   ORDER BY c.open_from IS NULL, c.ends_on, c.id
   LIMIT 1;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_promotion_conditions_core(uuid, uuid, uuid, date) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION app_promotion_conditions(p_student_id uuid, p_as_of date DEFAULT NULL)
  RETURNS TABLE (branch_id uuid, as_of date, sibling_enrolment_id uuid, sibling_student_id uuid,
                 current_enrolment_id uuid, current_ends_on date, current_open_from date)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_branch uuid;
  v_as_of date;
BEGIN
  IF public.app_current_tenant_id() IS NULL
     OR NOT (public.app_current_actor_type() IS NOT DISTINCT FROM 'system'
             OR (public.app_current_actor_type() IS NOT DISTINCT FROM 'user'
                 AND coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'sales'), false))) THEN
    RAISE EXCEPTION 'only the owner, branch managers, sales and the system read promotion conditions'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'promotion_conditions_role';
  END IF;
  -- Under the caller's policies (the PUBLIC branch policy binds this owner-role function too).
  SELECT s.branch_id INTO v_branch
    FROM public.student s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_student_id
     AND coalesce(public.app_branch_allowed(s.branch_id), false);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_as_of := coalesce(p_as_of, public.app_tenant_today());
  RETURN QUERY
    SELECT v_branch, v_as_of, c.sibling_enrolment_id, c.sibling_student_id, c.current_enrolment_id, c.current_ends_on,
           c.current_open_from
      FROM public.app_promotion_conditions_core(p_student_id, v_branch, NULL, v_as_of) c;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_promotion_conditions(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_promotion_conditions(uuid, date) TO iem_app;
--> statement-breakpoint
CREATE FUNCTION app_renewal_offer_inputs(p_enrolment_id uuid, p_as_of date DEFAULT NULL)
  RETURNS TABLE (renewal_id uuid, renewal_status text, branch_id uuid, student_id uuid, enrolment_id uuid,
                 as_of date, current_course_id uuid, ends_on date, ends_on_estimated boolean,
                 sessions_left integer, offer_course_id uuid, offer_course_name text, list_price_vnd bigint,
                 sibling_enrolment_id uuid, sibling_student_id uuid, condition_enrolment_id uuid,
                 condition_ends_on date, promotions jsonb, condition_open_from date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_r record;
BEGIN
  IF v_tenant IS NULL
     OR NOT (public.app_current_actor_type() IS NOT DISTINCT FROM 'system'
             OR (public.app_current_actor_type() IS NOT DISTINCT FROM 'user'
                 AND coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'sales'), false))) THEN
    RAISE EXCEPTION 'only the owner, branch managers, sales and the system read a renewal offer'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_offer_role';
  END IF;
  -- Under the caller's policies (renewal_select and the branch policy bind this owner-role
  -- function too): staff see only renewals of their branches.
  SELECT r.id, r.status, r.branch_id, r.student_id, r.enrolment_id, r.next_course_id, e.course_id
    INTO v_r
    FROM public.renewal r
    JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id
   WHERE r.tenant_id = v_tenant AND r.enrolment_id = p_enrolment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  renewal_id := v_r.id;
  renewal_status := v_r.status;
  branch_id := v_r.branch_id;
  student_id := v_r.student_id;
  enrolment_id := v_r.enrolment_id;
  as_of := coalesce(p_as_of, public.app_tenant_today());
  current_course_id := v_r.course_id;
  SELECT x.ends_on, x.estimated, x.sessions_left INTO ends_on, ends_on_estimated, sessions_left
    FROM public.app_renewal_reminder_ends_on(ARRAY[p_enrolment_id]) x;
  offer_course_id := coalesce(v_r.next_course_id, v_r.course_id);
  SELECT co.name, CASE WHEN co.status = 'active' AND cb.course_id IS NOT NULL THEN f.fee_vnd END
    INTO offer_course_name, list_price_vnd
    FROM public.course co
    LEFT JOIN public.course_branch cb ON cb.tenant_id = co.tenant_id AND cb.course_id = co.id
                                     AND cb.branch_id = v_r.branch_id
    LEFT JOIN public.course_fee f ON f.tenant_id = co.tenant_id AND f.course_id = co.id
                                 AND f.branch_id = v_r.branch_id
   WHERE co.tenant_id = v_tenant AND co.id = offer_course_id;
  SELECT c.sibling_enrolment_id, c.sibling_student_id, c.current_enrolment_id, c.current_ends_on,
         c.current_open_from  -- 0176
    INTO sibling_enrolment_id, sibling_student_id, condition_enrolment_id, condition_ends_on,
         condition_open_from
    FROM public.app_promotion_conditions_core(v_r.student_id, v_r.branch_id, NULL, as_of) c;
  promotions := '[]'::jsonb;
  IF list_price_vnd IS NOT NULL THEN
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'promotion_id', p.id, 'name', p.name, 'kind', p.kind, 'discount_type', p.discount_type,
             'percent_bp', p.percent_bp, 'amount_vnd', p.amount_vnd, 'combinable', p.combinable,
             'valid_from', p.valid_from, 'valid_to', p.valid_to, 'usage_limit', p.usage_limit,
             'times_used', p.times_used, 'renewal_window_days', p.renewal_window_days)
             ORDER BY p.valid_to NULLS LAST, p.name, p.id), '[]'::jsonb)
      INTO promotions
      FROM public.promotion p
     WHERE p.tenant_id = v_tenant AND p.status = 'active'
       AND public.app_promotion_state(p.status, p.valid_from, p.valid_to, p.usage_limit, p.times_used, as_of) = 'active'
       AND EXISTS (SELECT 1 FROM public.promotion_branch pb
                    WHERE pb.tenant_id = p.tenant_id AND pb.promotion_id = p.id AND pb.branch_id = v_r.branch_id)
       AND (p.all_courses
            OR EXISTS (SELECT 1 FROM public.promotion_course pc
                        WHERE pc.tenant_id = p.tenant_id AND pc.promotion_id = p.id
                          AND pc.course_id = offer_course_id));
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_offer_inputs(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_offer_inputs(uuid, date) TO iem_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION enrolment_discount_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_stamp xid8;
  v_list bigint;
  v_course uuid;
  v_student uuid;
  v_today date;
  v_promo public.promotion%ROWTYPE;
  v_voucher public.voucher%ROWTYPE;  -- 0148
  v_combinable boolean;              -- 0148: this line's own flag (a voucher: true)
  v_others integer;
  v_others_combinable boolean;
  v_sum bigint;
  v_cap bigint;
  v_cond record;
  v_met boolean;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'discount lines are written by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_discount_actor';
  END IF;
  SELECT p.last_write_xact, p.list_price_vnd INTO v_stamp, v_list
    FROM public.enrolment_price p
   WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
     AND p.revision = NEW.price_revision AND p.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the price revision of a discount must exist at the same branch'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'enrolment_discount_price_fk';
  END IF;
  IF NOT public.app_xact_wrote(v_stamp) THEN
    RAISE EXCEPTION 'a discount is written with its price revision, in the same transaction'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_price_decision';
  END IF;
  IF v_list IS NULL THEN
    RAISE EXCEPTION 'a discount needs a list price on its price revision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_no_list_price';
  END IF;
  -- 0151: a line copied from the previous revision.
  IF NEW.origin_revision IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                    WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
                      AND d.price_revision = NEW.price_revision - 1
                      AND coalesce(d.origin_revision, d.price_revision) = NEW.origin_revision
                      AND d.promotion_id IS NOT DISTINCT FROM NEW.promotion_id
                      AND d.voucher_id IS NOT DISTINCT FROM NEW.voucher_id
                      AND d.discount_request_id IS NOT DISTINCT FROM NEW.discount_request_id
                      AND d.amount_vnd = NEW.amount_vnd
                      AND d.condition_enrolment_id IS NOT DISTINCT FROM NEW.condition_enrolment_id
                      AND d.pay_by IS NOT DISTINCT FROM NEW.pay_by) THEN
      RAISE EXCEPTION 'a copied discount line must match a line of the previous price revision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_copy_mismatch';
    END IF;
    RETURN NULL;
  END IF;
  -- 0151: a manual line of an approved request, written by its decider before it is priced.
  IF NEW.discount_request_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.discount_request r
                    WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.discount_request_id
                      AND r.enrolment_id = NEW.enrolment_id AND r.status = 'approved'
                      AND r.price_revision IS NULL AND r.decided_amount_vnd = NEW.amount_vnd
                      AND r.decided_by = public.app_current_user_id()) THEN
      RAISE EXCEPTION 'a manual discount line needs its approved request, for the approved amount'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_request_not_approved';
    END IF;
    SELECT coalesce(sum(d.amount_vnd), 0) INTO v_sum
      FROM public.enrolment_discount d
     WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
       AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
    IF v_sum + NEW.amount_vnd > v_list THEN
      RAISE EXCEPTION 'the discounts exceed the list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
    END IF;
    RETURN NULL;
  END IF;
  -- 0138: the student too (the conditions of sibling and early-renewal promotions).
  SELECT e.course_id, e.student_id INTO v_course, v_student
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.branch_id = NEW.branch_id;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = NEW.tenant_id;
  IF NEW.voucher_id IS NOT NULL THEN
    -- 0148 (#148): a voucher line. Locked, so concurrent enrolments take its uses one by one.
    SELECT * INTO v_voucher
      FROM public.voucher v
     WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id AND v.branch_id = NEW.branch_id
       FOR UPDATE;
    IF NOT FOUND OR v_voucher.status <> 'active' OR v_today > v_voucher.expires_on THEN
      RAISE EXCEPTION 'the voucher cannot be used for this enrolment today'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_voucher_unavailable';
    END IF;
    IF v_voucher.used_count >= v_voucher.usage_limit THEN
      RAISE EXCEPTION 'the voucher''s usage limit is reached'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_voucher_used_up';
    END IF;
    -- 0148: the promotion cap of 0084, on the voucher's value.
    v_cap := CASE v_voucher.discount_type
               WHEN 'amount' THEN least(v_voucher.amount_vnd, v_list)
               ELSE least(((v_list * v_voucher.percent_bp + 9999999) / 10000000) * 1000, v_list)
             END;
    IF NEW.amount_vnd > v_cap THEN
      RAISE EXCEPTION 'the discount is more than the voucher gives on this list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_voucher_value',
              DETAIL = format('amount_vnd=%s max_vnd=%s', NEW.amount_vnd, v_cap);
    END IF;
    v_combinable := true;
  ELSE
    SELECT * INTO v_promo
      FROM public.promotion p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.promotion_id
       FOR UPDATE;
    -- 0138: every kind (0084 allowed standard only); the condition is checked below.
    IF NOT FOUND OR v_promo.status <> 'active'
       OR v_today < v_promo.valid_from OR (v_promo.valid_to IS NOT NULL AND v_today > v_promo.valid_to)
       OR NOT EXISTS (SELECT 1 FROM public.promotion_branch pb
                       WHERE pb.tenant_id = NEW.tenant_id AND pb.promotion_id = NEW.promotion_id
                         AND pb.branch_id = NEW.branch_id)
       OR NOT (v_promo.all_courses
               OR EXISTS (SELECT 1 FROM public.promotion_course pc
                           WHERE pc.tenant_id = NEW.tenant_id AND pc.promotion_id = NEW.promotion_id
                             AND pc.course_id = v_course)) THEN
      RAISE EXCEPTION 'the promotion cannot be applied to this enrolment today'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_promotion_unavailable';
    END IF;
    -- 0138 (#112): the line's condition. A standard promotion has none; a sibling promotion names
    -- the sibling enrolment app_promotion_conditions_core finds; an early-renewal promotion names
    -- the current enrolment, its end date as pay_by, and today is inside the window.
    IF v_promo.kind = 'standard' THEN
      v_met := NEW.condition_enrolment_id IS NULL AND NEW.pay_by IS NULL;
    ELSE
      SELECT * INTO v_cond
        FROM public.app_promotion_conditions_core(v_student, NEW.branch_id, NEW.enrolment_id, v_today);
      IF v_promo.kind = 'sibling' THEN
        v_met := NEW.pay_by IS NULL AND NEW.condition_enrolment_id IS NOT NULL
                 AND NEW.condition_enrolment_id IS NOT DISTINCT FROM v_cond.sibling_enrolment_id;
      ELSE
        v_met := NEW.condition_enrolment_id IS NOT NULL
                 AND NEW.condition_enrolment_id IS NOT DISTINCT FROM v_cond.current_enrolment_id
                 AND NEW.pay_by IS NOT DISTINCT FROM v_cond.current_ends_on
                 -- 0176: open by the lessons left, else by the promotion's days before the last day.
                 AND v_today >= coalesce(v_cond.current_open_from,
                                         v_cond.current_ends_on - v_promo.renewal_window_days);
      END IF;
    END IF;
    IF NOT coalesce(v_met, false) THEN
      RAISE EXCEPTION 'the condition of this promotion is not met for this enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_condition_not_met',
              DETAIL = format('kind=%s', v_promo.kind);
    END IF;
    IF v_promo.usage_limit IS NOT NULL AND v_promo.times_used >= v_promo.usage_limit THEN
      RAISE EXCEPTION 'the promotion''s usage limit is reached'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_usage_limit';
    END IF;
    -- list < 10^12 and percent_bp <= 10^4: the product (plus 10^7) fits a bigint. 0084: a percent
    -- line rounded up to the next 1,000 đồng (the coarsest money.rounding_unit_vnd), at most the list.
    v_cap := CASE v_promo.discount_type
               WHEN 'amount' THEN least(v_promo.amount_vnd, v_list)
               ELSE least(((v_list * v_promo.percent_bp + 9999999) / 10000000) * 1000, v_list)
             END;
    IF NEW.amount_vnd > v_cap THEN
      RAISE EXCEPTION 'the discount is more than the promotion gives on this list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_promotion_value',
              DETAIL = format('amount_vnd=%s max_vnd=%s', NEW.amount_vnd, v_cap);
    END IF;
    v_combinable := v_promo.combinable;
  END IF;
  -- 0148: LEFT JOIN, so voucher lines count (combinable) and add to the total; a promotion line
  -- whose promotion is not readable counts as not combinable.
  -- 0151: a manual line (promotion_id NULL, like a voucher line) counts as combinable too.
  SELECT count(*), coalesce(bool_and(coalesce(p.combinable, d.promotion_id IS NULL)), true),
         coalesce(sum(d.amount_vnd), 0)
    INTO v_others, v_others_combinable, v_sum
    FROM public.enrolment_discount d
    LEFT JOIN public.promotion p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
  IF v_others > 0 AND NOT (v_combinable AND v_others_combinable) THEN
    RAISE EXCEPTION 'these promotions cannot be combined'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_not_combinable';
  END IF;
  IF v_sum + NEW.amount_vnd > v_list THEN
    RAISE EXCEPTION 'the discounts exceed the list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
  END IF;
  IF NEW.voucher_id IS NOT NULL THEN
    -- 0148: one use, under the caller's voucher policies and voucher_guard.
    UPDATE public.voucher SET used_count = used_count + 1
     WHERE tenant_id = NEW.tenant_id AND id = NEW.voucher_id;
  ELSE
    UPDATE public.promotion SET times_used = times_used + 1
     WHERE tenant_id = NEW.tenant_id AND id = NEW.promotion_id;
  END IF;
  RETURN NULL;
END
$$;
