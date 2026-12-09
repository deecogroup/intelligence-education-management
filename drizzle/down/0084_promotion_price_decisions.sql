-- Rollback of 0084_promotion_price_decisions (#111). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a revision-1 price of a manual enrolment that has discount lines was entered by
-- anyone but an owner (enrolment_price.created_by whose app_user role is not 'owner', or none):
-- under 0021's guard such a price could not exist (a non-owner's first price must equal the fee,
-- and with lines 0051's commit check wants it below the fee), so the data would contradict the
-- rules being restored. Such enrolments are a business decision to undo (the owner deletes or
-- re-prices them by hand); nothing is changed automatically. Then drops the commit check
-- (enrolment_price_agreed_fee and its function) and restores enrolment_price_fee_guard (0021) and
-- enrolment_discount_guard (0051) verbatim: non-owners again price at the fee only, and a percent
-- line is again capped at the exact value rounded up to whole đồng; 0051's guard again lets the
-- owner (the only role that records lines under 0021) apply a sibling or early-renewal
-- promotion, as before 0084. Existing lines are not re-checked (a line rounded to 1,000 đồng
-- under 0084 stays as written). Deploy the previous app first: the price calculator saves
-- non-owner prices below the fee.
-- Limit of the refusal: the creator is classified by their app_user role at rollback time, not
-- at the time of the insert (neither enrolment_price nor audit_log keeps the actor's role). A
-- salesperson promoted to owner since then is missed (their prices pass); an owner demoted since
-- then is refused too (conservative). Check role changes by hand if any happened since 0084.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "enrolment_price" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment_discount" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "app_user" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1
               FROM "enrolment_price" p
               JOIN "enrolment" e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
              WHERE p.revision = 1 AND e.source = 'manual'
                AND EXISTS (SELECT 1 FROM "enrolment_discount" d
                             WHERE d.tenant_id = p.tenant_id AND d.enrolment_id = p.enrolment_id
                               AND d.price_revision = p.revision)
                AND NOT EXISTS (SELECT 1 FROM "app_user" u
                                 WHERE u.tenant_id = p.tenant_id AND u.id = p.created_by AND u.role = 'owner')) THEN
    RAISE EXCEPTION 'enrolments priced with promotions by a non-owner exist; remove or re-price them by hand before rolling back 0084';
  END IF;
END $$;
ALTER TABLE "enrolment_price" FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment_discount" FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "app_user" FORCE ROW LEVEL SECURITY;

DROP TRIGGER enrolment_price_agreed_fee ON enrolment_price;
DROP FUNCTION enrolment_price_agreed_fee_check();

-- 0021's guard, verbatim.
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
    IF NEW.agreed_price_vnd <> v_fee THEN
      RAISE EXCEPTION 'only the owner may set an agreed price other than the course fee'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_price_owner_override';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- 0051's guard, verbatim.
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
  IF v_promo.usage_limit IS NOT NULL AND v_promo.times_used >= v_promo.usage_limit THEN
    RAISE EXCEPTION 'the promotion''s usage limit is reached'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_usage_limit';
  END IF;
  -- list < 10^12 and percent_bp <= 10^4: the product fits a bigint.
  v_cap := CASE v_promo.discount_type
             WHEN 'amount' THEN least(v_promo.amount_vnd, v_list)
             ELSE least((v_list * v_promo.percent_bp + 9999) / 10000, v_list)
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
