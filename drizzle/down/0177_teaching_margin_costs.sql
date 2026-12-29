-- Rollback of 0177_teaching_margin_costs (#159). Applied by `pnpm db:rollback` as the owner role.
-- Never refuses: functions and one policy split, no data. A stored reports.teaching_margin_roles
-- stays in tenant_setting (the previous app does not read it). Deploy the previous app first: the
-- costs and margin page calls the two cost functions.
DROP FUNCTION IF EXISTS app_message_cost_months(uuid[], date, date);
DROP FUNCTION IF EXISTS app_teaching_cost_months(uuid[], date, date);
-- message: 0030's single read rule for every role again.
DROP POLICY IF EXISTS message_owner_select ON message;
ALTER POLICY message_select ON message TO PUBLIC;
DROP FUNCTION IF EXISTS app_teaching_margin_roles();
