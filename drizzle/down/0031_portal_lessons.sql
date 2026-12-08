-- Rollback of 0031_portal_lessons. Applied by `pnpm db:rollback` as the owner role. Drops the
-- three portal functions and the owner-role policies, and restores the select policies of
-- lesson_report and exercise (0022) and attendance (0015) for every role, as they were. No data
-- depends on any of it.
DROP FUNCTION IF EXISTS app_portal_student_lessons(uuid, uuid, timestamptz, uuid, integer);
DROP FUNCTION IF EXISTS app_portal_student_lesson(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS app_portal_student_syllabus_progress(uuid, uuid);

DROP POLICY IF EXISTS lesson_report_portal_read ON lesson_report;
DROP POLICY IF EXISTS lesson_report_owner_select ON lesson_report;
DROP POLICY IF EXISTS lesson_report_select ON lesson_report;
CREATE POLICY lesson_report_select ON lesson_report AS RESTRICTIVE FOR SELECT
  USING (app_can_read_lesson_report(class_session_id));

DROP POLICY IF EXISTS exercise_portal_read ON exercise;
DROP POLICY IF EXISTS exercise_owner_select ON exercise;
DROP POLICY IF EXISTS exercise_select ON exercise;
CREATE POLICY exercise_select ON exercise AS RESTRICTIVE FOR SELECT
  USING (app_can_read_lesson_report(class_session_id));

DROP POLICY IF EXISTS attendance_portal_read ON attendance;
DROP POLICY IF EXISTS attendance_owner_select ON attendance;
DROP POLICY IF EXISTS attendance_select ON attendance;
CREATE POLICY attendance_select ON attendance AS RESTRICTIVE FOR SELECT
  USING (app_can_see_student_records()
         OR coalesce(app_current_role() = 'hr', false)
         OR (app_current_role() = 'teacher' AND EXISTS (
               SELECT 1 FROM class_session s
               WHERE s.tenant_id = attendance.tenant_id AND s.id = attendance.class_session_id
                 AND app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id))));
