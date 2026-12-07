-- Rollback of 0002_schema_v2_records. Destroys all data in the v2 tables; applied by
-- `pnpm db:rollback` as the owner role. Dropping a table also drops its policies and triggers.
-- Password hashes are copied back to app_user first, so the v1 shape is restored without loss.
REVOKE ALL ON session, one_time_code, portal_account_student, portal_account, import_row,
  enrolment_price, enrolment, course_branch, course_fee, course, consent_record,
  student_guardian, guardian, student, import_mapping, import_job, user_credential FROM iem_app;
REVOKE UPDATE (version) ON tenant FROM iem_app;

-- ADR 0008 reversed: password_hash goes back on app_user. RLS is forced for the owner role
-- too, so it is lifted on both tables for the copy.
ALTER TABLE app_user ADD COLUMN password_hash text;
ALTER TABLE app_user NO FORCE ROW LEVEL SECURITY;
ALTER TABLE user_credential NO FORCE ROW LEVEL SECURITY;
UPDATE app_user u SET password_hash = c.password_hash
  FROM user_credential c WHERE c.tenant_id = u.tenant_id AND c.user_id = u.id;
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;

DROP TABLE IF EXISTS session;
DROP TABLE IF EXISTS one_time_code;
DROP TABLE IF EXISTS import_row;
DROP TABLE IF EXISTS enrolment_price;
DROP TABLE IF EXISTS enrolment;
DROP TABLE IF EXISTS course_fee;
DROP TABLE IF EXISTS course_branch;
DROP TABLE IF EXISTS course;
DROP TABLE IF EXISTS consent_record;
DROP TABLE IF EXISTS portal_account_student;
DROP TABLE IF EXISTS portal_account;
DROP TABLE IF EXISTS student_guardian;
DROP TABLE IF EXISTS guardian;
DROP TABLE IF EXISTS student;
DROP TABLE IF EXISTS import_mapping;
DROP TABLE IF EXISTS import_job;
DROP TABLE IF EXISTS user_credential;
DROP FUNCTION IF EXISTS enrolment_price_revision_guard();
DROP FUNCTION IF EXISTS app_can_see_student_records();
DROP FUNCTION IF EXISTS app_can_write_tuition(uuid);
DROP FUNCTION IF EXISTS app_can_read_tuition(uuid);

-- Issue #49 reversed on the v1 tables.
DROP TRIGGER IF EXISTS tenant_touch_updated_at ON tenant;
DROP TRIGGER IF EXISTS branch_touch_updated_at ON branch;
DROP TRIGGER IF EXISTS app_user_touch_updated_at ON app_user;
DROP TRIGGER IF EXISTS tenant_setting_touch_updated_at ON tenant_setting;
DROP FUNCTION IF EXISTS app_touch_updated_at();
DROP INDEX IF EXISTS tenant_setting_tenant_id_updated_by_idx;
ALTER TABLE tenant_setting DROP COLUMN IF EXISTS created_at;
ALTER TABLE tenant_setting DROP COLUMN IF EXISTS version;
ALTER TABLE app_user DROP COLUMN IF EXISTS version;
ALTER TABLE branch DROP COLUMN IF EXISTS version;
ALTER TABLE tenant DROP COLUMN IF EXISTS version;
