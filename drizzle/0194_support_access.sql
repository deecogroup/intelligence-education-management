-- Platform support access: tables, functions, audit actions (issue #185; ADR 0027 §13, PR 5).
-- Journal idx 157 (`when` 1800480000000), tag 0194_support_access, after 0192_zalo_link_code_cleanup. 0193 is left for
-- open work; whichever merges later rechains (idx, `when`, prevId, rollback chain).
--
-- Nothing calls this yet: no application code uses the support login, and FEATURE_SUPPORT_ACCESS comes with PR 6.
--
-- Generated part (drizzle-kit, from src/db/schema.ts): the platform_admin* tables, support_access, support_view,
-- audit_log.platform_admin_id, the support.* audit actions and notification kinds.
-- Hand-written part, below: the actor, row security, helpers, the operator's functions, the functions of iem_support and
-- of the center's owner, grants. Open questions of ADR 0027 §10 use their restrictive defaults (defaults rows 76, 488-495).
--
-- Needs the role iem_support (scripts/db/bootstrap.sql, run by a database administrator).
-- Functions this migration replaces (a later migration that also replaces one must carry the change):
-- app_current_actor_type() (0185), app_audit_action_category() (0158), app_can_read_audit_category() (0151).
-- Rollback: drizzle/down/0194_support_access.sql (refuses while a support.* or platform audit entry exists).

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'iem_support') THEN
    RAISE EXCEPTION 'the role iem_support is missing: a database administrator runs scripts/db/bootstrap.sql first (ADR 0027)';
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "platform_admin" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"support_code" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"failed_in_a_row" integer DEFAULT 0 NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_email_key" UNIQUE("email"),
	CONSTRAINT "platform_admin_support_code_key" UNIQUE("support_code"),
	CONSTRAINT "platform_admin_email_check" CHECK ("platform_admin"."email" = lower(btrim("platform_admin"."email")) and "platform_admin"."email" like '%_@_%' and char_length("platform_admin"."email") <= 254),
	CONSTRAINT "platform_admin_support_code_check" CHECK ("platform_admin"."support_code" ~ '^HT-[0-9]{2,4}$'),
	CONSTRAINT "platform_admin_status_check" CHECK ("platform_admin"."status" in ('invited', 'active', 'locked', 'disabled')),
	CONSTRAINT "platform_admin_failed_check" CHECK ("platform_admin"."failed_in_a_row" >= 0),
	CONSTRAINT "platform_admin_disabled_check" CHECK (("platform_admin"."status" = 'disabled') = ("platform_admin"."disabled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "platform_admin_attempt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform_admin_id" uuid,
	"kind" text NOT NULL,
	"session_id" uuid,
	"email_hmac" "bytea",
	"ip_key" "bytea" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"succeeded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_attempt_kind_check" CHECK ("platform_admin_attempt"."kind" in ('sign_in', 'step_up')),
	CONSTRAINT "platform_admin_attempt_shape_check" CHECK (("platform_admin_attempt"."kind" = 'step_up') = ("platform_admin_attempt"."session_id" is not null) and ("platform_admin_attempt"."kind" = 'sign_in') = ("platform_admin_attempt"."email_hmac" is not null)
          and ("platform_admin_attempt"."kind" = 'sign_in' or "platform_admin_attempt"."platform_admin_id" is not null)),
	CONSTRAINT "platform_admin_attempt_digest_check" CHECK (octet_length("platform_admin_attempt"."ip_key") = 32 and ("platform_admin_attempt"."email_hmac" is null or octet_length("platform_admin_attempt"."email_hmac") = 32)),
	CONSTRAINT "platform_admin_attempt_used_check" CHECK ("platform_admin_attempt"."succeeded_at" is null or ("platform_admin_attempt"."used_at" is not null and "platform_admin_attempt"."platform_admin_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "platform_admin_credential" (
	"platform_admin_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"totp_secret_encrypted" text NOT NULL,
	"last_totp_step" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_credential_password_check" CHECK ("platform_admin_credential"."password_hash" like '$argon2id$%'),
	CONSTRAINT "platform_admin_credential_totp_check" CHECK ("platform_admin_credential"."totp_secret_encrypted" like 'v1.%')
);
--> statement-breakpoint
CREATE TABLE "platform_admin_event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "platform_admin_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"platform_admin_id" uuid,
	"event" text NOT NULL,
	"ip_key" "bytea",
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_event_event_check" CHECK ("platform_admin_event"."event" in ('account.created', 'account.setup_completed', 'account.reset', 'account.unlocked', 'account.locked', 'account.disabled', 'sign_in', 'sign_in_failed', 'sign_in_limited', 'step_up_failed', 'step_up_limited', 'sign_out', 'center.looked_up')),
	CONSTRAINT "platform_admin_event_ip_key_check" CHECK ("platform_admin_event"."ip_key" is null or octet_length("platform_admin_event"."ip_key") = 32)
);
--> statement-breakpoint
CREATE TABLE "platform_admin_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform_admin_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_session_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "platform_admin_session_hash_check" CHECK ("platform_admin_session"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "platform_admin_session_expiry_check" CHECK ("platform_admin_session"."idle_expires_at" <= "platform_admin_session"."expires_at")
);
--> statement-breakpoint
CREATE TABLE "platform_admin_setup_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform_admin_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_setup_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "platform_admin_setup_token_hash_check" CHECK ("platform_admin_setup_token"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "support_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"platform_admin_id" uuid NOT NULL,
	"support_code" text NOT NULL,
	"reason_code" text NOT NULL,
	"reason_text" text NOT NULL,
	"minutes" smallint NOT NULL,
	"request_expires_at" timestamp with time zone NOT NULL,
	"decision" text,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"opened_session_id" uuid,
	"opened_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_access_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "support_access_reason_code_check" CHECK ("support_access"."reason_code" in ('delivery', 'import', 'setup', 'other')),
	CONSTRAINT "support_access_reason_text_check" CHECK ("support_access"."reason_text" = btrim("support_access"."reason_text") and char_length("support_access"."reason_text") between 10 and 500),
	CONSTRAINT "support_access_minutes_check" CHECK ("support_access"."minutes" in (15, 30, 60)),
	CONSTRAINT "support_access_lapse_check" CHECK (extract(epoch from "support_access"."request_expires_at" - "support_access"."created_at") = 86400),
	CONSTRAINT "support_access_decision_check" CHECK (("support_access"."decision" is null or "support_access"."decision" in ('approved', 'declined'))
          and ("support_access"."decision" is null) = ("support_access"."decided_by_user_id" is null) and ("support_access"."decision" is null) = ("support_access"."decided_at" is null)),
	CONSTRAINT "support_access_opened_check" CHECK (("support_access"."opened_at" is null) = ("support_access"."expires_at" is null) and ("support_access"."opened_at" is null) = ("support_access"."opened_session_id" is null)
          and ("support_access"."opened_at" is null or ("support_access"."decision" is not distinct from 'approved' and "support_access"."opened_at" < "support_access"."request_expires_at"
               and extract(epoch from "support_access"."expires_at" - "support_access"."opened_at") = "support_access"."minutes" * 60))),
	CONSTRAINT "support_access_ended_check" CHECK (("support_access"."ended_at" is null) = ("support_access"."end_reason" is null)
          and ("support_access"."end_reason" is null or case
            when "support_access"."end_reason" = 'withdrawn' then "support_access"."opened_at" is null and "support_access"."decision" is distinct from 'declined'
            when "support_access"."end_reason" = 'approval_cancelled' then "support_access"."opened_at" is null and "support_access"."decision" is not distinct from 'approved'
            when "support_access"."end_reason" = 'account_closed' then "support_access"."decision" is distinct from 'declined'
            when "support_access"."end_reason" in ('support_ended', 'owner_ended', 'signed_out', 'session_replaced') then "support_access"."opened_at" is not null
            else false end)),
	CONSTRAINT "support_access_in_time_check" CHECK (("support_access"."decided_at" is null or "support_access"."decided_at" < "support_access"."request_expires_at")
          and ("support_access"."ended_at" is null or "support_access"."ended_at" < coalesce("support_access"."expires_at", "support_access"."request_expires_at")))
);
--> statement-breakpoint
CREATE TABLE "support_view" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"support_access_id" uuid NOT NULL,
	"view_code" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"xact" "xid8" NOT NULL,
	CONSTRAINT "support_view_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "support_view_view_code_check" CHECK ("support_view"."view_code" in ('overview', 'delivery', 'imports'))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "platform_admin_id" uuid;--> statement-breakpoint
ALTER TABLE "platform_admin_attempt" ADD CONSTRAINT "platform_admin_attempt_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_attempt" ADD CONSTRAINT "platform_admin_attempt_session_id_platform_admin_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."platform_admin_session"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_credential" ADD CONSTRAINT "platform_admin_credential_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_event" ADD CONSTRAINT "platform_admin_event_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_session" ADD CONSTRAINT "platform_admin_session_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_setup_token" ADD CONSTRAINT "platform_admin_setup_token_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access" ADD CONSTRAINT "support_access_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access" ADD CONSTRAINT "support_access_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access" ADD CONSTRAINT "support_access_opened_session_id_platform_admin_session_id_fk" FOREIGN KEY ("opened_session_id") REFERENCES "public"."platform_admin_session"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access" ADD CONSTRAINT "support_access_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_view" ADD CONSTRAINT "support_view_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_view" ADD CONSTRAINT "support_view_access_fk" FOREIGN KEY ("tenant_id","support_access_id") REFERENCES "public"."support_access"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_admin_attempt_email_idx" ON "platform_admin_attempt" USING btree ("email_hmac","created_at") WHERE "platform_admin_attempt"."email_hmac" is not null;--> statement-breakpoint
CREATE INDEX "platform_admin_attempt_ip_idx" ON "platform_admin_attempt" USING btree ("ip_key","created_at");--> statement-breakpoint
CREATE INDEX "platform_admin_attempt_admin_idx" ON "platform_admin_attempt" USING btree ("platform_admin_id","created_at");--> statement-breakpoint
CREATE INDEX "platform_admin_attempt_session_idx" ON "platform_admin_attempt" USING btree ("session_id") WHERE "platform_admin_attempt"."session_id" is not null;--> statement-breakpoint
CREATE INDEX "platform_admin_event_admin_idx" ON "platform_admin_event" USING btree ("platform_admin_id","created_at");--> statement-breakpoint
CREATE INDEX "platform_admin_event_ip_idx" ON "platform_admin_event" USING btree ("ip_key","event","created_at") WHERE "platform_admin_event"."ip_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "platform_admin_session_live_key" ON "platform_admin_session" USING btree ("platform_admin_id") WHERE "platform_admin_session"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "platform_admin_session_admin_idx" ON "platform_admin_session" USING btree ("platform_admin_id");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_admin_setup_token_live_key" ON "platform_admin_setup_token" USING btree ("platform_admin_id") WHERE "platform_admin_setup_token"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "platform_admin_setup_token_admin_idx" ON "platform_admin_setup_token" USING btree ("platform_admin_id");--> statement-breakpoint
CREATE INDEX "support_access_tenant_created_idx" ON "support_access" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_access_tenant_decided_by_idx" ON "support_access" USING btree ("tenant_id","decided_by_user_id") WHERE "support_access"."decided_by_user_id" is not null;--> statement-breakpoint
CREATE INDEX "support_access_admin_created_idx" ON "support_access" USING btree ("platform_admin_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_access_opened_session_idx" ON "support_access" USING btree ("opened_session_id") WHERE "support_access"."opened_session_id" is not null;--> statement-breakpoint
CREATE INDEX "support_view_tenant_access_idx" ON "support_view" USING btree ("tenant_id","support_access_id","opened_at");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_platform_admin_id_platform_admin_id_fk" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_platform_admin_idx" ON "audit_log" USING btree ("platform_admin_id") WHERE "audit_log"."platform_admin_id" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_platform_admin_check" CHECK ("audit_log"."platform_admin_id" is null or "audit_log"."actor_type" = 'platform');--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.teacher_linked', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited', 'student_field.created', 'student_field.updated', 'student_field.archived', 'student_field.restored', 'inbound_message.list_viewed', 'inbound_message.reviewed', 'guardian.channel_linked', 'guardian.channel_unlinked', 'guardian.link_code_created', 'absence_review.list_viewed', 'absence_review.viewed', 'absence_review.dismissed', 'message_channel.account_changed', 'support.requested', 'support.withdrawn', 'support.approved', 'support.declined', 'support.approval_cancelled', 'support.opened', 'support.viewed', 'support.refused', 'support.ended'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.closed', 'owner_alert.opened', 'support.requested', 'support.opened', 'support.ended'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class', 'follow_up_task', 'discount_request', 'owner_alert', 'support_access'));
--> statement-breakpoint

-- ===== #185 hand-written part ==================================================================
-- ===== 1. The `platform` actor belongs to the support login ====================================
-- 0185's function with a first branch for iem_support: that login is `platform` or nobody, whatever it sets, and no
-- other login is ever `platform`. session_user does not change inside a SECURITY DEFINER function. No FROM clause and
-- no SET, so the planner still inlines it into row-security checks.
CREATE OR REPLACE FUNCTION app_current_actor_type() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN session_user = 'iem_support' THEN
             CASE WHEN nullif(current_setting('app.actor_type', true), '') = 'platform'
                       AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
                  THEN 'platform' END
           WHEN nullif(current_setting('app.actor_type', true), '') = 'user'
                AND public.app_current_user_id() IS NOT NULL AND public.app_current_role() IS NOT NULL
             THEN 'user'
           WHEN nullif(current_setting('app.actor_type', true), '') = 'anonymous'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
                AND cardinality(public.app_current_branch_ids()) = 0
             THEN 'anonymous'
           WHEN nullif(current_setting('app.actor_type', true), '') = 'system'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
             THEN 'system'
         END $$;
--> statement-breakpoint
DROP POLICY audit_log_no_platform_insert ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_log_platform_insert ON audit_log AS RESTRICTIVE FOR INSERT
  WITH CHECK ((actor_type = 'platform') = (session_user = 'iem_support')
              AND (actor_type <> 'platform' OR platform_admin_id IS NOT NULL)
              -- Only the functions below write support.* entries (current_user is their owner): iem_app cannot forge one.
              AND (action NOT LIKE 'support.%' OR current_user = 'iem_owner'));
--> statement-breakpoint
-- The live functions of 0157/0158 and 0151 with the family `support`: the owner only.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated',
                             'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'renewal.reminder_previewed', -- 0139
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled',
                             'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used',
                             'makeup_credit.released',
                             'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', -- 0148
                             'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', -- 0148
                             'referral.recorded', 'referral.guardian_changed', 'referral.removed', -- 0149
                             'referral.rewarded', 'referral.list_viewed') -- 0149
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported',
                             'pay_report.people_viewed') -- 0157
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported',
                             'commission_report.people_viewed') -- 0157
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
           WHEN p_action IN ('discount_request.proposed', 'discount_request.approved',     -- 0151
                             'discount_request.declined', 'discount_request.withdrawn',     -- 0151
                             'discount_request.closed')                                      -- 0158
             THEN 'discount'                                                                 -- 0151
           WHEN p_action IN ('support.requested', 'support.withdrawn', 'support.approved',   -- 0194
                             'support.declined', 'support.approval_cancelled', 'support.opened',
                             'support.viewed', 'support.refused', 'support.ended')
             THEN 'support'
         END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_can_read_audit_category(p_category text, p_branch_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
AS $function$ SELECT CASE
           WHEN p_category IS NULL THEN true
           WHEN p_category = 'tuition' AND p_branch_id IS NOT NULL
             THEN public.app_can_read_tuition(p_branch_id)
           WHEN p_branch_id IS NOT NULL AND NOT coalesce(public.app_branch_allowed(p_branch_id), false)
             THEN false
           WHEN public.app_current_actor_type() IS DISTINCT FROM 'user' THEN false
           WHEN p_branch_id IS NULL AND coalesce(cardinality(public.app_current_branch_ids()), 0) = 0
             THEN false
           ELSE coalesce(public.app_current_role() = ANY (CASE p_category
                  WHEN 'tuition' THEN ARRAY['owner', 'branch_manager', 'accountant', 'sales']
                  WHEN 'pay' THEN ARRAY['owner', 'branch_manager', 'accountant', 'hr']
                  WHEN 'commission' THEN ARRAY['owner', 'branch_manager', 'accountant']
                  WHEN 'promotion' THEN ARRAY['owner']
                  WHEN 'support' THEN ARRAY['owner'] -- 0194
                  WHEN 'discount' THEN ARRAY['owner', 'branch_manager', 'accountant'] -- 0151
                END), false)
         END $function$;
--> statement-breakpoint

-- ===== 2. Row security and grants of the new tables ============================================
-- Admin tables: definers of the support login and the operator's login only. A definer called by iem_app sees no row.
ALTER TABLE platform_admin ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_credential FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_setup_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_setup_token FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_session FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_attempt ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_attempt FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_event FORCE ROW LEVEL SECURITY;
ALTER TABLE support_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access FORCE ROW LEVEL SECURITY;
ALTER TABLE support_view ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_view FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON platform_admin, platform_admin_credential, platform_admin_setup_token, platform_admin_session,
  platform_admin_attempt, platform_admin_event, support_access, support_view FROM PUBLIC, iem_app, iem_support;
--> statement-breakpoint
CREATE POLICY platform_admin_definers ON platform_admin TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner')) WITH CHECK (session_user IN ('iem_support', 'iem_owner'));
CREATE POLICY platform_admin_no_delete ON platform_admin AS RESTRICTIVE FOR DELETE USING (false);
CREATE POLICY platform_admin_credential_definers ON platform_admin_credential TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner')) WITH CHECK (session_user IN ('iem_support', 'iem_owner'));
CREATE POLICY platform_admin_setup_token_definers ON platform_admin_setup_token TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner')) WITH CHECK (session_user IN ('iem_support', 'iem_owner'));
CREATE POLICY platform_admin_session_definers ON platform_admin_session TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner')) WITH CHECK (session_user IN ('iem_support', 'iem_owner'));
CREATE POLICY platform_admin_attempt_definers ON platform_admin_attempt TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner')) WITH CHECK (session_user IN ('iem_support', 'iem_owner'));
-- Append-only: no policy for UPDATE or DELETE, and row security is forced on the owner too.
CREATE POLICY platform_admin_event_read ON platform_admin_event FOR SELECT TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner'));
CREATE POLICY platform_admin_event_insert ON platform_admin_event FOR INSERT TO iem_owner
  WITH CHECK (session_user IN ('iem_support', 'iem_owner'));
--> statement-breakpoint
CREATE POLICY tenant_isolation ON support_access
  USING (tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id = app_current_tenant_id());
-- One support person's own rows across centers, for their list and for closing their account. The definers set
-- app.platform_admin_id to the account they work on; iem_app is never the login here.
CREATE POLICY support_access_own_rows ON support_access FOR SELECT TO iem_owner
  USING (session_user IN ('iem_support', 'iem_owner')
         AND platform_admin_id = nullif(current_setting('app.platform_admin_id', true), '')::uuid);
-- In a center's own context: its owner only.
CREATE POLICY support_access_select ON support_access AS RESTRICTIVE FOR SELECT
  USING (session_user IN ('iem_support', 'iem_owner')
         OR coalesce(app_current_actor_type() = 'user' AND app_current_role() = 'owner', false));
CREATE POLICY support_access_insert ON support_access AS RESTRICTIVE FOR INSERT
  WITH CHECK (current_user = 'iem_owner' AND session_user = 'iem_support');
CREATE POLICY support_access_update ON support_access AS RESTRICTIVE FOR UPDATE
  USING (current_user = 'iem_owner');
CREATE POLICY support_access_no_delete ON support_access AS RESTRICTIVE FOR DELETE USING (false);
CREATE POLICY tenant_isolation ON support_view
  USING (tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id = app_current_tenant_id());
CREATE POLICY support_view_definers ON support_view AS RESTRICTIVE
  USING (current_user = 'iem_owner' AND session_user = 'iem_support')
  WITH CHECK (current_user = 'iem_owner' AND session_user = 'iem_support');
CREATE POLICY support_view_no_update ON support_view AS RESTRICTIVE FOR UPDATE USING (false);
CREATE POLICY support_view_no_delete ON support_view AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT (id, tenant_id, platform_admin_id, support_code, reason_code, reason_text, minutes, request_expires_at,
              decision, decided_by_user_id, decided_at, opened_at, expires_at, ended_at, end_reason, created_at)
  ON support_access TO iem_app;
--> statement-breakpoint
CREATE POLICY notification_support_insert ON notification AS RESTRICTIVE FOR INSERT
  WITH CHECK (kind NOT LIKE 'support.%' OR current_user = 'iem_owner');
--> statement-breakpoint

-- ===== 3. What the read functions may read =====================================================
-- The restrictive read policies of four tables, split by role: iem_app keeps its rule word for word, iem_owner (the
-- definers) gets the same rule plus the `platform` actor. Payment imports stay closed: import_job_payments_tuition.
ALTER POLICY active_student_count_select ON active_student_count TO iem_app;
CREATE POLICY active_student_count_owner_select ON active_student_count AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (coalesce(app_current_actor_type() IN ('system', 'platform')
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner'), false));
ALTER POLICY staff_message_select ON staff_message TO iem_app;
CREATE POLICY staff_message_owner_select ON staff_message AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (coalesce(app_current_actor_type() IN ('system', 'platform')
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner')
                  OR (app_current_actor_type() = 'anonymous' AND message_type = 'password_reset'
                      AND status IN ('queued', 'cancelled')), false));
ALTER POLICY message_owner_select ON message
  USING (coalesce(app_current_actor_type() IN ('system', 'platform')
                  OR (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'))
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'accountant'
                      AND 'accountant' = ANY ((SELECT app_teaching_margin_roles())::text[])), false));
ALTER POLICY restricted_import_kind ON import_job TO iem_app;
CREATE POLICY restricted_import_kind_owner ON import_job AS RESTRICTIVE TO iem_owner
  USING (app_can_use_import_kind(kind, branch_id)
         OR coalesce(app_current_actor_type() = 'platform' AND kind <> 'payments', false))
  WITH CHECK (app_can_use_import_kind(kind, branch_id));
--> statement-breakpoint
-- Trigger functions PUBLIC could execute (they cannot be called, but the support login's list must be exact).
REVOKE ALL ON FUNCTION follow_up_task_guard(), guardian_merge_guard(), pause_guard(), pause_stamp(), refund_guard(),
  student_merge_guard() FROM PUBLIC;
--> statement-breakpoint

-- ===== 4. The steps of a request and a visit (ADR 0027 §5) =====================================
CREATE FUNCTION support_access_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF num_nonnulls(NEW.decision, NEW.opened_at, NEW.ended_at) > 0 THEN
      RAISE EXCEPTION 'a support request starts undecided' USING ERRCODE = 'check_violation', CONSTRAINT = 'support_access_step';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.platform_admin_id, NEW.support_code, NEW.reason_code, NEW.reason_text, NEW.minutes,
      NEW.request_expires_at, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.platform_admin_id, OLD.support_code, OLD.reason_code, OLD.reason_text,
      OLD.minutes, OLD.request_expires_at, OLD.created_at) THEN
    RAISE EXCEPTION 'a support request does not change' USING ERRCODE = 'check_violation', CONSTRAINT = 'support_access_immutable';
  END IF;
  -- Exactly one step at a time, never back: decide, then open, or end.
  IF OLD.ended_at IS NOT NULL OR OLD.decision IS NOT DISTINCT FROM 'declined'
     OR (NEW.decision, NEW.decided_by_user_id, NEW.decided_at) IS DISTINCT FROM (OLD.decision, OLD.decided_by_user_id, OLD.decided_at)
        AND (OLD.decision IS NOT NULL OR num_nonnulls(NEW.opened_at, NEW.ended_at) > 0)
     OR (NEW.opened_at, NEW.expires_at, NEW.opened_session_id) IS DISTINCT FROM (OLD.opened_at, OLD.expires_at, OLD.opened_session_id)
        AND (OLD.opened_at IS NOT NULL OR OLD.decision IS DISTINCT FROM 'approved' OR NEW.ended_at IS NOT NULL) THEN
    RAISE EXCEPTION 'this step of a support request is not possible' USING ERRCODE = 'check_violation', CONSTRAINT = 'support_access_step';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER platform_admin_credential_touch_updated_at BEFORE UPDATE ON platform_admin_credential
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER support_access_guard BEFORE INSERT OR UPDATE ON support_access
  FOR EACH ROW EXECUTE FUNCTION support_access_guard();
--> statement-breakpoint
-- The state of a row now: requested | approved | declined | lapsed | withdrawn | approval_cancelled | open | ended | expired.
CREATE FUNCTION app_support_access_state(p_decision text, p_request_expires_at timestamptz, p_opened_at timestamptz,
                                         p_expires_at timestamptz, p_ended_at timestamptz, p_end_reason text)
  RETURNS text LANGUAGE sql VOLATILE
AS $$ SELECT CASE
        WHEN p_ended_at IS NOT NULL AND p_opened_at IS NOT NULL THEN 'ended'
        WHEN p_ended_at IS NOT NULL THEN CASE p_end_reason WHEN 'approval_cancelled' THEN 'approval_cancelled' ELSE 'withdrawn' END
        WHEN p_opened_at IS NOT NULL THEN CASE WHEN p_expires_at > clock_timestamp() THEN 'open' ELSE 'expired' END
        WHEN p_decision = 'declined' THEN 'declined'
        WHEN p_request_expires_at <= clock_timestamp() THEN 'lapsed'
        WHEN p_decision = 'approved' THEN 'approved'
        ELSE 'requested'
      END $$;
--> statement-breakpoint

-- ===== 5. Internal helpers (nobody may execute them; the definers below run as iem_owner) ======
-- Only the support login, only READ COMMITTED: an older snapshot would keep reading after "End now" (ADR 0027 §6).
CREATE FUNCTION app_support_require_login() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF session_user <> 'iem_support' THEN
    RAISE EXCEPTION 'only the support login may do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'support functions need READ COMMITTED' USING ERRCODE = 'invalid_transaction_state';
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_support_require_operator() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF session_user <> 'iem_owner' THEN
    RAISE EXCEPTION 'support accounts are managed by the operator script' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'support functions need READ COMMITTED' USING ERRCODE = 'invalid_transaction_state';
  END IF;
END
$$;
--> statement-breakpoint
-- The context of one center, for the rest of the transaction. Nothing of the caller's settings is kept.
CREATE FUNCTION app_support_enter_tenant(p_tenant_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true),
          set_config('app.actor_type', CASE WHEN session_user = 'iem_support' THEN 'platform' ELSE 'system' END, true),
          set_config('app.tenant_id', coalesce(p_tenant_id::text, ''), true);
END
$$;
--> statement-breakpoint
-- One entry in the current center's audit log. The actor follows from the login: support, the operator (system) or staff.
CREATE FUNCTION app_support_audit(p_action text, p_support_access_id uuid, p_platform_admin_id uuid, p_data jsonb) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
  INSERT INTO public.audit_log (tenant_id, actor_type, actor_user_id, platform_admin_id, action, entity_type, entity_id, data)
  VALUES (public.app_current_tenant_id(),
          CASE session_user WHEN 'iem_support' THEN 'platform' WHEN 'iem_owner' THEN 'system' ELSE 'user' END,
          CASE WHEN session_user NOT IN ('iem_support', 'iem_owner') THEN public.app_current_user_id() END,
          CASE WHEN session_user = 'iem_support' THEN p_platform_admin_id END,
          p_action, 'support_access', p_support_access_id::text, p_data)
$$;
--> statement-breakpoint
-- One notice to each active owner of the current center, but not to the person who did it.
CREATE FUNCTION app_support_notify(p_kind text, p_support_access_id uuid) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
  INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
  SELECT u.tenant_id, u.id, p_kind, 'support_access', p_support_access_id
    FROM public.app_user u
   WHERE u.tenant_id = public.app_current_tenant_id() AND u.role = 'owner' AND u.status = 'active'
     AND u.id IS DISTINCT FROM public.app_current_user_id()
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_event(p_platform_admin_id uuid, p_event text, p_ip_key bytea, p_data jsonb) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
  INSERT INTO public.platform_admin_event (platform_admin_id, event, ip_key, data, created_at)
  VALUES (p_platform_admin_id, p_event, p_ip_key, p_data, clock_timestamp())
$$;
--> statement-breakpoint
-- Ends what is still running for one support person, in every center: visits only, or requests too. Each center gets its
-- own entry; its owners are told about a visit. Requests that lapsed and visits out of time are left as they are.
-- The caller holds the lock on the platform_admin row. Lock order everywhere: account, session, support_access.
CREATE FUNCTION app_support_end_for_admin(p_platform_admin_id uuid, p_end_reason text, p_visits_only boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
  v_tenants uuid[];
  v_opened boolean;
  v_now timestamptz := clock_timestamp();
BEGIN
  PERFORM set_config('app.platform_admin_id', p_platform_admin_id::text, true);
  SELECT array_agg(a.id ORDER BY a.id), array_agg(a.tenant_id ORDER BY a.id) INTO v_ids, v_tenants
    FROM public.support_access a
   WHERE a.platform_admin_id = p_platform_admin_id AND a.ended_at IS NULL AND a.decision IS DISTINCT FROM 'declined'
     AND coalesce(a.expires_at, a.request_expires_at) > v_now AND (a.opened_at IS NOT NULL OR NOT p_visits_only);
  FOR i IN 1 .. coalesce(cardinality(v_ids), 0) LOOP
    PERFORM public.app_support_enter_tenant(v_tenants[i]);
    UPDATE public.support_access a SET ended_at = v_now, end_reason = p_end_reason
     WHERE a.tenant_id = v_tenants[i] AND a.id = v_ids[i] AND a.ended_at IS NULL AND a.decision IS DISTINCT FROM 'declined'
    RETURNING a.opened_at IS NOT NULL INTO v_opened;
    IF FOUND THEN
      PERFORM public.app_support_audit(CASE WHEN v_opened THEN 'support.ended' ELSE 'support.withdrawn' END,
                                       v_ids[i], p_platform_admin_id, jsonb_build_object('endReason', p_end_reason));
      IF v_opened THEN
        PERFORM public.app_support_notify('support.ended', v_ids[i]);
      END IF;
    END IF;
  END LOOP;
  PERFORM public.app_support_enter_tenant(NULL);
END
$$;
--> statement-breakpoint
-- Closes every way in for an account: session, setup link, started checks, requests and visits (lock, disable, reset).
-- A started check must not outlive a reset: the app may have verified it against the old password.
CREATE FUNCTION app_admin_close_access(p_platform_admin_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.platform_admin_session SET ended_at = clock_timestamp()
   WHERE platform_admin_id = p_platform_admin_id AND ended_at IS NULL;
  UPDATE public.platform_admin_setup_token SET ended_at = clock_timestamp()
   WHERE platform_admin_id = p_platform_admin_id AND ended_at IS NULL;
  UPDATE public.platform_admin_attempt SET used_at = clock_timestamp()
   WHERE platform_admin_id = p_platform_admin_id AND used_at IS NULL;
  PERFORM public.app_support_end_for_admin(p_platform_admin_id, 'account_closed', false);
END
$$;
--> statement-breakpoint
-- Locks the account at 10 failures in a row, which also ends a running visit (ADR 0027 §4). True when it did.
CREATE FUNCTION app_admin_lock_if_due(p_platform_admin_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.platform_admin SET status = 'locked'
   WHERE id = p_platform_admin_id AND status = 'active' AND failed_in_a_row >= 10;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM public.app_admin_event(p_platform_admin_id, 'account.locked', NULL, NULL);
  PERFORM public.app_admin_close_access(p_platform_admin_id);
  RETURN true;
END
$$;
--> statement-breakpoint
-- The live session of app.admin_session_hash, with its idle time renewed and its account locked against a parallel
-- disable. All NULL when there is none.
CREATE FUNCTION app_admin_session_use(OUT session_id uuid, OUT admin_id uuid, OUT support_code text, OUT session_expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_hash text := nullif(current_setting('app.admin_session_hash', true), '');
  v_admin uuid;
  v_code text;
  v_now timestamptz;
BEGIN
  PERFORM public.app_support_require_login();
  SELECT s.platform_admin_id INTO v_admin FROM public.platform_admin_session s WHERE s.token_hash = v_hash;
  SELECT a.support_code INTO v_code FROM public.platform_admin a
   WHERE a.id = v_admin AND a.status = 'active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_now := clock_timestamp();
  UPDATE public.platform_admin_session s
     SET last_seen_at = v_now, idle_expires_at = least(v_now + interval '15 minutes', s.expires_at)
   WHERE s.token_hash = v_hash AND s.ended_at IS NULL AND s.idle_expires_at > v_now AND s.expires_at > v_now
  RETURNING s.id, s.expires_at INTO session_id, session_expires_at;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  admin_id := v_admin;
  support_code := v_code;
  PERFORM set_config('app.platform_admin_id', v_admin::text, true);
END
$$;
--> statement-breakpoint
-- Uses an attempt: once, within 60 seconds, for its own kind, account and session, with a code whose time step was not
-- used before. The caller holds the account's lock. False = refused, with the cause in platform_admin_event.
CREATE FUNCTION app_admin_attempt_use(p_attempt_id uuid, p_kind text, p_platform_admin_id uuid, p_session_id uuid,
                                      p_verified boolean, p_step bigint) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_ip bytea;
  v_reason text;
BEGIN
  UPDATE public.platform_admin_attempt t SET used_at = v_now
   WHERE t.id = p_attempt_id AND t.kind = p_kind AND t.platform_admin_id = p_platform_admin_id
     AND t.session_id IS NOT DISTINCT FROM p_session_id AND t.used_at IS NULL AND t.expires_at > v_now
  RETURNING t.ip_key INTO v_ip;
  IF NOT FOUND THEN
    v_reason := 'attempt_invalid';
  ELSIF p_verified IS NOT TRUE OR p_step IS NULL THEN
    v_reason := 'not_verified';
  ELSIF abs(p_step - floor(extract(epoch FROM v_now) / 30)) > 2 THEN
    v_reason := 'step_out_of_range'; -- one step of drift, one for the two servers' clocks
  ELSE
    UPDATE public.platform_admin_credential c SET last_totp_step = p_step
     WHERE c.platform_admin_id = p_platform_admin_id AND c.last_totp_step < p_step;
    IF NOT FOUND THEN
      v_reason := 'code_reused';
    END IF;
  END IF;
  IF v_reason IS NULL THEN
    UPDATE public.platform_admin_attempt SET succeeded_at = v_now WHERE id = p_attempt_id;
    -- A successful sign-in starts the count again; a code check only takes its own count back.
    UPDATE public.platform_admin
       SET failed_in_a_row = CASE p_kind WHEN 'sign_in' THEN 0 ELSE greatest(failed_in_a_row - 1, 0) END
     WHERE id = p_platform_admin_id;
    RETURN true;
  END IF;
  PERFORM public.app_admin_event(p_platform_admin_id, p_kind || '_failed', v_ip, jsonb_build_object('reason', v_reason));
  PERFORM public.app_admin_lock_if_due(p_platform_admin_id);
  RETURN false;
END
$$;
--> statement-breakpoint

-- ===== 6. Accounts: for the operator script only (login iem_owner; granted to nobody) ==========
CREATE FUNCTION app_admin_issue_setup_token(p_platform_admin_id uuid, p_token_hash text) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
  INSERT INTO public.platform_admin_setup_token (platform_admin_id, token_hash, expires_at, created_at)
  VALUES (p_platform_admin_id, p_token_hash, clock_timestamp() + interval '30 minutes', clock_timestamp())
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_account_create(p_email text, p_support_code text, p_setup_token_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM public.app_support_require_operator();
  INSERT INTO public.platform_admin (email, support_code) VALUES (p_email, p_support_code) RETURNING id INTO v_id;
  PERFORM public.app_admin_issue_setup_token(v_id, p_setup_token_hash);
  PERFORM public.app_admin_event(v_id, 'account.created', NULL, NULL);
  RETURN v_id;
END
$$;
--> statement-breakpoint
-- Removes the password, second factor and sessions, and issues a new setup link. A disabled account stays disabled.
CREATE FUNCTION app_admin_account_reset(p_platform_admin_id uuid, p_setup_token_hash text) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.app_support_require_operator();
  UPDATE public.platform_admin SET status = 'invited', failed_in_a_row = 0
   WHERE id = p_platform_admin_id AND status <> 'disabled';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such support account, or it is disabled' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM public.app_admin_close_access(p_platform_admin_id);
  DELETE FROM public.platform_admin_credential WHERE platform_admin_id = p_platform_admin_id;
  PERFORM public.app_admin_issue_setup_token(p_platform_admin_id, p_setup_token_hash);
  PERFORM public.app_admin_event(p_platform_admin_id, 'account.reset', NULL, NULL);
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_account_unlock(p_platform_admin_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.app_support_require_operator();
  UPDATE public.platform_admin SET status = 'active', failed_in_a_row = 0
   WHERE id = p_platform_admin_id AND status = 'locked';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such locked support account' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM public.app_admin_event(p_platform_admin_id, 'account.unlocked', NULL, NULL);
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_admin_account_disable(p_platform_admin_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.app_support_require_operator();
  UPDATE public.platform_admin SET status = 'disabled', disabled_at = clock_timestamp()
   WHERE id = p_platform_admin_id AND status <> 'disabled';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such support account, or it is disabled already' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM public.app_admin_close_access(p_platform_admin_id);
  DELETE FROM public.platform_admin_credential WHERE platform_admin_id = p_platform_admin_id;
  PERFORM public.app_admin_event(p_platform_admin_id, 'account.disabled', NULL, NULL);
END
$$;
--> statement-breakpoint

-- ===== 7. Setup, sign-in and session (iem_support) =============================================
-- ok, with what the setup page needs (the admin id is the authenticated data of the TOTP secret), or invalid.
CREATE FUNCTION app_admin_setup_check(p_token_hash text)
  RETURNS TABLE (outcome text, admin_id uuid, email text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.app_support_require_login();
  RETURN QUERY
    SELECT 'ok'::text, a.id, a.email, t.expires_at
      FROM public.platform_admin_setup_token t JOIN public.platform_admin a ON a.id = t.platform_admin_id
     WHERE t.token_hash = p_token_hash AND t.ended_at IS NULL AND t.expires_at > clock_timestamp() AND a.status = 'invited';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text, NULL::timestamptz;
  END IF;
END
$$;
--> statement-breakpoint
-- Called after the app checked the first code of the new second factor; p_step is that code's time step.
CREATE FUNCTION app_admin_setup_complete(p_token_hash text, p_password_hash text, p_totp_secret text, p_step bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin uuid;
BEGIN
  PERFORM public.app_support_require_login();
  SELECT t.platform_admin_id INTO v_admin FROM public.platform_admin_setup_token t WHERE t.token_hash = p_token_hash;
  PERFORM 1 FROM public.platform_admin a WHERE a.id = v_admin AND a.status = 'invited' FOR NO KEY UPDATE;
  IF NOT FOUND OR p_step IS NULL OR abs(p_step - floor(extract(epoch FROM clock_timestamp()) / 30)) > 2 THEN
    RETURN 'invalid';
  END IF;
  UPDATE public.platform_admin_setup_token t SET ended_at = clock_timestamp()
   WHERE t.token_hash = p_token_hash AND t.ended_at IS NULL AND t.expires_at > clock_timestamp();
  IF NOT FOUND THEN
    RETURN 'invalid';
  END IF;
  INSERT INTO public.platform_admin_credential (platform_admin_id, password_hash, totp_secret_encrypted, last_totp_step)
  VALUES (v_admin, p_password_hash, p_totp_secret, p_step);
  UPDATE public.platform_admin SET status = 'active', failed_in_a_row = 0 WHERE id = v_admin;
  PERFORM public.app_admin_event(v_admin, 'account.setup_completed', NULL, NULL);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- Starts one password-and-code check. Every account that cannot sign in answers like an unknown email: ok and NULLs.
CREATE FUNCTION app_admin_sign_in_begin(p_email text, p_email_hmac bytea, p_ip_key bytea)
  RETURNS TABLE (attempt_id uuid, outcome text, admin_id uuid, password_hash text, totp_secret text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_admin public.platform_admin;
  v_now timestamptz;
  v_reason text;
BEGIN
  PERFORM public.app_support_require_login();
  IF p_email IS NULL OR octet_length(p_email_hmac) IS DISTINCT FROM 32 OR octet_length(p_ip_key) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'an email and two 32-byte digests are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Parallel requests wait here, so each counts the others. Always email first, then IP.
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_email:' || encode(p_email_hmac, 'hex'), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_ip:' || encode(p_ip_key, 'hex'), 0));
  v_now := clock_timestamp();
  IF (SELECT count(*) FROM public.platform_admin_attempt t
       WHERE t.email_hmac = p_email_hmac AND t.succeeded_at IS NULL AND t.created_at > v_now - interval '15 minutes') >= 5
     OR (SELECT count(*) FROM public.platform_admin_attempt t
          WHERE t.ip_key = p_ip_key AND t.kind = 'sign_in' AND t.succeeded_at IS NULL
            AND t.created_at > v_now - interval '15 minutes') >= 5 THEN
    -- One entry per IP and window: refused requests must not fill the log.
    IF NOT EXISTS (SELECT 1 FROM public.platform_admin_event e
                    WHERE e.ip_key = p_ip_key AND e.event = 'sign_in_limited' AND e.created_at > v_now - interval '15 minutes') THEN
      PERFORM public.app_admin_event(NULL, 'sign_in_limited', p_ip_key, NULL);
    END IF;
    outcome := 'too_many_attempts';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT * INTO v_admin FROM public.platform_admin a WHERE a.email = lower(btrim(p_email)) FOR NO KEY UPDATE;
  IF v_admin.id IS NULL THEN
    v_reason := 'unknown_account';
  ELSIF v_admin.status <> 'active' THEN
    v_reason := v_admin.status;
  ELSIF public.app_admin_lock_if_due(v_admin.id) THEN
    v_reason := 'locked'; -- ten checks were started and none succeeded
  ELSE
    -- Counted as failed from the start: breaking off the request gains nothing.
    UPDATE public.platform_admin SET failed_in_a_row = failed_in_a_row + 1 WHERE id = v_admin.id;
    SELECT c.password_hash, c.totp_secret_encrypted INTO password_hash, totp_secret
      FROM public.platform_admin_credential c WHERE c.platform_admin_id = v_admin.id;
    admin_id := v_admin.id;
  END IF;
  IF v_reason IS NOT NULL THEN
    PERFORM public.app_admin_event(v_admin.id, 'sign_in_failed', p_ip_key, jsonb_build_object('reason', v_reason));
  END IF;
  INSERT INTO public.platform_admin_attempt (platform_admin_id, kind, email_hmac, ip_key, expires_at, created_at)
  VALUES (admin_id, 'sign_in', p_email_hmac, p_ip_key, v_now + interval '60 seconds', v_now)
  RETURNING id INTO attempt_id;
  outcome := 'ok';
  RETURN NEXT;
END
$$;
--> statement-breakpoint
-- p_verified: the app found the password right and the code right for p_step. ok starts the session of p_token_hash and
-- ends the person's earlier one, with its visit.
CREATE FUNCTION app_admin_sign_in_finish(p_attempt_id uuid, p_verified boolean, p_step bigint, p_token_hash text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin uuid;
  v_ip bytea;
  v_now timestamptz;
BEGIN
  PERFORM public.app_support_require_login();
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a session token hash is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT t.platform_admin_id, t.ip_key INTO v_admin, v_ip FROM public.platform_admin_attempt t
   WHERE t.id = p_attempt_id AND t.kind = 'sign_in';
  IF v_admin IS NULL THEN
    -- Unknown email or an account that cannot sign in (its event was written by begin), or no such attempt.
    UPDATE public.platform_admin_attempt SET used_at = clock_timestamp()
     WHERE id = p_attempt_id AND kind = 'sign_in' AND used_at IS NULL;
    IF NOT FOUND THEN
      PERFORM public.app_admin_event(NULL, 'sign_in_failed', v_ip, jsonb_build_object('reason', 'attempt_invalid'));
    END IF;
    RETURN 'refused';
  END IF;
  PERFORM 1 FROM public.platform_admin a WHERE a.id = v_admin AND a.status = 'active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    -- Locked, reset or disabled since begin.
    UPDATE public.platform_admin_attempt SET used_at = clock_timestamp() WHERE id = p_attempt_id AND used_at IS NULL;
    PERFORM public.app_admin_event(v_admin, 'sign_in_failed', v_ip, jsonb_build_object('reason', 'account_closed'));
    RETURN 'refused';
  END IF;
  IF NOT public.app_admin_attempt_use(p_attempt_id, 'sign_in', v_admin, NULL, p_verified, p_step) THEN
    RETURN 'refused';
  END IF;
  UPDATE public.platform_admin_session SET ended_at = clock_timestamp() WHERE platform_admin_id = v_admin AND ended_at IS NULL;
  PERFORM public.app_support_end_for_admin(v_admin, 'session_replaced', true);
  v_now := clock_timestamp();
  INSERT INTO public.platform_admin_session (platform_admin_id, token_hash, last_seen_at, idle_expires_at, expires_at, created_at)
  VALUES (v_admin, p_token_hash, v_now, v_now + interval '15 minutes', v_now + interval '4 hours', v_now);
  PERFORM public.app_admin_event(v_admin, 'sign_in', v_ip, NULL);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- No row: no live session.
CREATE FUNCTION app_admin_session_touch() RETURNS TABLE (admin_id uuid, support_code text, expires_at timestamptz)
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT s.admin_id, s.support_code, s.session_expires_at FROM public.app_admin_session_use() s WHERE s.session_id IS NOT NULL $$;
--> statement-breakpoint
CREATE FUNCTION app_admin_sign_out() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN
    RETURN;
  END IF;
  UPDATE public.platform_admin_session SET ended_at = clock_timestamp() WHERE id = s.session_id;
  PERFORM public.app_support_end_for_admin(s.admin_id, 'signed_out', true);
  PERFORM public.app_admin_event(s.admin_id, 'sign_out', NULL, NULL);
END
$$;
--> statement-breakpoint
-- A fresh code before opening a center: ok | too_many_attempts | no_session.
CREATE FUNCTION app_admin_step_up_begin(p_ip_key bytea) RETURNS TABLE (attempt_id uuid, outcome text, totp_secret text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL OR public.app_admin_lock_if_due(s.admin_id) THEN
    outcome := 'no_session';
  ELSIF (SELECT count(*) FROM public.platform_admin_attempt t
          WHERE t.platform_admin_id = s.admin_id AND t.kind = 'step_up' AND t.succeeded_at IS NULL
            AND t.created_at > v_now - interval '15 minutes') >= 5 THEN
    PERFORM public.app_admin_event(s.admin_id, 'step_up_limited', p_ip_key, NULL);
    outcome := 'too_many_attempts';
  ELSE
    UPDATE public.platform_admin SET failed_in_a_row = failed_in_a_row + 1 WHERE id = s.admin_id;
    SELECT c.totp_secret_encrypted INTO totp_secret FROM public.platform_admin_credential c WHERE c.platform_admin_id = s.admin_id;
    INSERT INTO public.platform_admin_attempt (platform_admin_id, kind, session_id, ip_key, expires_at, created_at)
    VALUES (s.admin_id, 'step_up', s.session_id, p_ip_key, v_now + interval '60 seconds', v_now)
    RETURNING id INTO attempt_id;
    outcome := 'ok';
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint

-- ===== 8. Requests and visits (iem_support) ====================================================
-- The center of one exact subdomain, or no row. Every lookup is logged, without the typed text.
CREATE FUNCTION app_support_center_find(p_subdomain text) RETURNS TABLE (tenant_id uuid, name text, status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_tenant uuid;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN
    RETURN;
  END IF;
  SELECT d.tenant_id INTO v_tenant FROM public.tenant_domain d WHERE d.subdomain = lower(btrim(p_subdomain));
  PERFORM public.app_admin_event(s.admin_id, 'center.looked_up', NULL, jsonb_build_object('tenantId', v_tenant));
  PERFORM public.app_support_enter_tenant(v_tenant);
  RETURN QUERY SELECT t.id, t.name, t.status FROM public.tenant t WHERE t.id = v_tenant;
END
$$;
--> statement-breakpoint
-- ok | no_session | invalid | center_not_active (also an unknown id) | already_open | too_many_requests
CREATE FUNCTION app_support_request_create(p_tenant_id uuid, p_reason_code text, p_reason_text text, p_minutes integer)
  RETURNS TABLE (outcome text, id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_text text := btrim(p_reason_text);
  v_now timestamptz;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN
    outcome := 'no_session'; RETURN NEXT; RETURN;
  END IF;
  IF p_reason_code IS NULL OR p_reason_code NOT IN ('delivery', 'import', 'setup', 'other')
     OR v_text IS NULL OR char_length(v_text) NOT BETWEEN 10 AND 500 OR p_minutes IS NULL OR p_minutes NOT IN (15, 30, 60) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  PERFORM public.app_support_enter_tenant(p_tenant_id);
  PERFORM 1 FROM public.tenant t WHERE t.id = p_tenant_id AND t.status = 'active';
  IF NOT FOUND THEN
    outcome := 'center_not_active'; RETURN NEXT; RETURN;
  END IF;
  -- One request at a time per center, so the limits hold for parallel requests.
  PERFORM pg_advisory_xact_lock(hashtextextended('support_request:' || p_tenant_id::text, 0));
  v_now := clock_timestamp();
  IF EXISTS (SELECT 1 FROM public.support_access a
              WHERE a.tenant_id = p_tenant_id AND a.platform_admin_id = s.admin_id
                AND public.app_support_access_state(a.decision, a.request_expires_at, a.opened_at, a.expires_at, a.ended_at, a.end_reason)
                    IN ('requested', 'approved', 'open')) THEN
    outcome := 'already_open'; RETURN NEXT; RETURN;
  END IF;
  IF (SELECT count(*) >= 6 OR count(*) FILTER (WHERE a.platform_admin_id = s.admin_id) >= 3 FROM public.support_access a
       WHERE a.tenant_id = p_tenant_id AND a.created_at > v_now - interval '24 hours') THEN
    outcome := 'too_many_requests'; RETURN NEXT; RETURN;
  END IF;
  INSERT INTO public.support_access (tenant_id, platform_admin_id, support_code, reason_code, reason_text, minutes, created_at, request_expires_at)
  VALUES (p_tenant_id, s.admin_id, s.support_code, p_reason_code, v_text, p_minutes, v_now, v_now + interval '24 hours')
  RETURNING support_access.id INTO id;
  PERFORM public.app_support_audit('support.requested', id, s.admin_id,
                                   jsonb_build_object('reasonCode', p_reason_code, 'minutes', p_minutes));
  PERFORM public.app_support_notify('support.requested', id);
  outcome := 'ok';
  RETURN NEXT;
END
$$;
--> statement-breakpoint
-- The caller's own requests and visits, newest first, at most 50. No row without a session.
CREATE FUNCTION app_support_request_list()
  RETURNS TABLE (id uuid, tenant_id uuid, center_name text, reason_code text, reason_text text, minutes integer, state text,
                 created_at timestamptz, request_expires_at timestamptz, decided_at timestamptz, opened_at timestamptz,
                 expires_at timestamptz, ended_at timestamptz, end_reason text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  r record;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN
    RETURN;
  END IF;
  FOR r IN SELECT a.* FROM public.support_access a WHERE a.platform_admin_id = s.admin_id
            ORDER BY a.created_at DESC, a.id DESC LIMIT 50 LOOP
    PERFORM public.app_support_enter_tenant(r.tenant_id);
    SELECT t.name INTO center_name FROM public.tenant t WHERE t.id = r.tenant_id;
    id := r.id; tenant_id := r.tenant_id; reason_code := r.reason_code; reason_text := r.reason_text; minutes := r.minutes;
    state := public.app_support_access_state(r.decision, r.request_expires_at, r.opened_at, r.expires_at, r.ended_at, r.end_reason);
    created_at := r.created_at; request_expires_at := r.request_expires_at; decided_at := r.decided_at;
    opened_at := r.opened_at; expires_at := r.expires_at; ended_at := r.ended_at; end_reason := r.end_reason;
    RETURN NEXT;
  END LOOP;
END
$$;
--> statement-breakpoint
-- The caller's own row, locked, with its center's context set. NULL id: not theirs or unknown. Internal.
CREATE FUNCTION app_support_own_access(p_platform_admin_id uuid, p_id uuid, OUT id uuid, OUT tenant_id uuid, OUT state text,
                                       OUT minutes integer, OUT opened_session_id uuid)
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  a public.support_access;
  v_tenant uuid;
BEGIN
  SELECT x.tenant_id INTO v_tenant FROM public.support_access x WHERE x.id = p_id AND x.platform_admin_id = p_platform_admin_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM public.app_support_enter_tenant(v_tenant);
  SELECT * INTO a FROM public.support_access x WHERE x.tenant_id = v_tenant AND x.id = p_id FOR NO KEY UPDATE;
  id := a.id; tenant_id := a.tenant_id; minutes := a.minutes; opened_session_id := a.opened_session_id;
  state := public.app_support_access_state(a.decision, a.request_expires_at, a.opened_at, a.expires_at, a.ended_at, a.end_reason);
END
$$;
--> statement-breakpoint
-- ok | no_session | not_found | not_possible
CREATE FUNCTION app_support_request_withdraw(p_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  s record;
  a record;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN RETURN 'no_session'; END IF;
  SELECT * INTO a FROM public.app_support_own_access(s.admin_id, p_id);
  IF a.id IS NULL THEN RETURN 'not_found'; END IF;
  IF a.state NOT IN ('requested', 'approved') THEN RETURN 'not_possible'; END IF;
  UPDATE public.support_access SET ended_at = clock_timestamp(), end_reason = 'withdrawn' WHERE tenant_id = a.tenant_id AND id = a.id;
  PERFORM public.app_support_audit('support.withdrawn', a.id, s.admin_id, jsonb_build_object('endReason', 'withdrawn'));
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- Starts the clock. ok | no_session | not_found | refused (the code) | not_possible | center_not_active | other_visit_open
CREATE FUNCTION app_support_visit_open(p_id uuid, p_attempt_id uuid, p_verified boolean, p_step bigint)
  RETURNS TABLE (outcome text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  a record;
  v_now timestamptz;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN
    outcome := 'no_session'; RETURN NEXT; RETURN;
  END IF;
  -- The attempt first: it is used up whatever comes next.
  IF NOT public.app_admin_attempt_use(p_attempt_id, 'step_up', s.admin_id, s.session_id, p_verified, p_step) THEN
    outcome := 'refused'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO a FROM public.app_support_own_access(s.admin_id, p_id);
  v_now := clock_timestamp();
  IF a.id IS NULL THEN
    outcome := 'not_found';
  ELSIF a.state <> 'approved' THEN
    outcome := 'not_possible';
  ELSIF NOT EXISTS (SELECT 1 FROM public.tenant t WHERE t.id = a.tenant_id AND t.status = 'active') THEN
    outcome := 'center_not_active';
  -- The account's lock (app_admin_session_use) makes this check and the update one step.
  ELSIF EXISTS (SELECT 1 FROM public.support_access x
                 WHERE x.platform_admin_id = s.admin_id AND x.opened_at IS NOT NULL AND x.ended_at IS NULL AND x.expires_at > v_now) THEN
    outcome := 'other_visit_open';
  ELSE
    UPDATE public.support_access x
       SET opened_at = v_now, expires_at = v_now + pg_catalog.make_interval(mins => a.minutes), opened_session_id = s.session_id
     WHERE x.tenant_id = a.tenant_id AND x.id = a.id
    RETURNING x.expires_at INTO expires_at;
    PERFORM public.app_support_audit('support.opened', a.id, s.admin_id, jsonb_build_object(
      'expiresAt', to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
    PERFORM public.app_support_notify('support.opened', a.id);
    outcome := 'ok';
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
-- ok | no_session | not_found | not_possible
CREATE FUNCTION app_support_visit_end(p_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  s record;
  a record;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN RETURN 'no_session'; END IF;
  SELECT * INTO a FROM public.app_support_own_access(s.admin_id, p_id);
  IF a.id IS NULL THEN RETURN 'not_found'; END IF;
  IF a.state <> 'open' THEN RETURN 'not_possible'; END IF;
  UPDATE public.support_access SET ended_at = clock_timestamp(), end_reason = 'support_ended' WHERE tenant_id = a.tenant_id AND id = a.id;
  PERFORM public.app_support_audit('support.ended', a.id, s.admin_id, jsonb_build_object('endReason', 'support_ended'));
  PERFORM public.app_support_notify('support.ended', a.id);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
-- Step 1 of every screen: writes the center's audit entry and the row that step 2 needs. The caller must COMMIT before
-- it reads. ok | no_session | not_found | refused (also audited; returned, not raised, so the entry stays).
CREATE FUNCTION app_support_view_open(p_id uuid, p_view_code text) RETURNS TABLE (outcome text, view_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  a record;
  v_view text := CASE WHEN p_view_code IN ('overview', 'delivery', 'imports') THEN p_view_code END;
  v_refusal text;
BEGIN
  SELECT * INTO s FROM public.app_admin_session_use();
  IF s.session_id IS NULL THEN
    outcome := 'no_session'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO a FROM public.app_support_own_access(s.admin_id, p_id);
  IF a.id IS NULL THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;
  v_refusal := CASE
    WHEN a.state = 'expired' THEN 'expired'
    WHEN a.state = 'ended' OR (a.state = 'open' AND a.opened_session_id IS DISTINCT FROM s.session_id) THEN 'ended'
    WHEN a.state <> 'open' THEN 'not_opened'
    WHEN NOT EXISTS (SELECT 1 FROM public.tenant t WHERE t.id = a.tenant_id AND t.status = 'active') THEN 'center_not_active'
    WHEN v_view IS NULL THEN 'unknown_view'
  END;
  IF v_refusal IS NOT NULL THEN
    PERFORM public.app_support_audit('support.refused', a.id, s.admin_id, jsonb_build_object('view', v_view, 'refusal', v_refusal));
    outcome := 'refused'; RETURN NEXT; RETURN;
  END IF;
  PERFORM public.app_support_audit('support.viewed', a.id, s.admin_id, jsonb_build_object('view', v_view));
  INSERT INTO public.support_view (tenant_id, support_access_id, view_code, opened_at, xact)
  VALUES (a.tenant_id, a.id, v_view, clock_timestamp(), pg_current_xact_id())
  RETURNING support_view.id INTO view_id;
  outcome := 'ok';
  RETURN NEXT;
END
$$;
--> statement-breakpoint

-- ===== 9. The three views (iem_support). Fixed columns; never a person, free text, an amount or a file name ==========
-- Checks everything again and sets the context of the visit's center with all its branches; raises 42501 otherwise.
-- Settings: app.admin_session_hash, app.support_access_id, app.support_view_id; app.tenant_id must be the visit's center.
-- VOLATILE, unlike the read functions that call it: its checks then take a new snapshot, so a statement or cursor that
-- was opened before "End now" and first runs after it is refused. It writes nothing (and runs in READ ONLY only).
CREATE FUNCTION app_support_read_begin(p_view_code text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_asked uuid := public.app_current_tenant_id();
  v_access uuid := nullif(current_setting('app.support_access_id', true), '')::uuid;
  v_view uuid := nullif(current_setting('app.support_view_id', true), '')::uuid;
  v_admin uuid;
  v_session uuid;
  v_tenant uuid;
  v_now timestamptz := clock_timestamp();
BEGIN
  PERFORM public.app_support_require_login();
  IF current_setting('transaction_read_only') <> 'on' THEN
    RAISE EXCEPTION 'support reads only in a READ ONLY transaction' USING ERRCODE = 'invalid_transaction_state';
  END IF;
  SELECT s.id, s.platform_admin_id INTO v_session, v_admin
    FROM public.platform_admin_session s JOIN public.platform_admin a ON a.id = s.platform_admin_id AND a.status = 'active'
   WHERE s.token_hash = nullif(current_setting('app.admin_session_hash', true), '')
     AND s.ended_at IS NULL AND s.idle_expires_at > v_now AND s.expires_at > v_now;
  PERFORM set_config('app.platform_admin_id', coalesce(v_admin::text, ''), true);
  SELECT x.tenant_id INTO v_tenant FROM public.support_access x
   WHERE x.id = v_access AND x.platform_admin_id = v_admin AND x.opened_session_id = v_session
     AND x.ended_at IS NULL AND x.expires_at > v_now;
  IF v_tenant IS NOT NULL AND v_tenant IS NOT DISTINCT FROM v_asked THEN
    PERFORM public.app_support_enter_tenant(v_tenant);
    PERFORM 1 FROM public.support_view v JOIN public.tenant t ON t.id = v.tenant_id AND t.status = 'active'
      WHERE v.tenant_id = v_tenant AND v.id = v_view AND v.support_access_id = v_access AND v.view_code = p_view_code
        AND v.opened_at > v_now - interval '30 seconds'
        -- Committed by another transaction: else the read could be kept and the audit entry rolled back.
        AND v.xact IS DISTINCT FROM pg_current_xact_id_if_assigned();
    IF FOUND THEN
      PERFORM set_config('app.branch_ids', coalesce((SELECT string_agg(b.id::text, ',') FROM public.branch b
                                                      WHERE b.tenant_id = v_tenant), ''), true);
      RETURN v_tenant;
    END IF;
  END IF;
  RAISE EXCEPTION 'no open support visit for this view' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
-- One row. branches: [{code, name, status}]; classes: [{status, count}]; staff: [{role, status, count}];
-- active_students (12 months): [{branchCode, month 'YYYY-MM', count}].
CREATE FUNCTION app_support_read_overview()
  RETURNS TABLE (center_name text, subdomain text, status text, time_zone text, branches jsonb, classes jsonb, staff jsonb, active_students jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_support_read_begin('overview');
BEGIN
  RETURN QUERY
  SELECT t.name, (SELECT min(d.subdomain) FROM public.tenant_domain d WHERE d.tenant_id = t.id), t.status, t.time_zone,
         (SELECT coalesce(jsonb_agg(jsonb_build_object('code', b.code, 'name', b.name, 'status', b.status) ORDER BY b.code), '[]')
            FROM public.branch b WHERE b.tenant_id = v_tenant),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('status', c.status, 'count', c.n) ORDER BY c.status), '[]')
            FROM (SELECT k.status, count(*) AS n FROM public.class k WHERE k.tenant_id = v_tenant GROUP BY 1) c),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('role', u.role, 'status', u.status, 'count', u.n) ORDER BY u.role, u.status), '[]')
            FROM (SELECT x.role, x.status, count(*) AS n FROM public.app_user x WHERE x.tenant_id = v_tenant GROUP BY 1, 2) u),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('branchCode', b.code, 'month', to_char(m.month, 'YYYY-MM'), 'count', m.student_count)
                                    ORDER BY m.month, b.code), '[]')
            FROM public.active_student_count m JOIN public.branch b ON b.tenant_id = m.tenant_id AND b.id = m.branch_id
           WHERE m.tenant_id = v_tenant
             AND m.month > (date_trunc('month', now() AT TIME ZONE t.time_zone) - interval '12 months')::date)
    FROM public.tenant t WHERE t.id = v_tenant;
END
$$;
--> statement-breakpoint
-- Messages filed in the last 7 days. oldest_waiting_at: the oldest of the group that is still to be sent.
CREATE FUNCTION app_support_read_delivery()
  RETURNS TABLE (audience text, message_type text, status text, error_code text, message_count integer, oldest_waiting_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_support_read_begin('delivery');
BEGIN
  RETURN QUERY
  SELECT x.audience, x.message_type, x.status, x.error_code, count(*)::integer,
         min(x.created_at) FILTER (WHERE x.status IN ('queued', 'waiting_approval', 'held_quiet_hours', 'sending'))
    FROM (SELECT 'family' AS audience, m.message_type, m.status, m.last_error_code AS error_code, m.created_at
            FROM public.message m WHERE m.tenant_id = v_tenant AND m.created_at > now() - interval '7 days'
          UNION ALL
          SELECT 'staff', m.message_type, m.status, m.last_error_code, m.created_at
            FROM public.staff_message m WHERE m.tenant_id = v_tenant AND m.created_at > now() - interval '7 days') x
   GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
END
$$;
--> statement-breakpoint
-- Imports of the last 30 days, newest first, at most 200. Payment imports are never listed.
CREATE FUNCTION app_support_read_imports()
  RETURNS TABLE (kind text, branch_code text, status text, created_at timestamptz, committed_at timestamptz, undone_at timestamptz, total_rows integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_support_read_begin('imports');
BEGIN
  RETURN QUERY
  SELECT j.kind, b.code, j.status, j.created_at, j.committed_at, j.undone_at, j.total_rows
    FROM public.import_job j JOIN public.branch b ON b.tenant_id = j.tenant_id AND b.id = j.branch_id
   WHERE j.tenant_id = v_tenant AND j.kind <> 'payments' AND j.created_at > now() - interval '30 days'
   ORDER BY j.created_at DESC, j.id DESC LIMIT 200;
END
$$;
--> statement-breakpoint

-- ===== 10. The center's owner (iem_app) ========================================================
-- An active owner of the center in a signed-in context, else 42501. Returns the row's state, locked; NULL = not found.
CREATE FUNCTION app_support_owner_access(p_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a public.support_access;
BEGIN
  IF session_user IN ('iem_support', 'iem_owner') OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS DISTINCT FROM 'owner'
     OR NOT EXISTS (SELECT 1 FROM public.app_user u WHERE u.tenant_id = public.app_current_tenant_id()
                       AND u.id = public.app_current_user_id() AND u.role = 'owner' AND u.status = 'active') THEN
    RAISE EXCEPTION 'support access is for the owner of the center' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO a FROM public.support_access x WHERE x.tenant_id = public.app_current_tenant_id() AND x.id = p_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN public.app_support_access_state(a.decision, a.request_expires_at, a.opened_at, a.expires_at, a.ended_at, a.end_reason);
END
$$;
--> statement-breakpoint
-- All three: ok | not_found | not_possible (someone was faster, or it lapsed).
CREATE FUNCTION app_support_access_decide(p_id uuid, p_decision text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_state text := public.app_support_owner_access(p_id);
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'declined') THEN
    RAISE EXCEPTION 'the decision is approved or declined' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_state IS NULL THEN RETURN 'not_found'; END IF;
  IF v_state <> 'requested' THEN RETURN 'not_possible'; END IF;
  UPDATE public.support_access
     SET decision = p_decision, decided_by_user_id = public.app_current_user_id(), decided_at = clock_timestamp()
   WHERE tenant_id = public.app_current_tenant_id() AND id = p_id;
  PERFORM public.app_support_audit('support.' || p_decision, p_id, NULL, NULL);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_support_access_cancel_approval(p_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_state text := public.app_support_owner_access(p_id);
BEGIN
  IF v_state IS NULL THEN RETURN 'not_found'; END IF;
  IF v_state <> 'approved' THEN RETURN 'not_possible'; END IF;
  UPDATE public.support_access SET ended_at = clock_timestamp(), end_reason = 'approval_cancelled'
   WHERE tenant_id = public.app_current_tenant_id() AND id = p_id;
  PERFORM public.app_support_audit('support.approval_cancelled', p_id, NULL, NULL);
  RETURN 'ok';
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_support_access_end(p_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_state text := public.app_support_owner_access(p_id);
BEGIN
  IF v_state IS NULL THEN RETURN 'not_found'; END IF;
  IF v_state <> 'open' THEN RETURN 'not_possible'; END IF;
  UPDATE public.support_access SET ended_at = clock_timestamp(), end_reason = 'owner_ended'
   WHERE tenant_id = public.app_current_tenant_id() AND id = p_id;
  PERFORM public.app_support_audit('support.ended', p_id, NULL, jsonb_build_object('endReason', 'owner_ended'));
  PERFORM public.app_support_notify('support.ended', p_id);
  RETURN 'ok';
END
$$;
--> statement-breakpoint

-- ===== 11. Who may execute what ================================================================
REVOKE ALL ON FUNCTION
  support_access_guard(),
  app_support_access_state(text, timestamptz, timestamptz, timestamptz, timestamptz, text),
  app_support_require_login(),
  app_support_require_operator(),
  app_support_enter_tenant(uuid),
  app_support_audit(text, uuid, uuid, jsonb),
  app_support_notify(text, uuid),
  app_admin_event(uuid, text, bytea, jsonb),
  app_support_end_for_admin(uuid, text, boolean),
  app_admin_close_access(uuid),
  app_admin_lock_if_due(uuid),
  app_admin_session_use(),
  app_admin_attempt_use(uuid, text, uuid, uuid, boolean, bigint),
  app_admin_issue_setup_token(uuid, text),
  app_admin_account_create(text, text, text),
  app_admin_account_reset(uuid, text),
  app_admin_account_unlock(uuid),
  app_admin_account_disable(uuid),
  app_admin_setup_check(text),
  app_admin_setup_complete(text, text, text, bigint),
  app_admin_sign_in_begin(text, bytea, bytea),
  app_admin_sign_in_finish(uuid, boolean, bigint, text),
  app_admin_session_touch(),
  app_admin_sign_out(),
  app_admin_step_up_begin(bytea),
  app_support_center_find(text),
  app_support_request_create(uuid, text, text, integer),
  app_support_request_list(),
  app_support_own_access(uuid, uuid),
  app_support_request_withdraw(uuid),
  app_support_visit_open(uuid, uuid, boolean, bigint),
  app_support_visit_end(uuid),
  app_support_view_open(uuid, text),
  app_support_read_begin(text),
  app_support_read_overview(),
  app_support_read_delivery(),
  app_support_read_imports(),
  app_support_owner_access(uuid),
  app_support_access_decide(uuid, text),
  app_support_access_cancel_approval(uuid),
  app_support_access_end(uuid)
  FROM PUBLIC;
--> statement-breakpoint
-- Exactly the list of ADR 0027 §11; tests/db/support-role.test.ts compares it with the catalog.
GRANT EXECUTE ON FUNCTION
  app_admin_setup_check(text), app_admin_setup_complete(text, text, text, bigint),
  app_admin_sign_in_begin(text, bytea, bytea), app_admin_sign_in_finish(uuid, boolean, bigint, text),
  app_admin_session_touch(), app_admin_sign_out(), app_admin_step_up_begin(bytea),
  app_support_center_find(text), app_support_request_create(uuid, text, text, integer), app_support_request_list(),
  app_support_request_withdraw(uuid), app_support_visit_open(uuid, uuid, boolean, bigint), app_support_visit_end(uuid),
  app_support_view_open(uuid, text), app_support_read_overview(), app_support_read_delivery(), app_support_read_imports()
  TO iem_support;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_support_access_state(text, timestamptz, timestamptz, timestamptz, timestamptz, text),
  app_support_access_decide(uuid, text), app_support_access_cancel_approval(uuid), app_support_access_end(uuid)
  TO iem_app;
