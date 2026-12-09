-- Rollback of 0087_pay_and_waiting_lists (#116). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any pay rate, payroll period, pay statement, statement line or waiting list entry
-- exists: pay history and a center's waiting lists are never deleted by a rollback; remove them by
-- hand (an owner decision) first. Then drops the five tables (with their policies, grants and
-- triggers), the teacher's own-pay definers, the guards, the pay helpers and the rounding
-- helpers. 0087 changes no earlier object, so nothing is restored.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "pay_rate" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "payroll_period" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "pay_statement" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "pay_statement_line" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "waiting_list_entry" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "pay_rate") OR EXISTS (SELECT 1 FROM "payroll_period")
     OR EXISTS (SELECT 1 FROM "pay_statement") OR EXISTS (SELECT 1 FROM "pay_statement_line")
     OR EXISTS (SELECT 1 FROM "waiting_list_entry") THEN
    RAISE EXCEPTION 'pay rates, payroll periods, pay statements or waiting list entries exist; remove them by hand before rolling back 0087';
  END IF;
END $$;

-- Tables go with their policies, grants and triggers; children first.
DROP TABLE IF EXISTS "pay_statement_line";
DROP TABLE IF EXISTS "pay_statement";
DROP TABLE IF EXISTS "pay_rate";
DROP TABLE IF EXISTS "payroll_period";
DROP TABLE IF EXISTS "waiting_list_entry";

DROP FUNCTION IF EXISTS app_my_pay_statement_lines(uuid);
DROP FUNCTION IF EXISTS app_my_pay_statements();
DROP FUNCTION IF EXISTS waiting_list_entry_guard();
DROP FUNCTION IF EXISTS pay_statement_line_guard();
DROP FUNCTION IF EXISTS pay_statement_guard();
DROP FUNCTION IF EXISTS pay_rate_guard();
DROP FUNCTION IF EXISTS payroll_period_guard();
DROP FUNCTION IF EXISTS app_vnd_rounding_mode();
DROP FUNCTION IF EXISTS app_vnd_rounding_unit();
DROP FUNCTION IF EXISTS app_round_vnd(numeric, numeric, integer, text);
DROP FUNCTION IF EXISTS app_can_write_payroll_period();
DROP FUNCTION IF EXISTS app_can_read_payroll_period();
DROP FUNCTION IF EXISTS app_can_read_own_pay(uuid);
DROP FUNCTION IF EXISTS app_can_write_pay(uuid);
DROP FUNCTION IF EXISTS app_can_read_pay(uuid, uuid);
