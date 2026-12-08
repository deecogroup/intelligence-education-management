-- Rollback of 0020_portal_consent. Applied by `pnpm db:rollback` as the owner role.
-- Drops the two portal consent functions and restores the 0009 rule for owner-role inserts on
-- consent_record (a records role only). Consent rows written through the portal are kept: they
-- satisfy every CHECK of the older schema and are history (append-only), and no audit action was
-- added by 0020, so nothing has to be removed first.
REVOKE ALL ON FUNCTION app_portal_consent_status(uuid),
  app_portal_record_consent(uuid, uuid[], text[], text[], text) FROM iem_app;
DROP FUNCTION IF EXISTS app_portal_record_consent(uuid, uuid[], text[], text[], text);
DROP FUNCTION IF EXISTS app_portal_consent_status(uuid);
ALTER POLICY consent_record_owner_insert ON consent_record
  WITH CHECK (app_can_see_student_records());
