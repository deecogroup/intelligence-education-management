CREATE TABLE "student_leaving" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"leaving_reason" text,
	"left_at" timestamp with time zone DEFAULT now() NOT NULL,
	"returned_at" timestamp with time zone,
	"returned_xact" "xid8",
	"seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "student_leaving_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	CONSTRAINT "student_leaving_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "student_leaving_reason_check" CHECK ("student_leaving"."leaving_reason" is null or "student_leaving"."leaving_reason" in ('finished', 'moved', 'unhappy', 'price', 'schedule', 'other')),
	CONSTRAINT "student_leaving_returned_check" CHECK (("student_leaving"."returned_at" is null) = ("student_leaving"."returned_xact" is null) and ("student_leaving"."returned_at" is null or "student_leaving"."returned_at" >= "student_leaving"."left_at"))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "student_leaving" ADD CONSTRAINT "student_leaving_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_leaving" ADD CONSTRAINT "student_leaving_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_leaving" ADD CONSTRAINT "student_leaving_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_leaving_tenant_branch_left_at_idx" ON "student_leaving" USING btree ("tenant_id","branch_id","left_at");--> statement-breakpoint
CREATE INDEX "student_leaving_tenant_student_idx" ON "student_leaving" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "student_leaving_tenant_student_open_key" ON "student_leaving" USING btree ("tenant_id","student_id") WHERE "student_leaving"."returned_at" is null;--> statement-breakpoint
CREATE INDEX "enrolment_tenant_branch_start_idx" ON "enrolment" USING btree ("tenant_id","branch_id","start_date");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported'));
-- ===== #169 hand-written part ==================================================================
-- Students report (issue #169, Reports > Students; defaults rows 44, 131, 181-184; architecture.md
-- §4 "Migrated: students report and student_leaving (#169)"). Above: generated by drizzle-kit
-- from src/db/schema.ts (the table, its keys and indexes; enrolment_tenant_branch_start_idx for
-- the report's enrolments by start month; the audit action list = 0075's plus
-- student_report.list_viewed and student_report.exported). Below: hand-written. Journal idx 66
-- (`when` 1796776000000), tag 0077_student_leaving, after 0075_sales_targets (#150; snapshot
-- chained after 0075's). First numbered 0071 (after 0070); renumbered 0074 when 0072 (#153)
-- merged first and rechained after 0073 (#257), which changes neither the audit action list nor
-- app_audit_action_category; renumbered 0077 and rechained after 0075 (#150), which adds the
-- sales_target family to both, so the list and function below are 0075's plus this one's (the
-- union of both). A migration that lands after this one and changes the audit action list or
-- app_audit_action_category rechains after it, as a union of both.
--
-- Why a table: `student` says whether a student has left and why, but not when, and a return
-- clears the reason. The report counts leavers per month and branch, so every leaving is kept as
-- a row: when, at which branch (the student's branch then) and why. A return closes the row
-- (returned_at) and does not delete it, so a month's figure does not change when someone comes
-- back.
--
-- * student_leaving: written only by the trigger student_leaving_track (SECURITY DEFINER, runs as
--   iem_owner under FORCE RLS), in the writer's context. The app has SELECT only.
--     - Its INSERT is bound by tenant_branch_isolation WITH CHECK: the row goes to the student's
--       branch now, which the writer holds (or could not have updated the student).
--     - Its UPDATEs (reason change, close, reopen) must reach the student's open row wherever it
--       is: a student can change branch while left (a branch transfer of an active enrolment,
--       app_transfer_enrolment, 0050/0067, does not look at the status), and the row stays at the
--       branch they left from. Under tenant_branch_isolation alone, a user of the new branch would
--       close nothing (and the next leaving would hit student_leaving_tenant_student_open_key)
--       and a reason change would be lost. So two permissive policies TO iem_owner (SELECT, and
--       UPDATE: an UPDATE with a WHERE also needs the row to be readable) are tenant-only and
--       apply only inside a trigger (pg_trigger_depth() > 0) while app.student_leaving_writer =
--       'on', a setting the function turns on around its own UPDATEs (and puts back). The
--       setting is not a security boundary: any session, the app's included, can set a custom
--       setting. The boundary is the role: the policies apply only to iem_owner, never to iem_app
--       (permissive policies are per role; the app has no UPDATE grant either), and the only
--       owner-role code that writes student_leaving is this trigger, which only touches rows of
--       NEW.id, a student the caller has just updated under student's row security, so it
--       changes nothing the caller could not already change on the student row. The tenant
--       predicate always holds, so nothing crosses tenants. The setting and the trigger-depth
--       test only narrow the window: another owner-role definer that reads student_leaving
--       outside a trigger stays at the caller's branches even if the caller set the flag. Rows never change branch: a leaving stays counted where it happened.
--       The alternative (closing or rebranching the open row in app_transfer_enrolment) was not
--       taken: it would move a past leaving to another branch, or miss other future paths that
--       change student.branch_id.
--     - seq (identity): the write order, the tie-break after left_at for "the last leaving".
--     - status becomes `left` (insert, or update from lead/enrolled): a new open row, with the
--       student's leaving reason (NULL when none was given, e.g. a status edit on the profile).
--       Not for a student INSERTed by an Excel import (import_job_id set): the day they left is
--       not known (defaults row 44); those students are never counted as leavers.
--     - still `left`, reason changed: the open row takes the new reason.
--     - status leaves `left` (came back: an enrolment, a status edit, an enrolment import):
--       the open row is closed with returned_at = clock_timestamp() and returned_xact = this transaction.
--     - an enrolment import's undo puts `left` back on a student its commit enrolled
--       (import_job.undone_xact = this transaction and the student is on one of the job's rows):
--       the row the commit closed (returned_xact = the job's committed_xact) is opened again, and
--       no new row is written, so the undo leaves the history as it was before the import.
-- * Read by the student-records roles (app_can_see_student_records, 0004: owner, branch manager,
--   accountant, sales) of the row's branch; HR, teachers, the portal and jobs read nothing.
--   Same readers as the `student` row itself; the report adds no new fact for them.
-- * A deleted student takes their rows with them (ON DELETE CASCADE on student_leaving_student_fk).
--
-- Audit: student_report.list_viewed and student_report.exported (the report's drill-down lists
-- and Excel file) are in the `tuition` family of app_audit_action_category, like renewal.* (0068):
-- its readers are exactly the report's readers, and leaving reasons are about a family.
--
-- Backfill: one open row per student who is `left` now and whose move to `left` is in the audit
-- log (the latest student.updated entry with statusTo = 'left'), at that entry's time, with the
-- student's current branch and reason. A left student without such an entry (saved as left by an
-- import, or restored by an import undo) gets no row: the day is unknown. Earlier leavings of
-- students who came back before this migration are not rebuilt.
--
-- Rollback: drizzle/down/0077_student_leaving.sql. It refuses while audit_log holds a
-- student_report entry, then restores 0075's app_audit_action_category and action list verbatim,
-- and drops the triggers, the function and the table (the rows are lost: leaving dates are not
-- kept anywhere else; deploy the previous app first, the students report reads the table).

-- ===== 1. Row security and grants ==============================================================
ALTER TABLE "student_leaving" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON student_leaving
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY student_leaving_select ON student_leaving AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records());
--> statement-breakpoint
-- The writer's reach across branches (see the header): owner role only, tenant-only, and only
-- inside a trigger while app_student_leaving_track runs one of its UPDATEs (it turns the setting on
-- around them; the setting narrows, the role is the boundary). No INSERT or DELETE policy: an
-- insert stays branch-checked, and nothing deletes.
CREATE POLICY student_leaving_writer_read ON student_leaving FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id()
         AND pg_catalog.pg_trigger_depth() > 0
         AND pg_catalog.current_setting('app.student_leaving_writer', true) = 'on');
--> statement-breakpoint
CREATE POLICY student_leaving_writer_update ON student_leaving FOR UPDATE TO iem_owner
  USING (tenant_id = app_current_tenant_id()
         AND pg_catalog.pg_trigger_depth() > 0
         AND pg_catalog.current_setting('app.student_leaving_writer', true) = 'on')
  WITH CHECK (tenant_id = app_current_tenant_id()
              AND pg_catalog.pg_trigger_depth() > 0
              AND pg_catalog.current_setting('app.student_leaving_writer', true) = 'on');
--> statement-breakpoint
GRANT SELECT ON student_leaving TO iem_app;
--> statement-breakpoint

-- ===== 2. The writer ===========================================================================
CREATE FUNCTION app_student_leaving_track() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_was_left boolean := TG_OP = 'UPDATE' AND OLD.status = 'left';
  v_commit_xact xid8;
  v_writer text := pg_catalog.current_setting('app.student_leaving_writer', true);
BEGIN
  -- The writer policies' gate (section 1), on around each UPDATE only and put back right after.
  -- Not a SET clause: a role without superuser cannot attach an unregistered setting to a function.
  -- A failing UPDATE aborts its (sub)transaction, which undoes the set_config too.
  IF NEW.status = 'left' AND NOT v_was_left THEN
    -- Saved as left by an Excel import: the day they left is unknown (defaults row 44).
    IF TG_OP = 'INSERT' AND NEW.import_job_id IS NOT NULL THEN
      RETURN NULL;
    END IF;
    -- An enrolment import's undo restoring the status its commit changed.
    SELECT j.committed_xact INTO v_commit_xact
      FROM public.import_job j
      JOIN public.import_row r ON r.tenant_id = j.tenant_id AND r.import_job_id = j.id
     WHERE j.tenant_id = NEW.tenant_id
       AND j.undone_xact = pg_catalog.pg_current_xact_id()
       AND r.student_id = NEW.id
     LIMIT 1;
    IF FOUND THEN
      PERFORM pg_catalog.set_config('app.student_leaving_writer', 'on', true);
      UPDATE public.student_leaving l
         SET returned_at = NULL, returned_xact = NULL, leaving_reason = NEW.leaving_reason
       WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.id AND l.returned_xact = v_commit_xact;
      PERFORM pg_catalog.set_config('app.student_leaving_writer', coalesce(v_writer, ''), true);
      RETURN NULL;
    END IF;
    -- clock_timestamp(), not now(): two leavings in one transaction (leave, come back, leave
    -- again) get their real times, and the close in between (GREATEST below) stays after its
    -- left_at. Ties are still possible (clock resolution): readers order by left_at, then seq.
    INSERT INTO public.student_leaving (tenant_id, branch_id, student_id, leaving_reason, left_at)
    VALUES (NEW.tenant_id, NEW.branch_id, NEW.id, NEW.leaving_reason, pg_catalog.clock_timestamp());
  ELSIF NEW.status = 'left' THEN
    PERFORM pg_catalog.set_config('app.student_leaving_writer', 'on', true);
    UPDATE public.student_leaving l
       SET leaving_reason = NEW.leaving_reason
     WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.id AND l.returned_at IS NULL
       AND l.leaving_reason IS DISTINCT FROM NEW.leaving_reason;
    PERFORM pg_catalog.set_config('app.student_leaving_writer', coalesce(v_writer, ''), true);
  ELSIF v_was_left THEN
    PERFORM pg_catalog.set_config('app.student_leaving_writer', 'on', true);
    UPDATE public.student_leaving l
       SET returned_at = GREATEST(pg_catalog.clock_timestamp(), l.left_at), returned_xact = pg_catalog.pg_current_xact_id()
     WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.id AND l.returned_at IS NULL;
    PERFORM pg_catalog.set_config('app.student_leaving_writer', coalesce(v_writer, ''), true);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_student_leaving_track() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER student_leaving_track_insert AFTER INSERT ON student
  FOR EACH ROW WHEN (NEW.status = 'left')
  EXECUTE FUNCTION app_student_leaving_track();
--> statement-breakpoint
CREATE TRIGGER student_leaving_track_update AFTER UPDATE OF status, leaving_reason ON student
  FOR EACH ROW WHEN ((OLD.status = 'left' OR NEW.status = 'left')
                     AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.leaving_reason IS DISTINCT FROM NEW.leaving_reason))
  EXECUTE FUNCTION app_student_leaving_track();
--> statement-breakpoint

-- ===== 3. Audit categories =====================================================================
-- 0075's function (0072's plus the sales_target family in `commission`) plus the two students
-- report actions (tuition family).
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'student_report.list_viewed', 'student_report.exported')
             THEN 'tuition'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared')
             THEN 'commission'
         END $$;
--> statement-breakpoint

-- ===== 4. Backfill =============================================================================
-- FORCE RLS lifted for the owner in the migration's transaction only (as 0060); the new table
-- is not forced yet.
ALTER TABLE "student" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO public.student_leaving (tenant_id, branch_id, student_id, leaving_reason, left_at)
SELECT s.tenant_id, s.branch_id, s.id, s.leaving_reason, a.occurred_at
  FROM public.student s
  JOIN LATERAL (
         SELECT al.occurred_at
           FROM public.audit_log al
          WHERE al.tenant_id = s.tenant_id
            AND al.entity_type = 'student' AND al.entity_id = s.id::text
            AND al.action = 'student.updated' AND al.data ->> 'statusTo' = 'left'
          ORDER BY al.occurred_at DESC, al.id DESC
          LIMIT 1) a ON true
 WHERE s.status = 'left';
--> statement-breakpoint
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "student" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "student_leaving" FORCE ROW LEVEL SECURITY;
