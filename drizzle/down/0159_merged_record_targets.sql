-- Rollback of 0159_merged_record_targets (#493). Applied by `pnpm db:rollback` as the owner role.
-- Removes the refusal from the tables 0159 added, and restores 0153's function body (the caller's
-- rights, no lock, executable by PUBLIC as every function by default) and its two BEFORE INSERT
-- triggers. No data is touched; the race of #493 is open again.
DROP TRIGGER enrolment_merged_target ON enrolment;
DROP TRIGGER student_guardian_merged_target ON student_guardian;
DROP TRIGGER class_enrolment_merged_target ON class_enrolment;
DROP TRIGGER waiting_list_entry_merged_target ON waiting_list_entry;
DROP TRIGGER absence_report_merged_target ON absence_report;
DROP TRIGGER message_merged_target ON message;
DROP TRIGGER consent_record_merged_target ON consent_record;
DROP TRIGGER lead_merged_target ON lead;
DROP TRIGGER assessment_merged_target ON assessment;
DROP TRIGGER portal_account_student_merged_target ON portal_account_student;
DROP TRIGGER portal_account_merged_target ON portal_account;
DROP TRIGGER referral_merged_target ON referral;
DROP TRIGGER absence_conversation_merged_target ON absence_conversation;
DROP TRIGGER inbound_message_merged_target ON inbound_message;

-- 0153's body, verbatim (SECURITY INVOKER again: CREATE OR REPLACE resets it).
CREATE OR REPLACE FUNCTION app_refuse_merged_record() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.student s
              WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.status = 'merged') THEN
    RAISE EXCEPTION 'this student was merged into another record; use that record'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'student_merged_target';
  END IF;
  IF TG_TABLE_NAME = 'student_guardian' THEN
    -- Nested: NEW.guardian_id exists only on student_guardian.
    IF EXISTS (SELECT 1 FROM public.guardian g
                WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.guardian_id AND g.merged_into_id IS NOT NULL) THEN
      RAISE EXCEPTION 'this parent was merged into another record; use that record'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'guardian_merged_target';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
GRANT EXECUTE ON FUNCTION app_refuse_merged_record() TO PUBLIC;
CREATE TRIGGER enrolment_merged_target BEFORE INSERT ON enrolment
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
CREATE TRIGGER student_guardian_merged_target BEFORE INSERT ON student_guardian
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
