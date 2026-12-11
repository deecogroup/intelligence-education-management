-- ===== #101 schedule change log ==============================================================
-- One-off session changes (issue #101, slice C; spec 03 "schedule change log"; defaults rows 41,
-- 87, 94, 223; architecture.md §4 "Migrated: one-off session changes (#101)"). Journal idx 83
-- (`when` 1796804000000), tag 0104_schedule_change, after 0103_earned_tuition_months (#323, idx
-- 82; snapshot chained after 0103's). 0100 to 0102 are held by other threads: whichever lands
-- after this one rechains after the newest snapshot on main and, if it changes the audit action
-- list, writes the union.
--
-- Generated part (drizzle-kit, from src/db/schema.ts): table schedule_change (tenant-owned,
-- branch-scoped, append-only log of moved / cancelled / added / replacement sessions with the
-- values before and after, a reason code and an optional note, who and when), its keys, CHECKs and
-- indexes (every tenant-scoped read path: per class, per branch, per session, per author, the
-- one-replacement-per-cancel key); the audit action list = 0099's plus class_session.moved,
-- class_session.cancelled and class_session.added (not restricted: no figure of a restricted
-- family; app_audit_action_category is unchanged, 0099's). The two SET NULL keys are edited by
-- hand to name their column (class_session_id, changed_by), as substitution_assigned_by_fk (0086).
--
-- Hand-written part (below the generated statements):
-- 1. Row security, forced: tenant_branch_isolation (tenant and allowed branches, every command);
--    restrictive schedule_change_teacher_select (a teacher reads only rows naming them as the
--    teacher before or after); restrictive schedule_change_plan_insert (app_can_plan_schedule():
--    owner, branch manager, sales; defaults row 41). iem_app gets SELECT and INSERT only: the log
--    is never edited or deleted by the app. Rows go with their class or tenant (cascade).
-- 2. schedule_change_stamp (BEFORE INSERT) stamps changed_by and changed_at.
--    schedule_change_guard (AFTER INSERT, so row security refuses first; SECURITY INVOKER):
--    requires class_session_id; reads the session under the caller's row security (not found:
--    refused) and checks the row describes it as it now is: moved = status moved with the new
--    times, room and teacher, and something differs from before; cancelled = status cancelled;
--    added and replacement = status scheduled with the new values; a replacement names a
--    `cancelled` row of the same class. So the log cannot describe a taught session, a change
--    that did not happen, or a session of another class or branch.
-- No definer and no change to class_session: statuses moved and cancelled exist since 0005; the
-- busy-slot sync (0008) already drops a cancelled session's slot and moves a moved one; the room
-- double-booking check (0086) and class_session_guard (0015) apply to the session write; sequence
-- numbers and lesson links are set by the service and app_relink_class_lessons (0026).
--
-- Rollback: drizzle/down/0104_schedule_change.sql. Refuses while audit_log holds one of the three
-- new actions (audit history is not rewritten by a rollback); then drops the table (its rows go:
-- the log exists only since 0104) and restores 0099's audit action list verbatim.

CREATE TABLE "schedule_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"class_session_id" uuid,
	"kind" text NOT NULL,
	"previous_starts_at" timestamp with time zone,
	"previous_ends_at" timestamp with time zone,
	"previous_room_id" uuid,
	"previous_teacher_id" uuid,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"room_id" uuid,
	"teacher_id" uuid,
	"reason_code" text,
	"reason_note" text,
	"replaces_change_id" uuid,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedule_change_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "schedule_change_kind_check" CHECK ("schedule_change"."kind" in ('moved', 'cancelled', 'added', 'replacement')),
	CONSTRAINT "schedule_change_reason_code_check" CHECK ("schedule_change"."reason_code" is null or "schedule_change"."reason_code" in ('teacher_unavailable', 'room_unavailable', 'center_closed', 'family_request', 'low_attendance', 'other')),
	CONSTRAINT "schedule_change_reason_note_check" CHECK ("schedule_change"."reason_note" is null or (btrim("schedule_change"."reason_note") <> '' and char_length("schedule_change"."reason_note") <= 500)),
	CONSTRAINT "schedule_change_times_check" CHECK (("schedule_change"."starts_at" is null) = ("schedule_change"."ends_at" is null) and ("schedule_change"."ends_at" is null or "schedule_change"."ends_at" > "schedule_change"."starts_at")
          and ("schedule_change"."previous_starts_at" is null) = ("schedule_change"."previous_ends_at" is null)
          and ("schedule_change"."previous_ends_at" is null or "schedule_change"."previous_ends_at" > "schedule_change"."previous_starts_at")),
	CONSTRAINT "schedule_change_shape_check" CHECK (case "schedule_change"."kind"
            when 'moved' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is not null
            when 'cancelled' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is null and "schedule_change"."room_id" is null
                                  and "schedule_change"."teacher_id" is null and "schedule_change"."reason_code" is not null
            else "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                 and "schedule_change"."previous_teacher_id" is null
          end
          and ("schedule_change"."kind" = 'replacement') = ("schedule_change"."replaces_change_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_class_fk" FOREIGN KEY ("tenant_id","class_id","branch_id") REFERENCES "public"."class"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_session_fk" FOREIGN KEY ("tenant_id","class_session_id","class_id","branch_id") REFERENCES "public"."class_session"("tenant_id","id","class_id","branch_id") ON DELETE SET NULL ("class_session_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_replaces_fk" FOREIGN KEY ("tenant_id","replaces_change_id") REFERENCES "public"."schedule_change"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_changed_by_fk" FOREIGN KEY ("tenant_id","changed_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE SET NULL ("changed_by") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_change_tenant_class_changed_idx" ON "schedule_change" USING btree ("tenant_id","class_id","changed_at");--> statement-breakpoint
CREATE INDEX "schedule_change_tenant_branch_changed_idx" ON "schedule_change" USING btree ("tenant_id","branch_id","changed_at");--> statement-breakpoint
CREATE INDEX "schedule_change_tenant_session_idx" ON "schedule_change" USING btree ("tenant_id","class_session_id") WHERE "schedule_change"."class_session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_change_tenant_replaces_key" ON "schedule_change" USING btree ("tenant_id","replaces_change_id") WHERE "schedule_change"."replaces_change_id" is not null;--> statement-breakpoint
CREATE INDEX "schedule_change_tenant_changed_by_idx" ON "schedule_change" USING btree ("tenant_id","changed_by") WHERE "schedule_change"."changed_by" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added'));
--> statement-breakpoint

-- ===== 1. Row security ======================================================================
ALTER TABLE schedule_change ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE schedule_change FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON schedule_change
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY schedule_change_teacher_select ON schedule_change AS RESTRICTIVE FOR SELECT
  USING (app_current_role() IS DISTINCT FROM 'teacher'
         OR coalesce(app_current_teacher_id() IN (teacher_id, previous_teacher_id), false));
--> statement-breakpoint
CREATE POLICY schedule_change_plan_insert ON schedule_change AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_plan_schedule());
--> statement-breakpoint
GRANT SELECT, INSERT ON schedule_change TO iem_app;
--> statement-breakpoint

-- ===== 2. schedule_change_stamp and schedule_change_guard ================================
-- The stamp runs BEFORE the row is checked: who and when are the database's, whatever the
-- statement says. The guard runs AFTER INSERT, so the row security checks (tenant, branch,
-- planners) refuse first and the guard only sees rows the caller may write.
CREATE FUNCTION schedule_change_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  NEW.changed_by := public.app_current_user_id();
  NEW.changed_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION schedule_change_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER schedule_change_stamp BEFORE INSERT ON schedule_change
  FOR EACH ROW EXECUTE FUNCTION schedule_change_stamp();
--> statement-breakpoint
CREATE FUNCTION schedule_change_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  s record;
  v_ok boolean;
BEGIN
  IF NEW.class_session_id IS NULL THEN
    RAISE EXCEPTION 'a schedule change names its session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  -- Under the caller's row security: a session they cannot see is "not found".
  SELECT cs.status, cs.starts_at, cs.ends_at, cs.room_id, cs.teacher_id INTO s
    FROM public.class_session cs
   WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.class_session_id
     AND cs.class_id = NEW.class_id AND cs.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the session of this schedule change was not found'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  v_ok := CASE NEW.kind
       WHEN 'moved' THEN
         s.status = 'moved'
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.teacher_id)
         AND (NEW.previous_starts_at, NEW.previous_ends_at, NEW.previous_room_id, NEW.previous_teacher_id)
             IS DISTINCT FROM (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
       WHEN 'cancelled' THEN s.status = 'cancelled'
       ELSE
         s.status = 'scheduled'
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.teacher_id)
     END;
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'a schedule change must describe its session as it now is'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  IF NEW.kind = 'replacement' AND NOT EXISTS (
       SELECT 1 FROM public.schedule_change c
        WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.replaces_change_id
          AND c.kind = 'cancelled' AND c.class_id = NEW.class_id) THEN
    RAISE EXCEPTION 'a replacement makes up for a cancelled session of the same class'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_replaces_check';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION schedule_change_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER schedule_change_guard AFTER INSERT ON schedule_change
  FOR EACH ROW EXECUTE FUNCTION schedule_change_guard();
