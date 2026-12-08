-- Rollback of 0022_student_care. Applied by `pnpm db:rollback` as the owner role.
-- Drops the portal syllabus and excused pre-fill functions, the lesson report helpers, the
-- guards, the five student-care tables (their rows are lost) and the class_session foreign key
-- to syllabus_lesson. Session-to-lesson links are cleared first: after the rollback the column
-- has no foreign key again, and stale ids would make re-applying 0022 fail. No audit actions
-- were added by 0022, so audit history is untouched.
REVOKE ALL ON FUNCTION app_portal_student_syllabus(uuid, uuid) FROM iem_app;
DROP FUNCTION IF EXISTS app_portal_student_syllabus(uuid, uuid);
REVOKE ALL ON FUNCTION app_session_absences(uuid) FROM iem_app;
DROP FUNCTION IF EXISTS app_session_absences(uuid);

DROP TRIGGER IF EXISTS class_session_syllabus_guard ON class_session;
DROP FUNCTION IF EXISTS class_session_syllabus_guard();

-- Clear the links. FORCE RLS applies to the owner too, and class_session's own triggers
-- (taught-session guard, busy-slot sync, updated_at) must not fire for this bookkeeping update;
-- both are lifted for this statement only, in the rollback's transaction.
ALTER TABLE class_session NO FORCE ROW LEVEL SECURITY;
ALTER TABLE class_session DISABLE TRIGGER USER;
UPDATE class_session SET syllabus_lesson_id = NULL WHERE syllabus_lesson_id IS NOT NULL;
ALTER TABLE class_session ENABLE TRIGGER USER;
ALTER TABLE class_session FORCE ROW LEVEL SECURITY;

ALTER TABLE "class_session" DROP CONSTRAINT IF EXISTS "class_session_syllabus_lesson_fk";
DROP INDEX IF EXISTS "class_session_tenant_syllabus_lesson_idx";

-- Tables first (their policies and triggers go with them), then the functions they used.
DROP TABLE IF EXISTS "absence_report";
DROP TABLE IF EXISTS "exercise";
DROP TABLE IF EXISTS "lesson_report";
DROP TABLE IF EXISTS "syllabus_lesson";
DROP TABLE IF EXISTS "syllabus";

DROP FUNCTION IF EXISTS absence_report_guard();
DROP FUNCTION IF EXISTS absence_report_stamp();
DROP FUNCTION IF EXISTS exercise_guard();
DROP FUNCTION IF EXISTS lesson_report_guard();
REVOKE ALL ON FUNCTION app_can_read_lesson_report(uuid), app_can_write_lesson_report(uuid) FROM iem_app;
DROP FUNCTION IF EXISTS app_can_write_lesson_report(uuid);
DROP FUNCTION IF EXISTS app_can_read_lesson_report(uuid);
