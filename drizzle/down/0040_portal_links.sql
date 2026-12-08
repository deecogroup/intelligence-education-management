-- Rollback of 0040_portal_links. Applied by `pnpm db:rollback` as the owner role.
-- Drops app_portal_link_redeem, app_portal_link_create and app_tenant_subdomain, gives the app
-- role back its 0030 privileges on portal_link_token (SELECT, INSERT, DELETE, UPDATE of used_at
-- and expires_at) and its 0030 SELECT and UPDATE policies (anonymous only), drops
-- portal_link_token.sent_to_phone, and restores the 0030 target path CHECK (wider: every existing
-- row passes), messages without the link-token CHECK, and the 0039 action CHECK. Links the up
-- migration deleted (minted before 0040) are not restored.
-- Refuses while audit_log holds `portal.link_sign_in` entries (the old CHECK would reject them;
-- deleting audit history is not a rollback's call). RLS on audit_log is forced and the owner role
-- has no BYPASSRLS, so the check lifts FORCE inside this transaction (architecture.md §2).
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE action = 'portal.link_sign_in') THEN
    RAISE EXCEPTION 'audit_log has portal.link_sign_in entries; 0040_portal_links cannot be rolled back without deleting audit history';
  END IF;
END
$$;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_portal_link_redeem(text, text, integer, integer);
DROP FUNCTION app_portal_link_create(uuid, text, text);
DROP FUNCTION app_tenant_subdomain();

DROP POLICY portal_link_token_select ON portal_link_token;
CREATE POLICY portal_link_token_select ON portal_link_token AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'anonymous', false));
DROP POLICY portal_link_token_update ON portal_link_token;
CREATE POLICY portal_link_token_update ON portal_link_token AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'anonymous', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'anonymous', false));

REVOKE SELECT (tenant_id, expires_at) ON portal_link_token FROM iem_app;
GRANT SELECT, INSERT, DELETE ON portal_link_token TO iem_app;
GRANT UPDATE (used_at, expires_at) ON portal_link_token TO iem_app;

ALTER TABLE "message" DROP CONSTRAINT "message_no_link_token_check";
ALTER TABLE "portal_link_token" DROP COLUMN "sent_to_phone";
ALTER TABLE "portal_link_token" DROP CONSTRAINT "portal_link_token_target_path_check";
ALTER TABLE "portal_link_token" ADD CONSTRAINT "portal_link_token_target_path_check" CHECK ("portal_link_token"."target_path" ~ '^/([A-Za-z0-9._~-][A-Za-z0-9._~/-]*)?([?][A-Za-z0-9._~=&%-]*)?$' and char_length("portal_link_token"."target_path") <= 500);
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded'));
