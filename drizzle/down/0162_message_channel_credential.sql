-- Rollback of 0162_message_channel_credential (#81). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a center is connected (its single-use refresh token would be lost and the center would
-- have to connect again: disconnect it first, on purpose) or while a message carries
-- channel_auth_failed (0045's and 0096's code lists cannot hold it; message history is never
-- rewritten by a rollback). Rows already `auth_failed` are useless and go with the table.
-- Deploy the previous app first: the #81 code reads the table.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "message" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_channel_credential" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "message_channel_credential" WHERE "status" = 'active') THEN
    RAISE EXCEPTION 'a center is connected to a message provider; disconnect it before rolling back 0162';
  END IF;
  IF EXISTS (SELECT 1 FROM "message" WHERE "last_error_code" = 'channel_auth_failed' OR "retry_error_code" = 'channel_auth_failed') THEN
    RAISE EXCEPTION 'messages with channel_auth_failed exist; resolve them by hand before rolling back 0162';
  END IF;
END $$;
ALTER TABLE "message" FORCE ROW LEVEL SECURITY;

DROP TABLE "message_channel_credential";

-- 0045's and 0096's error code lists, verbatim.
ALTER TABLE "message" DROP CONSTRAINT "message_last_error_code_check";
ALTER TABLE "message" ADD CONSTRAINT "message_last_error_code_check" CHECK ("message"."last_error_code" is null or "message"."last_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch', 'value_missing', 'internal_error', 'send_unknown', 'rate_limited'));
ALTER TABLE "message" DROP CONSTRAINT "message_retry_check";
ALTER TABLE "message" ADD CONSTRAINT "message_retry_check" CHECK (("message"."retried_at" is null) = ("message"."retried_by" is null) and ("message"."retried_at" is null) = ("message"."retry_error_code" is null) and ("message"."retry_error_code" is null or "message"."retry_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch', 'value_missing', 'internal_error', 'rate_limited')));
