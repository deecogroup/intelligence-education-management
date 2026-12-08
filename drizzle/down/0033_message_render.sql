-- Rollback of 0033_message_render. Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any message is `forwarded` or carries `value_missing`: the 0030 CHECKs do not
-- admit them and stored message history is not rewritten (message_guard freezes final rows).
-- Otherwise exact: drops the two worker definers and their helper, restores message_guard, the
-- CHECKs of 0030, the owner-role policies of lesson_report, exercise and attendance (0031) and
-- restricted_portal_identity on portal_account for every role (0008). No data is lost.
-- The check must see every tenant's rows: rollback runs as iem_owner with no app.* context, and
-- message has FORCE ROW LEVEL SECURITY (no policy admits a context-less session), so FORCE is
-- lifted for the check only and restored right after. All of it is inside the rollback's one
-- transaction: if the check raises, the ALTER is undone with it.
ALTER TABLE message NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM message WHERE status = 'forwarded' OR last_error_code = 'value_missing') THEN
    RAISE EXCEPTION 'cannot roll back 0033_message_render: messages use status forwarded or error value_missing';
  END IF;
END
$$;
ALTER TABLE message FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_message_family_guardians(uuid);
DROP FUNCTION IF EXISTS app_message_render_values(uuid);
DROP FUNCTION IF EXISTS app_message_related_holds(text, text, uuid, uuid, uuid);

DROP POLICY IF EXISTS portal_account_owner_select ON portal_account;
DROP POLICY IF EXISTS portal_account_owner_insert ON portal_account;
DROP POLICY IF EXISTS portal_account_owner_update ON portal_account;
DROP POLICY IF EXISTS portal_account_owner_delete ON portal_account;
ALTER POLICY restricted_portal_identity ON portal_account TO public;

ALTER POLICY lesson_report_owner_select ON lesson_report
  USING (app_can_read_lesson_report(class_session_id) OR app_current_actor_type() = 'anonymous');
ALTER POLICY exercise_owner_select ON exercise
  USING (app_can_read_lesson_report(class_session_id) OR app_current_actor_type() = 'anonymous');
ALTER POLICY attendance_owner_select ON attendance
  USING (app_can_see_student_records()
         OR coalesce(app_current_role() = 'hr', false)
         OR (app_current_role() = 'teacher' AND EXISTS (
               SELECT 1 FROM class_session s
               WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                 AND app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id)))
         OR app_current_actor_type() = 'anonymous');

CREATE OR REPLACE FUNCTION message_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF OLD.status IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled') THEN
    RAISE EXCEPTION 'message % is final (%) and cannot change', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE "message" DROP CONSTRAINT "message_forwarded_check";
ALTER TABLE "message" DROP CONSTRAINT "message_status_check";
ALTER TABLE "message" DROP CONSTRAINT "message_last_error_code_check";
ALTER TABLE "message" ADD CONSTRAINT "message_status_check" CHECK ("message"."status" in ('queued', 'waiting_approval', 'held_quiet_hours', 'sending', 'sent', 'failed', 'skipped_no_consent', 'skipped_disabled'));
ALTER TABLE "message" ADD CONSTRAINT "message_last_error_code_check" CHECK ("message"."last_error_code" is null or "message"."last_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch'));
