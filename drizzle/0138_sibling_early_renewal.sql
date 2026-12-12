ALTER TABLE "enrolment_discount" ADD COLUMN "condition_enrolment_id" uuid;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD COLUMN "pay_by" date;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_condition_enrolment_fk" FOREIGN KEY ("tenant_id","condition_enrolment_id") REFERENCES "public"."enrolment"("tenant_id","id") ON DELETE SET NULL ("condition_enrolment_id") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrolment_discount_tenant_condition_enrolment_idx" ON "enrolment_discount" USING btree ("tenant_id","condition_enrolment_id") WHERE "enrolment_discount"."condition_enrolment_id" is not null;--> statement-breakpoint
-- ===== #112 hand-written part ==================================================================
-- Sibling and early-renewal discounts applied by the price calculator (issue #112, slice D;
-- spec 05 "Promotion types"; defaults rows 56, 57 and 335-341; architecture.md §4 "Migrated:
-- sibling and early-renewal discounts (#112)"). Generated above from src/db/schema.ts: two
-- nullable columns on enrolment_discount, condition_enrolment_id (FK (tenant_id,
-- condition_enrolment_id) -> enrolment, ON DELETE SET NULL (condition_enrolment_id), hand-edited
-- like renewal_unlinked_enrolment_fk in 0063, with its partial index) and pay_by (date). Existing
-- lines are all standard promotions (0084 refused the other kinds for everyone), so both stay
-- NULL on them: no backfill. Hand-written below:
--
--   1. app_promotion_conditions_core(student, branch, exclude_enrolment, as_of): internal
--      (no EXECUTE for iem_app). Which sibling enrolment and which current enrolment qualify the
--      student for a sibling / early-renewal promotion on as_of. Looks across every branch of the
--      center for siblings (a family may study at two branches, defaults rows 38, 336), so it
--      widens app.branch_ids to the center's branches for its own reads and restores the
--      caller's before it returns (the import functions' pattern, 0011/0012/0019). Returns ids
--      and a date only, never a name or an amount.
--   2. app_promotion_conditions(student, as_of): the app's entry point (quotePrice, and #128's
--      reminder job as the system actor). SECURITY DEFINER; owner, branch manager and sales of
--      the student's branch, or the system actor; anyone else 42501 promotion_conditions_role.
--      A student the caller cannot see: no row.
--   3. enrolment_discount_guard: 0084's body; the "standard only" refusal becomes a check of the
--      line's condition (23514 enrolment_discount_condition_not_met):
--        standard      -> condition_enrolment_id and pay_by NULL;
--        sibling       -> condition_enrolment_id = the sibling enrolment of (1), pay_by NULL;
--        early_renewal -> condition_enrolment_id = the current enrolment of (1), pay_by = its
--                         end date, and today >= end date - renewal_window_days.
--      Every other check is 0084's, unchanged (status, dates, branch, course, usage limit, cap,
--      combinable, over list price), so the conditional kinds respect the combinable flag
--      exactly like standard ones (#112 AC3).
--
-- The rules of (1) (defaults rows 335-338):
--   * Sibling: another student sharing at least one guardian with the student, with an
--     'active' enrolment at any branch, that ranks before the student: the student's own key is
--     its earliest active enrolment (start_date, created_at, id), the enrolment being priced
--     excluded; a student with no other active enrolment ranks last. So the first child of a
--     family pays full and the second and later ones qualify (#112 AC1); the first child
--     renewing does not become "second". The earliest qualifying sibling enrolment is returned.
--   * Current enrolment: an 'active' enrolment of the student at the branch (renewals are per
--     branch, 0063), not the one being priced, whose end date is known and on or after as_of;
--     the one ending first. End date = coalesce(end_date, start_date + month_count months - 1 day
--     for month courses), exactly app_renewal_sync's rule (0063 step 3, RENEWAL_END_DATE_SQL);
--     a session course without an end_date has none and never qualifies (row 337).
--   * "Paid before the end date" is not enforced here (row 338): pay_by records the date and the
--     app flags a line whose enrolment was not paid in full by then; nothing is voided.
--
-- Numbering: 0138 at journal idx 107 (`when` 1796936000000), after 0137_slice_c_review_fixes
-- (#450, idx 106); snapshot 0138_snapshot.json chained after 0137_snapshot.json. 0137 replaces
-- none of the functions here and none of its functions (app_enrolment_end,
-- app_message_render_values, class_session_guard, app_leave_request_sessions,
-- class_session_makeup_reminder_shift) is touched or depended on here. ROLLBACK_0137 runs
-- ROLLBACK_0138 first (tests/db/rollback-0137.ts). No audit action, notification or message
-- change. Rollback: drizzle/down/0138_sibling_early_renewal.sql.
--
-- Functions this migration replaces (a later migration that replaces one carries the "0138"
-- lines into its body; its down script restores this body):
--   enrolment_discount_guard()   (0084's body + "0138")

-- 1. -------------------------------------------------------------------------------------------
CREATE FUNCTION app_promotion_conditions_core(p_student_id uuid, p_branch_id uuid,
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_promotion_conditions_core(uuid, uuid, uuid, date) FROM PUBLIC;
--> statement-breakpoint

-- 2. -------------------------------------------------------------------------------------------
CREATE FUNCTION app_promotion_conditions(p_student_id uuid, p_as_of date DEFAULT NULL)
  RETURNS TABLE (branch_id uuid, as_of date, sibling_enrolment_id uuid, sibling_student_id uuid,
                 current_enrolment_id uuid, current_ends_on date)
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
    SELECT v_branch, v_as_of, c.sibling_enrolment_id, c.sibling_student_id, c.current_enrolment_id, c.current_ends_on
      FROM public.app_promotion_conditions_core(p_student_id, v_branch, NULL, v_as_of) c;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_promotion_conditions(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_promotion_conditions(uuid, date) TO iem_app;
--> statement-breakpoint

-- 3. -------------------------------------------------------------------------------------------
-- 0084's function; only the kind check changes ("0138" lines), see the header.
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
  -- 0138: the student too (the conditions of sibling and early-renewal promotions).
  SELECT e.course_id, e.student_id INTO v_course, v_student
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.branch_id = NEW.branch_id;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = NEW.tenant_id;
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
               AND v_today >= v_cond.current_ends_on - v_promo.renewal_window_days;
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
  SELECT count(*), coalesce(bool_and(p.combinable), true), coalesce(sum(d.amount_vnd), 0)
    INTO v_others, v_others_combinable, v_sum
    FROM public.enrolment_discount d
    JOIN public.promotion p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
  IF v_others > 0 AND NOT (v_promo.combinable AND v_others_combinable) THEN
    RAISE EXCEPTION 'these promotions cannot be combined'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_not_combinable';
  END IF;
  IF v_sum + NEW.amount_vnd > v_list THEN
    RAISE EXCEPTION 'the discounts exceed the list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
  END IF;
  UPDATE public.promotion SET times_used = times_used + 1
   WHERE tenant_id = NEW.tenant_id AND id = NEW.promotion_id;
  RETURN NULL;
END
$$;
