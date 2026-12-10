-- Rollback of 0103_earned_tuition_months (#323). Applied by `pnpm db:rollback` as the owner role.
-- Drops app_earned_tuition_inputs_months. 0103 changes no table, policy or audit action, and
-- app_earned_tuition_inputs (0052, body as of 0063) is untouched. Deploy the previous app first:
-- the #323 service calls the function.
DROP FUNCTION app_earned_tuition_inputs_months(uuid[], date, date);
