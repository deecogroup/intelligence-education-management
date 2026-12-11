-- Course catalogue (issue #29): the course.created, course.updated and course.fee_changed
-- audit actions. No table, policy or function changes: the catalogue's tables and policies
-- exist since 0004/0005 (course, course_branch, course_fee, app_can_manage_course) and
-- tests/db/course-catalogue.test.ts shows the issue's flows work under them as they are.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached'));
-- ===== Course catalogue (issue #29) ===========================================================
-- Generated above by drizzle-kit from AUDIT_ACTIONS (src/lib/audit/actions.ts); nothing is
-- hand-written. Metadata allowlists (src/lib/audit/metadata.ts), no personal data:
--   course.created      { branchCount }        number of branches where it is offered
--   course.updated      { fields }             changed field names (COURSE_AUDIT_FIELDS)
--   course.fee_changed  { oldFeeVnd, newFeeVnd } list price in VND, old NULL when none
-- Rollback: drizzle/down/0013_course_catalogue.sql (reversible; it refuses to run while
-- audit_log holds course.* entries, so audit history is never deleted or rewritten).
-- architecture.md §4, "Migrated: course catalogue".
