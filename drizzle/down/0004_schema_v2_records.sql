-- Rollback of 0004_schema_v2_records. Destroys all data in the v2 tables; applied by
-- `pnpm db:rollback` as the owner role. Policies are dropped explicitly (ADR 0006 §1), then
-- the guard triggers, the tables (with their updated_at triggers) and the helper functions.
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

-- Policies of the v2 tables (several call the helper functions dropped below).
DROP POLICY IF EXISTS consent_record_insert ON consent_record;
DROP POLICY IF EXISTS consent_record_select ON consent_record;
DROP POLICY IF EXISTS consent_record_visible_student ON consent_record;
DROP POLICY IF EXISTS restricted_student_records ON consent_record;
DROP POLICY IF EXISTS course_manage_delete ON course;
DROP POLICY IF EXISTS course_manage_insert ON course;
DROP POLICY IF EXISTS course_manage_update ON course;
DROP POLICY IF EXISTS tenant_isolation ON course;
DROP POLICY IF EXISTS course_branch_manage_delete ON course_branch;
DROP POLICY IF EXISTS course_branch_manage_insert ON course_branch;
DROP POLICY IF EXISTS tenant_isolation ON course_branch;
DROP POLICY IF EXISTS restricted_tuition_delete ON course_fee;
DROP POLICY IF EXISTS restricted_tuition_insert ON course_fee;
DROP POLICY IF EXISTS restricted_tuition_select ON course_fee;
DROP POLICY IF EXISTS restricted_tuition_update ON course_fee;
DROP POLICY IF EXISTS tenant_branch_isolation ON course_fee;
DROP POLICY IF EXISTS restricted_student_records_delete ON enrolment;
DROP POLICY IF EXISTS restricted_student_records_insert ON enrolment;
DROP POLICY IF EXISTS restricted_student_records_update ON enrolment;
DROP POLICY IF EXISTS tenant_branch_isolation ON enrolment;
DROP POLICY IF EXISTS restricted_tuition_insert ON enrolment_price;
DROP POLICY IF EXISTS restricted_tuition_select ON enrolment_price;
DROP POLICY IF EXISTS tenant_branch_isolation ON enrolment_price;
DROP POLICY IF EXISTS guardian_via_visible_student ON guardian;
DROP POLICY IF EXISTS restricted_student_records ON guardian;
DROP POLICY IF EXISTS tenant_isolation ON guardian;
DROP POLICY IF EXISTS import_job_keep_history ON import_job;
DROP POLICY IF EXISTS restricted_student_records ON import_job;
DROP POLICY IF EXISTS tenant_branch_isolation ON import_job;
DROP POLICY IF EXISTS restricted_student_records ON import_mapping;
DROP POLICY IF EXISTS tenant_branch_isolation ON import_mapping;
DROP POLICY IF EXISTS restricted_student_records ON import_row;
DROP POLICY IF EXISTS tenant_branch_isolation ON import_row;
DROP POLICY IF EXISTS one_time_code_pre_sign_in ON one_time_code;
DROP POLICY IF EXISTS tenant_isolation ON one_time_code;
DROP POLICY IF EXISTS portal_account_staff_delete ON portal_account;
DROP POLICY IF EXISTS portal_account_staff_insert ON portal_account;
DROP POLICY IF EXISTS restricted_portal_identity ON portal_account;
DROP POLICY IF EXISTS tenant_isolation ON portal_account;
DROP POLICY IF EXISTS portal_account_student_staff_delete ON portal_account_student;
DROP POLICY IF EXISTS restricted_portal_identity ON portal_account_student;
DROP POLICY IF EXISTS tenant_isolation ON portal_account_student;
DROP POLICY IF EXISTS session_own_delete ON session;
DROP POLICY IF EXISTS session_own_insert ON session;
DROP POLICY IF EXISTS session_own_select ON session;
DROP POLICY IF EXISTS session_own_update ON session;
DROP POLICY IF EXISTS tenant_isolation ON session;
DROP POLICY IF EXISTS restricted_student_records ON student;
DROP POLICY IF EXISTS tenant_branch_isolation ON student;
DROP POLICY IF EXISTS restricted_student_records ON student_guardian;
DROP POLICY IF EXISTS student_guardian_visible_student ON student_guardian;
DROP POLICY IF EXISTS tenant_isolation ON student_guardian;
DROP POLICY IF EXISTS restricted_credential ON user_credential;
DROP POLICY IF EXISTS tenant_isolation ON user_credential;

DROP TRIGGER IF EXISTS enrolment_student_branch_guard ON enrolment;
DROP TRIGGER IF EXISTS enrolment_import_job_guard ON enrolment;
DROP TRIGGER IF EXISTS import_job_status_guard ON import_job;
DROP TRIGGER IF EXISTS enrolment_price_revision_guard ON enrolment_price;
DROP TRIGGER IF EXISTS portal_account_pre_sign_in_guard ON portal_account;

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
DROP FUNCTION IF EXISTS portal_account_pre_sign_in_guard();
DROP FUNCTION IF EXISTS enrolment_student_branch_guard();
DROP FUNCTION IF EXISTS enrolment_import_job_guard();
DROP FUNCTION IF EXISTS import_job_status_guard();
DROP FUNCTION IF EXISTS enrolment_price_revision_guard();
DROP FUNCTION IF EXISTS app_can_manage_course(uuid);
DROP FUNCTION IF EXISTS app_find_guardian_by_phone(text);
DROP FUNCTION IF EXISTS app_can_see_unlinked_guardian(uuid);
DROP FUNCTION IF EXISTS app_guardian_is_unlinked(uuid);
DROP FUNCTION IF EXISTS app_can_see_student_records();
DROP FUNCTION IF EXISTS app_xact_wrote(xid);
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
