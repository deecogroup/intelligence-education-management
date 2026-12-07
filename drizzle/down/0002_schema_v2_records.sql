-- Rollback of 0002_schema_v2_records. Destroys all data in these tables; applied by
-- `pnpm db:rollback` as the owner role. Dropping a table also drops its policies and triggers.
REVOKE ALL ON session, one_time_code, portal_account_student, portal_account, import_row,
  enrolment, course_branch, course_fee, course, consent_record, student_guardian, guardian,
  student, import_mapping, import_job FROM iem_app;
DROP TABLE IF EXISTS session;
DROP TABLE IF EXISTS one_time_code;
DROP TABLE IF EXISTS import_row;
DROP TABLE IF EXISTS enrolment;
DROP TABLE IF EXISTS course_branch;
DROP TABLE IF EXISTS course_fee;
DROP TABLE IF EXISTS course;
DROP TABLE IF EXISTS consent_record;
DROP TABLE IF EXISTS portal_account_student;
DROP TABLE IF EXISTS portal_account;
DROP TABLE IF EXISTS student_guardian;
DROP TABLE IF EXISTS guardian;
DROP TABLE IF EXISTS student;
DROP TABLE IF EXISTS import_mapping;
DROP TABLE IF EXISTS import_job;
DROP FUNCTION IF EXISTS enrolment_agreed_price_guard();
DROP FUNCTION IF EXISTS app_can_see_student_records();
DROP FUNCTION IF EXISTS app_can_see_tuition();
