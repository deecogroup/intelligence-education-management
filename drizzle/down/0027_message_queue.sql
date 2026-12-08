-- Rollback of 0027_message_queue. Applied by `pnpm db:rollback` as the owner role.
-- Restores the owner-role read policies on guardian, student_guardian and consent_record of
-- 0009 (anonymous actor only), drops app_message_recipient, app_message_rules, the five tables
-- (their rows are lost: queued and sent messages, templates, settings, portal links) and the
-- guard functions. No audit actions were added by 0027, so audit history is untouched.
ALTER POLICY guardian_owner_select ON guardian
  USING (app_can_see_student_records() OR app_current_actor_type() = 'anonymous');
ALTER POLICY student_guardian_owner_select ON student_guardian
  USING (app_can_see_student_records() OR app_current_actor_type() = 'anonymous');
ALTER POLICY consent_record_owner_select ON consent_record
  USING (app_can_see_student_records() OR app_current_actor_type() = 'anonymous');

DROP FUNCTION IF EXISTS app_message_recipient(uuid);
DROP FUNCTION IF EXISTS app_message_rules(text, timestamptz);

-- Tables first (their policies, grants and triggers go with them), then the trigger functions.
DROP TABLE IF EXISTS "portal_link_token";
DROP TABLE IF EXISTS "message";
DROP TABLE IF EXISTS "message_setting";
DROP TABLE IF EXISTS "message_template";
DROP TABLE IF EXISTS "message_template_default";

DROP FUNCTION IF EXISTS portal_link_token_guard();
DROP FUNCTION IF EXISTS message_guard();
