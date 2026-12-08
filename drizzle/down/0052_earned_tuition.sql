-- Rollback of 0052_earned_tuition (#124). Applied by `pnpm db:rollback` as the owner role. Drops
-- the reader and the finance access helper; nothing is stored by 0052, so nothing is lost.
DROP FUNCTION IF EXISTS app_earned_tuition_inputs(uuid[], date, date);
DROP FUNCTION IF EXISTS app_can_read_finance(uuid);
