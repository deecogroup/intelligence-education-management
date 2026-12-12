-- Rollback of 0138_sibling_early_renewal (#112). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a discount line of a sibling or early-renewal promotion exists, or a line has a
-- condition enrolment or a pay-by date: dropping the two columns would lose why the discount was
-- given, and 0084's guard (restored here) refuses those kinds for everyone, so the data would
-- contradict the rules being restored. Such lines are an owner decision to undo (delete or
-- re-price the enrolment by hand); nothing is changed automatically. Then restores 0084's
-- enrolment_discount_guard verbatim, drops app_promotion_conditions and its core, and the
-- column pair with its foreign key and index. Deploy the previous app first (the price
-- calculator applies conditional promotions and writes the columns).
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "enrolment_discount" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "promotion" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1
               FROM "enrolment_discount" d
               JOIN "promotion" p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
              WHERE p.kind <> 'standard' OR d.condition_enrolment_id IS NOT NULL OR d.pay_by IS NOT NULL) THEN
    RAISE EXCEPTION 'sibling or early-renewal discount lines exist; remove or re-price their enrolments by hand before rolling back 0138';
  END IF;
END $$;
ALTER TABLE "enrolment_discount" FORCE ROW LEVEL SECURITY;
ALTER TABLE "promotion" FORCE ROW LEVEL SECURITY;

-- 0084's guard, verbatim.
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

DROP FUNCTION app_promotion_conditions(uuid, date);
DROP FUNCTION app_promotion_conditions_core(uuid, uuid, uuid, date);
DROP INDEX "enrolment_discount_tenant_condition_enrolment_idx";
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_condition_enrolment_fk";
ALTER TABLE "enrolment_discount" DROP COLUMN "pay_by";
ALTER TABLE "enrolment_discount" DROP COLUMN "condition_enrolment_id";
