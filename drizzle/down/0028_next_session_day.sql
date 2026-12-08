-- Rollback of 0028_next_session_day. Applied by `pnpm db:rollback` as the owner role. Drops
-- app_next_session_day(); nothing else changed and no data depends on it.
DROP FUNCTION IF EXISTS app_next_session_day(uuid);
