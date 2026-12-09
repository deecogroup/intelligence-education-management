-- Price decisions with promotions (issue #111, the price calculator; follow-up of 0051 and 0021).
-- No table, column, policy or audit action changes: three functions and one trigger. Hand-written
-- only (drizzle-kit sees nothing; its snapshot is 0083's, chained). Journal idx 70, after
-- 0083_commission_kind_tiebreak (0080 and 0081 are not used). Builds on 0021's and 0051's
-- functions; neither 0082 nor 0083 touches them. Rollback:
-- drizzle/down/0084_promotion_price_decisions.sql (reversible; it refuses while a non-owner's
-- first price with discount lines exists, see there).
--
-- Until now a non-owner's revision 1 of a manual enrolment had to equal the course fee
-- (enrolment_price_fee_guard, 0021), so only the owner could record discount lines (0051's
-- deferred enrolment_discount_agreed_price wants agreed = list - lines). #111 lets owner, branch
-- manager and sales apply promotions when they enrol, so:
--
-- 1. enrolment_price_fee_guard (BEFORE INSERT, 0021) keeps every rule but one: a caller other
--    than the owner may now insert an agreed price from 0 to the fee (above the fee, or below 0:
--    42501 enrolment_price_owner_override as before). A BEFORE INSERT trigger cannot see the
--    discount lines inserted after the price, so whether a price below the fee is allowed is
--    decided at commit (2).
-- 2. New deferred constraint trigger enrolment_price_agreed_fee (AFTER INSERT on enrolment_price,
--    DEFERRABLE INITIALLY DEFERRED, only for revision-1 rows whose agreed price differs from a
--    known list price): at commit, revision 1 of a manual enrolment priced by a caller other than
--    the owner, below its list price, must have discount lines; without any, the commit fails
--    with 42501 enrolment_price_owner_override (the same error the app already maps). With lines,
--    0051's enrolment_discount_agreed_price holds the price to exactly list - sum(lines), and
--    enrolment_discount_guard holds every line to its promotion (active today, branch, course,
--    usage limit, combinable, cap). Together: a non-owner's first price is the fee, or the fee
--    less valid promotion lines, and nothing else.
-- 3. enrolment_discount_guard (0051): the cap of a percent promotion's line is now
--    least(ceil(list x percent_bp / (10000 x 1000)) x 1000, list), the exact value rounded UP to
--    the next 1,000 đồng, instead of to the next đồng. money.rounding_unit_vnd is 1, 100, 500 or
--    1,000 (defaults row 33, registry), each a divisor of 1,000, so the app's rounding of a
--    percent line in any unit and mode (src/lib/money/round.ts) never passes the cap. The unit is
--    fixed here (portable: the database does not read the JSON setting); a line may be up to
--    999 đồng above the exact percent value, and the total is still held by
--    enrolment_discount_agreed_price. Amount promotions are unchanged (least(amount_vnd, list)).
-- 4. enrolment_discount_guard also refuses a promotion whose kind is not 'standard' (sibling,
--    early_renewal) with check_violation enrolment_discount_promotion_unavailable, for every
--    role including the owner. Their conditions (a sibling enrolled, a renewal before the end)
--    are #112's and not checked anywhere yet; 0051 left them to the owner only, but since (1)
--    and (2) a non-owner with tuition write rights could otherwise apply one without its
--    conditions straight through SQL. The app already offers them as not selectable
--    (needs_conditions). #112 relaxes this check when it adds the conditions.
--    Everything else in the function is 0051's text, unchanged.
--
-- Role of the deferred check: it reads app_current_role() at commit, the same request context
-- that inserted the row (withTenant sets it once per transaction). Imports (source 'import'),
-- the owner, later revisions (owner only, enrolment_price_revision_guard) and a price equal to
-- its list price are not checked. app_transfer_enrolment (0067) inserts a revision 1 as the caller
-- with no lines: a non-owner's price other than the fee is refused at commit instead of at the
-- insert (the transfer service refuses it first anyway).
--
-- The trigger function is SECURITY INVOKER: the caller of a tuition write reads the price and its
-- lines (app_can_read_tuition covers app_can_write_tuition). A caller without tuition rights at
-- the branch (who could not have inserted the price) is left alone, as in the BEFORE guard; a
-- price no longer visible at commit (its enrolment deleted later in the transaction) has nothing
-- left to check.

-- 1. -------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enrolment_price_fee_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  v_source text;
  v_course_id uuid;
  v_fee bigint;
BEGIN
  IF NEW.revision <> 1 OR NOT public.app_can_write_tuition(NEW.branch_id) THEN
    RETURN NEW;
  END IF;
  SELECT e.source, e.course_id INTO v_source, v_course_id
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment of a price must exist at the same branch'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'enrolment_price_enrolment_fk';
  END IF;
  IF v_source <> 'manual' THEN
    RETURN NEW;
  END IF;
  SELECT f.fee_vnd INTO v_fee
    FROM public.course_fee f
   WHERE f.tenant_id = NEW.tenant_id AND f.course_id = v_course_id AND f.branch_id = NEW.branch_id;
  IF NEW.list_price_vnd IS DISTINCT FROM v_fee THEN
    RAISE EXCEPTION 'the list price of an enrolment must be the course''s current fee at its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_price_list_price_fee';
  END IF;
  IF public.app_current_role() IS DISTINCT FROM 'owner' THEN
    IF v_fee IS NULL THEN
      RAISE EXCEPTION 'only the owner may price an enrolment in a course without a fee'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_price_fee_required';
    END IF;
    -- 0084: from 0 to the fee; below the fee only with discount lines (checked at commit,
    -- enrolment_price_agreed_fee).
    IF NEW.agreed_price_vnd < 0 OR NEW.agreed_price_vnd > v_fee THEN
      RAISE EXCEPTION 'only the owner may set an agreed price other than the course fee'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_price_owner_override';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- 2. -------------------------------------------------------------------------------------------
CREATE FUNCTION enrolment_price_agreed_fee_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_list bigint;
  v_agreed bigint;
  v_source text;
BEGIN
  IF public.app_current_role() IS NOT DISTINCT FROM 'owner'
     OR NOT public.app_can_write_tuition(NEW.branch_id) THEN
    RETURN NULL;
  END IF;
  SELECT p.list_price_vnd, p.agreed_price_vnd INTO v_list, v_agreed
    FROM public.enrolment_price p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT e.source INTO v_source
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id;
  IF v_source IS DISTINCT FROM 'manual' OR v_list IS NULL OR v_agreed = v_list THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                  WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
                    AND d.price_revision = NEW.revision) THEN
    RAISE EXCEPTION 'only the owner may set an agreed price other than the course fee without a promotion'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_price_owner_override',
            DETAIL = format('list_price_vnd=%s agreed_price_vnd=%s', v_list, v_agreed);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION enrolment_price_agreed_fee_check() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enrolment_price_agreed_fee AFTER INSERT ON enrolment_price
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.revision = 1 AND NEW.list_price_vnd IS NOT NULL AND NEW.agreed_price_vnd <> NEW.list_price_vnd)
  EXECUTE FUNCTION enrolment_price_agreed_fee_check();
--> statement-breakpoint

-- 3. -------------------------------------------------------------------------------------------
-- 0051's function; only the kind check and the percent cap (v_cap) change, see the header.
CREATE OR REPLACE FUNCTION enrolment_discount_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_stamp xid8;
  v_list bigint;
  v_course uuid;
  v_today date;
  v_promo public.promotion%ROWTYPE;
  v_others integer;
  v_others_combinable boolean;
  v_sum bigint;
  v_cap bigint;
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
  SELECT e.course_id INTO v_course
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.branch_id = NEW.branch_id;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = NEW.tenant_id;
  SELECT * INTO v_promo
    FROM public.promotion p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.promotion_id
     FOR UPDATE;
  -- 0084: only standard promotions. A sibling or early-renewal promotion has conditions (#112)
  -- that nothing checks yet, so it cannot be applied by anyone, the owner included.
  IF NOT FOUND OR v_promo.status <> 'active' OR v_promo.kind <> 'standard'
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
