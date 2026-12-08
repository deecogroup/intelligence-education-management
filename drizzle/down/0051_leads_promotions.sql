-- Rollback of 0051_leads_promotions. Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any lead, promotion or enrolment discount exists, or a center has changed its
-- lead sources (a custom, renamed, reordered or retired source): pipeline history, money rows and
-- a center's own lists are never deleted by a rollback; remove them by hand (an owner decision)
-- first. The built-in sources created by the migration and the tenant trigger are dropped with
-- their table. Then drops the functions, triggers, policies and the eight tables (no change to
-- any older object). FORCE RLS applies to the owner too; lifted for the check only.
ALTER TABLE "lead" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "promotion" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment_discount" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "lead_source" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "lead") OR EXISTS (SELECT 1 FROM "promotion")
     OR EXISTS (SELECT 1 FROM "enrolment_discount") THEN
    RAISE EXCEPTION 'leads, promotions or enrolment discounts exist; remove them by hand before rolling back 0051';
  END IF;
  IF EXISTS (SELECT 1 FROM "lead_source"
              WHERE "system_key" IS NULL OR "name" IS NOT NULL OR "status" <> 'active' OR "version" <> 1) THEN
    RAISE EXCEPTION 'a center changed its lead sources; remove the changes by hand before rolling back 0051';
  END IF;
END $$;
ALTER TABLE "lead" FORCE ROW LEVEL SECURITY;
ALTER TABLE "promotion" FORCE ROW LEVEL SECURITY;
ALTER TABLE "enrolment_discount" FORCE ROW LEVEL SECURITY;
ALTER TABLE "lead_source" FORCE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS tenant_default_lead_sources ON "tenant";
DROP FUNCTION IF EXISTS app_tenant_default_lead_sources();

DROP FUNCTION IF EXISTS app_lead_move(uuid, text, text, text);
DROP FUNCTION IF EXISTS app_lead_assign(uuid, uuid, text);
DROP FUNCTION IF EXISTS app_lead_assign_round_robin(uuid);

-- Tables go with their policies, grants and triggers; children first.
DROP TABLE IF EXISTS "enrolment_discount";
DROP TABLE IF EXISTS "promotion_course";
DROP TABLE IF EXISTS "promotion_branch";
DROP TABLE IF EXISTS "promotion";
DROP TABLE IF EXISTS "lead_stage_event";
DROP TABLE IF EXISTS "lead_assignment_pointer";
DROP TABLE IF EXISTS "lead";
DROP TABLE IF EXISTS "lead_source";

DROP FUNCTION IF EXISTS enrolment_discount_guard();
DROP FUNCTION IF EXISTS enrolment_discount_stamp();
DROP FUNCTION IF EXISTS enrolment_discount_release();
DROP FUNCTION IF EXISTS promotion_guard();
DROP FUNCTION IF EXISTS lead_created_event();
DROP FUNCTION IF EXISTS lead_guard();
DROP FUNCTION IF EXISTS lead_stamp();
DROP FUNCTION IF EXISTS app_can_manage_promotion(uuid);
DROP FUNCTION IF EXISTS app_can_read_promotion(uuid, text);
DROP FUNCTION IF EXISTS app_lead_assignee_ok(uuid, uuid);
