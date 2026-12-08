-- Rollback of 0024_syllabus_audit. Applied by `pnpm db:rollback` as the owner role. Restores the
-- audit action list of 0023 and app_can_manage_course() of 0005, and drops
-- app_course_has_class_outside(). Refuses while audit_log holds syllabus.changed entries:
-- audit history is never deleted or rewritten.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'syllabus.changed') THEN
    RAISE EXCEPTION 'audit_log has syllabus.changed entries; remove them by hand before rolling back 0024';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted'));
CREATE OR REPLACE FUNCTION app_can_manage_course(p_course_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(
          public.app_current_role() = 'owner'
          OR (public.app_current_role() = 'branch_manager'
              AND NOT EXISTS (
                SELECT 1 FROM public.course_branch cb
                WHERE cb.tenant_id = public.app_current_tenant_id() AND cb.course_id = p_course_id
                  AND NOT coalesce(public.app_branch_allowed(cb.branch_id), false))
              AND (EXISTS (
                     SELECT 1 FROM public.course_branch cb
                     WHERE cb.tenant_id = public.app_current_tenant_id() AND cb.course_id = p_course_id)
                   OR NOT EXISTS (
                     SELECT 1 FROM public.course c
                     WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_course_id
                       AND NOT public.app_xact_wrote(c.last_write_xact)))),
          false) $$;
DROP FUNCTION IF EXISTS app_course_has_class_outside(uuid);
