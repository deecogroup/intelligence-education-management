-- Merging duplicate records (issue #171, slice A; defaults rows 16, 74 and 372-376;
-- architecture.md §4 "Migrated: merging duplicate records"). The owner or a branch manager merges
-- two records of the same student, or of the same parent, into the one they keep.
--
-- Numbering: 0153 at journal idx 119 (`when` 1797120000000), after 0152_data_export (#181, idx 118;
-- 0150 is not used). Snapshot 0153_snapshot.json chained after 0152_snapshot.json. ROLLBACK_0152
-- runs ROLLBACK_0153 first (tests/db/rollback-0152.ts, rollback-0153.ts); every older chain reaches
-- it through 0152.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * student: status `merged` (student_status_check), merged_into_id (FK to the kept student) and
--     merged_at; student_merged_check (merged <=> merged_into_id <=> merged_at, never itself).
--   * guardian: merged_into_id and merged_at; phone becomes NULL-able, NULL exactly when merged
--     (guardian_merged_check), so no phone lookup (sibling link, portal sign-in, inbound matching)
--     ever finds a merged parent and the kept parent may take the merged one's phone.
--   * record_merge: the merge log (ids, names of the fields taken from the merged record, counts
--     of rows moved; never values), also the marker the guards below recognise.
--   * The audit action list = 0152's plus student.merged and guardian.merged (not restricted: no
--     money, no free text), so app_audit_action_category is not replaced.
--
-- Hand-written part (below the generated statements):
--   1. record_merge RLS and grants (SELECT only for the app).
--   2. app_record_merge_from / _into / _moves: true only for the owner role inside the transaction
--      that wrote the record_merge row naming those records (INVOKER on purpose).
--   3. student_merge_guard, guardian_merge_guard: only a merge sets merged; merged rows are final.
--   4. The composite foreign keys that carry student_id become DEFERRABLE INITIALLY IMMEDIATE, so
--      the merge re-points a parent row and its children and checks them before it returns.
--   5. Guards that keep a row's student or parent fixed (or at the student's branch: enrolments and
--      absence reports left at an old branch by a transfer) let a merge (and only a merge)
--      re-point them; app_student_leaving_track ignores the change to `merged`.
--   6. Policies that let a merge re-point rows no role may otherwise change (lead_stage_event
--      update and owner-role read, lead delete, makeup_credit_withheld, message, consent_record).
--   7. app_refuse_merged_record on enrolment and student_guardian inserts.
--   8. app_merge_rows_elsewhere (SECURITY DEFINER, read-only): whether the merged record has rows
--      at a branch the caller does not hold (a branch manager's merge is then refused);
--      app_student_merge_conflicts, app_guardian_merge_conflicts (INVOKER): what blocks a merge,
--      what must be chosen and what the merge will resolve, for the side-by-side view.
--   9. app_merge_students, 10. app_merge_parents (SECURITY DEFINER): the merge, in the caller's
--      transaction. Payments, prices, discounts, receipts and the overdue state hang off enrolments
--      and are not touched.
--
-- Functions this migration replaces (whoever lands a later migration that also replaces one of
-- them must carry the "0153" lines into its body, and its down script restores these bodies):
--   attendance_guard(), follow_up_task_guard(), makeup_credit_guard(), renewal_guard(),
--   lead_stamp(), waiting_list_entry_guard(), message_guard(), referral_guard(),
--   app_student_leaving_track(), enrolment_student_branch_guard(), absence_report_guard()
--   (each: main's body at 0152 + the "0153" lines)
-- Policies this migration changes (same rule): lead_stage_event.append_only_update and
--   lead_stage_event.lead_stage_event_read_owner,
--   lead.lead_no_delete, makeup_credit_withheld.makeup_credit_withheld_update, message.message_update,
--   consent_record.consent_record_visible_student; new: consent_record.consent_record_merge_update.
-- Rollback: drizzle/down/0153_record_merge.sql (refuses while a merge has been made: a merged
-- student or parent, a record_merge row or a student.merged / guardian.merged audit entry exists).

CREATE TABLE "record_merge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"branch_id" uuid,
	"kept_student_id" uuid,
	"merged_student_id" uuid,
	"kept_guardian_id" uuid,
	"merged_guardian_id" uuid,
	"fields_from_merged" text[] DEFAULT '{}'::text[] NOT NULL,
	"moved" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"merged_by" uuid NOT NULL,
	"merged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"merge_xact" "xid8" NOT NULL,
	CONSTRAINT "record_merge_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "record_merge_kind_check" CHECK ("record_merge"."kind" in ('student', 'guardian')),
	CONSTRAINT "record_merge_ids_check" CHECK (case when "record_merge"."kind" = 'student'
            then "record_merge"."kept_student_id" is not null and "record_merge"."merged_student_id" is not null and "record_merge"."kept_student_id" <> "record_merge"."merged_student_id"
                 and "record_merge"."branch_id" is not null and "record_merge"."kept_guardian_id" is null and "record_merge"."merged_guardian_id" is null
            else "record_merge"."kept_guardian_id" is not null and "record_merge"."merged_guardian_id" is not null and "record_merge"."kept_guardian_id" <> "record_merge"."merged_guardian_id"
                 and "record_merge"."branch_id" is null and "record_merge"."kept_student_id" is null and "record_merge"."merged_student_id" is null end),
	CONSTRAINT "record_merge_moved_check" CHECK (jsonb_typeof("record_merge"."moved") = 'object')
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "guardian" DROP CONSTRAINT "guardian_phone_check";--> statement-breakpoint
ALTER TABLE "student" DROP CONSTRAINT "student_status_check";--> statement-breakpoint
ALTER TABLE "guardian" ALTER COLUMN "phone" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "guardian" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "student" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "student" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_kept_student_fk" FOREIGN KEY ("tenant_id","kept_student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_merged_student_fk" FOREIGN KEY ("tenant_id","merged_student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_kept_guardian_fk" FOREIGN KEY ("tenant_id","kept_guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_merged_guardian_fk" FOREIGN KEY ("tenant_id","merged_guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_merge" ADD CONSTRAINT "record_merge_merged_by_fk" FOREIGN KEY ("tenant_id","merged_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "record_merge_tenant_merged_student_key" ON "record_merge" USING btree ("tenant_id","merged_student_id") WHERE "record_merge"."merged_student_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "record_merge_tenant_merged_guardian_key" ON "record_merge" USING btree ("tenant_id","merged_guardian_id") WHERE "record_merge"."merged_guardian_id" is not null;--> statement-breakpoint
CREATE INDEX "record_merge_tenant_kept_student_idx" ON "record_merge" USING btree ("tenant_id","kept_student_id") WHERE "record_merge"."kept_student_id" is not null;--> statement-breakpoint
CREATE INDEX "record_merge_tenant_kept_guardian_idx" ON "record_merge" USING btree ("tenant_id","kept_guardian_id") WHERE "record_merge"."kept_guardian_id" is not null;--> statement-breakpoint
CREATE INDEX "record_merge_tenant_xact_idx" ON "record_merge" USING btree ("tenant_id","merge_xact");--> statement-breakpoint
CREATE INDEX "record_merge_tenant_branch_idx" ON "record_merge" USING btree ("tenant_id","branch_id","merged_at");--> statement-breakpoint
CREATE INDEX "record_merge_tenant_merged_by_idx" ON "record_merge" USING btree ("tenant_id","merged_by");--> statement-breakpoint
ALTER TABLE "guardian" ADD CONSTRAINT "guardian_merged_into_fk" FOREIGN KEY ("tenant_id","merged_into_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student" ADD CONSTRAINT "student_merged_into_fk" FOREIGN KEY ("tenant_id","merged_into_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guardian_tenant_merged_into_idx" ON "guardian" USING btree ("tenant_id","merged_into_id") WHERE "guardian"."merged_into_id" is not null;--> statement-breakpoint
CREATE INDEX "student_tenant_merged_into_idx" ON "student" USING btree ("tenant_id","merged_into_id") WHERE "student"."merged_into_id" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged'));--> statement-breakpoint
ALTER TABLE "guardian" ADD CONSTRAINT "guardian_merged_check" CHECK (("guardian"."merged_into_id" is null) = ("guardian"."phone" is not null) and ("guardian"."merged_into_id" is null) = ("guardian"."merged_at" is null) and "guardian"."merged_into_id" is distinct from "guardian"."id");--> statement-breakpoint
ALTER TABLE "guardian" ADD CONSTRAINT "guardian_phone_check" CHECK ("guardian"."phone" is null or "guardian"."phone" ~ '^0[0-9]{9}$');--> statement-breakpoint
ALTER TABLE "student" ADD CONSTRAINT "student_merged_check" CHECK (("student"."status" = 'merged') = ("student"."merged_into_id" is not null) and ("student"."merged_into_id" is null) = ("student"."merged_at" is null) and "student"."merged_into_id" is distinct from "student"."id");--> statement-breakpoint
ALTER TABLE "student" ADD CONSTRAINT "student_status_check" CHECK ("student"."status" in ('lead', 'enrolled', 'left', 'merged'));

--> statement-breakpoint

-- ===== #171 hand-written part ==================================================================

-- ===== 1. record_merge: RLS and grants ========================================================
ALTER TABLE record_merge ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE record_merge FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON record_merge
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- Read by the student-records roles; a student merge only in the reader's branches.
CREATE POLICY record_merge_select ON record_merge AS RESTRICTIVE FOR SELECT
  USING (app_can_see_student_records() AND (branch_id IS NULL OR app_branch_allowed(branch_id)));
--> statement-breakpoint
-- Written only by the merge definers (the owner role, a signed-in owner or branch manager); the app
-- role has no INSERT grant either.
CREATE POLICY record_merge_insert ON record_merge AS RESTRICTIVE FOR INSERT
  WITH CHECK (current_user = 'iem_owner'
              AND coalesce(app_current_actor_type() = 'user', false)
              AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
              AND merged_by = app_current_user_id()
              AND merge_xact = pg_catalog.pg_current_xact_id()
              AND (branch_id IS NULL OR app_branch_allowed(branch_id)));
--> statement-breakpoint
-- Append-only: only the merging transaction itself fills in its counts (`moved`) at the end.
CREATE POLICY record_merge_update ON record_merge AS RESTRICTIVE FOR UPDATE
  USING (current_user = 'iem_owner' AND merge_xact = pg_catalog.pg_current_xact_id())
  WITH CHECK (current_user = 'iem_owner' AND merge_xact = pg_catalog.pg_current_xact_id());
--> statement-breakpoint
CREATE POLICY record_merge_no_delete ON record_merge AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT ON record_merge TO iem_app;
--> statement-breakpoint

-- ===== 2. The merge marker ====================================================================
-- True only for the owner role (inside a definer) in a transaction that wrote the record_merge row
-- joining these two records. INVOKER on purpose: inside a definer current_user is the owner role;
-- an app statement is never the owner role (a SECURITY DEFINER guard firing for one still needs that
-- transaction's record_merge row, which only the merge definers can write, and the row's only
-- possible change is the one the merge itself makes).
CREATE FUNCTION app_record_merge_from(p_kind text, p_id uuid) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT current_user = 'iem_owner' AND p_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.record_merge m
                  WHERE m.tenant_id = public.app_current_tenant_id()
                    AND m.merge_xact = pg_catalog.pg_current_xact_id()
                    AND m.kind = p_kind
                    AND CASE p_kind WHEN 'student' THEN m.merged_student_id = p_id ELSE m.merged_guardian_id = p_id END)
$$;
--> statement-breakpoint
CREATE FUNCTION app_record_merge_into(p_kind text, p_id uuid) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT current_user = 'iem_owner' AND p_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.record_merge m
                  WHERE m.tenant_id = public.app_current_tenant_id()
                    AND m.merge_xact = pg_catalog.pg_current_xact_id()
                    AND m.kind = p_kind
                    AND CASE p_kind WHEN 'student' THEN m.kept_student_id = p_id ELSE m.kept_guardian_id = p_id END)
$$;
--> statement-breakpoint
-- The guards' bypass: the row changes only p_column (plus the stamps its own triggers write), from
-- the merged record to the kept one of a merge written in this transaction.
CREATE FUNCTION app_record_merge_moves(p_old jsonb, p_new jsonb, p_column text, p_kind text) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT current_user = 'iem_owner'
     AND (p_old - p_column - 'updated_at' - 'updated_by' - 'last_write_xact' - 'previous_write_xact')
       = (p_new - p_column - 'updated_at' - 'updated_by' - 'last_write_xact' - 'previous_write_xact')
     AND EXISTS (SELECT 1 FROM public.record_merge m
                  WHERE m.tenant_id = public.app_current_tenant_id()
                    AND m.tenant_id = (p_new ->> 'tenant_id')::uuid
                    AND m.merge_xact = pg_catalog.pg_current_xact_id()
                    AND m.kind = p_kind
                    AND CASE p_kind
                          WHEN 'student' THEN m.merged_student_id = (p_old ->> p_column)::uuid
                                              AND m.kept_student_id = (p_new ->> p_column)::uuid
                          ELSE m.merged_guardian_id = (p_old ->> p_column)::uuid
                               AND m.kept_guardian_id = (p_new ->> p_column)::uuid END)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_merge_from(text, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_merge_into(text, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_merge_moves(jsonb, jsonb, text, text) FROM PUBLIC;
--> statement-breakpoint
-- Policies and guards evaluated for app statements call them too (they answer false there).
GRANT EXECUTE ON FUNCTION app_record_merge_from(text, uuid) TO iem_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_merge_into(text, uuid) TO iem_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_merge_moves(jsonb, jsonb, text, text) TO iem_app;
--> statement-breakpoint

-- ===== 3. Merged records are final ============================================================
-- A student becomes `merged` (and a parent gets merged_into_id) only inside a merge; after that the
-- row changes no more (the write stamps aside). Inserting a merged record is refused.
CREATE FUNCTION student_merge_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'merged' OR NEW.merged_into_id IS NOT NULL THEN
      RAISE EXCEPTION 'a student is merged only by app_merge_students'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'student_merge_only_by_merge';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'merged' THEN
    IF (to_jsonb(NEW) - 'updated_at' - 'last_write_xact' - 'previous_write_xact')
       IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'last_write_xact' - 'previous_write_xact') THEN
      RAISE EXCEPTION 'a merged student does not change; edit the student it was merged into'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'student_merged_final';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.status = 'merged' OR NEW.merged_into_id IS NOT NULL)
     AND NOT public.app_record_merge_from('student', NEW.id) THEN
    RAISE EXCEPTION 'a student is merged only by app_merge_students'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'student_merge_only_by_merge';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER student_merge_guard BEFORE INSERT OR UPDATE ON student
  FOR EACH ROW EXECUTE FUNCTION student_merge_guard();
--> statement-breakpoint
CREATE FUNCTION guardian_merge_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.merged_into_id IS NOT NULL THEN
      RAISE EXCEPTION 'a parent is merged only by app_merge_parents'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'guardian_merge_only_by_merge';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.merged_into_id IS NOT NULL THEN
    IF (to_jsonb(NEW) - 'updated_at' - 'last_write_xact')
       IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'last_write_xact') THEN
      RAISE EXCEPTION 'a merged parent does not change; edit the parent it was merged into'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'guardian_merged_final';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.merged_into_id IS NOT NULL AND NOT public.app_record_merge_from('guardian', NEW.id) THEN
    RAISE EXCEPTION 'a parent is merged only by app_merge_parents'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'guardian_merge_only_by_merge';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER guardian_merge_guard BEFORE INSERT OR UPDATE ON guardian
  FOR EACH ROW EXECUTE FUNCTION guardian_merge_guard();
--> statement-breakpoint

-- ===== 4. Foreign keys that carry the student id: deferrable ==================================
-- These composite keys include student_id (so a child row can never name another student than its
-- parent row). Re-pointing a parent and its children needs the check at the end of the merge
-- (SET CONSTRAINTS ... DEFERRED inside app_merge_students, then IMMEDIATE before it returns). Still
-- checked immediately for every other statement (INITIALLY IMMEDIATE).
ALTER TABLE class_enrolment ALTER CONSTRAINT class_enrolment_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE class_enrolment ALTER CONSTRAINT class_enrolment_makeup_credit_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE attendance ALTER CONSTRAINT attendance_class_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE follow_up_task ALTER CONSTRAINT follow_up_task_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE makeup_credit ALTER CONSTRAINT makeup_credit_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE makeup_credit_withheld ALTER CONSTRAINT makeup_credit_withheld_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE renewal ALTER CONSTRAINT renewal_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE renewal ALTER CONSTRAINT renewal_renewed_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE renewal ALTER CONSTRAINT renewal_unlinked_enrolment_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE lead_stage_event ALTER CONSTRAINT lead_stage_event_lead_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE referral ALTER CONSTRAINT referral_lead_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE placement_test ALTER CONSTRAINT placement_test_lead_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE assessment ALTER CONSTRAINT assessment_placement_test_fk DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint

-- ===== 5. Guards that keep a row's student or parent fixed: a merge may re-point it =========
-- enrolment_student_branch_guard: main's body (0004) + the "0153" lines. A branch transfer leaves the
-- student's old enrolments at the old branch (0060, 0067); a merge re-points them as they are (their
-- branch, payments and prices unchanged) to the kept student, who is at the new branch.
CREATE OR REPLACE FUNCTION public.enrolment_student_branch_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NULL; -- 0153
  END IF; -- 0153
  IF NOT EXISTS (
    SELECT 1 FROM public.student s
    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.branch_id = NEW.branch_id
  ) THEN
    RAISE EXCEPTION 'an enrolment must be at the student''s branch'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$function$;
--> statement-breakpoint
-- absence_report_guard: main's body (0022) + the "0153" lines (a report left at the old branch by a
-- transfer moves as it is).
CREATE OR REPLACE FUNCTION public.absence_report_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_day date;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NULL; -- 0153
  END IF; -- 0153
  IF (TG_OP = 'INSERT' OR NEW.student_id IS DISTINCT FROM OLD.student_id
      OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.student st
                     WHERE st.tenant_id = NEW.tenant_id AND st.id = NEW.student_id
                       AND st.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the student is not at this branch'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.class_session_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.class_session_id IS DISTINCT FROM OLD.class_session_id
          OR NEW.from_date IS DISTINCT FROM OLD.from_date OR NEW.to_date IS DISTINCT FROM OLD.to_date) THEN
    SELECT (s.starts_at AT TIME ZONE t.time_zone)::date INTO v_day
      FROM public.class_session s JOIN public.tenant t ON t.id = s.tenant_id
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the session of this absence report was not found'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.from_date <> v_day OR NEW.to_date <> v_day THEN
      RAISE EXCEPTION 'a report for one session covers exactly that session''s date'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END
$function$;
--> statement-breakpoint
-- attendance_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.attendance_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date;
  v_status text;
  v_enrolment uuid;
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := public.app_current_user_id();
    NEW.recorded_at := now();
    NEW.updated_by := public.app_current_user_id();
    SELECT (s.starts_at AT TIME ZONE t.time_zone)::date, s.status INTO v_day, v_status
      FROM public.class_session s JOIN public.tenant t ON t.id = s.tenant_id
      WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the session of this attendance was not found'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_status = 'cancelled' THEN
      RAISE EXCEPTION 'attendance cannot be taken for a cancelled session'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT ce.enrolment_id INTO v_enrolment
      FROM public.class_enrolment ce
      WHERE ce.tenant_id = NEW.tenant_id AND ce.id = NEW.class_enrolment_id
        AND ce.joined_on <= v_day AND (ce.left_on IS NULL OR ce.left_on >= v_day);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the student is not on the roster of this session'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('pause:' || NEW.tenant_id::text || ':' || v_enrolment::text, 0));
    IF EXISTS (SELECT 1 FROM public.pause p
                WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = v_enrolment
                  AND p.status = 'active' AND v_day BETWEEN p.starts_on AND p.ends_on) THEN
      RAISE EXCEPTION 'the student''s enrolment is paused on the day of this session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_enrolment_paused';
    END IF;
  ELSE
    NEW.recorded_by := OLD.recorded_by;
    NEW.recorded_at := OLD.recorded_at;
    NEW.updated_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- follow_up_task_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.follow_up_task_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner'; -- 0063
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' AND NEW.kind IN ('overdue', 'referral') -- 0149: 'referral'
     AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue and referral tasks are opened by their jobs only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_kind';
  END IF;
  IF NEW.assigned_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT (CASE WHEN NEW.kind = 'renewal' THEN public.app_renewal_assignable(NEW.assigned_user_id, NEW.branch_id) -- 0063
                   ELSE public.app_follow_up_assignable(NEW.assigned_user_id, NEW.branch_id) END) THEN
    RAISE EXCEPTION 'a task is assigned to an active tuition role of its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_assignee';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- 0063: a renewal task follows up an open renewal.
    IF NEW.kind = 'renewal' AND NOT EXISTS (SELECT 1 FROM public.renewal r
                                             WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.renewal_id
                                               AND r.status IN ('due', 'reminded')) THEN
      RAISE EXCEPTION 'a renewal task follows up an open renewal'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_renewal_closed';
    END IF;
    NEW.status := 'open';
    NEW.outcome := NULL;
    NEW.outcome_at := NULL;
    NEW.outcome_by := NULL;
    NEW.done_at := NULL;
    NEW.done_by := NULL;
    NEW.closed_at := NULL;
    NEW.escalated_at := NULL; -- 0136
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.renewal_id, NEW.referral_id, NEW.created_by, NEW.created_at) -- 0149: referral_id
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.renewal_id, OLD.referral_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a follow-up task keeps its enrolment and kind'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_immutable';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'a done or closed task does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_final';
  END IF;
  IF NEW.kind = 'overdue' AND NEW.status = 'done'
     AND NEW.overdue_since > (SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date
                                FROM public.tenant t WHERE t.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'an overdue task is not done before its instalment is overdue'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_not_yet_overdue';
  END IF;
  IF v_role = 'sales' AND NOT v_definer
     AND (NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
          OR NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.status = 'closed') THEN
    RAISE EXCEPTION 'sales record the outcome and mark their own task done only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  IF NEW.status = 'closed' AND NOT (v_system OR v_definer OR coalesce(v_role IN ('owner', 'branch_manager', 'accountant'), false)) THEN
    RAISE EXCEPTION 'tasks are closed by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  -- 0136: escalated_at is set once, by the escalation definer under the system actor (stamped
  -- here), and never changes afterwards.
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    IF NOT (OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL AND NEW.kind = 'overdue'
            AND v_definer AND v_system) THEN
      RAISE EXCEPTION 'an overdue task is escalated once, by the overdue job'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_escalation';
    END IF;
    NEW.escalated_at := pg_catalog.now();
  END IF;
  IF NEW.outcome IS DISTINCT FROM OLD.outcome THEN
    NEW.outcome_at := pg_catalog.now();
    NEW.outcome_by := public.app_current_user_id();
  ELSE
    NEW.outcome_at := OLD.outcome_at;
    NEW.outcome_by := OLD.outcome_by;
  END IF;
  NEW.done_at := CASE WHEN NEW.status = 'done' THEN pg_catalog.now() END;
  NEW.done_by := CASE WHEN NEW.status = 'done' THEN public.app_current_user_id() END;
  NEW.closed_at := CASE WHEN NEW.status = 'closed' THEN pg_catalog.now() END;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- makeup_credit_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.makeup_credit_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF NEW.expires_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.expires_at IS DISTINCT FROM OLD.expires_at)
     AND EXISTS (SELECT 1 FROM public.class_session s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.missed_class_session_id
                    AND NEW.expires_at < s.starts_at) THEN
    RAISE EXCEPTION 'a make-up credit does not expire before the session it makes up for'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_expires_before_session';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'available' THEN
      RAISE EXCEPTION 'a make-up credit starts available'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_initial_status';
    END IF;
    IF NEW.kind = 'exception' THEN
      IF NOT v_manager THEN
        RAISE EXCEPTION 'the owner or a branch manager grants a make-up credit as an exception'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_exception_role';
      END IF;
      NEW.granted_by := public.app_current_user_id();
    ELSE
      NEW.granted_by := NULL;
    END IF;
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.used_at := NULL;
    NEW.expired_at := NULL;
    NEW.cancelled_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.missed_class_session_id, NEW.kind,
      NEW.exception_reason, NEW.granted_by, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.missed_class_session_id,
                       OLD.kind, OLD.exception_reason, OLD.granted_by, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a make-up credit keeps its enrolment and missed session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_immutable';
  END IF;
  IF OLD.status IN ('expired', 'cancelled')
     OR (OLD.status = 'used' AND NOT (NEW.status = 'available' AND v_system AND v_definer)) THEN
    RAISE EXCEPTION 'a used, expired or cancelled make-up credit does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_final';
  END IF;
  IF NOT public.app_makeup_credit_transition_ok(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'a make-up credit cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_transition';
  END IF;
  IF NEW.status IN ('used', 'expired') AND NOT (v_system OR v_definer OR v_manager) THEN
    RAISE EXCEPTION 'credits are marked used or expired by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.status = 'cancelled' AND NOT (v_system AND v_definer) THEN
    RAISE EXCEPTION 'a credit is cancelled only when its attendance mark is corrected'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (v_definer OR v_manager) THEN
    RAISE EXCEPTION 'the owner or a branch manager changes a credit''s expiry'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;

  IF NEW.status IN ('expired', 'cancelled') THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    IF NEW.status = 'expired' THEN
      NEW.expired_at := pg_catalog.now();
    ELSE
      NEW.cancelled_at := pg_catalog.now();
    END IF;
  ELSIF NEW.status = 'available' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
  ELSIF NEW.status = 'used' THEN
    NEW.scheduled_class_session_id := OLD.scheduled_class_session_id;
    NEW.scheduled_room_booking_id := OLD.scheduled_room_booking_id;
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
    NEW.used_at := pg_catalog.now();
  ELSIF NEW.scheduled_class_session_id IS DISTINCT FROM OLD.scheduled_class_session_id
        OR NEW.scheduled_room_booking_id IS DISTINCT FROM OLD.scheduled_room_booking_id OR OLD.status <> 'scheduled' THEN
    -- 0140 (#450): a credit of an enrolment that is no longer active (ended by a refund or transfer)
    -- is not booked into a separate make-up (defaults row 334, the app's makeup.enrolment_ended).
    -- Read under the caller's row security: an enrolment the caller cannot see is refused too.
    IF NEW.scheduled_room_booking_id IS NOT NULL -- 0140
       AND NOT EXISTS (SELECT 1 FROM public.enrolment e -- 0140
                        WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status = 'active') THEN -- 0140
      RAISE EXCEPTION 'a make-up credit of an ended enrolment is not booked into a separate make-up' -- 0140
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_enrolment_ended'; -- 0140
    END IF; -- 0140
    IF NEW.scheduled_room_booking_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.room_booking b
                        WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.scheduled_room_booking_id
                          AND b.status = 'booked' AND b.purpose = 'makeup' AND b.teacher_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a separate make-up is a booked room booking for a make-up, with a teacher'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_booking';
    END IF;
    IF NEW.scheduled_class_session_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.class_session s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.scheduled_class_session_id AND s.status = 'cancelled') THEN
      RAISE EXCEPTION 'a make-up is not scheduled into a cancelled session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_session_cancelled';
    END IF;
    NEW.scheduled_at := pg_catalog.now();
    NEW.scheduled_by := public.app_current_user_id();
  ELSE
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
  END IF;
  IF NEW.status <> 'used' THEN
    NEW.used_at := NULL;
  END IF;
  IF NEW.status <> 'expired' THEN
    NEW.expired_at := NULL;
  END IF;
  IF NEW.status <> 'cancelled' THEN
    NEW.cancelled_at := NULL;
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- renewal_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.renewal_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
  v_old_open boolean;
  v_new_open boolean;
  v_ok boolean;
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' THEN
    IF NOT v_definer THEN
      RAISE EXCEPTION 'renewals are created by app_renewal_sync only'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_insert';
    END IF;
    NEW.reminders_sent := 0;
    NEW.last_reminded_at := NULL;
    NEW.last_contact_at := NULL;
    NEW.last_contact_by := NULL;
    NEW.last_contact_note := NULL;
    NEW.lost_reason := NULL;
    NEW.lost_note := NULL;
    NEW.lost_at := NULL;
    NEW.lost_by := NULL;
    NEW.unlinked_enrolment_id := NULL;
    IF NEW.status = 'renewed' THEN
      NEW.renewed_at := pg_catalog.now();
    ELSIF NEW.status = 'closed' THEN
      NEW.renewed_enrolment_id := NULL;
      NEW.renewed_at := NULL;
      NEW.closed_at := pg_catalog.now();
    ELSE
      NEW.status := 'due';
      NEW.renewed_enrolment_id := NULL;
      NEW.renewed_at := NULL;
      NEW.closed_at := NULL;
    END IF;
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.due_on, NEW.due_reason, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.due_on,
                       OLD.due_reason, OLD.created_at) THEN
    RAISE EXCEPTION 'a renewal keeps its enrolment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_immutable';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a closed renewal does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_final';
  END IF;
  NEW.unlinked_enrolment_id := OLD.unlinked_enrolment_id;
  IF NEW.next_course_id IS NOT NULL AND NEW.next_course_id IS DISTINCT FROM OLD.next_course_id
     AND NOT EXISTS (SELECT 1 FROM public.course_branch cb
                      WHERE cb.tenant_id = NEW.tenant_id AND cb.course_id = NEW.next_course_id
                        AND cb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the next course is offered at the renewal''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_next_course_branch';
  END IF;

  IF NEW.reminders_sent IS DISTINCT FROM OLD.reminders_sent OR NEW.last_reminded_at IS DISTINCT FROM OLD.last_reminded_at THEN
    IF NOT (v_system OR v_definer) THEN
      RAISE EXCEPTION 'reminders are counted by the reminder job'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_reminder_role';
    END IF;
    IF NEW.reminders_sent < OLD.reminders_sent THEN
      RAISE EXCEPTION 'the reminder count only grows'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_reminders_sent';
    END IF;
    NEW.last_reminded_at := CASE WHEN NEW.reminders_sent > OLD.reminders_sent THEN pg_catalog.now() ELSE OLD.last_reminded_at END;
  END IF;

  v_old_open := OLD.status IN ('due', 'reminded');
  IF NEW.status IN ('due', 'reminded') THEN
    NEW.status := CASE WHEN NEW.reminders_sent > 0 THEN 'reminded' ELSE 'due' END;
  END IF;
  v_new_open := NEW.status IN ('due', 'reminded');

  IF v_old_open AND v_new_open THEN
    IF NEW.renewed_enrolment_id IS NOT NULL OR NEW.lost_reason IS NOT NULL OR NEW.lost_note IS NOT NULL THEN
      RAISE EXCEPTION 'set the status to renewed or lost with these fields'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_transition';
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF v_old_open AND NEW.status = 'renewed' THEN
      SELECT e.status <> 'cancelled'
             AND NOT public.app_enrolment_is_transfer_target(e.id)
             AND (e.start_date, e.created_at, e.id) > (o.start_date, o.created_at, o.id)
        INTO v_ok
        FROM public.enrolment e
        JOIN public.enrolment o ON o.tenant_id = NEW.tenant_id AND o.id = NEW.enrolment_id
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.renewed_enrolment_id
         AND e.student_id = NEW.student_id AND e.branch_id = NEW.branch_id;
      IF NOT coalesce(v_ok, false) THEN
        RAISE EXCEPTION 'the renewing enrolment is a later, not cancelled enrolment of the student at the branch, not a transfer'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_renewed_enrolment';
      END IF;
      NEW.renewed_at := pg_catalog.now();
    ELSIF v_old_open AND NEW.status = 'lost' THEN
      IF NOT (v_definer OR coalesce(v_role IN ('owner', 'branch_manager', 'sales'), false)) THEN
        RAISE EXCEPTION 'staff mark a renewal lost'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_lost_role';
      END IF;
      IF NEW.lost_reason IS NULL THEN
        RAISE EXCEPTION 'a lost renewal needs a leaving reason'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_lost_reason';
      END IF;
      NEW.lost_at := pg_catalog.now();
      NEW.lost_by := public.app_current_user_id();
    ELSIF v_old_open AND NEW.status = 'closed' THEN
      IF NOT (v_system OR v_definer) THEN
        RAISE EXCEPTION 'renewals are closed by the renewal sync'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_close_role';
      END IF;
      NEW.closed_at := pg_catalog.now();
    ELSIF OLD.status IN ('lost', 'renewed') AND v_new_open THEN
      IF NOT (v_manager OR v_definer) THEN
        RAISE EXCEPTION 'the owner or a branch manager reopens a renewal'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_reopen_role';
      END IF;
      NEW.renewed_enrolment_id := NULL;
      NEW.renewed_at := NULL;
      NEW.lost_reason := NULL;
      NEW.lost_note := NULL;
      NEW.lost_at := NULL;
      NEW.lost_by := NULL;
      IF OLD.status = 'renewed' AND NOT v_definer THEN
        NEW.unlinked_enrolment_id := OLD.renewed_enrolment_id;
      END IF;
    ELSE
      RAISE EXCEPTION 'renewal status % cannot become %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_transition';
    END IF;
  ELSE
    -- Same status (renewed, lost): which enrolment renewed it does not change; reopen first.
    IF NEW.renewed_enrolment_id IS DISTINCT FROM OLD.renewed_enrolment_id THEN
      RAISE EXCEPTION 'reopen the renewal before linking another enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_transition';
    END IF;
    NEW.renewed_at := OLD.renewed_at;
    NEW.lost_at := OLD.lost_at;
    NEW.lost_by := OLD.lost_by;
  END IF;
  IF NEW.status <> 'closed' THEN
    NEW.closed_at := NULL;
  END IF;

  IF NEW.salesperson_user_id IS DISTINCT FROM OLD.salesperson_user_id THEN
    IF NOT (v_manager OR v_definer) THEN
      RAISE EXCEPTION 'the owner or a branch manager changes the credited salesperson'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_salesperson_role';
    END IF;
    IF NEW.salesperson_user_id IS NOT NULL AND NOT public.app_renewal_assignable(NEW.salesperson_user_id, NEW.branch_id) THEN
      RAISE EXCEPTION 'the credited salesperson is an active owner, branch manager or salesperson of the branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_salesperson';
    END IF;
  END IF;
  IF NEW.last_contact_at IS DISTINCT FROM OLD.last_contact_at OR NEW.last_contact_note IS DISTINCT FROM OLD.last_contact_note THEN
    IF NEW.last_contact_at > pg_catalog.now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'the last contact is not in the future'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_last_contact_future';
    END IF;
    NEW.last_contact_by := public.app_current_user_id();
  ELSE
    NEW.last_contact_by := OLD.last_contact_by;
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- lead_stamp: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.lead_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.stage_changed_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.student_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a lead''s student, creator and creation time never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'lead_immutable';
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- waiting_list_entry_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.waiting_list_entry_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND (NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.student s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id) THEN
      RAISE EXCEPTION 'the student is not one of your students'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'waiting_list_entry_student_hidden';
    END IF;
    NEW.status := 'waiting';
    NEW.status_changed_at := NULL;
    NEW.offered_at := NULL; -- 0122
    NEW.offered_by := NULL; -- 0122
    NEW.added_by := public.app_current_user_id();
    -- 0122: the clock, not the transaction start, so the queue (added_at, id) keeps the insertion
    -- order inside a batch (the order of the VALUES list) and inside one transaction.
    NEW.added_at := pg_catalog.clock_timestamp();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.class_id, NEW.student_id, NEW.added_by, NEW.added_at, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.class_id, OLD.student_id, OLD.added_by,
                       OLD.added_at, OLD.created_at) THEN
    RAISE EXCEPTION 'a waiting list entry''s class and student never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- 0122: placed and withdrawn are final (adding the student again makes a new entry).
    IF OLD.status <> 'waiting' THEN
      RAISE EXCEPTION 'only a waiting entry can be placed or withdrawn'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_status_change';
    END IF;
    NEW.status_changed_at := pg_catalog.now();
  ELSE
    NEW.status_changed_at := OLD.status_changed_at;
  END IF;
  -- 0122: the offer of enrolment, stamped here.
  IF NEW.offered_at IS DISTINCT FROM OLD.offered_at THEN
    IF OLD.status <> 'waiting' OR NEW.status <> 'waiting' THEN
      RAISE EXCEPTION 'only a waiting entry can be offered enrolment or have the offer cleared'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_offer_not_waiting';
    END IF;
    IF NEW.offered_at IS NULL THEN
      NEW.offered_by := NULL;
    ELSIF OLD.offered_at IS NULL THEN
      NEW.offered_at := pg_catalog.now();
      NEW.offered_by := public.app_current_user_id();
    ELSE
      NEW.offered_at := OLD.offered_at;
      NEW.offered_by := OLD.offered_by;
    END IF;
  ELSE
    NEW.offered_by := OLD.offered_by;
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- message_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.message_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND ((NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) OR (NEW.guardian_id IS DISTINCT FROM OLD.guardian_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'guardian_id', 'guardian'))) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  -- 0096 (#131 AC4): the owner or a branch manager retries a failed message, once. Not
  -- send_unknown: that message may already have reached the family (defaults row 106).
  IF OLD.status = 'failed' AND NEW.status = 'queued' THEN
    IF NOT (coalesce(app_current_actor_type() = 'user', false)
            AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
            AND OLD.retried_at IS NULL
            AND OLD.last_error_code IS DISTINCT FROM 'send_unknown'
            AND NEW.retried_at IS NOT DISTINCT FROM now()
            AND NEW.retried_by IS NOT DISTINCT FROM app_current_user_id()
            AND NEW.retry_error_code IS NOT DISTINCT FROM OLD.last_error_code
            AND NEW.last_error_code IS NULL
            AND NEW.send_after IS NOT DISTINCT FROM now()
            AND (to_jsonb(NEW) - 'status' - 'send_after' - 'last_error_code' - 'retried_at' - 'retried_by'
                   - 'retry_error_code' - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'send_after' - 'last_error_code' - 'retried_at' - 'retried_by'
                   - 'retry_error_code' - 'updated_at')) THEN
      RAISE EXCEPTION 'message % can be retried only once, by the owner or a branch manager, after it failed', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- 0143 (#130 AC4): a message waiting for approval leaves that status only by a decision of the
  -- owner or a branch manager (of its branch: tenant_branch_isolation), for every role: approved
  -- (back to `queued`, not before its own send_after) or discarded (`cancelled`), decided by the
  -- caller now, nothing else changed. The worker never moves such a row on.
  IF OLD.status = 'waiting_approval' AND NEW.status IS DISTINCT FROM 'waiting_approval' THEN
    IF NOT (coalesce(app_current_actor_type() = 'user', false)
            AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
            AND OLD.approval_decision IS NULL
            AND NEW.approval_decided_by IS NOT DISTINCT FROM app_current_user_id()
            AND NEW.approval_decided_at IS NOT DISTINCT FROM now()
            AND ((NEW.status = 'queued' AND NEW.approval_decision = 'approved'
                  AND NEW.send_after IS NOT DISTINCT FROM greatest(OLD.send_after, now()))
                 OR (NEW.status = 'cancelled' AND NEW.approval_decision = 'discarded'
                     AND NEW.send_after IS NOT DISTINCT FROM OLD.send_after))
            AND (to_jsonb(NEW) - 'status' - 'send_after' - 'approval_decision' - 'approval_decided_by'
                   - 'approval_decided_at' - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'send_after' - 'approval_decision' - 'approval_decided_by'
                   - 'approval_decided_at' - 'updated_at')) THEN
      RAISE EXCEPTION 'message % leaves waiting for approval only when the owner or a branch manager approves or discards it', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled') THEN
    IF NOT (OLD.status = 'failed' AND OLD.last_error_code = 'send_unknown'
            AND (NEW.status = 'sent'
                 OR (NEW.status = 'failed'
                     AND NEW.last_error_code IN ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected')))
            AND (to_jsonb(NEW) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')) THEN
      RAISE EXCEPTION 'message % is final (%) and cannot change', OLD.id, OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'recipient_phone_masked' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'recipient_phone_masked' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- referral_guard: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.referral_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- 0153 (#171): a merge re-points this row from the merged record to the kept one (nothing else
  -- changes); app_merge_students / app_merge_parents only, inside their transaction.
  IF TG_OP = 'UPDATE' AND ((NEW.student_id IS DISTINCT FROM OLD.student_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'student_id', 'student')) OR (NEW.referring_guardian_id IS DISTINCT FROM OLD.referring_guardian_id AND public.app_record_merge_moves(to_jsonb(OLD), to_jsonb(NEW), 'referring_guardian_id', 'guardian'))) THEN -- 0153
    RETURN NEW; -- 0153
  END IF; -- 0153
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'recorded';
    NEW.reward_kind := NULL;
    NEW.reward_value_vnd := NULL;
    NEW.reward_note := NULL;
    NEW.reward_voucher_id := NULL; -- 0149
    NEW.rewarded_at := NULL;
    NEW.rewarded_by := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    -- Writers the policies refuse anyway are left to them (42501), so the guard's reads of rows they
    -- cannot see never turn a permission failure into a misleading check failure.
    IF NOT (public.app_can_write_student_records() AND public.app_branch_allowed(NEW.branch_id)) THEN
      RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.student s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'a referral is recorded at the referred student''s branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_student_branch';
    END IF;
    -- 0149: before the referred student's first payment (the one that rewards it, defaults row 10).
    -- The writers (owner, branch manager, sales of the branch) read the branch's payments.
    IF EXISTS (SELECT 1 FROM public.payment p
                 JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
                WHERE p.tenant_id = NEW.tenant_id AND e.student_id = NEW.student_id
                  AND p.voided_at IS NULL) THEN
      RAISE EXCEPTION 'a referral is recorded before the referred student''s first payment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_student_paid';
    END IF;
  ELSE
    IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.student_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a referral''s student and branch never change'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_immutable';
    END IF;
    IF OLD.status = 'rewarded' THEN
      IF (NEW.status, NEW.referring_guardian_id, NEW.reward_kind, NEW.reward_value_vnd, NEW.reward_note,
          NEW.reward_voucher_id) -- 0149
         IS DISTINCT FROM (OLD.status, OLD.referring_guardian_id, OLD.reward_kind, OLD.reward_value_vnd, OLD.reward_note,
                           OLD.reward_voucher_id) THEN -- 0149
        RAISE EXCEPTION 'a rewarded referral is final'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_rewarded_final';
      END IF;
      NEW.rewarded_at := OLD.rewarded_at;
      NEW.rewarded_by := OLD.rewarded_by;
      RETURN NEW;
    END IF;
    IF NEW.status = 'rewarded' THEN
      -- 0149: only the reward job (app_referral_reward_pending: the owner role, system actor).
      IF current_user IS DISTINCT FROM 'iem_owner'
         OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
        RAISE EXCEPTION 'a referral is rewarded by the reward job only'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'referral_reward_by_job';
      END IF;
      NEW.rewarded_at := pg_catalog.now();
      NEW.rewarded_by := public.app_current_user_id();
    ELSE
      NEW.rewarded_at := NULL;
      NEW.rewarded_by := NULL;
    END IF;
    IF NEW.referring_guardian_id IS NOT DISTINCT FROM OLD.referring_guardian_id THEN
      RETURN NEW;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.student_guardian sg
              WHERE sg.tenant_id = NEW.tenant_id AND sg.student_id = NEW.student_id
                AND sg.guardian_id = NEW.referring_guardian_id) THEN
    RAISE EXCEPTION 'a student''s own guardian cannot refer them'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_own_guardian';
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- app_student_leaving_track: main's body + the "0153" lines.
CREATE OR REPLACE FUNCTION public.app_student_leaving_track()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_was_left boolean := TG_OP = 'UPDATE' AND OLD.status = 'left';
  v_commit_xact xid8;
  v_writer text := pg_catalog.current_setting('app.student_leaving_writer', true);
BEGIN
  -- 0153 (#171): merging a duplicate away is neither a leaving nor a return; its open leaving
  -- row (if any) stays as it was.
  IF TG_OP = 'UPDATE' AND NEW.status = 'merged' THEN -- 0153
    RETURN NULL; -- 0153
  END IF; -- 0153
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
$function$;
--> statement-breakpoint


-- ===== 6. Policies that let a merge re-point rows no role may otherwise change ================
-- Each added branch is true only inside a merge (app_record_merge_from / _into: the owner role, a
-- record_merge row of this transaction); every other statement is judged as before.
ALTER POLICY append_only_update ON lead_stage_event
  USING (app_record_merge_from('student', student_id))
  WITH CHECK (app_record_merge_into('student', student_id));
--> statement-breakpoint
-- An UPDATE's new row must also pass the SELECT policies: a merged student's stage history is
-- re-pointed before the kept student's lead row exists (the lead itself moves last).
ALTER POLICY lead_stage_event_read_owner ON lead_stage_event
  USING (((app_can_see_student_records() OR app_trial_done_writer()) AND (EXISTS ( SELECT 1
   FROM lead l
  WHERE ((l.tenant_id = lead_stage_event.tenant_id) AND (l.student_id = lead_stage_event.student_id)))))
         OR app_record_merge_into('student', student_id));
--> statement-breakpoint
-- The merged student's lead row goes when the kept student already has one (its stage events,
-- placement tests and referral moved to the kept lead first).
ALTER POLICY lead_no_delete ON lead
  USING (app_record_merge_from('student', student_id));
--> statement-breakpoint
ALTER POLICY makeup_credit_withheld_update ON makeup_credit_withheld
  USING ((COALESCE((app_current_actor_type() = 'system'::text), false) AND (CURRENT_USER = 'iem_owner'::name))
         OR app_record_merge_from('student', student_id))
  WITH CHECK ((COALESCE((app_current_actor_type() = 'system'::text), false) AND (CURRENT_USER = 'iem_owner'::name))
              OR app_record_merge_into('student', student_id));
--> statement-breakpoint
ALTER POLICY message_update ON message
  USING ((COALESCE((app_current_actor_type() = 'system'::text), false)
          OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = 'failed'::text) AND (retried_at IS NULL) AND (last_error_code <> 'send_unknown'::text)), false)
          OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = 'waiting_approval'::text)), false))
         OR app_record_merge_from('student', student_id) OR app_record_merge_from('guardian', guardian_id))
  WITH CHECK ((COALESCE((app_current_actor_type() = 'system'::text), false)
               OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = 'queued'::text) AND (retried_by = app_current_user_id())), false)
               OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = ANY (ARRAY['queued'::text, 'cancelled'::text])) AND (approval_decided_by = app_current_user_id())), false))
              OR app_record_merge_into('student', student_id) OR app_record_merge_into('guardian', guardian_id));
--> statement-breakpoint
-- Consent records are never edited, except re-pointed by a merge (their history moves with them).
CREATE POLICY consent_record_merge_update ON consent_record FOR UPDATE TO iem_owner
  USING (tenant_id = app_current_tenant_id()
         AND (app_record_merge_from('student', student_id) OR app_record_merge_from('guardian', guardian_id)))
  WITH CHECK (tenant_id = app_current_tenant_id()
              AND (app_record_merge_into('student', student_id) OR app_record_merge_into('guardian', guardian_id)));
--> statement-breakpoint
-- A re-pointed record may name a parent no longer linked to the kept student (a link removed
-- before the merge): its history is kept as it was.
ALTER POLICY consent_record_visible_student ON consent_record
  USING ((EXISTS ( SELECT 1
   FROM student s
  WHERE ((s.tenant_id = consent_record.tenant_id) AND (s.id = consent_record.student_id)))))
  WITH CHECK (((EXISTS ( SELECT 1
   FROM student s
  WHERE ((s.tenant_id = consent_record.tenant_id) AND (s.id = consent_record.student_id)))) AND ((guardian_id IS NULL) OR (EXISTS ( SELECT 1
   FROM student_guardian sg
  WHERE ((sg.tenant_id = consent_record.tenant_id) AND (sg.student_id = consent_record.student_id) AND (sg.guardian_id = consent_record.guardian_id))))))
              OR app_record_merge_into('student', student_id) OR app_record_merge_into('guardian', guardian_id));
--> statement-breakpoint

-- ===== 7. No new enrolment or parent link on a merged record =================================
-- A screen opened before the merge could still offer the merged record; these refuse it (the kept
-- record is the one to use). Under the caller's row security, like the other guards.
CREATE FUNCTION app_refuse_merged_record() RETURNS trigger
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
--> statement-breakpoint
CREATE TRIGGER enrolment_merged_target BEFORE INSERT ON enrolment
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
CREATE TRIGGER student_guardian_merged_target BEFORE INSERT ON student_guardian
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint

-- ===== 8. What stands in the way of a merge (the side-by-side view and the merge itself) ======
-- Rows of the merged record the caller cannot reach (#171 review): the merge moves rows under the
-- caller's row security, so a branch manager's merge would leave behind the merged record's rows at
-- a branch they do not hold (a transferred student's old enrolments with their payments, messages,
-- referrals given by a parent for a child elsewhere). This answers, read-only, whether any row that
-- names the record (every table the merge re-points) is hidden from the caller but visible to the
-- owner of the center: it counts them once as the caller (the owner role, the caller's context, as
-- the merge itself sees them) and once with the 0011 widening (every branch of the tenant, role
-- owner; app.tenant_id is never touched), restores the caller's context and returns only whether
-- the two differ: no id, count or branch leaves the function. For the owner the two are the same.
-- Roles as the merge (42501 record_merge_role otherwise); a record the caller cannot see: false
-- (the conflict readers report not_found first).
CREATE FUNCTION app_merge_rows_elsewhere(p_kind text, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  c_student CONSTANT text[] := ARRAY['student_guardian.student_id', 'consent_record.student_id', 'enrolment.student_id',
                                     'class_enrolment.student_id', 'attendance.student_id', 'makeup_credit.student_id',
                                     'makeup_credit_withheld.student_id', 'renewal.student_id', 'follow_up_task.student_id',
                                     'lead.student_id', 'lead_stage_event.student_id', 'placement_test.student_id',
                                     'referral.student_id', 'assessment.student_id', 'absence_report.student_id',
                                     'absence_conversation.student_id', 'waiting_list_entry.student_id', 'message.student_id',
                                     'portal_account.student_id', 'portal_account_student.student_id'];
  c_guardian CONSTANT text[] := ARRAY['student_guardian.guardian_id', 'consent_record.guardian_id', 'portal_account.guardian_id',
                                      'message.guardian_id', 'absence_conversation.guardian_id',
                                      'inbound_message.matched_guardian_id', 'referral.referring_guardian_id'];
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := pg_catalog.current_setting('app.role', true);
  v_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_cols text[];
  v_col text;
  v_n bigint;
  v_seen bigint[] := ARRAY[]::bigint[];
  v_all bigint[] := ARRAY[]::bigint[];
BEGIN
  IF v_tenant IS NULL OR public.app_current_user_id() IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR coalesce(v_role NOT IN ('owner', 'branch_manager'), true) THEN
    RAISE EXCEPTION 'only the owner or a branch manager merges records'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_role';
  END IF;
  IF p_kind = 'student' THEN
    v_cols := c_student;
    IF NOT EXISTS (SELECT 1 FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_id) THEN
      RETURN false;
    END IF;
  ELSIF p_kind = 'guardian' THEN
    v_cols := c_guardian;
    -- The definer sees every parent of the tenant (guardian_via_visible_student is TO iem_app), so
    -- apply the app's parent visibility here: a parent linked to a student the caller can see (row
    -- security on student still binds the definer: the caller's branches), or an unlinked parent the
    -- caller may see (#171 review: no answer for a parent outside the caller's branches).
    IF NOT EXISTS (SELECT 1 FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = p_id)
       OR NOT (EXISTS (SELECT 1 FROM public.student_guardian sg
                         JOIN public.student s ON s.tenant_id = sg.tenant_id AND s.id = sg.student_id
                        WHERE sg.tenant_id = v_tenant AND sg.guardian_id = p_id)
               OR public.app_can_see_unlinked_guardian(p_id)) THEN
      RETURN false;
    END IF;
  ELSE
    RAISE EXCEPTION 'unknown record kind'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input';
  END IF;

  FOREACH v_col IN ARRAY v_cols LOOP
    EXECUTE pg_catalog.format('SELECT count(*) FROM public.%I x WHERE x.tenant_id = $1 AND x.%I = $2',
                              pg_catalog.split_part(v_col, '.', 1), pg_catalog.split_part(v_col, '.', 2))
       INTO v_n USING v_tenant, p_id;
    v_seen := v_seen || v_n;
  END LOOP;

  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches FROM public.branch b WHERE b.tenant_id = v_tenant;
  PERFORM pg_catalog.set_config('app.role', 'owner', true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);
  FOREACH v_col IN ARRAY v_cols LOOP
    EXECUTE pg_catalog.format('SELECT count(*) FROM public.%I x WHERE x.tenant_id = $1 AND x.%I = $2',
                              pg_catalog.split_part(v_col, '.', 1), pg_catalog.split_part(v_col, '.', 2))
       INTO v_n USING v_tenant, p_id;
    v_all := v_all || v_n;
  END LOOP;
  PERFORM pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
  RETURN v_seen IS DISTINCT FROM v_all;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_merge_rows_elsewhere(text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_merge_rows_elsewhere(text, uuid) TO iem_app;
--> statement-breakpoint
-- The conflict readers.
-- INVOKER: under the caller's row security (the merge calls it as the owner role, in the caller's
-- branches). severity: 'block' (the merge is refused with student_merge_<code>), 'notice' (shown
-- before confirming; the merge resolves it as documented). ref_id: the class, referral, guardian or
-- portal account concerned. other_branch_rows (block, no ref id): the merged record has rows at a
-- branch the caller does not hold (app_merge_rows_elsewhere); the owner merges it.
CREATE FUNCTION app_student_merge_conflicts(p_keep_id uuid, p_merge_id uuid)
  RETURNS TABLE (code text, severity text, ref_id uuid)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  k public.student;
  m public.student;
BEGIN
  SELECT * INTO k FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_keep_id;
  SELECT * INTO m FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_merge_id;
  IF k.id IS NULL OR m.id IS NULL OR k.id = m.id THEN
    RETURN QUERY SELECT 'not_found'::text, 'block'::text, NULL::uuid;
    RETURN;
  END IF;
  IF k.status = 'merged' THEN
    RETURN QUERY SELECT 'already_merged'::text, 'block'::text, k.id;
  END IF;
  IF m.status = 'merged' THEN
    RETURN QUERY SELECT 'already_merged'::text, 'block'::text, m.id;
  END IF;
  IF k.branch_id <> m.branch_id THEN
    RETURN QUERY SELECT 'branch_mismatch'::text, 'block'::text, m.branch_id;
  END IF;
  -- The merged student has rows at a branch the caller does not hold: the owner merges it.
  IF public.app_merge_rows_elsewhere('student', m.id) THEN
    RETURN QUERY SELECT 'other_branch_rows'::text, 'block'::text, NULL::uuid;
  END IF;
  -- Both on the same class roster at the same time (places whose dates overlap), or both with a
  -- result on the same class test sheet: one person cannot hold two places. Resolve first (end or
  -- move one place, refund or transfer its enrolment).
  RETURN QUERY
    SELECT DISTINCT 'same_class'::text, 'block'::text, a.class_id
      FROM public.class_enrolment a
      JOIN public.class_enrolment b
        ON b.tenant_id = a.tenant_id AND b.class_id = a.class_id AND b.student_id = m.id
       AND a.joined_on <= coalesce(b.left_on, 'infinity'::date)
       AND b.joined_on <= coalesce(a.left_on, 'infinity'::date)
     WHERE a.tenant_id = v_tenant AND a.student_id = k.id
    UNION
    SELECT DISTINCT 'same_class'::text, 'block'::text, ca.class_id
      FROM public.assessment a
      JOIN public.assessment b
        ON b.tenant_id = a.tenant_id AND b.class_assessment_id = a.class_assessment_id AND b.student_id = m.id
      JOIN public.class_assessment ca ON ca.tenant_id = a.tenant_id AND ca.id = a.class_assessment_id
     WHERE a.tenant_id = v_tenant AND a.student_id = k.id AND a.class_assessment_id IS NOT NULL;
  -- Both were referred by someone: one student has one referral (and its reward). Remove one first.
  RETURN QUERY
    SELECT 'both_referred'::text, 'block'::text, rm.id
      FROM public.referral rm
     WHERE rm.tenant_id = v_tenant AND rm.student_id = m.id
       AND EXISTS (SELECT 1 FROM public.referral rk WHERE rk.tenant_id = v_tenant AND rk.student_id = k.id);
  -- Notices.
  RETURN QUERY
    SELECT 'both_leads'::text, 'notice'::text, m.id
     WHERE EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = k.id)
       AND EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = m.id);
  RETURN QUERY
    SELECT 'both_portal_accounts'::text, 'notice'::text, pm.id
      FROM public.portal_account pm
     WHERE pm.tenant_id = v_tenant AND pm.student_id = m.id
       AND EXISTS (SELECT 1 FROM public.portal_account pk WHERE pk.tenant_id = v_tenant AND pk.student_id = k.id);
  RETURN QUERY
    SELECT 'waiting_list_duplicate'::text, 'notice'::text, wm.class_id
      FROM public.waiting_list_entry wm
     WHERE wm.tenant_id = v_tenant AND wm.student_id = m.id AND wm.status = 'waiting'
       AND EXISTS (SELECT 1 FROM public.waiting_list_entry wk
                    WHERE wk.tenant_id = v_tenant AND wk.student_id = k.id
                      AND wk.class_id = wm.class_id AND wk.status = 'waiting');
  RETURN QUERY
    SELECT 'shared_guardian'::text, 'notice'::text, gm.guardian_id
      FROM public.student_guardian gm
     WHERE gm.tenant_id = v_tenant AND gm.student_id = m.id
       AND EXISTS (SELECT 1 FROM public.student_guardian gk
                    WHERE gk.tenant_id = v_tenant AND gk.student_id = k.id AND gk.guardian_id = gm.guardian_id);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_student_merge_conflicts(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_student_merge_conflicts(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- severity 'choose': the phone (the two parents never share one; which to keep must be chosen,
-- p_choices.phone); 'notice': both have a portal account (the merged parent's is closed), a child
-- of both (one link stays), 'block': already merged, not visible, other_branch_rows (the merged
-- parent has rows at a branch the caller does not hold).
CREATE FUNCTION app_guardian_merge_conflicts(p_keep_id uuid, p_merge_id uuid)
  RETURNS TABLE (code text, severity text, ref_id uuid)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  k public.guardian;
  m public.guardian;
BEGIN
  SELECT * INTO k FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = p_keep_id;
  SELECT * INTO m FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = p_merge_id;
  IF k.id IS NULL OR m.id IS NULL OR k.id = m.id THEN
    RETURN QUERY SELECT 'not_found'::text, 'block'::text, NULL::uuid;
    RETURN;
  END IF;
  IF k.merged_into_id IS NOT NULL THEN
    RETURN QUERY SELECT 'already_merged'::text, 'block'::text, k.id;
  END IF;
  IF m.merged_into_id IS NOT NULL THEN
    RETURN QUERY SELECT 'already_merged'::text, 'block'::text, m.id;
  END IF;
  -- The merged parent has rows the caller cannot reach (a child, a message or a referral at a branch
  -- they do not hold): the owner merges it.
  IF public.app_merge_rows_elsewhere('guardian', m.id) THEN
    RETURN QUERY SELECT 'other_branch_rows'::text, 'block'::text, NULL::uuid;
  END IF;
  IF k.phone IS DISTINCT FROM m.phone THEN
    RETURN QUERY SELECT 'phone'::text, 'choose'::text, NULL::uuid;
  END IF;
  RETURN QUERY
    SELECT 'both_portal_accounts'::text, 'notice'::text, pm.id
      FROM public.portal_account pm
     WHERE pm.tenant_id = v_tenant AND pm.guardian_id = m.id
       AND EXISTS (SELECT 1 FROM public.portal_account pk WHERE pk.tenant_id = v_tenant AND pk.guardian_id = k.id);
  RETURN QUERY
    SELECT 'shared_child'::text, 'notice'::text, gm.student_id
      FROM public.student_guardian gm
     WHERE gm.tenant_id = v_tenant AND gm.guardian_id = m.id
       AND EXISTS (SELECT 1 FROM public.student_guardian gk
                    WHERE gk.tenant_id = v_tenant AND gk.guardian_id = k.id AND gk.student_id = gm.student_id);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_guardian_merge_conflicts(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_guardian_merge_conflicts(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 9. app_merge_students ==================================================================
-- Merges student p_merge_id into p_keep_id in the caller's transaction (#171 AC1, AC2, AC4).
-- Caller: a signed-in owner or branch manager (42501 record_merge_role); both students visible in
-- the caller's branches, else 42501 record_merge_forbidden (no difference between "not there" and
-- "another branch"). Optimistic versions of both rows (40001 record_merge_stale). Blocking
-- conflicts (app_student_merge_conflicts) raise 23514 student_merge_<code>, DETAIL the ref id; among
-- them other_branch_rows: a branch manager never merges a student with rows at a branch they do not
-- hold (an enrolment, a message ... left from a transfer); nothing is moved, the owner merges it.
-- p_choices: {"<field>": "kept" | "merged"} over STUDENT_MERGE_FIELDS; a missing field keeps the
-- kept record's value (22023 record_merge_input for anything else). Status: 'enrolled' if either
-- is enrolled, else the chosen one (its leaving reason and note with it).
-- Moves, from the merged student to the kept one: parent links (a parent of both keeps the kept
-- link; primary flag: the kept student's), consent records, enrolments with their class places,
-- attendance, make-up credits and withheld marks, renewals and follow-up tasks (payments, prices,
-- discounts, receipts and overdue state hang off the enrolments and do not change), the lead
-- pipeline (stage history, placement tests and referral; the merged lead row goes when the kept
-- student has one), assessments, absence reports and conversations, waiting list entries (a
-- duplicate waiting entry for the same class is withdrawn first), messages (a message that would
-- duplicate one the kept student already has for the same occasion stays on the merged record),
-- the student's own portal account (closed when the kept student has one) and parents' portal links.
-- Kept as they were on the merged record: import rows, student_former_branch and student_leaving
-- (history of that record) and audit entries. The merged student becomes status 'merged' with
-- merged_into_id, portal access off. Returns the record_merge id, the fields taken from the merged
-- record and the counts moved. The caller writes the student.merged audit entry.
CREATE FUNCTION app_merge_students(p_keep_id uuid, p_merge_id uuid, p_keep_version integer,
                                   p_merge_version integer, p_choices jsonb)
  RETURNS TABLE (merge_id uuid, fields_from_merged text[], moved jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  c_fields CONSTANT text[] := ARRAY['full_name', 'date_of_birth', 'school', 'grade', 'level', 'learning_goal',
                                    'lead_source', 'phone', 'message_recipient', 'portal_access', 'custom_fields',
                                    'status'];
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  k public.student;
  m public.student;
  c record;
  v_key text;
  v_val jsonb;
  v_fields text[];
  v_status text;
  v_status_from_merged boolean;
  v_moved jsonb := '{}'::jsonb;
  v_n bigint;
  v_merge uuid;
  v_k_account uuid;
  v_m_account uuid;
  v_k_lead boolean;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR coalesce(public.app_current_role() NOT IN ('owner', 'branch_manager'), true) THEN
    RAISE EXCEPTION 'only the owner or a branch manager merges records'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_role';
  END IF;
  IF p_keep_id IS NULL OR p_merge_id IS NULL OR p_keep_id = p_merge_id OR p_keep_version IS NULL
     OR p_merge_version IS NULL OR p_choices IS NULL OR jsonb_typeof(p_choices) <> 'object' THEN
    RAISE EXCEPTION 'two different students, their versions and a choices object are needed'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input';
  END IF;
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(p_choices) e LOOP
    IF NOT (v_key = ANY (c_fields)) OR v_val NOT IN ('"kept"'::jsonb, '"merged"'::jsonb) THEN
      RAISE EXCEPTION 'unknown merge choice'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input', DETAIL = 'field=' || v_key;
    END IF;
  END LOOP;

  -- Both rows locked, in id order (two merges of the same pair cannot deadlock). Row security: only
  -- students in the caller's branches are seen.
  PERFORM 1 FROM public.student s
   WHERE s.tenant_id = v_tenant AND s.id IN (p_keep_id, p_merge_id) ORDER BY s.id FOR UPDATE;
  SELECT * INTO k FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_keep_id;
  SELECT * INTO m FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = p_merge_id;
  IF k.id IS NULL OR m.id IS NULL THEN
    RAISE EXCEPTION 'both students must be in your branches'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_forbidden';
  END IF;
  IF k.version <> p_keep_version OR m.version <> p_merge_version THEN
    RAISE EXCEPTION 'one of the students changed meanwhile; reload'
      USING ERRCODE = 'serialization_failure', CONSTRAINT = 'record_merge_stale';
  END IF;
  FOR c IN SELECT * FROM public.app_student_merge_conflicts(k.id, m.id) x WHERE x.severity = 'block' LOOP
    RAISE EXCEPTION 'the students cannot be merged: %', c.code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'student_merge_' || c.code,
            DETAIL = coalesce(c.ref_id::text, '');
  END LOOP;

  v_status_from_merged := NOT ('enrolled' IN (k.status, m.status)) AND p_choices ->> 'status' = 'merged';
  v_status := CASE WHEN 'enrolled' IN (k.status, m.status) THEN 'enrolled'
                   WHEN v_status_from_merged THEN m.status ELSE k.status END;
  SELECT coalesce(array_agg(f ORDER BY o), ARRAY[]::text[]) INTO v_fields
    FROM unnest(c_fields) WITH ORDINALITY u(f, o)
   WHERE CASE WHEN f = 'status' THEN v_status IS DISTINCT FROM k.status ELSE p_choices ->> f = 'merged' END;

  INSERT INTO public.record_merge (tenant_id, kind, branch_id, kept_student_id, merged_student_id,
                                   fields_from_merged, merged_by, merge_xact)
  VALUES (v_tenant, 'student', k.branch_id, k.id, m.id, v_fields, v_user, pg_catalog.pg_current_xact_id())
  RETURNING id INTO v_merge;

  -- Keys that carry the student id: checked at the end of this function (0153 §4).
  SET CONSTRAINTS public.class_enrolment_enrolment_fk, public.class_enrolment_makeup_credit_fk,
                  public.attendance_class_enrolment_fk, public.follow_up_task_enrolment_fk,
                  public.makeup_credit_enrolment_fk, public.makeup_credit_withheld_enrolment_fk,
                  public.renewal_enrolment_fk, public.renewal_renewed_enrolment_fk,
                  public.renewal_unlinked_enrolment_fk, public.lead_stage_event_lead_fk,
                  public.referral_lead_fk, public.placement_test_lead_fk,
                  public.assessment_placement_test_fk DEFERRED;

  -- Parent links. The kept student's primary parent stays primary; a parent of both keeps the kept
  -- student's link (made primary when the merged link was and the kept student had none).
  IF EXISTS (SELECT 1 FROM public.student_guardian g WHERE g.tenant_id = v_tenant AND g.student_id = k.id AND g.is_primary) THEN
    UPDATE public.student_guardian g SET is_primary = false
     WHERE g.tenant_id = v_tenant AND g.student_id = m.id AND g.is_primary;
  ELSE
    UPDATE public.student_guardian kg SET is_primary = true
      FROM public.student_guardian mg
     WHERE kg.tenant_id = v_tenant AND kg.student_id = k.id
       AND mg.tenant_id = v_tenant AND mg.student_id = m.id AND mg.guardian_id = kg.guardian_id AND mg.is_primary;
    IF FOUND THEN
      UPDATE public.student_guardian g SET is_primary = false
       WHERE g.tenant_id = v_tenant AND g.student_id = m.id AND g.is_primary;
    END IF;
  END IF;
  DELETE FROM public.student_guardian mg
   WHERE mg.tenant_id = v_tenant AND mg.student_id = m.id
     AND EXISTS (SELECT 1 FROM public.student_guardian kg
                  WHERE kg.tenant_id = v_tenant AND kg.student_id = k.id AND kg.guardian_id = mg.guardian_id);
  UPDATE public.student_guardian g SET student_id = k.id WHERE g.tenant_id = v_tenant AND g.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('student_guardian', v_n);

  UPDATE public.consent_record r SET student_id = k.id WHERE r.tenant_id = v_tenant AND r.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('consent_record', v_n);

  -- Enrolments and what hangs off them by (enrolment, branch, student).
  UPDATE public.enrolment e SET student_id = k.id WHERE e.tenant_id = v_tenant AND e.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('enrolment', v_n);
  UPDATE public.class_enrolment x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('class_enrolment', v_n);
  UPDATE public.attendance x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('attendance', v_n);
  UPDATE public.makeup_credit x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('makeup_credit', v_n);
  UPDATE public.makeup_credit_withheld x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('makeup_credit_withheld', v_n);
  UPDATE public.renewal x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('renewal', v_n);
  UPDATE public.follow_up_task x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('follow_up_task', v_n);

  -- The lead pipeline (slice D's rows, keyed by the student).
  v_k_lead := EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = k.id);
  IF EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = m.id) THEN
    UPDATE public.lead_stage_event x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('lead_stage_event', v_n);
    UPDATE public.placement_test x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('placement_test', v_n);
    UPDATE public.referral x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('referral', v_n);
    IF v_k_lead THEN
      DELETE FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = m.id;
      v_moved := v_moved || jsonb_build_object('lead', 0);
    ELSE
      UPDATE public.lead l SET student_id = k.id WHERE l.tenant_id = v_tenant AND l.student_id = m.id;
      v_moved := v_moved || jsonb_build_object('lead', 1);
    END IF;
  END IF;

  UPDATE public.assessment x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('assessment', v_n);
  UPDATE public.absence_report x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('absence_report', v_n);
  UPDATE public.absence_conversation x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('absence_conversation', v_n);

  UPDATE public.waiting_list_entry wm SET status = 'withdrawn'
   WHERE wm.tenant_id = v_tenant AND wm.student_id = m.id AND wm.status = 'waiting'
     AND EXISTS (SELECT 1 FROM public.waiting_list_entry wk
                  WHERE wk.tenant_id = v_tenant AND wk.student_id = k.id AND wk.class_id = wm.class_id
                    AND wk.status = 'waiting');
  UPDATE public.waiting_list_entry x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('waiting_list_entry', v_n);

  -- Messages: the log keeps one message per occasion and recipient (message_idempotency_key).
  UPDATE public.message x SET student_id = k.id
   WHERE x.tenant_id = v_tenant AND x.student_id = m.id
     AND NOT EXISTS (SELECT 1 FROM public.message o
                      WHERE o.tenant_id = v_tenant AND o.student_id = k.id
                        AND o.related_type IS NOT DISTINCT FROM x.related_type
                        AND o.related_id IS NOT DISTINCT FROM x.related_id
                        AND o.message_type IS NOT DISTINCT FROM x.message_type
                        AND o.occasion IS NOT DISTINCT FROM x.occasion
                        AND o.recipient_kind IS NOT DISTINCT FROM x.recipient_kind
                        AND o.guardian_id IS NOT DISTINCT FROM x.guardian_id);
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('message', v_n);

  -- Portal: the student's own account moves unless the kept student has one (then it is closed:
  -- disabled, phone cleared, its links removed, so its sessions end); parents' account links follow.
  SELECT a.id INTO v_k_account FROM public.portal_account a WHERE a.tenant_id = v_tenant AND a.student_id = k.id;
  SELECT a.id INTO v_m_account FROM public.portal_account a WHERE a.tenant_id = v_tenant AND a.student_id = m.id;
  IF v_m_account IS NOT NULL THEN
    IF v_k_account IS NULL THEN
      UPDATE public.portal_account a SET student_id = k.id, version = a.version + 1
       WHERE a.tenant_id = v_tenant AND a.id = v_m_account;
      v_moved := v_moved || jsonb_build_object('portal_account', 1);
    ELSE
      DELETE FROM public.portal_account_student l WHERE l.tenant_id = v_tenant AND l.portal_account_id = v_m_account;
      UPDATE public.portal_account a SET status = 'disabled', phone = NULL, version = a.version + 1
       WHERE a.tenant_id = v_tenant AND a.id = v_m_account;
      v_moved := v_moved || jsonb_build_object('portal_account', 0);
    END IF;
  END IF;
  DELETE FROM public.portal_account_student lm
   WHERE lm.tenant_id = v_tenant AND lm.student_id = m.id
     AND EXISTS (SELECT 1 FROM public.portal_account_student lk
                  WHERE lk.tenant_id = v_tenant AND lk.portal_account_id = lm.portal_account_id AND lk.student_id = k.id);
  UPDATE public.portal_account_student x SET student_id = k.id WHERE x.tenant_id = v_tenant AND x.student_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('portal_account_student', v_n);

  -- The merged student is archived first (its portal access off), then the kept one takes the chosen values.
  UPDATE public.student s
     SET status = 'merged', merged_into_id = k.id, merged_at = pg_catalog.now(), leaving_reason = NULL,
         portal_access = false, version = s.version + 1
   WHERE s.tenant_id = v_tenant AND s.id = m.id;
  UPDATE public.student s
     SET full_name = CASE WHEN 'full_name' = ANY (v_fields) THEN m.full_name ELSE s.full_name END,
         date_of_birth = CASE WHEN 'date_of_birth' = ANY (v_fields) THEN m.date_of_birth ELSE s.date_of_birth END,
         school = CASE WHEN 'school' = ANY (v_fields) THEN m.school ELSE s.school END,
         grade = CASE WHEN 'grade' = ANY (v_fields) THEN m.grade ELSE s.grade END,
         level = CASE WHEN 'level' = ANY (v_fields) THEN m.level ELSE s.level END,
         learning_goal = CASE WHEN 'learning_goal' = ANY (v_fields) THEN m.learning_goal ELSE s.learning_goal END,
         lead_source = CASE WHEN 'lead_source' = ANY (v_fields) THEN m.lead_source ELSE s.lead_source END,
         phone = CASE WHEN 'phone' = ANY (v_fields) THEN m.phone ELSE s.phone END,
         message_recipient = CASE WHEN 'message_recipient' = ANY (v_fields) THEN m.message_recipient ELSE s.message_recipient END,
         portal_access = CASE WHEN 'portal_access' = ANY (v_fields) THEN m.portal_access ELSE s.portal_access END,
         custom_fields = CASE WHEN 'custom_fields' = ANY (v_fields) THEN m.custom_fields ELSE s.custom_fields END,
         status = v_status,
         leaving_reason = CASE WHEN v_status = 'left' THEN CASE WHEN v_status_from_merged THEN m.leaving_reason ELSE k.leaving_reason END END,
         leaving_note = CASE WHEN v_status = 'left' THEN CASE WHEN v_status_from_merged THEN m.leaving_note ELSE k.leaving_note END ELSE s.leaving_note END,
         version = s.version + 1
   WHERE s.tenant_id = v_tenant AND s.id = k.id;

  UPDATE public.record_merge r SET moved = v_moved WHERE r.tenant_id = v_tenant AND r.id = v_merge;

  SET CONSTRAINTS public.class_enrolment_enrolment_fk, public.class_enrolment_makeup_credit_fk,
                  public.attendance_class_enrolment_fk, public.follow_up_task_enrolment_fk,
                  public.makeup_credit_enrolment_fk, public.makeup_credit_withheld_enrolment_fk,
                  public.renewal_enrolment_fk, public.renewal_renewed_enrolment_fk,
                  public.renewal_unlinked_enrolment_fk, public.lead_stage_event_lead_fk,
                  public.referral_lead_fk, public.placement_test_lead_fk,
                  public.assessment_placement_test_fk IMMEDIATE;
  RETURN QUERY SELECT v_merge, v_fields, v_moved;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_merge_students(uuid, uuid, integer, integer, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_merge_students(uuid, uuid, integer, integer, jsonb) TO iem_app;
--> statement-breakpoint

-- ===== 10. app_merge_parents ==================================================================
-- Merges parent p_merge_id into p_keep_id (#171 AC3, AC4). Caller as for students; both parents
-- visible and every child of either in the caller's branches, else 42501 record_merge_forbidden.
-- p_choices over GUARDIAN_MERGE_FIELDS; "phone" must be given ("kept" or "merged") whenever the two
-- phones differ (always: phones are unique), else 23514 guardian_merge_phone_choice: the phone
-- conflict is resolved before confirming. Rows of the merged parent at a branch the caller does not
-- hold (app_merge_rows_elsewhere): 23514 guardian_merge_other_branch_rows, nothing moved. Moves child links (a child of both keeps the kept link,
-- primary if either was), consent records, the portal account (closed when the kept parent has
-- one; its children are added to the kept parent's account), messages (duplicates of an occasion
-- stay), absence conversations, inbound messages and referrals given. The merged parent keeps its
-- name, loses its phone (NULL: no phone lookup finds it) and points at the kept one.
CREATE FUNCTION app_merge_parents(p_keep_id uuid, p_merge_id uuid, p_keep_version integer,
                                  p_merge_version integer, p_choices jsonb)
  RETURNS TABLE (merge_id uuid, fields_from_merged text[], moved jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  c_fields CONSTANT text[] := ARRAY['full_name', 'phone', 'email'];
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  k public.guardian;
  m public.guardian;
  v_key text;
  v_val jsonb;
  v_fields text[];
  v_moved jsonb := '{}'::jsonb;
  v_n bigint;
  v_merge uuid;
  v_k_account uuid;
  v_m_account uuid;
  v_primary uuid[];
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR coalesce(public.app_current_role() NOT IN ('owner', 'branch_manager'), true) THEN
    RAISE EXCEPTION 'only the owner or a branch manager merges records'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_role';
  END IF;
  IF p_keep_id IS NULL OR p_merge_id IS NULL OR p_keep_id = p_merge_id OR p_keep_version IS NULL
     OR p_merge_version IS NULL OR p_choices IS NULL OR jsonb_typeof(p_choices) <> 'object' THEN
    RAISE EXCEPTION 'two different parents, their versions and a choices object are needed'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input';
  END IF;
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(p_choices) e LOOP
    IF NOT (v_key = ANY (c_fields)) OR v_val NOT IN ('"kept"'::jsonb, '"merged"'::jsonb) THEN
      RAISE EXCEPTION 'unknown merge choice'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'record_merge_input', DETAIL = 'field=' || v_key;
    END IF;
  END LOOP;

  PERFORM 1 FROM public.guardian g
   WHERE g.tenant_id = v_tenant AND g.id IN (p_keep_id, p_merge_id) ORDER BY g.id FOR UPDATE;
  SELECT * INTO k FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = p_keep_id;
  SELECT * INTO m FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = p_merge_id;
  -- Parents are tenant-level: the caller must reach every child of both (row security on student:
  -- the caller's branches), so a branch manager never merges a family that is partly elsewhere.
  IF k.id IS NULL OR m.id IS NULL OR NOT public.app_can_see_student_records()
     OR EXISTS (SELECT 1 FROM public.student_guardian sg
                 WHERE sg.tenant_id = v_tenant AND sg.guardian_id IN (k.id, m.id)
                   AND NOT EXISTS (SELECT 1 FROM public.student s
                                    WHERE s.tenant_id = v_tenant AND s.id = sg.student_id)) THEN
    RAISE EXCEPTION 'both parents and all their children must be in your branches'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'record_merge_forbidden';
  END IF;
  IF k.version <> p_keep_version OR m.version <> p_merge_version THEN
    RAISE EXCEPTION 'one of the parents changed meanwhile; reload'
      USING ERRCODE = 'serialization_failure', CONSTRAINT = 'record_merge_stale';
  END IF;
  IF k.merged_into_id IS NOT NULL OR m.merged_into_id IS NOT NULL THEN
    RAISE EXCEPTION 'the parents cannot be merged: already_merged'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'guardian_merge_already_merged',
            DETAIL = CASE WHEN k.merged_into_id IS NOT NULL THEN k.id ELSE m.id END::text;
  END IF;
  -- Nothing of the merged parent may stay behind at a branch the caller does not hold (messages,
  -- referrals given for a child elsewhere): refused, the owner merges it.
  IF public.app_merge_rows_elsewhere('guardian', m.id) THEN
    RAISE EXCEPTION 'the parents cannot be merged: other_branch_rows'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'guardian_merge_other_branch_rows';
  END IF;
  IF k.phone IS DISTINCT FROM m.phone AND p_choices ->> 'phone' IS NULL THEN
    RAISE EXCEPTION 'choose which phone to keep'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'guardian_merge_phone_choice';
  END IF;
  SELECT coalesce(array_agg(f ORDER BY o), ARRAY[]::text[]) INTO v_fields
    FROM unnest(c_fields) WITH ORDINALITY u(f, o) WHERE p_choices ->> f = 'merged';

  INSERT INTO public.record_merge (tenant_id, kind, branch_id, kept_guardian_id, merged_guardian_id,
                                   fields_from_merged, merged_by, merge_xact)
  VALUES (v_tenant, 'guardian', NULL, k.id, m.id, v_fields, v_user, pg_catalog.pg_current_xact_id())
  RETURNING id INTO v_merge;

  -- Child links: a child of both keeps the kept parent's link, primary when either link was.
  WITH d AS (
    DELETE FROM public.student_guardian mg
     WHERE mg.tenant_id = v_tenant AND mg.guardian_id = m.id
       AND EXISTS (SELECT 1 FROM public.student_guardian kg
                    WHERE kg.tenant_id = v_tenant AND kg.guardian_id = k.id AND kg.student_id = mg.student_id)
    RETURNING mg.student_id, mg.is_primary)
  SELECT coalesce(array_agg(d.student_id) FILTER (WHERE d.is_primary), ARRAY[]::uuid[]) INTO v_primary FROM d;
  UPDATE public.student_guardian kg SET is_primary = true
   WHERE kg.tenant_id = v_tenant AND kg.guardian_id = k.id AND kg.student_id = ANY (v_primary) AND NOT kg.is_primary;
  UPDATE public.student_guardian g SET guardian_id = k.id WHERE g.tenant_id = v_tenant AND g.guardian_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('student_guardian', v_n);

  UPDATE public.consent_record r SET guardian_id = k.id WHERE r.tenant_id = v_tenant AND r.guardian_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('consent_record', v_n);

  -- Portal account.
  SELECT a.id INTO v_k_account FROM public.portal_account a WHERE a.tenant_id = v_tenant AND a.guardian_id = k.id;
  SELECT a.id INTO v_m_account FROM public.portal_account a WHERE a.tenant_id = v_tenant AND a.guardian_id = m.id;
  IF v_m_account IS NOT NULL THEN
    IF v_k_account IS NULL THEN
      UPDATE public.portal_account a SET guardian_id = k.id, version = a.version + 1
       WHERE a.tenant_id = v_tenant AND a.id = v_m_account;
      v_moved := v_moved || jsonb_build_object('portal_account', 1);
    ELSE
      INSERT INTO public.portal_account_student (tenant_id, portal_account_id, student_id)
      SELECT v_tenant, v_k_account, l.student_id
        FROM public.portal_account_student l
       WHERE l.tenant_id = v_tenant AND l.portal_account_id = v_m_account
      ON CONFLICT DO NOTHING;
      DELETE FROM public.portal_account_student l WHERE l.tenant_id = v_tenant AND l.portal_account_id = v_m_account;
      UPDATE public.portal_account a SET status = 'disabled', phone = NULL, version = a.version + 1
       WHERE a.tenant_id = v_tenant AND a.id = v_m_account;
      v_moved := v_moved || jsonb_build_object('portal_account', 0);
    END IF;
  END IF;

  UPDATE public.message x SET guardian_id = k.id
   WHERE x.tenant_id = v_tenant AND x.guardian_id = m.id
     AND NOT EXISTS (SELECT 1 FROM public.message o
                      WHERE o.tenant_id = v_tenant AND o.guardian_id = k.id
                        AND o.related_type IS NOT DISTINCT FROM x.related_type
                        AND o.related_id IS NOT DISTINCT FROM x.related_id
                        AND o.message_type IS NOT DISTINCT FROM x.message_type
                        AND o.occasion IS NOT DISTINCT FROM x.occasion
                        AND o.recipient_kind IS NOT DISTINCT FROM x.recipient_kind
                        AND o.student_id IS NOT DISTINCT FROM x.student_id);
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('message', v_n);
  UPDATE public.absence_conversation x SET guardian_id = k.id WHERE x.tenant_id = v_tenant AND x.guardian_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('absence_conversation', v_n);
  UPDATE public.inbound_message x SET matched_guardian_id = k.id WHERE x.tenant_id = v_tenant AND x.matched_guardian_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('inbound_message', v_n);
  UPDATE public.referral x SET referring_guardian_id = k.id WHERE x.tenant_id = v_tenant AND x.referring_guardian_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_moved := v_moved || jsonb_build_object('referral', v_n);

  -- The merged parent first (its phone freed), then the kept one takes the chosen values.
  UPDATE public.guardian g
     SET merged_into_id = k.id, merged_at = pg_catalog.now(), phone = NULL, version = g.version + 1
   WHERE g.tenant_id = v_tenant AND g.id = m.id;
  UPDATE public.guardian g
     SET full_name = CASE WHEN 'full_name' = ANY (v_fields) THEN m.full_name ELSE g.full_name END,
         phone = CASE WHEN 'phone' = ANY (v_fields) THEN m.phone ELSE g.phone END,
         email = CASE WHEN 'email' = ANY (v_fields) THEN m.email ELSE g.email END,
         version = g.version + 1
   WHERE g.tenant_id = v_tenant AND g.id = k.id;

  UPDATE public.record_merge r SET moved = v_moved WHERE r.tenant_id = v_tenant AND r.id = v_merge;
  RETURN QUERY SELECT v_merge, v_fields, v_moved;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_merge_parents(uuid, uuid, integer, integer, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_merge_parents(uuid, uuid, integer, integer, jsonb) TO iem_app;

