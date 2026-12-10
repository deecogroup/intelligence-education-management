-- Rollback of 0112_staff_message (#178). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a staff message is queued or sending (an email not yet delivered would be lost
-- silently; let the worker finish or mark them by hand first), then drops the recipient function
-- and the table with its rows (delivery facts of staff emails, ids only; no address or text).
-- Deploy the previous app first: the #178 worker writes staff_message.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "staff_message" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "staff_message" WHERE "status" IN ('queued', 'sending')) THEN
    RAISE EXCEPTION 'staff_message has queued or sending rows; let them finish before rolling back 0112';
  END IF;
END $$;

DROP FUNCTION app_staff_message_recipient(uuid);
DROP TABLE "staff_message";
DROP FUNCTION staff_message_guard();
