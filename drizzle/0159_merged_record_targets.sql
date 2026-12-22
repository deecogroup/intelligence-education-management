-- Merged records: refuse rows racing a merge, on every path that names a student or a parent (issue
-- #493, slice A; follow-up of #171; architecture.md §4 "Migrated: merged records as targets").
-- 0153's app_refuse_merged_record() read the status from its statement's snapshot, so a row inserted
-- while a merge ran was accepted once the merge committed; it covered only enrolment and
-- student_guardian, and only records the writer can see.
--
-- Numbering: 0159 at journal idx 125 (`when` 1797600000000), after 0158_discount_request_followups
-- (#487-#489). No table, column or policy changes (the snapshot is 0158's, re-chained), no audit
-- action.
--
--   1. app_refuse_merged_record() locks the student (and parent) row FOR KEY SHARE before it reads
--      it: it waits for a running merge (FOR UPDATE) and then sees the committed `merged`. It becomes
--      SECURITY DEFINER with the 0011 widening, because the writers cannot all lock (or even see) the
--      row: a teacher, the system actor (jobs) or the anonymous actor (portal) would find no row and
--      the check would pass silently.
--   2. It fires AFTER the row is written, no longer before: row security and the foreign keys have
--      answered first (a writer that may not write the row still gets 42501 / 23503 and learns nothing
--      about the record), and a row skipped by ON CONFLICT DO NOTHING is not refused.
--   3. Attached to every table with its own foreign key to student or guardian, on insert, and on
--      update where the app may change that column. Not attached: record_merge (the log itself),
--      import_row, student_former_branch and student_leaving (history that stays on the merged
--      record). Tables that reach the student through a parent row (attendance, renewal,
--      follow_up_task, makeup_credit, makeup_credit_withheld, lead_stage_event, placement_test, and the
--      student of a referral) are
--      held by their composite foreign key: the parent row has moved to the kept student.
--
-- Jobs are refused too, not redirected (defaults row 403): the job's transaction rolls back and its
-- retry reads the kept record.
-- The refusals: 23514 student_merged_target / guardian_merged_target, as before. Never which record
-- was kept.
-- Rollback: drizzle/down/0159_merged_record_targets.sql (reversible, no data involved).

CREATE OR REPLACE FUNCTION app_refuse_merged_record() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  v_student uuid := (v_new ->> 'student_id')::uuid;
  -- A table names at most one parent; the column's name differs.
  v_guardian uuid := coalesce(v_new ->> 'guardian_id', v_new ->> 'referring_guardian_id',
                              v_new ->> 'matched_guardian_id')::uuid;
  v_actor text := pg_catalog.current_setting('app.actor_type', true);
  v_user text := pg_catalog.current_setting('app.user_id', true);
  v_role text := pg_catalog.current_setting('app.role', true);
  v_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_student_merged boolean;
  v_guardian_merged boolean;
BEGIN
  -- An update is checked only for the record it newly names (a closed portal account stays on the
  -- merged record and may still be written).
  IF v_student = (v_old ->> 'student_id')::uuid THEN
    v_student := NULL;
  END IF;
  IF v_guardian = coalesce(v_old ->> 'guardian_id', v_old ->> 'referring_guardian_id',
                           v_old ->> 'matched_guardian_id')::uuid THEN
    v_guardian := NULL;
  END IF;
  IF v_student IS NULL AND v_guardian IS NULL THEN
    RETURN NULL;
  END IF;

  -- The 0011 widening: every branch of the tenant; app.tenant_id is never touched. FOR KEY SHARE
  -- needs the row to pass the UPDATE policies too: the system actor for student, a student-records
  -- role for guardian. The merged state is read from the locked row, never filtered on (a filter
  -- would be tested on the old version and skip the lock).
  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches
    FROM public.branch b WHERE b.tenant_id = NEW.tenant_id;
  PERFORM pg_catalog.set_config('app.actor_type', 'system', true), pg_catalog.set_config('app.user_id', '', true),
          pg_catalog.set_config('app.role', '', true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);
  IF v_student IS NOT NULL THEN
    SELECT s.status = 'merged' INTO v_student_merged
      FROM public.student s WHERE s.tenant_id = NEW.tenant_id AND s.id = v_student FOR KEY SHARE;
  END IF;
  IF v_guardian IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.role', 'owner', true);
    SELECT g.merged_into_id IS NOT NULL INTO v_guardian_merged
      FROM public.guardian g WHERE g.tenant_id = NEW.tenant_id AND g.id = v_guardian FOR KEY SHARE;
  END IF;
  PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
          pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
          pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);

  IF v_student_merged THEN
    RAISE EXCEPTION 'this student was merged into another record; use that record'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'student_merged_target';
  END IF;
  IF v_guardian_merged THEN
    RAISE EXCEPTION 'this parent was merged into another record; use that record'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'guardian_merged_target';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_refuse_merged_record() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER enrolment_merged_target ON enrolment;
--> statement-breakpoint
DROP TRIGGER student_guardian_merged_target ON student_guardian;
--> statement-breakpoint
CREATE TRIGGER enrolment_merged_target AFTER INSERT ON enrolment
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER student_guardian_merged_target AFTER INSERT ON student_guardian
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER class_enrolment_merged_target AFTER INSERT ON class_enrolment
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER waiting_list_entry_merged_target AFTER INSERT ON waiting_list_entry
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER absence_report_merged_target AFTER INSERT ON absence_report
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER message_merged_target AFTER INSERT ON message
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER consent_record_merged_target AFTER INSERT ON consent_record
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER lead_merged_target AFTER INSERT ON lead
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER assessment_merged_target AFTER INSERT ON assessment
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER portal_account_student_merged_target AFTER INSERT ON portal_account_student
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER portal_account_merged_target AFTER INSERT OR UPDATE OF student_id, guardian_id ON portal_account
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER referral_merged_target AFTER INSERT OR UPDATE OF student_id, referring_guardian_id ON referral
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER absence_conversation_merged_target AFTER INSERT OR UPDATE OF student_id, guardian_id ON absence_conversation
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER inbound_message_merged_target AFTER INSERT OR UPDATE OF matched_guardian_id ON inbound_message
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
