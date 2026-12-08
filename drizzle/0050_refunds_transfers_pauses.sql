CREATE TABLE "follow_up_task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assigned_user_id" uuid,
	"due_on" date NOT NULL,
	"overdue_since" date,
	"outcome" text,
	"outcome_at" timestamp with time zone,
	"outcome_by" uuid,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follow_up_task_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "follow_up_task_kind_check" CHECK ("follow_up_task"."kind" in ('overdue', 'renewal')),
	CONSTRAINT "follow_up_task_status_check" CHECK ("follow_up_task"."status" in ('open', 'done', 'closed')),
	CONSTRAINT "follow_up_task_overdue_since_check" CHECK (("follow_up_task"."kind" = 'overdue') = ("follow_up_task"."overdue_since" is not null)),
	CONSTRAINT "follow_up_task_outcome_check" CHECK ("follow_up_task"."outcome" is null or ("follow_up_task"."outcome" = btrim("follow_up_task"."outcome") and char_length("follow_up_task"."outcome") between 1 and 1000)),
	CONSTRAINT "follow_up_task_done_check" CHECK (("follow_up_task"."status" = 'done') = ("follow_up_task"."done_at" is not null)),
	CONSTRAINT "follow_up_task_closed_check" CHECK (("follow_up_task"."status" = 'closed') = ("follow_up_task"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "pause" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"reason" text NOT NULL,
	"sessions_frozen" smallint,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pause_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pause_dates_check" CHECK ("pause"."ends_on" >= "pause"."starts_on"),
	CONSTRAINT "pause_reason_check" CHECK ("pause"."reason" = btrim("pause"."reason") and char_length("pause"."reason") between 1 and 500),
	CONSTRAINT "pause_sessions_frozen_check" CHECK ("pause"."sessions_frozen" is null or "pause"."sessions_frozen" >= 0),
	CONSTRAINT "pause_status_check" CHECK ("pause"."status" in ('active', 'cancelled')),
	CONSTRAINT "pause_cancelled_check" CHECK (("pause"."status" = 'cancelled') = ("pause"."cancelled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "refund" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"amount_vnd" bigint NOT NULL,
	"price_released_vnd" bigint DEFAULT 0 NOT NULL,
	"sessions_returned" smallint,
	"ends_enrolment" boolean DEFAULT false NOT NULL,
	"effective_on" date NOT NULL,
	"reason" text NOT NULL,
	"method" text,
	"paid_at" timestamp with time zone,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"idempotency_key" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "refund_tenant_id_id_branch_id_key" UNIQUE("tenant_id","id","branch_id"),
	CONSTRAINT "refund_tenant_idempotency_key_key" UNIQUE("tenant_id","idempotency_key"),
	CONSTRAINT "refund_status_check" CHECK ("refund"."status" in ('requested', 'approved', 'rejected')),
	CONSTRAINT "refund_amount_vnd_check" CHECK ("refund"."amount_vnd" >= 0 and "refund"."amount_vnd" < 1000000000000),
	CONSTRAINT "refund_price_released_vnd_check" CHECK ("refund"."price_released_vnd" >= 0 and "refund"."price_released_vnd" < 1000000000000),
	CONSTRAINT "refund_effect_check" CHECK ("refund"."amount_vnd" > 0 or "refund"."price_released_vnd" > 0 or "refund"."ends_enrolment"),
	CONSTRAINT "refund_sessions_returned_check" CHECK ("refund"."sessions_returned" is null or "refund"."sessions_returned" >= 0),
	CONSTRAINT "refund_reason_check" CHECK ("refund"."reason" = btrim("refund"."reason") and char_length("refund"."reason") between 1 and 500),
	CONSTRAINT "refund_decision_note_check" CHECK ("refund"."decision_note" is null or ("refund"."decision_note" = btrim("refund"."decision_note") and char_length("refund"."decision_note") between 1 and 500)),
	CONSTRAINT "refund_method_check" CHECK ("refund"."method" is null or "refund"."method" in ('cash', 'bank_transfer', 'card', 'other')),
	CONSTRAINT "refund_paid_at_check" CHECK ("refund"."paid_at" is null or "refund"."paid_at" >= '2000-01-01 00:00:00+00'::timestamptz),
	CONSTRAINT "refund_decision_check" CHECK (("refund"."status" = 'requested' and "refund"."decided_by" is null and "refund"."decided_at" is null)
          or ("refund"."status" <> 'requested' and "refund"."decided_by" is not null and "refund"."decided_at" is not null)),
	CONSTRAINT "refund_approved_check" CHECK ("refund"."status" <> 'approved' or ("refund"."method" is not null and "refund"."paid_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "transfer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"to_branch_id" uuid NOT NULL,
	"from_enrolment_id" uuid NOT NULL,
	"to_enrolment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"transfer_on" date NOT NULL,
	"sessions_carried" smallint,
	"reason" text,
	"created_by" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfer_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "transfer_tenant_from_enrolment_key" UNIQUE("tenant_id","from_enrolment_id"),
	CONSTRAINT "transfer_tenant_to_enrolment_key" UNIQUE("tenant_id","to_enrolment_id"),
	CONSTRAINT "transfer_tenant_idempotency_key_key" UNIQUE("tenant_id","idempotency_key"),
	CONSTRAINT "transfer_kind_check" CHECK ("transfer"."kind" in ('course', 'branch')),
	CONSTRAINT "transfer_kind_branch_check" CHECK (("transfer"."kind" = 'branch') = ("transfer"."to_branch_id" <> "transfer"."branch_id")),
	CONSTRAINT "transfer_enrolments_check" CHECK ("transfer"."from_enrolment_id" <> "transfer"."to_enrolment_id"),
	CONSTRAINT "transfer_sessions_carried_check" CHECK ("transfer"."sessions_carried" is null or "transfer"."sessions_carried" >= 0),
	CONSTRAINT "transfer_reason_check" CHECK ("transfer"."reason" is null or ("transfer"."reason" = btrim("transfer"."reason") and char_length("transfer"."reason") between 1 and 500))
);
--> statement-breakpoint
CREATE TABLE "transfer_amount" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount_vnd" bigint NOT NULL,
	"price_released_vnd" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfer_amount_tenant_transfer_direction_key" UNIQUE("tenant_id","transfer_id","direction"),
	CONSTRAINT "transfer_amount_direction_check" CHECK ("transfer_amount"."direction" in ('out', 'in')),
	CONSTRAINT "transfer_amount_amount_vnd_check" CHECK ("transfer_amount"."amount_vnd" >= 0 and "transfer_amount"."amount_vnd" < 1000000000000),
	CONSTRAINT "transfer_amount_price_released_vnd_check" CHECK ("transfer_amount"."price_released_vnd" >= 0 and "transfer_amount"."price_released_vnd" < 1000000000000 and ("transfer_amount"."direction" = 'out' or "transfer_amount"."price_released_vnd" = 0))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "commission_accrual_job" DROP CONSTRAINT "commission_accrual_job_event_check";--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ALTER COLUMN "payment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD COLUMN "refund_id" uuid;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id","student_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_assigned_user_fk" FOREIGN KEY ("tenant_id","assigned_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_outcome_by_fk" FOREIGN KEY ("tenant_id","outcome_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_done_by_fk" FOREIGN KEY ("tenant_id","done_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pause" ADD CONSTRAINT "pause_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pause" ADD CONSTRAINT "pause_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pause" ADD CONSTRAINT "pause_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pause" ADD CONSTRAINT "pause_cancelled_by_fk" FOREIGN KEY ("tenant_id","cancelled_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_requested_by_fk" FOREIGN KEY ("tenant_id","requested_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer" ADD CONSTRAINT "transfer_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer" ADD CONSTRAINT "transfer_from_enrolment_fk" FOREIGN KEY ("tenant_id","from_enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer" ADD CONSTRAINT "transfer_to_enrolment_fk" FOREIGN KEY ("tenant_id","to_enrolment_id","to_branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer" ADD CONSTRAINT "transfer_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_amount" ADD CONSTRAINT "transfer_amount_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_amount" ADD CONSTRAINT "transfer_amount_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id") REFERENCES "public"."transfer"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_amount" ADD CONSTRAINT "transfer_amount_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_enrolment_idx" ON "follow_up_task" USING btree ("tenant_id","enrolment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_task_tenant_enrolment_kind_open_key" ON "follow_up_task" USING btree ("tenant_id","enrolment_id","kind") WHERE "follow_up_task"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_task_tenant_enrolment_overdue_since_key" ON "follow_up_task" USING btree ("tenant_id","enrolment_id","overdue_since") WHERE "follow_up_task"."kind" = 'overdue' and "follow_up_task"."status" <> 'closed';--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_assigned_status_idx" ON "follow_up_task" USING btree ("tenant_id","assigned_user_id","status","due_on") WHERE "follow_up_task"."assigned_user_id" is not null;--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_branch_status_idx" ON "follow_up_task" USING btree ("tenant_id","branch_id","status","due_on");--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_outcome_by_idx" ON "follow_up_task" USING btree ("tenant_id","outcome_by") WHERE "follow_up_task"."outcome_by" is not null;--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_done_by_idx" ON "follow_up_task" USING btree ("tenant_id","done_by") WHERE "follow_up_task"."done_by" is not null;--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_created_by_idx" ON "follow_up_task" USING btree ("tenant_id","created_by") WHERE "follow_up_task"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "pause_tenant_enrolment_starts_on_idx" ON "pause" USING btree ("tenant_id","enrolment_id","starts_on");--> statement-breakpoint
CREATE INDEX "pause_tenant_branch_starts_on_idx" ON "pause" USING btree ("tenant_id","branch_id","starts_on") WHERE "pause"."status" = 'active';--> statement-breakpoint
CREATE INDEX "pause_tenant_created_by_idx" ON "pause" USING btree ("tenant_id","created_by") WHERE "pause"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "pause_tenant_cancelled_by_idx" ON "pause" USING btree ("tenant_id","cancelled_by") WHERE "pause"."cancelled_by" is not null;--> statement-breakpoint
CREATE INDEX "refund_tenant_enrolment_idx" ON "refund" USING btree ("tenant_id","enrolment_id");--> statement-breakpoint
CREATE INDEX "refund_tenant_branch_status_idx" ON "refund" USING btree ("tenant_id","branch_id","status");--> statement-breakpoint
CREATE INDEX "refund_tenant_branch_paid_at_idx" ON "refund" USING btree ("tenant_id","branch_id","paid_at") WHERE "refund"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "refund_tenant_requested_by_idx" ON "refund" USING btree ("tenant_id","requested_by");--> statement-breakpoint
CREATE INDEX "refund_tenant_decided_by_idx" ON "refund" USING btree ("tenant_id","decided_by") WHERE "refund"."decided_by" is not null;--> statement-breakpoint
CREATE INDEX "transfer_tenant_branch_transfer_on_idx" ON "transfer" USING btree ("tenant_id","branch_id","transfer_on");--> statement-breakpoint
CREATE INDEX "transfer_tenant_to_branch_idx" ON "transfer" USING btree ("tenant_id","to_branch_id");--> statement-breakpoint
CREATE INDEX "transfer_tenant_created_by_idx" ON "transfer" USING btree ("tenant_id","created_by");--> statement-breakpoint
CREATE INDEX "transfer_amount_tenant_enrolment_idx" ON "transfer_amount" USING btree ("tenant_id","enrolment_id");--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_refund_fk" FOREIGN KEY ("tenant_id","refund_id","branch_id") REFERENCES "public"."refund"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_tenant_refund_event_key" UNIQUE("tenant_id","refund_id","event");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed'));--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_subject_check" CHECK (("commission_accrual_job"."event" = 'refund_recorded' and "commission_accrual_job"."refund_id" is not null and "commission_accrual_job"."payment_id" is null)
          or ("commission_accrual_job"."event" <> 'refund_recorded' and "commission_accrual_job"."payment_id" is not null and "commission_accrual_job"."refund_id" is null));--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_event_check" CHECK ("commission_accrual_job"."event" in ('payment_recorded', 'payment_voided', 'refund_recorded'));--> statement-breakpoint

-- ============================================================================================
-- Hand-written below (issue #114, schema v4 part 1). architecture.md §4, "Migrated: refunds,
-- transfers, pauses and follow-up tasks"; ADR 0006 §2 (amended). Rollback:
-- drizzle/down/0050_refunds_transfers_pauses.sql (refuses while any refund, transfer, pause or
-- follow-up task, a refund commission request or an audit entry of the new actions exists).
--
-- Money rule (one definition, app_enrolment_money_rows): for an enrolment,
--   paid     = payments not voided - approved refunds - money carried out + money carried in
--   released = price released by approved refunds + price released by transfers out
--   due      = agreed price - released                  (NULL without a price)
--   balance  = due - paid                               (negative = credit)
-- app_tuition_status, the ledger, the allocation, the overpayment checks of app_record_payment /
-- app_correct_payment and the "paid now" check of app_replace_payment_schedule all use it.
-- Allocation: the paid money fills instalments oldest first (0038); the released value is taken
-- off the LATEST instalments (a returned session is never the one already paid for).
-- ============================================================================================

-- ===== 1. Row security and grants of the new tables ===========================================
-- refund and transfer_amount: restricted as whole tables (tuition family, ADR 0006 §2). The app
-- role reads them (restricted_tuition_select, TO iem_app) and never writes them: the only writers
-- are the SECURITY DEFINER functions below, which are bound by the INSERT/UPDATE policies in the
-- caller's context (none of those is TO iem_app). The owner role (definers) also reads them for
-- the anonymous portal actor and the system actor (restricted_tuition_owner_select): the portal
-- definers filter to the account's own children, the overdue job reads overdue amounts only.
ALTER TABLE "refund" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "refund" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON refund
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON refund AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON refund AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system'));
--> statement-breakpoint
CREATE POLICY refund_portal_read ON refund FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY restricted_tuition_insert ON refund AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_update ON refund AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_tuition(branch_id)) WITH CHECK (app_can_write_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY append_only_delete ON refund AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT ON refund TO iem_app;
--> statement-breakpoint
ALTER TABLE "transfer_amount" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "transfer_amount" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON transfer_amount
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON transfer_amount AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON transfer_amount AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system'));
--> statement-breakpoint
CREATE POLICY transfer_amount_portal_read ON transfer_amount FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY restricted_tuition_insert ON transfer_amount AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY append_only_update ON transfer_amount AS RESTRICTIVE FOR UPDATE USING (false);
--> statement-breakpoint
CREATE POLICY append_only_delete ON transfer_amount AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT ON transfer_amount TO iem_app;
--> statement-breakpoint
-- transfer: no money, readable by every staff role of the OLD enrolment's branch (teachers and HR
-- see why an enrolment ended). Written only by app_transfer_enrolment(): an owner or a branch
-- manager who also holds the new branch (restrictive INSERT, binds the definer). Append-only.
ALTER TABLE "transfer" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "transfer" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON transfer
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY transfer_insert ON transfer AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
              AND app_branch_allowed(to_branch_id));
--> statement-breakpoint
CREATE POLICY append_only_update ON transfer AS RESTRICTIVE FOR UPDATE USING (false);
--> statement-breakpoint
CREATE POLICY append_only_delete ON transfer AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT ON transfer TO iem_app;
--> statement-breakpoint
-- pause: no money. Read by the student-records roles (owner, branch manager, accountant, sales;
-- the reason may mention a family matter, so not teachers or HR); written by the owner and branch
-- managers of the branch (#123 roles). TO iem_app on the read rule, so roster definers are free
-- to consult pauses later.
ALTER TABLE "pause" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pause" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON pause
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY pause_select ON pause AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records());
--> statement-breakpoint
CREATE POLICY pause_insert ON pause AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_role() IN ('owner', 'branch_manager'), false));
--> statement-breakpoint
CREATE POLICY pause_update ON pause AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_role() IN ('owner', 'branch_manager'), false))
  WITH CHECK (coalesce(app_current_role() IN ('owner', 'branch_manager'), false));
--> statement-breakpoint
CREATE POLICY pause_delete ON pause AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON pause TO iem_app;
--> statement-breakpoint
GRANT UPDATE (ends_on, status, version, updated_at) ON pause TO iem_app;
--> statement-breakpoint
-- follow_up_task (#114 AC2): the tuition roles of the branch, sales only the tasks assigned to
-- them; the system actor (the daily overdue job) reads and writes every branch of its tenant.
-- HR, teachers, portal and anonymous contexts get nothing. Not TO iem_app: the sync definer is
-- bound by the same rules in its caller's context.
ALTER TABLE "follow_up_task" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "follow_up_task" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON follow_up_task
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE FUNCTION app_can_see_follow_up(p_branch_id uuid, p_assigned_user_id uuid, p_write boolean) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'system' AND public.app_branch_allowed(p_branch_id), false)
            OR coalesce(CASE WHEN p_write THEN public.app_can_write_tuition(p_branch_id)
                             ELSE public.app_can_read_tuition(p_branch_id) END
                        AND (public.app_current_role() <> 'sales' OR p_assigned_user_id = public.app_current_user_id()),
                        false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_see_follow_up(uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_see_follow_up(uuid, uuid, boolean) TO iem_app;
--> statement-breakpoint
CREATE POLICY follow_up_task_select ON follow_up_task AS RESTRICTIVE FOR SELECT
  USING (app_can_see_follow_up(branch_id, assigned_user_id, false));
--> statement-breakpoint
CREATE POLICY follow_up_task_insert ON follow_up_task AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_see_follow_up(branch_id, assigned_user_id, true));
--> statement-breakpoint
-- The app role inserts renewal tasks only (contract: staff INSERT is renewal only). Overdue
-- tasks come only from app_follow_up_overdue_sync (SECURITY DEFINER, runs as the owner role);
-- follow_up_task_guard says so first (follow_up_task_kind). A user may run the sync only as of
-- today in the tenant time zone (follow_up_sync_as_of), and an overdue task cannot be marked done
-- before its overdue_since (follow_up_task_not_yet_overdue), so no staff member can pre-empt the
-- job with an invented overdue_since or churn open tasks with a past date.
CREATE POLICY follow_up_task_app_insert ON follow_up_task AS RESTRICTIVE FOR INSERT TO iem_app
  WITH CHECK (kind = 'renewal');
--> statement-breakpoint
-- Who may hold a task at a branch: an active user of a tuition role (the roles that can see the
-- task, app_can_read_tuition) who works at the branch (the owner works at every branch). Used by
-- the sync to pick the assignee and by follow_up_task_guard for any assignment (no HR, teacher,
-- disabled or invited user, nor a user of another branch).
CREATE FUNCTION app_follow_up_assignable(p_user_id uuid, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM public.app_user u
                        WHERE u.tenant_id = public.app_current_tenant_id() AND u.id = p_user_id
                          AND u.status = 'active'
                          AND u.role IN ('owner', 'branch_manager', 'accountant', 'sales')
                          AND (u.role = 'owner'
                               OR EXISTS (SELECT 1 FROM public.user_branch ub
                                           WHERE ub.tenant_id = u.tenant_id AND ub.user_id = u.id
                                             AND ub.branch_id = p_branch_id))) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_follow_up_assignable(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_follow_up_assignable(uuid, uuid) TO iem_app;
--> statement-breakpoint
CREATE POLICY follow_up_task_update ON follow_up_task AS RESTRICTIVE FOR UPDATE
  USING (app_can_see_follow_up(branch_id, assigned_user_id, true))
  WITH CHECK (app_can_see_follow_up(branch_id, assigned_user_id, true));
--> statement-breakpoint
CREATE POLICY follow_up_task_delete ON follow_up_task AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON follow_up_task TO iem_app;
--> statement-breakpoint
GRANT UPDATE (assigned_user_id, due_on, status, outcome, version, updated_at) ON follow_up_task TO iem_app;
--> statement-breakpoint
CREATE TRIGGER pause_touch_updated_at BEFORE UPDATE ON pause
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER refund_touch_updated_at BEFORE UPDATE ON refund
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER follow_up_task_touch_updated_at BEFORE UPDATE ON follow_up_task
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 2. Owner-role reads of the existing tuition tables (portal and overdue job) =============
-- The definers below run as iem_owner, which is bound by FORCE RLS. As 0031 did for lesson
-- reports: the restrictive tuition SELECT policies become TO iem_app (unchanged expression), an
-- owner-role twin also admits the anonymous (portal) and system (overdue job) actors, and a
-- permissive *_portal_read TO iem_owner (current tenant, anonymous actor) passes the branch
-- policy, which the anonymous actor (no branches) never passes. The system actor holds every
-- branch, so it needs no permissive policy. The app role gains nothing.
DROP POLICY restricted_tuition_select ON enrolment_price;
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON enrolment_price AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON enrolment_price AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system'));
--> statement-breakpoint
CREATE POLICY enrolment_price_portal_read ON enrolment_price FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
DROP POLICY restricted_tuition_select ON payment;
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON payment AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON payment AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system'));
--> statement-breakpoint
CREATE POLICY payment_portal_read ON payment FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
DROP POLICY restricted_tuition_select ON payment_schedule;
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON payment_schedule AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON payment_schedule AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system'));
--> statement-breakpoint
CREATE POLICY payment_schedule_portal_read ON payment_schedule FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
DROP POLICY restricted_tuition_select ON receipt;
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON receipt AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON receipt AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() IN ('anonymous', 'system'));
--> statement-breakpoint
CREATE POLICY receipt_portal_read ON receipt FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint
-- enrolment has no restrictive SELECT policy (every staff role of the branch reads it); only the
-- anonymous actor's missing branch keeps the portal definers out.
CREATE POLICY enrolment_portal_read ON enrolment FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint

-- ===== 3. The money rule =======================================================================
-- Readers called from a definer as the portal (anonymous) or the overdue job (system) pass the
-- explicit tuition check of the invoker readers below only as the owner role, i.e. only inside a
-- SECURITY DEFINER function; the app role never does. A definer running in those contexts that
-- calls a tuition reader must filter the result itself (the portal ones: the account's own
-- children; app_follow_up_overdue_sync: ids and overdue amounts, never returned to anyone).
CREATE FUNCTION app_tuition_definer_read() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT current_user = 'iem_owner'
               AND coalesce(public.app_current_actor_type() IN ('anonymous', 'system'), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_tuition_definer_read() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tuition_definer_read() TO iem_app;
--> statement-breakpoint
-- One row per readable enrolment (tenant, branches, tuition read). Internal reader (EXECUTE for
-- iem_app because invoker readers call it; same row security), uncapped.
CREATE FUNCTION app_enrolment_money_rows(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, payments_vnd bigint,
                 refunded_vnd bigint, carried_out_vnd bigint, carried_in_vnd bigint, released_vnd bigint,
                 paid_vnd bigint, due_vnd bigint, balance_vnd bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT x.id, x.branch_id, x.price, x.payments, x.refunded, x.carried_out, x.carried_in, x.released,
         x.payments - x.refunded - x.carried_out + x.carried_in,
         x.price - x.released,
         x.price - x.released - (x.payments - x.refunded - x.carried_out + x.carried_in)
    FROM (SELECT e.id, e.branch_id, pr.agreed_price_vnd AS price,
                 coalesce(pd.amount, 0)::bigint AS payments,
                 coalesce(rf.amount, 0)::bigint AS refunded,
                 coalesce(tr.out_amount, 0)::bigint AS carried_out,
                 coalesce(tr.in_amount, 0)::bigint AS carried_in,
                 (coalesce(rf.released, 0) + coalesce(tr.released, 0))::bigint AS released
            FROM public.enrolment e
            LEFT JOIN (SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
                         FROM public.enrolment_price ep
                        WHERE ep.tenant_id = public.app_current_tenant_id()
                          AND ep.enrolment_id = ANY (p_enrolment_ids)
                        ORDER BY ep.enrolment_id, ep.revision DESC) pr ON pr.enrolment_id = e.id
            LEFT JOIN (SELECT p.enrolment_id, pg_catalog.sum(p.amount_vnd) AS amount
                         FROM public.payment p
                        WHERE p.tenant_id = public.app_current_tenant_id()
                          AND p.enrolment_id = ANY (p_enrolment_ids)
                          AND p.voided_at IS NULL
                        GROUP BY p.enrolment_id) pd ON pd.enrolment_id = e.id
            LEFT JOIN (SELECT r.enrolment_id, pg_catalog.sum(r.amount_vnd) AS amount,
                              pg_catalog.sum(r.price_released_vnd) AS released
                         FROM public.refund r
                        WHERE r.tenant_id = public.app_current_tenant_id()
                          AND r.enrolment_id = ANY (p_enrolment_ids)
                          AND r.status = 'approved'
                        GROUP BY r.enrolment_id) rf ON rf.enrolment_id = e.id
            LEFT JOIN (SELECT ta.enrolment_id,
                              pg_catalog.sum(ta.amount_vnd) FILTER (WHERE ta.direction = 'out') AS out_amount,
                              pg_catalog.sum(ta.amount_vnd) FILTER (WHERE ta.direction = 'in') AS in_amount,
                              pg_catalog.sum(ta.price_released_vnd) AS released
                         FROM public.transfer_amount ta
                        WHERE ta.tenant_id = public.app_current_tenant_id()
                          AND ta.enrolment_id = ANY (p_enrolment_ids)
                        GROUP BY ta.enrolment_id) tr ON tr.enrolment_id = e.id
           WHERE e.tenant_id = public.app_current_tenant_id()
             AND e.id = ANY (p_enrolment_ids)
             AND (public.app_can_read_tuition(e.branch_id) OR public.app_tuition_definer_read())) x
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_money_rows(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_money_rows(uuid[]) TO iem_app;
--> statement-breakpoint
-- Public, capped (1000 ids, like app_tuition_status): the full breakdown for screens (#121 refund
-- form: paid, used; #122 transfer form: value carried; #124 earned tuition).
CREATE FUNCTION app_tuition_breakdown(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, payments_vnd bigint,
                 refunded_vnd bigint, carried_out_vnd bigint, carried_in_vnd bigint, released_vnd bigint,
                 paid_vnd bigint, due_vnd bigint, balance_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT m.enrolment_id, m.branch_id, m.agreed_price_vnd, m.payments_vnd, m.refunded_vnd, m.carried_out_vnd,
         m.carried_in_vnd, m.released_vnd, m.paid_vnd, m.due_vnd, m.balance_vnd
    FROM public.app_enrolment_money_rows(p_enrolment_ids) m
   ORDER BY m.enrolment_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_tuition_breakdown(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tuition_breakdown(uuid[]) TO iem_app;
--> statement-breakpoint
-- Same signature as 0044: agreed price, paid (now net), balance (due - paid), status against what
-- is owed. Identical results for enrolments without refunds or transfers.
CREATE OR REPLACE FUNCTION app_tuition_status_rows(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, paid_vnd bigint,
                 balance_vnd bigint, status text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT m.enrolment_id, m.branch_id, m.agreed_price_vnd, m.paid_vnd, m.balance_vnd,
         CASE WHEN m.agreed_price_vnd IS NULL THEN 'no_price'
              WHEN m.paid_vnd >= m.due_vnd THEN 'paid'
              WHEN m.paid_vnd > 0 THEN 'partly_paid'
              ELSE 'unpaid' END
    FROM public.app_enrolment_money_rows(p_enrolment_ids) m
$$;
--> statement-breakpoint
-- Allocation with the released value (new last column released_vnd): paid money fills the
-- instalments oldest first, released value is taken off the latest ones. paid_vnd never exceeds
-- amount - released; status 'paid' when paid + released cover the instalment.
DROP FUNCTION app_payment_allocation(uuid[]);
--> statement-breakpoint
DROP FUNCTION app_payment_allocation_rows(uuid[]);
--> statement-breakpoint
CREATE FUNCTION app_payment_allocation_rows(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, payment_schedule_id uuid, sequence smallint, due_date date,
                 amount_vnd bigint, paid_vnd bigint, status text, released_vnd bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT a.enrolment_id, a.id, a.sequence, a.due_date, a.amount_vnd,
         LEAST(a.paid, a.amount_vnd - a.released)::bigint,
         CASE WHEN a.paid + a.released >= a.amount_vnd THEN 'paid'
              WHEN a.paid > 0 THEN 'partly_paid'
              ELSE 'unpaid' END,
         a.released
    FROM (SELECT s.enrolment_id, s.id, s.sequence, s.due_date, s.amount_vnd,
                 public.app_payment_allocated(coalesce(m.paid_vnd, 0)::bigint, s.earlier, s.amount_vnd) AS paid,
                 public.app_payment_allocated(coalesce(m.released_vnd, 0)::bigint,
                                              s.total - s.earlier - s.amount_vnd, s.amount_vnd) AS released
            FROM (SELECT s.enrolment_id, s.id, s.sequence, s.due_date, s.amount_vnd,
                         coalesce(pg_catalog.sum(s.amount_vnd) OVER (
                           PARTITION BY s.enrolment_id ORDER BY s.sequence, s.id
                           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::bigint AS earlier,
                         pg_catalog.sum(s.amount_vnd) OVER (PARTITION BY s.enrolment_id)::bigint AS total
                    FROM public.enrolment e
                    JOIN public.payment_schedule s
                      ON s.tenant_id = e.tenant_id AND s.enrolment_id = e.id AND s.status = 'due'
                   WHERE e.tenant_id = public.app_current_tenant_id()
                     AND e.id = ANY (p_enrolment_ids)
                     AND (public.app_can_read_tuition(e.branch_id) OR public.app_tuition_definer_read())) s
            LEFT JOIN public.app_enrolment_money_rows(p_enrolment_ids) m ON m.enrolment_id = s.enrolment_id) a
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_payment_allocation_rows(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_payment_allocation_rows(uuid[]) TO iem_app;
--> statement-breakpoint
CREATE FUNCTION app_payment_allocation(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, payment_schedule_id uuid, sequence smallint, due_date date,
                 amount_vnd bigint, paid_vnd bigint, status text, released_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT a.enrolment_id, a.payment_schedule_id, a.sequence, a.due_date, a.amount_vnd, a.paid_vnd, a.status,
         a.released_vnd
    FROM public.app_payment_allocation_rows(p_enrolment_ids) a
   ORDER BY a.enrolment_id, a.sequence;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_payment_allocation(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_payment_allocation(uuid[]) TO iem_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_enrolment_next_due(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, due_date date, open_vnd bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT DISTINCT ON (a.enrolment_id) a.enrolment_id, a.due_date, a.amount_vnd - a.paid_vnd - a.released_vnd
    FROM public.app_payment_allocation_rows(p_enrolment_ids) a
   WHERE a.status <> 'paid'
   ORDER BY a.enrolment_id, a.sequence
$$;
--> statement-breakpoint
-- Overdue (#118 AC1, defaults row 4): an instalment of an ACTIVE enrolment that is not covered
-- (status not 'paid') and whose due date plus the grace days (payments.overdue_grace_days) is
-- before p_as_of (a calendar date in the tenant's time zone; NULL = today there). Per enrolment:
-- the open amount of its overdue instalments, the oldest such due date and the days since it
-- (counted from the due date, not from the end of the grace period). Enrolments with nothing
-- overdue are absent. Internal reader (EXECUTE for iem_app, same row security).
CREATE FUNCTION app_tuition_overdue_rows(p_enrolment_ids uuid[], p_as_of date)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, overdue_vnd bigint, overdue_since date,
                 days_overdue integer, instalment_count integer)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  WITH k AS (
    SELECT coalesce(p_as_of, (pg_catalog.now() AT TIME ZONE t.time_zone)::date) AS as_of,
           public.app_setting_int('payments.overdue_grace_days', 3, 0, 60) AS grace
      FROM public.tenant t WHERE t.id = public.app_current_tenant_id()
  )
  SELECT a.enrolment_id, e.branch_id,
         pg_catalog.sum(a.amount_vnd - a.paid_vnd - a.released_vnd)::bigint,
         pg_catalog.min(a.due_date),
         (pg_catalog.min(k.as_of) - pg_catalog.min(a.due_date))::integer,
         pg_catalog.count(*)::integer
    FROM public.app_payment_allocation_rows(p_enrolment_ids) a
    CROSS JOIN k
    JOIN public.enrolment e ON e.tenant_id = public.app_current_tenant_id() AND e.id = a.enrolment_id
   WHERE e.status = 'active'
     AND a.status <> 'paid'
     AND a.due_date + k.grace < k.as_of
   GROUP BY a.enrolment_id, e.branch_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_tuition_overdue_rows(uuid[], date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tuition_overdue_rows(uuid[], date) TO iem_app;
--> statement-breakpoint
CREATE FUNCTION app_tuition_overdue(p_enrolment_ids uuid[], p_as_of date)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, overdue_vnd bigint, overdue_since date,
                 days_overdue integer, instalment_count integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT o.enrolment_id, o.branch_id, o.overdue_vnd, o.overdue_since, o.days_overdue, o.instalment_count
    FROM public.app_tuition_overdue_rows(p_enrolment_ids, p_as_of) o
   ORDER BY o.enrolment_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_tuition_overdue(uuid[], date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tuition_overdue(uuid[], date) TO iem_app;
--> statement-breakpoint

-- ===== 4. Settings read by SQL (registered in src/lib/settings/registry.ts, ADR 0013) ===========
-- refunds.approval_required: JSON boolean, default true (#121 AC2). Internal (no app EXECUTE).
CREATE FUNCTION app_refund_approval_required() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'refunds.approval_required';
  IF v_value IS NULL THEN
    RETURN true;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RAISE EXCEPTION 'tenant setting refunds.approval_required must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_refund_approval_required() FROM PUBLIC;
--> statement-breakpoint
-- refunds.allow_self_approval: JSON boolean, default false (defaults row 122): while approval is
-- required, the requester may not approve their own refund. Internal (no app EXECUTE).
CREATE FUNCTION app_refund_allow_self_approval() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'refunds.allow_self_approval';
  IF v_value IS NULL THEN
    RETURN false;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RAISE EXCEPTION 'tenant setting refunds.allow_self_approval must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_refund_allow_self_approval() FROM PUBLIC;
--> statement-breakpoint
-- portal.students_see_payments: JSON boolean, default true (defaults row 31: shown unless the
-- center turns it off). Internal (no app EXECUTE).
CREATE FUNCTION app_portal_students_see_payments() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'portal.students_see_payments';
  IF v_value IS NULL THEN
    RETURN true;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RAISE EXCEPTION 'tenant setting portal.students_see_payments must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_students_see_payments() FROM PUBLIC;
--> statement-breakpoint

-- ===== 5. Rosters of an enrolment that ends in this transaction ================================
-- A refund that ends an enrolment may be recorded by an accountant (no approval required), who
-- does not plan classes (app_can_plan_schedule). The definers close the roster places
-- themselves, so the owner-role twins of the class_enrolment write policies also admit a place
-- whose enrolment was set to a non-active status by the current transaction at a branch where
-- the caller writes tuition, and only to close it (left_on set) or remove it. The app role is
-- unchanged (TO iem_app, same expressions).
CREATE FUNCTION app_enrolment_ended_here(p_enrolment_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM public.enrolment e
                        WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_enrolment_id
                          AND e.status <> 'active' AND public.app_xact_wrote(e.last_write_xact)
                          AND public.app_can_write_tuition(e.branch_id)) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_ended_here(uuid) FROM PUBLIC;
--> statement-breakpoint
DROP POLICY class_enrolment_plan_update ON class_enrolment;
--> statement-breakpoint
CREATE POLICY class_enrolment_plan_update ON class_enrolment AS RESTRICTIVE FOR UPDATE TO iem_app
  USING (app_can_plan_schedule()) WITH CHECK (app_can_plan_schedule());
--> statement-breakpoint
CREATE POLICY class_enrolment_owner_update ON class_enrolment AS RESTRICTIVE FOR UPDATE TO iem_owner
  USING (app_can_plan_schedule() OR app_enrolment_ended_here(enrolment_id))
  WITH CHECK (app_can_plan_schedule() OR (left_on IS NOT NULL AND app_enrolment_ended_here(enrolment_id)));
--> statement-breakpoint
DROP POLICY class_enrolment_plan_delete ON class_enrolment;
--> statement-breakpoint
CREATE POLICY class_enrolment_plan_delete ON class_enrolment AS RESTRICTIVE FOR DELETE TO iem_app
  USING (app_can_plan_schedule());
--> statement-breakpoint
CREATE POLICY class_enrolment_owner_delete ON class_enrolment AS RESTRICTIVE FOR DELETE TO iem_owner
  USING (app_can_plan_schedule() OR app_enrolment_ended_here(enrolment_id));
--> statement-breakpoint
-- Ends an enrolment from p_from (its first day no longer covered): status 'finished', end date the
-- day before (never before the start date), roster places left the day before; places that start
-- on or after p_from are removed (a removal fails on attendance already taken, 23503). Returns the
-- number of places closed or removed. Internal (no app EXECUTE); the caller holds the enrolment
-- lock and has checked the rights.
CREATE FUNCTION app_enrolment_end(p_enrolment_id uuid, p_from date) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_closed integer;
  v_removed integer;
BEGIN
  UPDATE public.enrolment e
     SET status = 'finished', end_date = GREATEST(e.start_date, p_from - 1)
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  UPDATE public.class_enrolment ce
     SET left_on = p_from - 1
   WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = p_enrolment_id
     AND ce.joined_on < p_from AND (ce.left_on IS NULL OR ce.left_on >= p_from);
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  DELETE FROM public.class_enrolment ce
   WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = p_enrolment_id AND ce.joined_on >= p_from;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_closed + v_removed;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_end(uuid, date) FROM PUBLIC;
--> statement-breakpoint

-- ===== 6. Refunds (#121) =======================================================================
-- refund_guard: defence in depth under the definers (the app cannot write the table). New rows
-- are 'requested' by the signed-in caller; only requested -> approved | rejected afterwards, and
-- then only the decision columns change; money, enrolment, reason and request never change.
CREATE FUNCTION refund_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'requested';
    NEW.decided_by := NULL;
    NEW.decided_at := NULL;
    NEW.decision_note := NULL;
    NEW.requested_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.amount_vnd, NEW.price_released_vnd,
      NEW.sessions_returned, NEW.ends_enrolment, NEW.effective_on, NEW.reason, NEW.requested_by,
      NEW.idempotency_key, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.amount_vnd, OLD.price_released_vnd,
      OLD.sessions_returned, OLD.ends_enrolment, OLD.effective_on, OLD.reason, OLD.requested_by,
      OLD.idempotency_key, OLD.created_at) THEN
    RAISE EXCEPTION 'a refund''s amounts and request never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_immutable';
  END IF;
  IF OLD.status <> 'requested' OR NEW.status NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'a refund is decided once, from requested to approved or rejected'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_already_decided';
  END IF;
  NEW.decided_by := public.app_current_user_id();
  NEW.decided_at := pg_catalog.now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER refund_guard BEFORE INSERT OR UPDATE ON refund
  FOR EACH ROW EXECUTE FUNCTION refund_guard();
--> statement-breakpoint
-- Approves a requested refund (status, method, paid_at, note), checks the money under the
-- enrolment lock and applies the effects: the enrolment ends when the refund says so, and a
-- refund_recorded commission request is queued when money goes back. Internal (no app EXECUTE).
CREATE FUNCTION app_refund_approve(p_refund_id uuid, p_method text, p_paid_at timestamptz, p_note text)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_r public.refund%ROWTYPE;
  v_m record;
  v_status text;
BEGIN
  SELECT * INTO v_r FROM public.refund r WHERE r.tenant_id = v_tenant AND r.id = p_refund_id FOR UPDATE;
  IF p_method IS NULL OR p_paid_at IS NULL THEN
    RAISE EXCEPTION 'an approved refund needs the method and the date the money is paid back'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_approved_check';
  END IF;
  IF p_method NOT IN ('cash', 'bank_transfer', 'card', 'other') THEN
    RAISE EXCEPTION 'unknown refund method' USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_method_check';
  END IF;
  IF p_paid_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_paid_at > pg_catalog.now() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'the refund date must be from 2000 and not in the future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_paid_at_check';
  END IF;
  SELECT m.paid_vnd, m.due_vnd, m.agreed_price_vnd INTO v_m
    FROM public.app_enrolment_money_rows(ARRAY[v_r.enrolment_id]) m;
  IF v_r.amount_vnd > GREATEST(coalesce(v_m.paid_vnd, 0), 0) THEN
    RAISE EXCEPTION 'a refund cannot pay back more than was paid'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_amount_exceeds_paid',
            DETAIL = pg_catalog.format('paid_vnd=%s', coalesce(v_m.paid_vnd, 0));
  END IF;
  IF v_r.price_released_vnd > 0 AND (v_m.due_vnd IS NULL OR v_r.price_released_vnd > v_m.due_vnd) THEN
    RAISE EXCEPTION 'a refund cannot release more than is still owed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_release_exceeds_due',
            DETAIL = pg_catalog.format('due_vnd=%s', coalesce(v_m.due_vnd::text, ''));
  END IF;
  IF v_r.ends_enrolment THEN
    SELECT e.status INTO v_status FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.id = v_r.enrolment_id;
    IF v_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'only an active enrolment can be ended by a refund'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_enrolment_not_active';
    END IF;
  END IF;
  UPDATE public.refund r
     SET status = 'approved', method = p_method, paid_at = p_paid_at, decision_note = p_note
   WHERE r.tenant_id = v_tenant AND r.id = p_refund_id;
  IF v_r.ends_enrolment THEN
    PERFORM public.app_enrolment_end(v_r.enrolment_id, v_r.effective_on);
  END IF;
  IF v_r.amount_vnd > 0 THEN
    INSERT INTO public.commission_accrual_job (tenant_id, branch_id, refund_id, event)
    VALUES (v_tenant, v_r.branch_id, v_r.id, 'refund_recorded');
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_refund_approve(uuid, text, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint
-- app_request_refund (#121 AC1, AC2, AC5): a signed-in tuition role of the enrolment's branch
-- (owner, branch manager, accountant, sales: sales may only request) asks for a refund. When
-- refunds.approval_required is false, the caller's role is in refunds.record_roles and the
-- method and date are given, the refund is approved at once (status 'approved' returned);
-- otherwise it stays 'requested' and counts nowhere until app_decide_refund approves it.
-- Arguments: amount paid back (0 allowed when sessions are returned without money), price
-- released (value of the sessions returned, rule of #121 in TypeScript: defaults rows 11, 33),
-- sessions returned (NULL for courses sold by months), whether the enrolment ends, the first day
-- no longer covered, reason (1-500 after trim), proposed method and date, idempotency key.
CREATE FUNCTION app_request_refund(p_enrolment_id uuid, p_amount_vnd bigint, p_price_released_vnd bigint,
                                   p_sessions_returned integer, p_ends_enrolment boolean, p_effective_on date,
                                   p_reason text, p_method text, p_paid_at timestamptz, p_idempotency_key uuid)
  RETURNS TABLE (refund_id uuid, branch_id uuid, status text, replayed boolean, balance_vnd bigint)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_reason text := NULLIF(pg_catalog.btrim(p_reason), '');
  v_existing public.refund%ROWTYPE;
  v_branch uuid;
  v_status text;
  v_m record;
  v_refund uuid;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role IN ('owner', 'branch_manager', 'accountant', 'sales'), false) THEN
    RAISE EXCEPTION 'refunds are requested by signed-in tuition staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'refund_request_role';
  END IF;
  IF p_enrolment_id IS NULL OR p_amount_vnd IS NULL OR p_price_released_vnd IS NULL OR p_ends_enrolment IS NULL
     OR p_effective_on IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'enrolment, amounts, ends enrolment, effective date and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_amount_vnd_check';
  END IF;
  IF p_price_released_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the price released must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_price_released_vnd_check';
  END IF;
  IF p_amount_vnd = 0 AND p_price_released_vnd = 0 AND NOT p_ends_enrolment THEN
    RAISE EXCEPTION 'a refund pays money back, releases part of the price or ends the enrolment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_effect_check';
  END IF;
  IF p_sessions_returned NOT BETWEEN 0 AND 32767 THEN
    RAISE EXCEPTION 'sessions returned must be 0 or more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_sessions_returned_check';
  END IF;
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'a refund needs a reason of at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_reason_check';
  END IF;
  IF p_method IS NOT NULL AND p_method NOT IN ('cash', 'bank_transfer', 'card', 'other') THEN
    RAISE EXCEPTION 'unknown refund method' USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_method_check';
  END IF;
  IF p_paid_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_paid_at > pg_catalog.now() + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'the refund date must be from 2000 and not in the future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_paid_at_check';
  END IF;

  SELECT * INTO v_existing FROM public.refund r
   WHERE r.tenant_id = v_tenant AND r.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.enrolment_id, v_existing.amount_vnd, v_existing.price_released_vnd,
        v_existing.sessions_returned::integer, v_existing.ends_enrolment, v_existing.effective_on,
        v_existing.reason, v_existing.requested_by)
       IS NOT DISTINCT FROM (p_enrolment_id, p_amount_vnd, p_price_released_vnd, p_sessions_returned,
                             p_ends_enrolment, p_effective_on, v_reason, v_user) THEN
      RETURN QUERY SELECT v_existing.id, v_existing.branch_id, v_existing.status, true, m.balance_vnd
                     FROM (SELECT 1) x
                     LEFT JOIN public.app_enrolment_money_rows(ARRAY[v_existing.enrolment_id]) m ON true;
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another refund'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'refund_idempotency_mismatch';
  END IF;

  SELECT e.branch_id INTO v_branch FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment of a refund must exist in the caller''s branches'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'refund_enrolment_fk';
  END IF;
  IF NOT public.app_can_write_tuition(v_branch) THEN
    RAISE EXCEPTION 'this role may not request refunds at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'refund_request_role';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_enrolment_id::text, 0));

  SELECT e.status INTO v_status FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF p_ends_enrolment AND v_status <> 'active' THEN
    RAISE EXCEPTION 'only an active enrolment can be ended by a refund'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_enrolment_not_active';
  END IF;
  SELECT m.paid_vnd, m.due_vnd INTO v_m FROM public.app_enrolment_money_rows(ARRAY[p_enrolment_id]) m;
  IF p_amount_vnd > GREATEST(coalesce(v_m.paid_vnd, 0), 0) THEN
    RAISE EXCEPTION 'a refund cannot pay back more than was paid'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_amount_exceeds_paid',
            DETAIL = pg_catalog.format('paid_vnd=%s', coalesce(v_m.paid_vnd, 0));
  END IF;
  IF p_price_released_vnd > 0 AND (v_m.due_vnd IS NULL OR p_price_released_vnd > v_m.due_vnd) THEN
    RAISE EXCEPTION 'a refund cannot release more than is still owed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_release_exceeds_due',
            DETAIL = pg_catalog.format('due_vnd=%s', coalesce(v_m.due_vnd::text, ''));
  END IF;

  INSERT INTO public.refund (tenant_id, branch_id, enrolment_id, amount_vnd, price_released_vnd, sessions_returned,
                             ends_enrolment, effective_on, reason, method, paid_at, requested_by, idempotency_key)
  VALUES (v_tenant, v_branch, p_enrolment_id, p_amount_vnd, p_price_released_vnd, p_sessions_returned,
          p_ends_enrolment, p_effective_on, v_reason, p_method, p_paid_at, v_user, p_idempotency_key)
  RETURNING id INTO v_refund;

  IF p_method IS NOT NULL AND p_paid_at IS NOT NULL AND NOT public.app_refund_approval_required()
     AND v_role = ANY (public.app_payment_roles_setting('refunds.record_roles', ARRAY['owner', 'branch_manager', 'accountant'])) THEN
    PERFORM public.app_refund_approve(v_refund, p_method, p_paid_at, NULL);
    v_status := 'approved';
  ELSE
    v_status := 'requested';
  END IF;
  RETURN QUERY SELECT v_refund, v_branch, v_status, false, m.balance_vnd
                 FROM (SELECT 1) x
                 LEFT JOIN public.app_enrolment_money_rows(ARRAY[p_enrolment_id]) m ON true;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_request_refund(uuid, bigint, bigint, integer, boolean, date, text, text, timestamptz, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_request_refund(uuid, bigint, bigint, integer, boolean, date, text, text, timestamptz, uuid) TO iem_app;
--> statement-breakpoint
-- app_decide_refund (#121 AC2): approves (records) or rejects a requested refund. Who: a role in
-- refunds.approve_roles (default owner, branch manager) when refunds.approval_required is true,
-- else a role in refunds.record_roles (default owner, branch manager, accountant); tuition write
-- rights at the refund's branch. Approve: method and paid_at default to the proposed ones and are
-- then required; the money is checked again under the enrolment lock. While approval is required,
-- the requester does not approve their own refund unless refunds.allow_self_approval is true
-- (default false, defaults row 122; 42501 refund_self_approval); rejecting (withdrawing) their
-- own request is allowed. Reject: p_note required.
-- Not idempotent by key: a second decision gets refund_already_decided (the screen reloads).
CREATE FUNCTION app_decide_refund(p_refund_id uuid, p_approve boolean, p_method text, p_paid_at timestamptz,
                                  p_note text)
  RETURNS TABLE (refund_id uuid, enrolment_id uuid, branch_id uuid, status text, ends_enrolment boolean,
                 balance_vnd bigint)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_note text := NULLIF(pg_catalog.btrim(p_note), '');
  v_required boolean;
  v_r public.refund%ROWTYPE;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'refunds are decided by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'refund_decide_role';
  END IF;
  v_required := public.app_refund_approval_required();
  IF NOT coalesce(v_role = ANY (CASE WHEN v_required
                                     THEN public.app_payment_roles_setting('refunds.approve_roles', ARRAY['owner', 'branch_manager'])
                                     ELSE public.app_payment_roles_setting('refunds.record_roles', ARRAY['owner', 'branch_manager', 'accountant'])
                                END), false) THEN
    RAISE EXCEPTION 'this role may not decide refunds'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'refund_decide_role';
  END IF;
  IF p_refund_id IS NULL OR p_approve IS NULL THEN
    RAISE EXCEPTION 'refund and decision are required' USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF pg_catalog.char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'a note is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_decision_note_check';
  END IF;
  SELECT * INTO v_r FROM public.refund r WHERE r.tenant_id = v_tenant AND r.id = p_refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund not found' USING ERRCODE = 'no_data_found', CONSTRAINT = 'refund_not_found';
  END IF;
  IF NOT public.app_can_write_tuition(v_r.branch_id) THEN
    RAISE EXCEPTION 'this role may not decide refunds at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'refund_decide_role';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_r.enrolment_id::text, 0));
  SELECT * INTO v_r FROM public.refund r WHERE r.tenant_id = v_tenant AND r.id = p_refund_id FOR UPDATE;
  IF v_r.status <> 'requested' THEN
    RAISE EXCEPTION 'this refund was already decided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_already_decided';
  END IF;
  IF p_approve AND v_required AND v_r.requested_by = v_user AND NOT public.app_refund_allow_self_approval() THEN
    RAISE EXCEPTION 'a refund is approved by someone other than the person who requested it'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'refund_self_approval';
  END IF;
  IF p_approve THEN
    PERFORM public.app_refund_approve(p_refund_id, coalesce(p_method, v_r.method), coalesce(p_paid_at, v_r.paid_at), v_note);
  ELSE
    IF v_note IS NULL THEN
      RAISE EXCEPTION 'a rejection needs a reason'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'refund_decision_note_check';
    END IF;
    UPDATE public.refund r SET status = 'rejected', decision_note = v_note
     WHERE r.tenant_id = v_tenant AND r.id = p_refund_id;
  END IF;
  RETURN QUERY SELECT r.id, r.enrolment_id, r.branch_id, r.status, r.ends_enrolment, m.balance_vnd
                 FROM public.refund r
                 LEFT JOIN public.app_enrolment_money_rows(ARRAY[r.enrolment_id]) m ON true
                WHERE r.tenant_id = v_tenant AND r.id = p_refund_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_decide_refund(uuid, boolean, text, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_decide_refund(uuid, boolean, text, timestamptz, text) TO iem_app;
--> statement-breakpoint
-- commission_accrual_job_guard: as 0032, with refund_id immutable too.
CREATE OR REPLACE FUNCTION commission_accrual_job_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.processed_at := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.payment_id, NEW.refund_id, NEW.event, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.payment_id, OLD.refund_id, OLD.event, OLD.created_at) THEN
    RAISE EXCEPTION 'a commission accrual request only changes its status'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_accrual_job_immutable';
  END IF;
  IF OLD.status = 'done' AND NEW.status = 'pending' THEN
    RAISE EXCEPTION 'a done commission accrual request stays done'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_accrual_job_status_transition';
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'done' THEN
    NEW.processed_at := now();
  ELSE
    NEW.processed_at := OLD.processed_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- ===== 7. Transfers (#122, AC4 of #114) =========================================================
-- app_transfer_enrolment: in ONE transaction (the caller's), moves an active enrolment's
-- remaining value to a new enrolment of another course at the same branch, or of any course at
-- another branch (defaults row 39):
--   1. checks: signed-in owner or branch manager holding the old branch, and the new branch for a
--      branch transfer; the old enrolment is active; the course is active and offered at the new
--      branch; something changes (course or branch); money: carried <= paid, released <= due;
--   2. branch transfer: the student has no other active enrolment at the old branch, and moves to
--      the new branch (student.branch_id): staff of the old branch lose the student from then on,
--      while past enrolments, payments and refunds stay at the old branch where they were sold;
--   3. creates the new enrolment (active, manual, start date, sessions purchased: the course
--      length for courses sold by sessions when NULL, NULL for months) and its revision-1 price
--      (list price = the course's current fee at the new branch; agreed price = p_agreed_price_vnd or
--      that fee; enrolment_price_fee_guard applies defaults row 21: only the owner prices
--      differently or without a fee);
--   4. writes transfer + transfer_amount ('out' at the old branch, 'in' at the new one);
--   5. ends the old enrolment from p_transfer_on (finished, end date the day before, roster places
--      left the day before, later places removed: AC2 of #122).
-- Locks: the old enrolment's payment lock (0038), so payments, voids, refunds and schedule saves of
-- it wait; the student row FOR NO KEY UPDATE (as createEnrolment) so a concurrent enrolment of the
-- student waits. Idempotent by p_idempotency_key (same caller and input: the first result,
-- replayed = true). Commission: none (no new money; open question for #117).
CREATE FUNCTION app_transfer_enrolment(p_from_enrolment_id uuid, p_to_course_id uuid, p_to_branch_id uuid,
                                       p_transfer_on date, p_start_date date, p_sessions_purchased integer,
                                       p_agreed_price_vnd bigint, p_salesperson_user_id uuid,
                                       p_amount_carried_vnd bigint, p_price_released_vnd bigint,
                                       p_sessions_carried integer, p_reason text, p_idempotency_key uuid)
  RETURNS TABLE (transfer_id uuid, to_enrolment_id uuid, kind text, branch_id uuid, to_branch_id uuid,
                 replayed boolean, from_balance_vnd bigint, to_balance_vnd bigint)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_reason text := NULLIF(pg_catalog.btrim(p_reason), '');
  v_t public.transfer%ROWTYPE;
  v_e public.enrolment%ROWTYPE;
  v_to_branch uuid;
  v_kind text;
  v_student_branch uuid;
  v_course public.course%ROWTYPE;
  v_sessions integer;
  v_fee bigint;
  v_agreed bigint;
  v_m record;
  v_new uuid;
  v_transfer uuid;
  v_same boolean;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role IN ('owner', 'branch_manager'), false) THEN
    RAISE EXCEPTION 'transfers are made by the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'transfer_role';
  END IF;
  IF p_from_enrolment_id IS NULL OR p_to_course_id IS NULL OR p_transfer_on IS NULL OR p_start_date IS NULL
     OR p_amount_carried_vnd IS NULL OR p_price_released_vnd IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'enrolment, course, dates, amounts and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_carried_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount carried must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_amount_amount_vnd_check';
  END IF;
  IF p_price_released_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the price released must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_amount_price_released_vnd_check';
  END IF;
  IF p_agreed_price_vnd NOT BETWEEN 0 AND 999999999999 THEN
    RAISE EXCEPTION 'the agreed price must be 0 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_price_agreed_price_vnd_check';
  END IF;
  IF p_sessions_carried NOT BETWEEN 0 AND 32767 THEN
    RAISE EXCEPTION 'sessions carried must be 0 or more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_sessions_carried_check';
  END IF;
  IF p_sessions_purchased NOT BETWEEN 1 AND 32767 THEN
    RAISE EXCEPTION 'sessions purchased must be 1 or more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_sessions_purchased_check';
  END IF;
  IF pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'a reason is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_reason_check';
  END IF;

  SELECT * INTO v_t FROM public.transfer t WHERE t.tenant_id = v_tenant AND t.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT (v_t.from_enrolment_id, v_t.transfer_on, v_t.sessions_carried::integer, v_t.reason, v_t.created_by,
            e.course_id, e.branch_id, e.start_date, o.amount_vnd, o.price_released_vnd)
           IS NOT DISTINCT FROM
           (p_from_enrolment_id, p_transfer_on, p_sessions_carried, v_reason, v_user,
            p_to_course_id, coalesce(p_to_branch_id, v_t.branch_id), p_start_date, p_amount_carried_vnd,
            p_price_released_vnd)
      INTO v_same
      FROM public.enrolment e
      LEFT JOIN public.transfer_amount o
        ON o.tenant_id = v_tenant AND o.transfer_id = v_t.id AND o.direction = 'out'
     WHERE e.tenant_id = v_tenant AND e.id = v_t.to_enrolment_id;
    IF coalesce(v_same, false) THEN
      RETURN QUERY SELECT v_t.id, v_t.to_enrolment_id, v_t.kind, v_t.branch_id, v_t.to_branch_id, true,
                          (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_t.from_enrolment_id]) m),
                          (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_t.to_enrolment_id]) m);
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another transfer'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'transfer_idempotency_mismatch';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_from_enrolment_id::text, 0));
  SELECT * INTO v_e FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_from_enrolment_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'enrolment not found' USING ERRCODE = 'no_data_found', CONSTRAINT = 'transfer_enrolment_not_found';
  END IF;
  v_to_branch := coalesce(p_to_branch_id, v_e.branch_id);
  v_kind := CASE WHEN v_to_branch = v_e.branch_id THEN 'course' ELSE 'branch' END;
  IF NOT public.app_branch_allowed(v_e.branch_id) OR NOT public.app_branch_allowed(v_to_branch) THEN
    RAISE EXCEPTION 'a transfer needs rights at both branches'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'transfer_role';
  END IF;
  IF v_e.status <> 'active' THEN
    RAISE EXCEPTION 'only an active enrolment can be transferred'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_enrolment_not_active';
  END IF;
  IF v_kind = 'course' AND p_to_course_id = v_e.course_id THEN
    RAISE EXCEPTION 'a transfer changes the course or the branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_unchanged';
  END IF;
  SELECT * INTO v_course FROM public.course c WHERE c.tenant_id = v_tenant AND c.id = p_to_course_id;
  IF NOT FOUND OR v_course.status <> 'active'
     OR NOT EXISTS (SELECT 1 FROM public.course_branch cb
                     WHERE cb.tenant_id = v_tenant AND cb.course_id = p_to_course_id AND cb.branch_id = v_to_branch) THEN
    RAISE EXCEPTION 'the course is not offered at the new branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_course_not_offered';
  END IF;
  IF v_course.billing_unit = 'sessions' THEN
    v_sessions := coalesce(p_sessions_purchased, v_course.session_count);
  ELSIF p_sessions_purchased IS NOT NULL THEN
    RAISE EXCEPTION 'courses sold by months have no sessions purchased'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_sessions_purchased_check';
  END IF;

  SELECT m.paid_vnd, m.due_vnd INTO v_m FROM public.app_enrolment_money_rows(ARRAY[p_from_enrolment_id]) m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this role may not transfer tuition at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'transfer_role';
  END IF;
  IF p_amount_carried_vnd > GREATEST(coalesce(v_m.paid_vnd, 0), 0) THEN
    RAISE EXCEPTION 'a transfer cannot carry more than was paid'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_carried_exceeds_paid',
            DETAIL = pg_catalog.format('paid_vnd=%s', coalesce(v_m.paid_vnd, 0));
  END IF;
  IF p_price_released_vnd > 0 AND (v_m.due_vnd IS NULL OR p_price_released_vnd > v_m.due_vnd) THEN
    RAISE EXCEPTION 'a transfer cannot release more than is still owed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_release_exceeds_due',
            DETAIL = pg_catalog.format('due_vnd=%s', coalesce(v_m.due_vnd::text, ''));
  END IF;

  SELECT s.branch_id INTO v_student_branch FROM public.student s
   WHERE s.tenant_id = v_tenant AND s.id = v_e.student_id FOR NO KEY UPDATE;
  IF v_student_branch IS DISTINCT FROM v_e.branch_id THEN
    RAISE EXCEPTION 'the student is no longer at this enrolment''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_student_branch';
  END IF;
  IF v_kind = 'branch' THEN
    IF EXISTS (SELECT 1 FROM public.enrolment o
                WHERE o.tenant_id = v_tenant AND o.student_id = v_e.student_id AND o.branch_id = v_e.branch_id
                  AND o.status = 'active' AND o.id <> v_e.id) THEN
      RAISE EXCEPTION 'the student has other active enrolments at this branch; transfer or end them first'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_other_active_enrolments';
    END IF;
    UPDATE public.student s SET branch_id = v_to_branch WHERE s.tenant_id = v_tenant AND s.id = v_e.student_id;
  END IF;

  INSERT INTO public.enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status,
                                salesperson_user_id, source)
  VALUES (v_tenant, v_to_branch, v_e.student_id, p_to_course_id, p_start_date, v_sessions, 'active',
          p_salesperson_user_id, 'manual')
  RETURNING id INTO v_new;
  SELECT f.fee_vnd INTO v_fee FROM public.course_fee f
   WHERE f.tenant_id = v_tenant AND f.course_id = p_to_course_id AND f.branch_id = v_to_branch;
  v_agreed := coalesce(p_agreed_price_vnd, v_fee);
  IF v_agreed IS NULL THEN
    RAISE EXCEPTION 'the course has no fee at the new branch; the owner gives the agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_price_required';
  END IF;
  INSERT INTO public.enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd,
                                      created_by)
  VALUES (v_tenant, v_to_branch, v_new, 1, v_fee, v_agreed, v_user);

  INSERT INTO public.transfer (tenant_id, branch_id, to_branch_id, from_enrolment_id, to_enrolment_id, kind,
                               transfer_on, sessions_carried, reason, created_by, idempotency_key)
  VALUES (v_tenant, v_e.branch_id, v_to_branch, v_e.id, v_new, v_kind, p_transfer_on, p_sessions_carried,
          v_reason, v_user, p_idempotency_key)
  RETURNING id INTO v_transfer;
  INSERT INTO public.transfer_amount (tenant_id, branch_id, transfer_id, enrolment_id, direction, amount_vnd,
                                      price_released_vnd)
  VALUES (v_tenant, v_e.branch_id, v_transfer, v_e.id, 'out', p_amount_carried_vnd, p_price_released_vnd),
         (v_tenant, v_to_branch, v_transfer, v_new, 'in', p_amount_carried_vnd, 0);

  PERFORM public.app_enrolment_end(v_e.id, p_transfer_on);

  RETURN QUERY SELECT v_transfer, v_new, v_kind, v_e.branch_id, v_to_branch, false,
                      (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_e.id]) m),
                      (SELECT m.balance_vnd FROM public.app_enrolment_money_rows(ARRAY[v_new]) m);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_transfer_enrolment(uuid, uuid, uuid, date, date, integer, bigint, uuid, bigint, bigint, integer, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_transfer_enrolment(uuid, uuid, uuid, date, date, integer, bigint, uuid, bigint, bigint, integer, text, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 8. Pauses (#123) =========================================================================
-- pause_stamp (BEFORE): stamps who and when; only ends_on and active -> cancelled change after
-- insert. pause_guard (AFTER, so row security and keys are checked first): the enrolment is
-- active (insert); no overlap with another active pause of the enrolment (23P01 pause_overlap,
-- under a per-enrolment lock); a new or lengthened pause lies within the enrolment's start and
-- end dates (23514 pause_outside_enrolment, DETAIL start_date= end_date=) and, longer than
-- pauses.max_days (default 60, 1-365), needs the owner (42501 pause_owner_required, DETAIL
-- max_days); shortening is never refused by these two. Roster effects (#123 AC1, AC3) are not
-- here: readers that build rosters consult active pauses (follow-up, architecture.md §4).
CREATE FUNCTION pause_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'active';
    NEW.cancelled_by := NULL;
    NEW.cancelled_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.starts_on, NEW.reason, NEW.sessions_frozen,
      NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.starts_on, OLD.reason,
                       OLD.sessions_frozen, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'only the end date and the status of a pause change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_immutable';
  END IF;
  IF OLD.status = 'cancelled' AND (NEW.status <> 'cancelled' OR NEW.ends_on <> OLD.ends_on) THEN
    RAISE EXCEPTION 'a cancelled pause stays cancelled'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_cancelled_final';
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'cancelled' THEN
    NEW.cancelled_by := public.app_current_user_id();
    NEW.cancelled_at := pg_catalog.now();
  ELSE
    NEW.cancelled_by := OLD.cancelled_by;
    NEW.cancelled_at := OLD.cancelled_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pause_stamp BEFORE INSERT OR UPDATE ON pause
  FOR EACH ROW EXECUTE FUNCTION pause_stamp();
--> statement-breakpoint
CREATE FUNCTION pause_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_max integer;
  v_e record;
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NULL;
  END IF;
  SELECT e.status, e.start_date, e.end_date INTO v_e FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id;
  IF TG_OP = 'INSERT' AND v_e.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'only an active enrolment can be paused'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_enrolment_not_active';
  END IF;
  -- A new pause, or a longer one. Shortening (or cancelling) is always allowed, so a branch
  -- manager may shorten a pause the owner made longer than the limit, or one that ends after an
  -- enrolment end date set later.
  IF TG_OP = 'INSERT' OR NEW.ends_on > OLD.ends_on THEN
    IF NEW.starts_on < v_e.start_date OR NEW.ends_on > v_e.end_date THEN
      RAISE EXCEPTION 'a pause lies within the enrolment''s start and end dates'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pause_outside_enrolment',
              DETAIL = pg_catalog.format('start_date=%s end_date=%s', v_e.start_date, coalesce(v_e.end_date::text, ''));
    END IF;
    v_max := public.app_setting_int('pauses.max_days', 60, 1, 365);
    IF NEW.ends_on - NEW.starts_on + 1 > v_max AND public.app_current_role() IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'a pause longer than % days needs the owner', v_max
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pause_owner_required',
              DETAIL = pg_catalog.format('max_days=%s', v_max);
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pause:' || NEW.tenant_id::text || ':' || NEW.enrolment_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.pause p
              WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id AND p.id <> NEW.id
                AND p.status = 'active' AND p.starts_on <= NEW.ends_on AND NEW.starts_on <= p.ends_on) THEN
    RAISE EXCEPTION 'pauses of an enrolment do not overlap'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'pause_overlap';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pause_guard AFTER INSERT OR UPDATE ON pause
  FOR EACH ROW EXECUTE FUNCTION pause_guard();
--> statement-breakpoint
-- Is the enrolment paused on this local date? For the roster readers that adopt pauses (#123
-- follow-up) and #124's earned tuition. Same row security as the caller (pause_select is TO
-- iem_app: definers read every pause of their branches).
CREATE FUNCTION app_enrolment_paused_on(p_enrolment_id uuid, p_on date) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM public.pause p
                        WHERE p.tenant_id = public.app_current_tenant_id() AND p.enrolment_id = p_enrolment_id
                          AND p.status = 'active' AND p_on BETWEEN p.starts_on AND p.ends_on) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_paused_on(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_paused_on(uuid, date) TO iem_app;
--> statement-breakpoint

-- ===== 9. Follow-up tasks (#118) ================================================================
-- follow_up_task_guard (BEFORE): new rows are 'open' with no outcome, created_by from the context;
-- an overdue task is inserted only by the owner role, i.e. inside app_follow_up_overdue_sync
-- (42501 follow_up_task_kind; the app role also has follow_up_task_app_insert). Any assignment
-- (insert or change) names a user app_follow_up_assignable() accepts at the task's branch
-- (23514 follow_up_task_assignee). Afterwards: the subject never changes; a done or closed task
-- is final; an overdue task is not marked done while its overdue_since is later than today in the
-- tenant time zone (23514 follow_up_task_not_yet_overdue; defence in depth with
-- follow_up_sync_as_of, since done is final for its instalment); sales may only record the outcome and mark their task done (42501
-- follow_up_task_sales); 'closed' is set by the system actor (the overdue job) or the owner, a
-- branch manager or an accountant; outcome, done and closed stamps are the database's.
CREATE FUNCTION follow_up_task_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind = 'overdue' AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue tasks are opened by the overdue job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_kind';
  END IF;
  IF NEW.assigned_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT public.app_follow_up_assignable(NEW.assigned_user_id, NEW.branch_id) THEN
    RAISE EXCEPTION 'a task is assigned to an active tuition role of its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_assignee';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'open';
    NEW.outcome := NULL;
    NEW.outcome_at := NULL;
    NEW.outcome_by := NULL;
    NEW.done_at := NULL;
    NEW.done_by := NULL;
    NEW.closed_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.created_by, OLD.created_at) THEN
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
  IF v_role = 'sales' AND (NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
                           OR NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.status = 'closed') THEN
    RAISE EXCEPTION 'sales record the outcome and mark their own task done only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  IF NEW.status = 'closed' AND NOT (v_system OR coalesce(v_role IN ('owner', 'branch_manager', 'accountant'), false)) THEN
    RAISE EXCEPTION 'tasks are closed by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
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
$$;
--> statement-breakpoint
CREATE TRIGGER follow_up_task_guard BEFORE INSERT OR UPDATE ON follow_up_task
  FOR EACH ROW EXECUTE FUNCTION follow_up_task_guard();
--> statement-breakpoint
-- app_follow_up_overdue_sync (#118 AC1, AC2, AC5): run daily by the overdue job as the system actor
-- (every branch of its tenant), or by the owner, a branch manager or an accountant for their
-- branches (e.g. right after a payment, so tasks close at once). As of p_as_of (tenant calendar;
-- NULL = today there). Only the system actor may pass another date (backfill, tests); a user
-- passes NULL or today, else 42501 follow_up_sync_as_of, so nobody can open tasks for future
-- instalments (done is final for its instalment) or close and reopen every open task with a past
-- date. due_on is never later than today (least(p_as_of, today)). For the active enrolments of the
-- context's branches:
-- * an enrolment with something overdue (app_tuition_overdue_rows) and no open overdue task, and no
--   task marked done for the same oldest unpaid due date (overdue_since), gets one open task due
--   that day, assigned to the credited salesperson when app_follow_up_assignable() accepts them
--   (active, a tuition role, works at the branch), else to the first active branch manager of the
--   branch (by id), else unassigned;
-- * an open overdue task whose enrolment is no longer overdue (paid, ended, refunded, transferred)
--   is closed. A task marked done stays done and is final for its instalment; marking done never
--   clears overdue (AC4). A closed task is not: when the same instalment is overdue again (a
--   payment voided, a schedule changed) a new task opens (defaults row 118; the partial unique
--   index leaves closed tasks out).
-- Returns the tasks created and closed (change 'created' | 'closed') for the job's audit entries.
-- Serialised per tenant (advisory lock). SECURITY DEFINER because the system actor cannot read
-- tuition through the app role; it reads amounts through the owner-role policies and returns
-- none.
CREATE FUNCTION app_follow_up_overdue_sync(p_as_of date)
  RETURNS TABLE (follow_up_task_id uuid, enrolment_id uuid, branch_id uuid, change text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_actor text := public.app_current_actor_type();
  v_as_of date;
  v_today date;
  v_ids uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT (coalesce(v_actor = 'system', false)
                              OR (coalesce(v_actor = 'user', false)
                                  AND coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'accountant'), false))) THEN
    RAISE EXCEPTION 'overdue follow-ups are synced by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_sync_role';
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  IF p_as_of IS NOT NULL AND p_as_of IS DISTINCT FROM v_today AND v_actor <> 'system' THEN
    RAISE EXCEPTION 'only the overdue job syncs follow-ups as of another day'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_sync_as_of';
  END IF;
  v_as_of := coalesce(p_as_of, v_today);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('follow_up_overdue:' || v_tenant::text, 0));
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND public.app_branch_allowed(e.branch_id)
     AND (v_actor = 'system' OR public.app_can_write_tuition(e.branch_id));
  RETURN QUERY
  WITH od AS (
    SELECT o.enrolment_id, o.overdue_since FROM public.app_tuition_overdue_rows(v_ids, v_as_of) o
  ), created AS (
    INSERT INTO public.follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, assigned_user_id,
                                       due_on, overdue_since)
    SELECT v_tenant, e.branch_id, e.id, e.student_id, 'overdue',
           coalesce(CASE WHEN public.app_follow_up_assignable(e.salesperson_user_id, e.branch_id)
                         THEN e.salesperson_user_id END,
                    (SELECT u.id FROM public.app_user u
                       JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
                      WHERE u.tenant_id = v_tenant AND u.role = 'branch_manager' AND u.status = 'active'
                        AND ub.branch_id = e.branch_id
                      ORDER BY u.id LIMIT 1)),
           least(v_as_of, v_today), od.overdue_since
      FROM od
      JOIN public.enrolment e ON e.tenant_id = v_tenant AND e.id = od.enrolment_id
     WHERE NOT EXISTS (SELECT 1 FROM public.follow_up_task t
                        WHERE t.tenant_id = v_tenant AND t.enrolment_id = e.id AND t.kind = 'overdue'
                          AND t.status <> 'closed'
                          AND (t.status = 'open' OR t.overdue_since = od.overdue_since))
    ON CONFLICT DO NOTHING
    RETURNING id, enrolment_id, branch_id
  ), closed AS (
    UPDATE public.follow_up_task t SET status = 'closed'
     WHERE t.tenant_id = v_tenant AND t.kind = 'overdue' AND t.status = 'open'
       AND public.app_branch_allowed(t.branch_id)
       AND (v_actor = 'system' OR public.app_can_write_tuition(t.branch_id))
       AND NOT EXISTS (SELECT 1 FROM od WHERE od.enrolment_id = t.enrolment_id)
    RETURNING t.id, t.enrolment_id, t.branch_id
  )
  SELECT c.id, c.enrolment_id, c.branch_id, 'created' FROM created c
  UNION ALL
  SELECT d.id, d.enrolment_id, d.branch_id, 'closed' FROM closed d;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_follow_up_overdue_sync(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_follow_up_overdue_sync(date) TO iem_app;
--> statement-breakpoint

-- ===== 10. Portal tuition reads (#114 AC3, ADR 0006 §2 portal variants, defaults row 31) =========
-- Parents see tuition for their own children; a student account sees its own only while
-- portal.students_see_payments is true (default true, row 31). The checks: the anonymous actor of
-- a tenant (else 42501, via app_portal_account_student_ids), the student among the account's
-- eligible students, and for a student account the setting. Otherwise no rows (the page answers
-- 404 or hides the section). Never returned: staff names, notes, void reasons, refund reasons,
-- requested or rejected refunds, other students' rows.
CREATE FUNCTION app_portal_tuition_allowed(p_portal_account_id uuid, p_student_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_kind text;
BEGIN
  IF p_student_id IS NULL OR NOT coalesce(p_student_id = ANY (v_ids), false) THEN
    RETURN false;
  END IF;
  SELECT pa.kind INTO v_kind FROM public.portal_account pa
   WHERE pa.tenant_id = public.app_current_tenant_id() AND pa.id = p_portal_account_id;
  IF v_kind = 'student' AND NOT public.app_portal_students_see_payments() THEN
    RETURN false;
  END IF;
  RETURN v_kind IN ('guardian', 'student');
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_tuition_allowed(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- One row per enrolment of the student (every status and branch: the family's history), newest
-- start first: course and branch names, agreed price, released, due, paid, balance, status and the
-- next due instalment (date and open amount).
CREATE FUNCTION app_portal_student_tuition(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (enrolment_id uuid, course_name text, branch_name text, enrolment_status text,
                 start_date date, end_date date, agreed_price_vnd bigint, released_vnd bigint, due_vnd bigint,
                 paid_vnd bigint, balance_vnd bigint, status text, next_due_date date, next_due_vnd bigint)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_ids uuid[];
BEGIN
  IF NOT public.app_portal_tuition_allowed(p_portal_account_id, p_student_id) THEN
    RETURN;
  END IF;
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id;
  RETURN QUERY
  SELECT e.id, c.name, b.name, e.status, e.start_date, e.end_date, m.agreed_price_vnd, m.released_vnd, m.due_vnd,
         m.paid_vnd, m.balance_vnd, ts.status, nd.due_date, nd.open_vnd
    FROM public.enrolment e
    JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
    JOIN public.branch b ON b.tenant_id = e.tenant_id AND b.id = e.branch_id
    JOIN public.app_enrolment_money_rows(v_ids) m ON m.enrolment_id = e.id
    JOIN public.app_tuition_status_rows(v_ids) ts ON ts.enrolment_id = e.id
    LEFT JOIN public.app_enrolment_next_due(v_ids) nd ON nd.enrolment_id = e.id
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id
   ORDER BY e.start_date DESC, e.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_tuition(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_tuition(uuid, uuid) TO iem_app;
--> statement-breakpoint
-- The instalments of the student's enrolments with the allocation (paid, released, status).
CREATE FUNCTION app_portal_student_instalments(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (enrolment_id uuid, sequence smallint, due_date date, amount_vnd bigint, paid_vnd bigint,
                 released_vnd bigint, status text)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_ids uuid[];
BEGIN
  IF NOT public.app_portal_tuition_allowed(p_portal_account_id, p_student_id) THEN
    RETURN;
  END IF;
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e WHERE e.tenant_id = public.app_current_tenant_id() AND e.student_id = p_student_id;
  RETURN QUERY
  SELECT a.enrolment_id, a.sequence, a.due_date, a.amount_vnd, a.paid_vnd, a.released_vnd, a.status
    FROM public.app_payment_allocation_rows(v_ids) a
   ORDER BY a.enrolment_id, a.sequence;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_instalments(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_instalments(uuid, uuid) TO iem_app;
--> statement-breakpoint
-- Money movements of the student's enrolments, newest first: payments not voided (kind 'payment',
-- with our receipt number, or the file's for an imported payment), approved refunds ('refund'),
-- money carried by a transfer ('transfer_in' / 'transfer_out'). occurred_on = local date of
-- paid_at, or of the transfer.
CREATE FUNCTION app_portal_student_payments(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (entry_id uuid, kind text, enrolment_id uuid, amount_vnd bigint, method text,
                 paid_at timestamptz, occurred_on date, receipt_number text)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
BEGIN
  IF NOT public.app_portal_tuition_allowed(p_portal_account_id, p_student_id) THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
  SELECT x.id, x.kind, x.enrolment_id, x.amount_vnd, x.method, x.paid_at, x.occurred_on, x.receipt_number
    FROM (SELECT p.id, 'payment'::text AS kind, p.enrolment_id, p.amount_vnd, p.method, p.paid_at,
                 (p.paid_at AT TIME ZONE v_tz)::date AS occurred_on,
                 coalesce(r.receipt_number, p.external_receipt_number) AS receipt_number
            FROM public.payment p
            JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
            LEFT JOIN public.receipt r ON r.tenant_id = p.tenant_id AND r.payment_id = p.id
           WHERE p.tenant_id = v_tenant AND e.student_id = p_student_id AND p.voided_at IS NULL
          UNION ALL
          SELECT f.id, 'refund', f.enrolment_id, f.amount_vnd, f.method, f.paid_at,
                 (f.paid_at AT TIME ZONE v_tz)::date, NULL
            FROM public.refund f
            JOIN public.enrolment e ON e.tenant_id = f.tenant_id AND e.id = f.enrolment_id
           WHERE f.tenant_id = v_tenant AND e.student_id = p_student_id AND f.status = 'approved'
             AND f.amount_vnd > 0
          UNION ALL
          SELECT ta.id, 'transfer_' || ta.direction, ta.enrolment_id, ta.amount_vnd, NULL, NULL,
                 (ta.created_at AT TIME ZONE v_tz)::date, NULL
            FROM public.transfer_amount ta
            JOIN public.enrolment e ON e.tenant_id = ta.tenant_id AND e.id = ta.enrolment_id
           WHERE ta.tenant_id = v_tenant AND e.student_id = p_student_id AND ta.amount_vnd > 0) x
   ORDER BY x.occurred_on DESC, x.paid_at DESC NULLS LAST, x.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_payments(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_payments(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 11. Restricted audit actions ============================================================
-- Mirrors AUDIT_RESTRICTED_ACTIONS (src/lib/audit/actions.ts): refunds, transfers and follow-up
-- tasks are tuition entries; pauses carry no figure and stay readable by every staff role.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed')
             THEN 'tuition'
         END $$;
--> statement-breakpoint
-- ===== Payment writers on the money rule (0050). Bodies as in 0049 except the marked lines. =====
CREATE OR REPLACE FUNCTION public.app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)
 RETURNS TABLE(payment_id uuid, receipt_id uuid, receipt_number text, branch_id uuid, replayed boolean, balance_vnd bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_existing public.payment%ROWTYPE;
  v_branch uuid;
  v_note text := NULLIF(pg_catalog.btrim(p_note), '');
  v_now timestamptz := pg_catalog.now();
  v_time_zone text;
  v_days integer;
  v_price bigint;
  v_paid bigint;
  v_payment uuid;
  v_receipt uuid;
  v_number text;
  v_attempt integer;
  v_constraint text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'payments are recorded by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;
  IF p_enrolment_id IS NULL OR p_amount_vnd IS NULL OR p_method IS NULL OR p_paid_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'enrolment, amount, method, paid at and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_vnd NOT BETWEEN 1 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount must be 1 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_amount_vnd_check';
  END IF;
  IF pg_catalog.char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'a note is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_check';
  END IF;
  IF p_paid_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_paid_at > v_now + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'the payment date must be from 2000 and not in the future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_paid_at_check';
  END IF;

  SELECT * INTO v_existing FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.enrolment_id, v_existing.amount_vnd, v_existing.method, v_existing.paid_at,
        v_existing.note, v_existing.recorded_by)
       IS NOT DISTINCT FROM (p_enrolment_id, p_amount_vnd, p_method, p_paid_at, v_note, v_user) THEN
      RETURN QUERY SELECT v_existing.id, r.id, r.receipt_number, v_existing.branch_id, true, ts.balance_vnd
                     FROM public.receipt r
                     LEFT JOIN public.app_tuition_status(ARRAY[v_existing.enrolment_id]) ts ON true
                    WHERE r.tenant_id = v_tenant AND r.payment_id = v_existing.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another payment'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'payment_idempotency_mismatch';
  END IF;

  SELECT e.branch_id INTO v_branch FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment of a payment must exist in the caller''s branches'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_enrolment_fk';
  END IF;
  IF NOT public.app_can_write_tuition(v_branch)
     OR NOT (v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                                           ARRAY['owner', 'branch_manager', 'accountant', 'sales']))) THEN
    RAISE EXCEPTION 'this role may not record payments at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_enrolment_id::text, 0));

  -- AC5: backdated more than the setting's days (calendar dates in the tenant's time zone).
  SELECT t.time_zone INTO v_time_zone FROM public.tenant t WHERE t.id = v_tenant;
  v_days := public.app_payment_backdate_note_days();
  IF v_note IS NULL
     AND (v_now AT TIME ZONE v_time_zone)::date - (p_paid_at AT TIME ZONE v_time_zone)::date > v_days THEN
    RAISE EXCEPTION 'a payment dated more than % days ago needs a note', v_days
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_required',
            DETAIL = pg_catalog.format('backdate_note_days=%s', v_days);
  END IF;

  -- AC2: more than the balance needs the caller's confirmation.
  -- 0050: the due amount and the paid money of the money rule (refunds and transfers count).
  SELECT m.due_vnd, m.paid_vnd INTO v_price, v_paid
    FROM public.app_enrolment_money_rows(ARRAY[p_enrolment_id]) m;
  v_paid := coalesce(v_paid, 0);
  IF v_price IS NOT NULL AND v_paid + p_amount_vnd > v_price AND p_allow_overpayment IS NOT TRUE THEN
    RAISE EXCEPTION 'the payment is more than the balance; confirm to keep the surplus as a credit'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_overpayment',
            DETAIL = pg_catalog.format('balance_vnd=%s', v_price - v_paid);
  END IF;

  INSERT INTO public.payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at,
                              recorded_by, idempotency_key, note)
    VALUES (v_tenant, v_branch, p_enrolment_id, p_amount_vnd, p_method, p_paid_at,
            v_user, p_idempotency_key, v_note)
    RETURNING id INTO v_payment;
  FOR v_attempt IN 1..1000 LOOP
    v_number := public.app_receipt_number(v_branch, v_now);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.receipt r
                           WHERE r.tenant_id = v_tenant AND r.receipt_number = v_number);
    BEGIN
      INSERT INTO public.receipt (tenant_id, branch_id, payment_id, receipt_number, issued_at)
        VALUES (v_tenant, v_branch, v_payment, v_number, v_now)
        RETURNING id INTO v_receipt;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'receipt_tenant_receipt_number_key' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  IF v_receipt IS NULL THEN
    RAISE EXCEPTION 'no free receipt number after 1000 attempts; change the receipt number format'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'receipt_tenant_receipt_number_key';
  END IF;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_branch, v_payment, 'payment_recorded');
  RETURN QUERY SELECT v_payment, v_receipt, v_number, v_branch, false, v_price - v_paid - p_amount_vnd;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_correct_payment(p_payment_id uuid, p_reason text, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)
 RETURNS TABLE(voided_payment_id uuid, voided_amount_vnd bigint, voided_at timestamp with time zone, payment_id uuid, receipt_id uuid, receipt_number text, enrolment_id uuid, branch_id uuid, replayed boolean, balance_vnd bigint, own_same_day boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_original public.payment%ROWTYPE;
  v_existing public.payment%ROWTYPE;
  v_enrolment uuid;
  v_branch uuid;
  v_voided_at timestamptz;
  v_own boolean;
  v_note text := NULLIF(pg_catalog.btrim(p_note), '');
  v_now timestamptz := pg_catalog.now();
  v_time_zone text;
  v_days integer;
  v_price bigint;
  v_paid bigint;
  v_payment uuid;
  v_receipt uuid;
  v_number text;
  v_attempt integer;
  v_constraint text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role = ANY (public.app_payment_roles_setting('payments.void_roles',
                                     ARRAY['owner', 'branch_manager', 'accountant']))
                     OR v_role = ANY (public.app_payment_roles_setting('payments.void_own_same_day_roles',
                                     ARRAY['sales'])), false) THEN
    RAISE EXCEPTION 'this role may not correct payments'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_void_role';
  END IF;
  IF p_payment_id IS NULL OR p_amount_vnd IS NULL OR p_method IS NULL OR p_paid_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'payment, amount, method, paid at and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_vnd NOT BETWEEN 1 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount must be 1 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_amount_vnd_check';
  END IF;
  IF pg_catalog.char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'a note is at most 500 characters'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_check';
  END IF;
  IF p_paid_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_paid_at > v_now + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'the payment date must be from 2000 and not in the future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_paid_at_check';
  END IF;

  SELECT p.enrolment_id INTO v_enrolment FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'payment_not_found';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
  SELECT * INTO v_original FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = p_payment_id;

  -- Replay (ADR 0007), under the lock: a double submit waits for the first, then gets its result.
  SELECT * INTO v_existing FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.corrects_payment_id, v_existing.amount_vnd, v_existing.method, v_existing.paid_at,
        v_existing.note, v_existing.recorded_by, v_original.void_reason)
       IS NOT DISTINCT FROM (p_payment_id, p_amount_vnd, p_method, p_paid_at, v_note, v_user,
                             pg_catalog.btrim(p_reason)) THEN
      RETURN QUERY SELECT v_original.id, v_original.amount_vnd, v_original.voided_at, v_existing.id, r.id,
                          r.receipt_number, v_existing.enrolment_id, v_existing.branch_id, true,
                          ts.balance_vnd, false
                     FROM public.receipt r
                     LEFT JOIN public.app_tuition_status(ARRAY[v_existing.enrolment_id]) ts ON true
                    WHERE r.tenant_id = v_tenant AND r.payment_id = v_existing.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another payment'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'payment_idempotency_mismatch';
  END IF;

  -- The void, with all of its checks and effects (accrual request included).
  SELECT v.branch_id, v.voided_at, v.own_same_day INTO v_branch, v_voided_at, v_own
    FROM public.app_void_payment(p_payment_id, p_reason) v;
  IF NOT coalesce(v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                ARRAY['owner', 'branch_manager', 'accountant', 'sales'])), false) THEN
    RAISE EXCEPTION 'this role may not record payments at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;
  IF (p_amount_vnd, p_method, p_paid_at, v_note)
     IS NOT DISTINCT FROM (v_original.amount_vnd, v_original.method, v_original.paid_at, v_original.note) THEN
    RAISE EXCEPTION 'a correction changes the amount, method, date or note'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_correction_unchanged';
  END IF;

  SELECT t.time_zone INTO v_time_zone FROM public.tenant t WHERE t.id = v_tenant;
  v_days := public.app_payment_backdate_note_days();
  IF v_note IS NULL AND p_paid_at IS DISTINCT FROM v_original.paid_at
     AND (v_now AT TIME ZONE v_time_zone)::date - (p_paid_at AT TIME ZONE v_time_zone)::date > v_days THEN
    RAISE EXCEPTION 'a payment dated more than % days ago needs a note', v_days
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_note_required',
            DETAIL = pg_catalog.format('backdate_note_days=%s', v_days);
  END IF;

  -- Overpayment, with the original already out of the balance.
  -- 0050: the due amount and the paid money of the money rule (refunds and transfers count).
  SELECT m.due_vnd, m.paid_vnd INTO v_price, v_paid
    FROM public.app_enrolment_money_rows(ARRAY[v_enrolment]) m;
  v_paid := coalesce(v_paid, 0);
  IF v_price IS NOT NULL AND v_paid + p_amount_vnd > v_price AND p_allow_overpayment IS NOT TRUE THEN
    RAISE EXCEPTION 'the payment is more than the balance; confirm to keep the surplus as a credit'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_overpayment',
            DETAIL = pg_catalog.format('balance_vnd=%s', v_price - v_paid);
  END IF;

  INSERT INTO public.payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at,
                              recorded_by, idempotency_key, note, corrects_payment_id)
    VALUES (v_tenant, v_branch, v_enrolment, p_amount_vnd, p_method, p_paid_at,
            v_user, p_idempotency_key, v_note, p_payment_id)
    RETURNING id INTO v_payment;
  -- The receipt, as in app_record_payment (0032 section 8): taken numbers are skipped.
  FOR v_attempt IN 1..1000 LOOP
    v_number := public.app_receipt_number(v_branch, v_now);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.receipt r
                           WHERE r.tenant_id = v_tenant AND r.receipt_number = v_number);
    BEGIN
      INSERT INTO public.receipt (tenant_id, branch_id, payment_id, receipt_number, issued_at)
        VALUES (v_tenant, v_branch, v_payment, v_number, v_now)
        RETURNING id INTO v_receipt;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'receipt_tenant_receipt_number_key' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  IF v_receipt IS NULL THEN
    RAISE EXCEPTION 'no free receipt number after 1000 attempts; change the receipt number format'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'receipt_tenant_receipt_number_key';
  END IF;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_branch, v_payment, 'payment_recorded');
  RETURN QUERY SELECT v_original.id, v_original.amount_vnd, v_voided_at, v_payment, v_receipt, v_number,
                      v_enrolment, v_branch, false, v_price - v_paid - p_amount_vnd, coalesce(v_own, false);
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_replace_payment_schedule(p_enrolment_id uuid, p_expected_stamp text, p_instalments jsonb)
 RETURNS TABLE(enrolment_id uuid, branch_id uuid, schedule_stamp text, instalment_count integer, total_vnd bigint, added integer, changed integer, removed integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_setting jsonb;
  v_max integer := 6;
  v_n integer;
  v_item jsonb;
  v_ids uuid[] := '{}';
  v_dates date[] := '{}';
  v_amounts bigint[] := '{}';
  v_date date;
  v_amount numeric;
  v_branch uuid;
  v_stamp text;
  v_price bigint;
  v_total bigint;
  v_added integer;
  v_changed integer;
  v_removed integer;
  v_paid_total bigint;
  v_paid bigint;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(v_role = ANY (public.app_payment_roles_setting('payments.schedule_roles',
                                   ARRAY['owner', 'branch_manager', 'accountant', 'sales'])), false) THEN
    RAISE EXCEPTION 'this role may not change payment schedules'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_schedule_role';
  END IF;
  IF p_enrolment_id IS NULL OR p_expected_stamp IS NULL OR p_instalments IS NULL THEN
    RAISE EXCEPTION 'enrolment, expected stamp and instalments are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;

  -- Input shape.
  IF pg_catalog.jsonb_typeof(p_instalments) <> 'array' THEN
    RAISE EXCEPTION 'instalments must be a JSON array'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
  END IF;
  SELECT s.value INTO v_setting FROM public.tenant_setting s
   WHERE s.tenant_id = v_tenant AND s.key = 'payments.max_instalments';
  IF v_setting IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(v_setting) = 'number' THEN
      IF (v_setting #>> '{}') ~ '^[0-9]{1,2}$' THEN
        v_max := (v_setting #>> '{}')::integer;
      END IF;
    END IF;
    IF pg_catalog.jsonb_typeof(v_setting) <> 'number' OR (v_setting #>> '{}') !~ '^[0-9]{1,2}$' OR v_max < 1 THEN
      RAISE EXCEPTION 'tenant setting payments.max_instalments must be a whole number from 1 to 99'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_n := pg_catalog.jsonb_array_length(p_instalments);
  IF v_n > v_max THEN
    RAISE EXCEPTION 'at most % instalments', v_max
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_max_instalments';
  END IF;
  FOR v_item IN SELECT e.v FROM pg_catalog.jsonb_array_elements(p_instalments) WITH ORDINALITY AS e(v, n) ORDER BY e.n LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(v_item) AS k(k) WHERE k.k NOT IN ('id', 'dueDate', 'amountVnd'))
       OR pg_catalog.jsonb_typeof(v_item -> 'id') NOT IN ('string', 'null')
       OR (pg_catalog.jsonb_typeof(v_item -> 'id') = 'string'
           AND (v_item ->> 'id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
       OR pg_catalog.jsonb_typeof(v_item -> 'dueDate') IS DISTINCT FROM 'string'
       OR (v_item ->> 'dueDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR pg_catalog.jsonb_typeof(v_item -> 'amountVnd') IS DISTINCT FROM 'number'
       OR (v_item ->> 'amountVnd') !~ '^-?[0-9]{1,30}$' THEN
      RAISE EXCEPTION 'each instalment is {"id"?, "dueDate": "YYYY-MM-DD", "amountVnd": whole number}'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
    END IF;
    BEGIN
      v_date := (v_item ->> 'dueDate')::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      RAISE EXCEPTION 'not a calendar date'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
    END;
    v_amount := (v_item ->> 'amountVnd')::numeric;
    IF v_amount NOT BETWEEN 1 AND 999999999999 THEN
      RAISE EXCEPTION 'an instalment amount is 1 to 999 999 999 999 VND'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_amount_vnd_check';
    END IF;
    IF v_date NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31' THEN
      RAISE EXCEPTION 'a due date is from 2000 to 2099'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_due_date_check';
    END IF;
    IF pg_catalog.cardinality(v_dates) > 0 AND v_date < v_dates[pg_catalog.cardinality(v_dates)] THEN
      RAISE EXCEPTION 'instalments are in due date order'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_due_date_order';
    END IF;
    v_ids := v_ids || (v_item ->> 'id')::uuid;
    v_dates := v_dates || v_date;
    v_amounts := v_amounts || v_amount::bigint;
  END LOOP;
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.unnest(v_ids) AS i(id) WHERE i.id IS NOT NULL)
     <> (SELECT pg_catalog.count(DISTINCT i.id) FROM pg_catalog.unnest(v_ids) AS i(id)) THEN
    RAISE EXCEPTION 'an instalment id is given twice'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'payment_schedule_input';
  END IF;

  -- The enrolment, rights at its branch, then the lock.
  SELECT e.branch_id INTO v_branch FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment must exist in the caller''s branches'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_schedule_enrolment_fk';
  END IF;
  IF NOT public.app_can_write_tuition(v_branch) THEN
    RAISE EXCEPTION 'this role may not change payment schedules at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_schedule_role';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || p_enrolment_id::text, 0));
  PERFORM 1 FROM public.payment_schedule s
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.status = 'due'
   FOR UPDATE;

  v_stamp := public.app_payment_schedule_stamp(p_enrolment_id);
  IF v_stamp IS DISTINCT FROM p_expected_stamp THEN
    RAISE EXCEPTION 'the payment schedule was changed by someone else; reload it'
      USING ERRCODE = 'serialization_failure', CONSTRAINT = 'payment_schedule_stale';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(v_ids) AS i(id)
              WHERE i.id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.payment_schedule s
                                 WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id
                                   AND s.id = i.id AND s.status = 'due')) THEN
    RAISE EXCEPTION 'a kept instalment must be a due instalment of this enrolment'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_schedule_fk';
  END IF;
  SELECT ep.agreed_price_vnd INTO v_price FROM public.enrolment_price ep
   WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = p_enrolment_id
   ORDER BY ep.revision DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment has no agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_no_price';
  END IF;
  v_total := coalesce((SELECT pg_catalog.sum(a.a) FROM pg_catalog.unnest(v_amounts) AS a(a)), 0)::bigint;
  IF v_total <> v_price THEN
    RAISE EXCEPTION 'the instalments must add up to the agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_sum_mismatch',
            DETAIL = pg_catalog.format('agreed_price_vnd=%s total_vnd=%s', v_price, v_total);
  END IF;

  -- AC3 of #83, with the allocation rule of app_payment_allocation() (0038, #84).
  -- 0050: paid money of the money rule (refunds and transfers count).
  SELECT coalesce(max(m.paid_vnd), 0)::bigint INTO v_paid_total
    FROM public.app_enrolment_money_rows(ARRAY[p_enrolment_id]) m;
  IF v_paid_total < v_total THEN
    IF EXISTS (SELECT 1 FROM public.app_payment_allocation(ARRAY[p_enrolment_id]) a
                WHERE a.paid_vnd > 0 AND NOT (a.payment_schedule_id = ANY (pg_catalog.array_remove(v_ids, NULL)))) THEN
      RAISE EXCEPTION 'an instalment with payments cannot be removed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_paid_removed';
    END IF;
    -- Paid after the save: the paid total spread oldest first over the new list, in order.
    SELECT a.paid_vnd INTO v_paid
      FROM public.app_payment_allocation(ARRAY[p_enrolment_id]) a
      JOIN (SELECT n.id,
                   public.app_payment_allocated(v_paid_total,
                     coalesce(pg_catalog.sum(n.amount) OVER (ORDER BY n.pos
                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::bigint,
                     n.amount) AS paid_after
              FROM unnest(v_ids, v_amounts) WITH ORDINALITY AS n(id, amount, pos)) n
        ON n.id = a.payment_schedule_id
     WHERE n.paid_after < a.paid_vnd
     ORDER BY a.sequence
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'an instalment''s amount cannot go below what was paid on it'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_below_paid',
              DETAIL = pg_catalog.format('paid_vnd=%s', v_paid);
    END IF;
  END IF;

  -- Write. The marker lets payment_schedule_guard accept the rows; it is cleared below (and
  -- reverted with the transaction or savepoint if anything fails).
  PERFORM pg_catalog.set_config('app.payment_schedule_replace', 'on', true);
  UPDATE public.payment_schedule s SET status = 'cancelled', version = s.version + 1
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.status = 'due'
     AND NOT (s.id = ANY (pg_catalog.array_remove(v_ids, NULL)));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  UPDATE public.payment_schedule s SET sequence = (n.pos + 100)::smallint
    FROM pg_catalog.unnest(v_ids) WITH ORDINALITY AS n(id, pos)
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.id = n.id
     AND s.sequence <> n.pos;
  UPDATE public.payment_schedule s
     SET sequence = n.pos::smallint, due_date = n.d, amount_vnd = n.a, version = s.version + 1
    FROM unnest(v_ids, v_dates, v_amounts) WITH ORDINALITY AS n(id, d, a, pos)
   WHERE s.tenant_id = v_tenant AND s.enrolment_id = p_enrolment_id AND s.id = n.id
     AND (s.sequence, s.due_date, s.amount_vnd) IS DISTINCT FROM (n.pos::smallint, n.d, n.a);
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  INSERT INTO public.payment_schedule (tenant_id, branch_id, enrolment_id, sequence, due_date, amount_vnd)
    SELECT v_tenant, v_branch, p_enrolment_id, n.pos::smallint, n.d, n.a
      FROM unnest(v_ids, v_dates, v_amounts) WITH ORDINALITY AS n(id, d, a, pos)
     WHERE n.id IS NULL;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  PERFORM pg_catalog.set_config('app.payment_schedule_replace', 'off', true);

  RETURN QUERY SELECT p_enrolment_id, v_branch, public.app_payment_schedule_stamp(p_enrolment_id), v_n,
                      v_total, v_added, v_changed, v_removed;
END
$function$;
