-- Rollback of 0007_message_send_log. Destroys the message send log; applied by
-- `pnpm db:rollback` as the owner role.
REVOKE ALL ON message_send_log FROM iem_app;
DROP POLICY IF EXISTS message_send_log_insert ON message_send_log;
DROP POLICY IF EXISTS message_send_log_select ON message_send_log;
DROP TABLE IF EXISTS message_send_log;
