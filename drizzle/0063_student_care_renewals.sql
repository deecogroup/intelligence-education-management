CREATE TABLE "absence_conversation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"guardian_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"state" text DEFAULT 'collecting' NOT NULL,
	"student_id" uuid,
	"extracted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"follow_ups_asked" smallint DEFAULT 0 NOT NULL,
	"absence_report_id" uuid,
	"review_reason" text,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"resolved_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_conversation_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "absence_conversation_channel_check" CHECK ("absence_conversation"."channel" in ('zalo', 'email')),
	CONSTRAINT "absence_conversation_state_check" CHECK ("absence_conversation"."state" in ('collecting', 'awaiting_reply', 'completed', 'needs_review', 'cancelled')),
	CONSTRAINT "absence_conversation_extracted_check" CHECK (jsonb_typeof("absence_conversation"."extracted") = 'object'),
	CONSTRAINT "absence_conversation_follow_ups_check" CHECK ("absence_conversation"."follow_ups_asked" between 0 and 20),
	CONSTRAINT "absence_conversation_review_reason_check" CHECK ("absence_conversation"."review_reason" is null or ("absence_conversation"."review_reason" = btrim("absence_conversation"."review_reason") and char_length("absence_conversation"."review_reason") between 1 and 500)),
	CONSTRAINT "absence_conversation_closed_check" CHECK (("absence_conversation"."state" in ('completed', 'cancelled')) = ("absence_conversation"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "assessment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"class_id" uuid,
	"assessed_on" date NOT NULL,
	"score" numeric(6, 2),
	"max_score" numeric(6, 2),
	"scale" text,
	"level" text,
	"teacher_comment" text,
	"entered_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessment_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "assessment_kind_check" CHECK ("assessment"."kind" in ('placement', 'mid_course', 'end_of_course')),
	CONSTRAINT "assessment_class_check" CHECK ("assessment"."kind" = 'placement' or "assessment"."class_id" is not null),
	CONSTRAINT "assessment_score_check" CHECK (("assessment"."score" is null or ("assessment"."score" >= 0 and "assessment"."max_score" is not null and "assessment"."score" <= "assessment"."max_score"))
          and ("assessment"."max_score" is null or "assessment"."max_score" > 0)),
	CONSTRAINT "assessment_result_check" CHECK ("assessment"."score" is not null or "assessment"."level" is not null or "assessment"."teacher_comment" is not null),
	CONSTRAINT "assessment_scale_check" CHECK ("assessment"."scale" is null or ("assessment"."scale" = btrim("assessment"."scale") and char_length("assessment"."scale") between 1 and 50)),
	CONSTRAINT "assessment_level_check" CHECK ("assessment"."level" is null or ("assessment"."level" = btrim("assessment"."level") and char_length("assessment"."level") between 1 and 50)),
	CONSTRAINT "assessment_teacher_comment_check" CHECK ("assessment"."teacher_comment" is null or ("assessment"."teacher_comment" = btrim("assessment"."teacher_comment") and char_length("assessment"."teacher_comment") between 1 and 2000))
);
--> statement-breakpoint
CREATE TABLE "inbound_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"sender_phone" text,
	"sender_zalo_user_id" text,
	"matched_guardian_id" uuid,
	"body" text,
	"payload" jsonb,
	"received_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"absence_conversation_id" uuid,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_message_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "inbound_message_tenant_channel_external_key" UNIQUE("tenant_id","channel","external_id"),
	CONSTRAINT "inbound_message_channel_check" CHECK ("inbound_message"."channel" in ('zalo', 'email')),
	CONSTRAINT "inbound_message_status_check" CHECK ("inbound_message"."status" in ('received', 'processed', 'needs_review', 'dismissed')),
	CONSTRAINT "inbound_message_external_id_check" CHECK (char_length("inbound_message"."external_id") between 1 and 200),
	CONSTRAINT "inbound_message_sender_phone_check" CHECK ("inbound_message"."sender_phone" is null or "inbound_message"."sender_phone" ~ '^0[0-9]{9}$'),
	CONSTRAINT "inbound_message_sender_check" CHECK (("inbound_message"."sender_phone" is not null or "inbound_message"."sender_zalo_user_id" is not null)
          and ("inbound_message"."sender_zalo_user_id" is null or char_length("inbound_message"."sender_zalo_user_id") between 1 and 100)),
	CONSTRAINT "inbound_message_content_check" CHECK (("inbound_message"."body" is not null or "inbound_message"."payload" is not null)
          and ("inbound_message"."body" is null or char_length("inbound_message"."body") between 1 and 5000)
          and ("inbound_message"."payload" is null or jsonb_typeof("inbound_message"."payload") = 'object')),
	CONSTRAINT "inbound_message_reviewed_check" CHECK (("inbound_message"."reviewed_by" is null) or ("inbound_message"."reviewed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "makeup_credit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"missed_class_session_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"expires_at" timestamp with time zone,
	"exception_reason" text,
	"granted_by" uuid,
	"scheduled_class_session_id" uuid,
	"scheduled_at" timestamp with time zone,
	"scheduled_by" uuid,
	"used_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "makeup_credit_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "makeup_credit_tenant_enrolment_session_key" UNIQUE("tenant_id","enrolment_id","missed_class_session_id"),
	CONSTRAINT "makeup_credit_kind_check" CHECK ("makeup_credit"."kind" in ('excused', 'exception')),
	CONSTRAINT "makeup_credit_status_check" CHECK ("makeup_credit"."status" in ('available', 'scheduled', 'used', 'expired')),
	CONSTRAINT "makeup_credit_exception_check" CHECK (("makeup_credit"."kind" = 'exception') = ("makeup_credit"."exception_reason" is not null)
          and ("makeup_credit"."kind" = 'exception') = ("makeup_credit"."granted_by" is not null)
          and ("makeup_credit"."exception_reason" is null or ("makeup_credit"."exception_reason" = btrim("makeup_credit"."exception_reason") and char_length("makeup_credit"."exception_reason") between 1 and 500))),
	CONSTRAINT "makeup_credit_scheduled_check" CHECK (("makeup_credit"."status" in ('scheduled', 'used')) = ("makeup_credit"."scheduled_class_session_id" is not null)
          and ("makeup_credit"."scheduled_class_session_id" is null) = ("makeup_credit"."scheduled_at" is null)
          and "makeup_credit"."scheduled_class_session_id" is distinct from "makeup_credit"."missed_class_session_id"),
	CONSTRAINT "makeup_credit_used_check" CHECK (("makeup_credit"."status" = 'used') = ("makeup_credit"."used_at" is not null)),
	CONSTRAINT "makeup_credit_expired_check" CHECK (("makeup_credit"."status" = 'expired') = ("makeup_credit"."expired_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "renewal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"next_course_id" uuid,
	"due_on" date NOT NULL,
	"due_reason" text NOT NULL,
	"status" text DEFAULT 'due' NOT NULL,
	"reminders_sent" smallint DEFAULT 0 NOT NULL,
	"last_reminded_at" timestamp with time zone,
	"salesperson_user_id" uuid,
	"last_contact_at" timestamp with time zone,
	"last_contact_by" uuid,
	"last_contact_note" text,
	"renewed_enrolment_id" uuid,
	"renewed_at" timestamp with time zone,
	"lost_reason" text,
	"lost_note" text,
	"lost_at" timestamp with time zone,
	"lost_by" uuid,
	"closed_at" timestamp with time zone,
	"unlinked_enrolment_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "renewal_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "renewal_tenant_id_id_branch_id_enrolment_id_key" UNIQUE("tenant_id","id","branch_id","enrolment_id"),
	CONSTRAINT "renewal_tenant_enrolment_key" UNIQUE("tenant_id","enrolment_id"),
	CONSTRAINT "renewal_status_check" CHECK ("renewal"."status" in ('due', 'reminded', 'renewed', 'lost', 'closed')),
	CONSTRAINT "renewal_due_reason_check" CHECK ("renewal"."due_reason" in ('days_before_end', 'sessions_left')),
	CONSTRAINT "renewal_reminders_check" CHECK ("renewal"."reminders_sent" between 0 and 100 and ("renewal"."status" <> 'reminded' or "renewal"."reminders_sent" > 0)
          and ("renewal"."last_reminded_at" is null) = ("renewal"."reminders_sent" = 0)),
	CONSTRAINT "renewal_renewed_check" CHECK (("renewal"."status" = 'renewed') = ("renewal"."renewed_enrolment_id" is not null)
          and ("renewal"."status" = 'renewed') = ("renewal"."renewed_at" is not null)
          and "renewal"."renewed_enrolment_id" is distinct from "renewal"."enrolment_id"),
	CONSTRAINT "renewal_lost_check" CHECK (("renewal"."status" = 'lost') = ("renewal"."lost_reason" is not null)
          and ("renewal"."status" = 'lost') = ("renewal"."lost_at" is not null)
          and ("renewal"."lost_reason" is null or "renewal"."lost_reason" in ('finished', 'moved', 'unhappy', 'price', 'schedule', 'other'))
          and ("renewal"."lost_reason" is distinct from 'other' or "renewal"."lost_note" is not null)
          and ("renewal"."lost_note" is null or "renewal"."status" = 'lost')),
	CONSTRAINT "renewal_lost_note_check" CHECK ("renewal"."lost_note" is null or ("renewal"."lost_note" = btrim("renewal"."lost_note") and char_length("renewal"."lost_note") between 1 and 1000)),
	CONSTRAINT "renewal_last_contact_note_check" CHECK ("renewal"."last_contact_note" is null or ("renewal"."last_contact_note" = btrim("renewal"."last_contact_note") and char_length("renewal"."last_contact_note") between 1 and 1000)),
	CONSTRAINT "renewal_closed_check" CHECK (("renewal"."status" = 'closed') = ("renewal"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "renewal_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"days_before_end" smallint,
	"sessions_left_threshold" smallint,
	"next_course_id" uuid,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "renewal_rule_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "renewal_rule_tenant_course_branch_key" UNIQUE("tenant_id","course_id","branch_id"),
	CONSTRAINT "renewal_rule_days_before_end_check" CHECK ("renewal_rule"."days_before_end" is null or "renewal_rule"."days_before_end" between 1 and 365),
	CONSTRAINT "renewal_rule_sessions_left_threshold_check" CHECK ("renewal_rule"."sessions_left_threshold" is null or "renewal_rule"."sessions_left_threshold" between 1 and 200),
	CONSTRAINT "renewal_rule_trigger_check" CHECK ("renewal_rule"."days_before_end" is not null or "renewal_rule"."sessions_left_threshold" is not null)
);
--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD COLUMN "renewal_id" uuid;--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_guardian_fk" FOREIGN KEY ("tenant_id","guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE SET NULL ("student_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_absence_report_fk" FOREIGN KEY ("tenant_id","absence_report_id") REFERENCES "public"."absence_report"("tenant_id","id") ON DELETE SET NULL ("absence_report_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_resolved_by_fk" FOREIGN KEY ("tenant_id","resolved_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_class_fk" FOREIGN KEY ("tenant_id","class_id","branch_id") REFERENCES "public"."class"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_entered_by_fk" FOREIGN KEY ("tenant_id","entered_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_message" ADD CONSTRAINT "inbound_message_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_message" ADD CONSTRAINT "inbound_message_guardian_fk" FOREIGN KEY ("tenant_id","matched_guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE SET NULL ("matched_guardian_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_message" ADD CONSTRAINT "inbound_message_conversation_fk" FOREIGN KEY ("tenant_id","absence_conversation_id") REFERENCES "public"."absence_conversation"("tenant_id","id") ON DELETE SET NULL ("absence_conversation_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_message" ADD CONSTRAINT "inbound_message_reviewed_by_fk" FOREIGN KEY ("tenant_id","reviewed_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id","student_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_missed_session_fk" FOREIGN KEY ("tenant_id","missed_class_session_id","branch_id") REFERENCES "public"."class_session"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_scheduled_session_fk" FOREIGN KEY ("tenant_id","scheduled_class_session_id","branch_id") REFERENCES "public"."class_session"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_granted_by_fk" FOREIGN KEY ("tenant_id","granted_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_scheduled_by_fk" FOREIGN KEY ("tenant_id","scheduled_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id","student_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_renewed_enrolment_fk" FOREIGN KEY ("tenant_id","renewed_enrolment_id","branch_id","student_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_next_course_fk" FOREIGN KEY ("tenant_id","next_course_id") REFERENCES "public"."course"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_salesperson_fk" FOREIGN KEY ("tenant_id","salesperson_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_last_contact_by_fk" FOREIGN KEY ("tenant_id","last_contact_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_lost_by_fk" FOREIGN KEY ("tenant_id","lost_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_unlinked_enrolment_fk" FOREIGN KEY ("tenant_id","unlinked_enrolment_id","branch_id","student_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id","student_id") ON DELETE SET NULL ("unlinked_enrolment_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal_rule" ADD CONSTRAINT "renewal_rule_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal_rule" ADD CONSTRAINT "renewal_rule_course_branch_fk" FOREIGN KEY ("tenant_id","course_id","branch_id") REFERENCES "public"."course_branch"("tenant_id","course_id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal_rule" ADD CONSTRAINT "renewal_rule_next_course_fk" FOREIGN KEY ("tenant_id","next_course_id") REFERENCES "public"."course"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renewal_rule" ADD CONSTRAINT "renewal_rule_updated_by_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "absence_conversation_tenant_guardian_idx" ON "absence_conversation" USING btree ("tenant_id","guardian_id","state");--> statement-breakpoint
CREATE INDEX "absence_conversation_tenant_state_idx" ON "absence_conversation" USING btree ("tenant_id","state","last_message_at");--> statement-breakpoint
CREATE INDEX "absence_conversation_tenant_student_idx" ON "absence_conversation" USING btree ("tenant_id","student_id") WHERE "absence_conversation"."student_id" is not null;--> statement-breakpoint
CREATE INDEX "absence_conversation_tenant_absence_report_idx" ON "absence_conversation" USING btree ("tenant_id","absence_report_id") WHERE "absence_conversation"."absence_report_id" is not null;--> statement-breakpoint
CREATE INDEX "absence_conversation_tenant_resolved_by_idx" ON "absence_conversation" USING btree ("tenant_id","resolved_by") WHERE "absence_conversation"."resolved_by" is not null;--> statement-breakpoint
CREATE INDEX "assessment_tenant_student_idx" ON "assessment" USING btree ("tenant_id","student_id","assessed_on");--> statement-breakpoint
CREATE INDEX "assessment_tenant_branch_idx" ON "assessment" USING btree ("tenant_id","branch_id","assessed_on");--> statement-breakpoint
CREATE INDEX "assessment_tenant_class_idx" ON "assessment" USING btree ("tenant_id","class_id") WHERE "assessment"."class_id" is not null;--> statement-breakpoint
CREATE INDEX "assessment_tenant_entered_by_idx" ON "assessment" USING btree ("tenant_id","entered_by");--> statement-breakpoint
CREATE INDEX "inbound_message_tenant_status_idx" ON "inbound_message" USING btree ("tenant_id","status","received_at");--> statement-breakpoint
CREATE INDEX "inbound_message_tenant_guardian_idx" ON "inbound_message" USING btree ("tenant_id","matched_guardian_id") WHERE "inbound_message"."matched_guardian_id" is not null;--> statement-breakpoint
CREATE INDEX "inbound_message_tenant_conversation_idx" ON "inbound_message" USING btree ("tenant_id","absence_conversation_id") WHERE "inbound_message"."absence_conversation_id" is not null;--> statement-breakpoint
CREATE INDEX "inbound_message_tenant_reviewed_by_idx" ON "inbound_message" USING btree ("tenant_id","reviewed_by") WHERE "inbound_message"."reviewed_by" is not null;--> statement-breakpoint
CREATE INDEX "inbound_message_tenant_zalo_sender_idx" ON "inbound_message" USING btree ("tenant_id","sender_zalo_user_id") WHERE "inbound_message"."sender_zalo_user_id" is not null;--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_student_idx" ON "makeup_credit" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_branch_status_idx" ON "makeup_credit" USING btree ("tenant_id","branch_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_missed_session_idx" ON "makeup_credit" USING btree ("tenant_id","missed_class_session_id");--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_scheduled_session_idx" ON "makeup_credit" USING btree ("tenant_id","scheduled_class_session_id") WHERE "makeup_credit"."scheduled_class_session_id" is not null;--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_granted_by_idx" ON "makeup_credit" USING btree ("tenant_id","granted_by") WHERE "makeup_credit"."granted_by" is not null;--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_scheduled_by_idx" ON "makeup_credit" USING btree ("tenant_id","scheduled_by") WHERE "makeup_credit"."scheduled_by" is not null;--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_created_by_idx" ON "makeup_credit" USING btree ("tenant_id","created_by") WHERE "makeup_credit"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "renewal_tenant_branch_status_idx" ON "renewal" USING btree ("tenant_id","branch_id","status","due_on");--> statement-breakpoint
CREATE INDEX "renewal_tenant_student_idx" ON "renewal" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE INDEX "renewal_tenant_renewed_enrolment_idx" ON "renewal" USING btree ("tenant_id","renewed_enrolment_id") WHERE "renewal"."renewed_enrolment_id" is not null;--> statement-breakpoint
CREATE INDEX "renewal_tenant_next_course_idx" ON "renewal" USING btree ("tenant_id","next_course_id") WHERE "renewal"."next_course_id" is not null;--> statement-breakpoint
CREATE INDEX "renewal_tenant_salesperson_status_idx" ON "renewal" USING btree ("tenant_id","salesperson_user_id","status") WHERE "renewal"."salesperson_user_id" is not null;--> statement-breakpoint
CREATE INDEX "renewal_tenant_last_contact_by_idx" ON "renewal" USING btree ("tenant_id","last_contact_by") WHERE "renewal"."last_contact_by" is not null;--> statement-breakpoint
CREATE INDEX "renewal_tenant_lost_by_idx" ON "renewal" USING btree ("tenant_id","lost_by") WHERE "renewal"."lost_by" is not null;--> statement-breakpoint
CREATE INDEX "renewal_tenant_unlinked_enrolment_idx" ON "renewal" USING btree ("tenant_id","unlinked_enrolment_id") WHERE "renewal"."unlinked_enrolment_id" is not null;--> statement-breakpoint
CREATE INDEX "renewal_rule_tenant_branch_idx" ON "renewal_rule" USING btree ("tenant_id","branch_id");--> statement-breakpoint
CREATE INDEX "renewal_rule_tenant_next_course_idx" ON "renewal_rule" USING btree ("tenant_id","next_course_id") WHERE "renewal_rule"."next_course_id" is not null;--> statement-breakpoint
CREATE INDEX "renewal_rule_tenant_updated_by_idx" ON "renewal_rule" USING btree ("tenant_id","updated_by") WHERE "renewal_rule"."updated_by" is not null;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_renewal_fk" FOREIGN KEY ("tenant_id","renewal_id","branch_id","enrolment_id") REFERENCES "public"."renewal"("tenant_id","id","branch_id","enrolment_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_renewal_idx" ON "follow_up_task" USING btree ("tenant_id","renewal_id") WHERE "follow_up_task"."renewal_id" is not null;--> statement-breakpoint
-- ===== #115 hand-written part ==================================================================
-- Schema v4 part 2 (issue #115): make-up credits, renewal rules and renewals, assessments, and
-- the inbound messages and absence conversations of automatic absence reports. Above: generated
-- by drizzle-kit from src/db/schema.ts (the six tables, follow_up_task.renewal_id, keys, indexes;
-- the five optional references narrowed to ON DELETE SET NULL (<column>) by hand). Below:
-- hand-written. Journal idx 58 (`when` 1796757000000), tag 0063_student_care_renewals, after
-- 0061_lead_assigned_audit (snapshot chained after 0061's; 0061 only changes the audit action
-- list, which 0063 does not touch, so nothing here overlaps it; 0062 is claimed by another
-- branch). Design and contracts: architecture.md §4 "Migrated: make-up credits, renewals,
-- assessments and inbound absence conversations". Defaults rows 5, 23, 42 and 61 apply.
--
-- Rollback: drizzle/down/0063_student_care_renewals.sql. It refuses while any row of the six new
-- tables exists (renewals backfilled from older renewal tasks included), restores verbatim the
-- 0050 versions of follow_up_task_guard and of the follow_up_task SELECT/UPDATE policies, the 0052
-- app_earned_tuition_inputs and the 0051 app_import_used_records, and drops everything else this
-- migration adds (attendance_makeup_credit_guard on attendance included).

-- ===== 1. Older renewal tasks get a renewal ====================================================
-- Since 0050 staff could insert follow_up_task rows of kind 'renewal' without any renewal record
-- (the seed has some). Every renewal task now names its renewal (follow_up_task_renewal_check), so
-- each enrolment with such tasks gets one renewal first: 'due' while the enrolment is active,
-- otherwise 'closed' (it no longer applies); due_on = its earliest task's due date; the reason is
-- not known and recorded as days_before_end; the credited salesperson is the enrolment's. RLS is
-- forced on follow_up_task and enrolment, so it is lifted for the owner in this transaction only
-- (as 0052, 0060); the new tables have no RLS yet. follow_up_task_guard (0050) refuses any change
-- to a done or closed task, so it is disabled for the one backfill UPDATE, which also closes the
-- open tasks of a renewal created 'closed' (as app_renewal_close_tasks would; closed_at stamped
-- here because the guard is off).
ALTER TABLE "follow_up_task" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "enrolment" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason, status,
                     salesperson_user_id, closed_at)
SELECT t.tenant_id, t.branch_id, t.enrolment_id, t.student_id, min(t.due_on), 'days_before_end',
       CASE WHEN e.status = 'active' THEN 'due' ELSE 'closed' END, e.salesperson_user_id,
       CASE WHEN e.status = 'active' THEN NULL ELSE now() END
  FROM follow_up_task t
  JOIN enrolment e ON e.tenant_id = t.tenant_id AND e.id = t.enrolment_id
 WHERE t.kind = 'renewal'
 GROUP BY t.tenant_id, t.branch_id, t.enrolment_id, t.student_id, e.status, e.salesperson_user_id;
--> statement-breakpoint
ALTER TABLE "follow_up_task" DISABLE TRIGGER follow_up_task_guard;
--> statement-breakpoint
UPDATE follow_up_task t
   SET renewal_id = r.id,
       status = CASE WHEN r.status = 'closed' AND t.status = 'open' THEN 'closed' ELSE t.status END,
       closed_at = CASE WHEN r.status = 'closed' AND t.status = 'open' THEN now() ELSE t.closed_at END
  FROM renewal r
 WHERE t.kind = 'renewal' AND r.tenant_id = t.tenant_id AND r.enrolment_id = t.enrolment_id;
--> statement-breakpoint
ALTER TABLE "follow_up_task" ENABLE TRIGGER follow_up_task_guard;
--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_renewal_check" CHECK (("follow_up_task"."kind" = 'renewal') = ("follow_up_task"."renewal_id" is not null));
--> statement-breakpoint
ALTER TABLE "enrolment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "follow_up_task" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ===== 2. Renewal rights =======================================================================
-- #127 roles: owner, branch manager and sales of the branch read and write renewals; the
-- accountant reads only; HR, teachers, the portal and anonymous contexts nothing. The system actor
-- (the daily renewal sync and the reminder job, #128) reads and writes every branch of its tenant.
-- Rules are set by the owner or a branch manager of the branch (#127 AC1).
CREATE FUNCTION app_can_read_renewal(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_actor_type() = 'system'
                             OR public.app_current_role() IN ('owner', 'branch_manager', 'accountant', 'sales')), false) $$;
--> statement-breakpoint
CREATE FUNCTION app_can_write_renewal(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_actor_type() = 'system'
                             OR public.app_current_role() IN ('owner', 'branch_manager', 'sales')), false) $$;
--> statement-breakpoint
CREATE FUNCTION app_can_manage_renewal_rule(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND public.app_current_role() IN ('owner', 'branch_manager'), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_read_renewal(uuid), app_can_write_renewal(uuid), app_can_manage_renewal_rule(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_renewal(uuid), app_can_write_renewal(uuid), app_can_manage_renewal_rule(uuid) TO iem_app;
--> statement-breakpoint

-- ===== 3. renewal_rule ========================================================================
ALTER TABLE "renewal_rule" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON renewal_rule
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_rule_select ON renewal_rule AS RESTRICTIVE FOR SELECT
  USING (app_can_read_renewal(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_rule_insert ON renewal_rule AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_manage_renewal_rule(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_rule_update ON renewal_rule AS RESTRICTIVE FOR UPDATE
  USING (app_can_manage_renewal_rule(branch_id))
  WITH CHECK (app_can_manage_renewal_rule(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_rule_delete ON renewal_rule AS RESTRICTIVE FOR DELETE
  USING (app_can_manage_renewal_rule(branch_id));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON renewal_rule TO iem_app;
--> statement-breakpoint
GRANT UPDATE (days_before_end, sessions_left_threshold, next_course_id, version, updated_at) ON renewal_rule TO iem_app;
--> statement-breakpoint
-- Stamps the last writer. The course and branch never change (no UPDATE grant on them). The next
-- course is offered at the rule's branch (course_branch), since the renewing enrolment is made
-- there: else 23514 renewal_rule_next_course_branch. Checked when it is set, not by a foreign key,
-- so the owner can still stop offering that course at the branch later (the courses page deletes
-- the course_branch row); the rule then keeps naming it until a manager changes it.
CREATE FUNCTION renewal_rule_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.next_course_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.next_course_id IS DISTINCT FROM OLD.next_course_id)
     AND NOT EXISTS (SELECT 1 FROM public.course_branch cb
                      WHERE cb.tenant_id = NEW.tenant_id AND cb.course_id = NEW.next_course_id
                        AND cb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the next course is offered at the rule''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_rule_next_course_branch';
  END IF;
  NEW.updated_by := public.app_current_user_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION renewal_rule_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER renewal_rule_stamp BEFORE INSERT OR UPDATE ON renewal_rule
  FOR EACH ROW EXECUTE FUNCTION renewal_rule_stamp();
--> statement-breakpoint
CREATE TRIGGER renewal_rule_touch_updated_at BEFORE UPDATE ON renewal_rule
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 4. renewal =============================================================================
-- Not TO iem_app: app_renewal_sync and the task closer (definers) are bound by the same rules in
-- their caller's context. No INSERT grant: renewals are created by app_renewal_sync only.
ALTER TABLE "renewal" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON renewal
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_select ON renewal AS RESTRICTIVE FOR SELECT
  USING (app_can_read_renewal(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_insert ON renewal AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_renewal(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_update ON renewal AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_renewal(branch_id))
  WITH CHECK (app_can_write_renewal(branch_id));
--> statement-breakpoint
CREATE POLICY renewal_delete ON renewal AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT ON renewal TO iem_app;
--> statement-breakpoint
GRANT UPDATE (next_course_id, status, reminders_sent, salesperson_user_id, last_contact_at, last_contact_note,
              renewed_enrolment_id, lost_reason, lost_note, version, updated_at) ON renewal TO iem_app;
--> statement-breakpoint
-- Whether an enrolment came from a transfer (it continues the course it replaced, so it never
-- renews anything; commission's rule, defaults row 140, says the same). The transfer row lives at
-- the old branch, the `in` money row at the new one (tuition roles), so both are checked; a caller
-- who sees neither (a branch-only user who is not a tuition role) is not a renewal writer anyway.
CREATE FUNCTION app_enrolment_is_transfer_target(p_enrolment_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM public.transfer t
                        WHERE t.tenant_id = public.app_current_tenant_id() AND t.to_enrolment_id = p_enrolment_id)
            OR EXISTS (SELECT 1 FROM public.transfer_amount a
                        WHERE a.tenant_id = public.app_current_tenant_id() AND a.enrolment_id = p_enrolment_id
                          AND a.direction = 'in') $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_is_transfer_target(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_is_transfer_target(uuid) TO iem_app;
--> statement-breakpoint
-- Who may hold a renewal task or be a renewal's credited salesperson at a branch: as
-- app_follow_up_assignable (0050: active, a tuition role, works at the branch) but not the
-- accountant, who reads renewals without acting on them (#127 roles).
CREATE FUNCTION app_renewal_assignable(p_user_id uuid, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT public.app_follow_up_assignable(p_user_id, p_branch_id)
           AND NOT EXISTS (SELECT 1 FROM public.app_user u
                            WHERE u.tenant_id = public.app_current_tenant_id() AND u.id = p_user_id
                              AND u.role = 'accountant') $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_assignable(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_assignable(uuid, uuid) TO iem_app;
--> statement-breakpoint
-- renewal_guard (BEFORE): the lifecycle of a renewal.
-- * Insert: only the owner role (app_renewal_sync; the app has no INSERT grant), as 'due' or, for a
--   student who already enrolled again, 'renewed'; every stamp is the database's.
-- * Never changes: enrolment, branch, student, due_on, due_reason (23514 renewal_immutable). A
--   closed renewal is final (23514 renewal_final).
-- * reminders_sent only grows and only the system actor (the reminder job, #128) or a definer
--   changes it (42501 renewal_reminder_role, 23514 renewal_reminders_sent); last_reminded_at is
--   stamped. 'due' and 'reminded' are derived from it: an open renewal with reminders is
--   'reminded', else 'due', whatever the statement says.
-- * due/reminded -> renewed: renewed_enrolment_id names an enrolment of the same student at the
--   same branch (composite foreign key), not cancelled, not from a transfer, and later than the
--   renewal's own enrolment (start date, then creation); else 23514 renewal_renewed_enrolment.
--   Set by the enrolment_renewal_match trigger or by staff (owner, branch manager, sales).
-- * due/reminded -> lost: owner, branch manager or sales (42501 renewal_lost_role) with a leaving
--   reason (23514 renewal_lost_reason; `other` also needs a note, renewal_lost_check).
-- * due/reminded -> closed: the system actor or a definer (app_renewal_sync) only (42501
--   renewal_close_role).
-- * lost or renewed -> open again: the owner or a branch manager, or a definer (the sync reopens a
--   renewal whose renewing enrolment was cancelled) (42501 renewal_reopen_role); the lost or
--   renewed fields are cleared. Staff reopening a renewed renewal stamps unlinked_enrolment_id
--   with the enrolment they unlinked (kept otherwise, also when staff reopen from lost or the sync
--   reopens; NULL on insert; not writable): automatic matching (the trigger below and
--   app_renewal_sync step 4) skips that one enrolment, so it is not linked again, while an
--   enrolment saved while the renewal was lost (or renewed by another) is still linked after the
--   reopening. Only the last unlinked enrolment is remembered: staff who unlink a second one may
--   see the first linked again, and then name the next course, link by hand or mark it lost.
-- * next_course_id, when staff change it, is a course offered at the renewal's branch (23514
--   renewal_next_course_branch). Not checked on insert: the sync copies the rule's next course,
--   checked when the rule was saved (renewal_rule_stamp).
-- * Anything else (e.g. lost -> renewed, or another renewing enrolment while renewed) is 23514
--   renewal_transition.
-- * The credited salesperson is changed by the owner or a branch manager only (42501
--   renewal_salesperson_role), to a user app_renewal_assignable() accepts at the branch (23514
--   renewal_salesperson). last_contact_at is not in the future (23514 renewal_last_contact_future);
--   last_contact_by is stamped when the contact or its note changes.
CREATE FUNCTION renewal_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
  v_old_open boolean;
  v_new_open boolean;
  v_ok boolean;
BEGIN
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
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION renewal_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER renewal_guard BEFORE INSERT OR UPDATE ON renewal
  FOR EACH ROW EXECUTE FUNCTION renewal_guard();
--> statement-breakpoint
CREATE TRIGGER renewal_touch_updated_at BEFORE UPDATE ON renewal
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- When a renewal leaves the open statuses (renewed, lost, closed), its open follow-up task is
-- closed in the same transaction. SECURITY DEFINER: sales see only the tasks assigned to them
-- (0050), and closing is otherwise for the system or a manager (follow_up_task_guard); the owner
-- role reaches the renewal's task through follow_up_task_owner_select/_owner_update (section 5),
-- which still need a renewal writer of the task's branch.
CREATE FUNCTION app_renewal_close_tasks() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  UPDATE public.follow_up_task t SET status = 'closed'
   WHERE t.tenant_id = NEW.tenant_id AND t.renewal_id = NEW.id AND t.status = 'open';
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_close_tasks() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER renewal_close_tasks AFTER UPDATE OF status ON renewal
  FOR EACH ROW WHEN (OLD.status IN ('due', 'reminded') AND NEW.status NOT IN ('due', 'reminded'))
  EXECUTE FUNCTION app_renewal_close_tasks();
--> statement-breakpoint

-- ===== 5. follow_up_task: renewal tasks ========================================================
-- Renewal tasks follow the renewal roles: the accountant reads them (follow_up_task_select, 0050)
-- but no longer writes them (restrictive policies below; overdue tasks unchanged). The 0050 SELECT
-- and UPDATE policies apply TO iem_app from now on (same expressions), with owner-role twins that
-- also admit a renewal task for a renewal writer of the branch, so app_renewal_close_tasks can
-- close a renewal's task assigned to someone else when a salesperson marks the renewal lost.
ALTER POLICY follow_up_task_select ON follow_up_task TO iem_app;
--> statement-breakpoint
ALTER POLICY follow_up_task_update ON follow_up_task TO iem_app;
--> statement-breakpoint
CREATE POLICY follow_up_task_owner_select ON follow_up_task AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_follow_up(branch_id, assigned_user_id, false)
         OR (kind = 'renewal' AND app_can_write_renewal(branch_id)));
--> statement-breakpoint
CREATE POLICY follow_up_task_owner_update ON follow_up_task AS RESTRICTIVE FOR UPDATE TO iem_owner
  USING (app_can_see_follow_up(branch_id, assigned_user_id, true)
         OR (kind = 'renewal' AND app_can_write_renewal(branch_id)))
  WITH CHECK (app_can_see_follow_up(branch_id, assigned_user_id, true)
              OR (kind = 'renewal' AND app_can_write_renewal(branch_id)));
--> statement-breakpoint
CREATE POLICY follow_up_task_renewal_insert ON follow_up_task AS RESTRICTIVE FOR INSERT
  WITH CHECK (kind <> 'renewal' OR app_can_write_renewal(branch_id));
--> statement-breakpoint
CREATE POLICY follow_up_task_renewal_update ON follow_up_task AS RESTRICTIVE FOR UPDATE
  USING (kind <> 'renewal' OR app_can_write_renewal(branch_id))
  WITH CHECK (kind <> 'renewal' OR app_can_write_renewal(branch_id));
--> statement-breakpoint
-- follow_up_task_guard: as 0050, plus (marked "0063"):
-- * renewal_id never changes (follow_up_task_immutable);
-- * a renewal task's assignee passes app_renewal_assignable (no accountant; follow_up_task_assignee);
-- * a renewal task is inserted only for an open renewal (23514 follow_up_task_renewal_closed);
-- * the owner role (app_renewal_close_tasks, app_renewal_sync) may close any task it reaches.
CREATE OR REPLACE FUNCTION follow_up_task_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner'; -- 0063
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind = 'overdue' AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue tasks are opened by the overdue job only'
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
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.renewal_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.renewal_id, OLD.created_by, OLD.created_at) THEN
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

-- ===== 6. "Renewed" when the next enrolment is saved (#127 AC4) ================================
-- Decision: a database trigger, not a service call, so every path that saves an enrolment (the
-- enrolment form, a lead's first enrolment, the price calculator's renewal) marks the renewal
-- without each builder remembering to. It is a DEFERRED constraint trigger (fires at COMMIT):
-- app_transfer_enrolment inserts the new enrolment before its transfer row, and an enrolment
-- that continues a transfer must not count as a renewal; at commit the transfer row exists.
-- SECURITY INVOKER: it updates the renewal with the saver's own rights (owner, branch manager or
-- sales of the branch, who are exactly the renewal writers), so renewal_guard checks it like a
-- staff change. Rule: the enrolment is still there, not cancelled, saved by staff (source
-- 'manual'; imports are history and may be undone), not a transfer target; the renewal is open,
-- of the same student at the same branch, for an earlier enrolment, and names this course as its
-- next course or names none, and this enrolment is not the one staff unlinked from it
-- (unlinked_enrolment_id). One renewal per new enrolment (next-course matches first, then the oldest). A
-- refusal by renewal_guard or row security (check_violation or insufficient_privilege) only
-- leaves the renewal open with a warning, so those refusals never undo the enrolment; the daily
-- sync's re-match (app_renewal_sync step 4) or staff link it later. Other errors (e.g. a lock
-- timeout) still fail the commit, as for any constraint trigger.
-- Takes the renewal sync's per-tenant advisory lock ('renewal_sync:' || tenant) before it looks
-- for the renewal, so a sync running at the same time either has committed the renewal (seen
-- here) or starts after this commit (its step 3 then sees this enrolment).
-- Tests that roll back must run SET CONSTRAINTS enrolment_renewal_match IMMEDIATE to see it.
CREATE FUNCTION app_renewal_match_enrolment() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  e public.enrolment;
  v_renewal uuid;
BEGIN
  SELECT * INTO e FROM public.enrolment x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.id;
  IF NOT FOUND OR e.status = 'cancelled' OR e.source <> 'manual' OR public.app_enrolment_is_transfer_target(e.id) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('renewal_sync:' || e.tenant_id::text, 0));
  SELECT r.id INTO v_renewal
    FROM public.renewal r
    JOIN public.enrolment o ON o.tenant_id = r.tenant_id AND o.id = r.enrolment_id
   WHERE r.tenant_id = e.tenant_id AND r.branch_id = e.branch_id AND r.student_id = e.student_id
     AND r.enrolment_id <> e.id AND r.status IN ('due', 'reminded')
     AND (r.next_course_id IS NULL OR r.next_course_id = e.course_id)
     AND r.unlinked_enrolment_id IS DISTINCT FROM e.id
     AND (o.start_date, o.created_at, o.id) < (e.start_date, e.created_at, e.id)
   ORDER BY (r.next_course_id IS NULL), r.due_on, r.id
   LIMIT 1;
  IF v_renewal IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    UPDATE public.renewal r SET status = 'renewed', renewed_enrolment_id = e.id
     WHERE r.tenant_id = e.tenant_id AND r.id = v_renewal;
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    RAISE WARNING 'renewal % not marked renewed by enrolment %: %', v_renewal, e.id, SQLERRM;
  END;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_match_enrolment() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enrolment_renewal_match AFTER INSERT ON enrolment
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_renewal_match_enrolment();
--> statement-breakpoint

-- ===== 7. Sessions left and the renewal sync (#127 AC2, AC3) ===================================
-- app_enrolment_sessions_left(ids): per enrolment, sessions bought, used and left. Used = the
-- enrolment's attendance marked present, late or absent (on any roster place of it, make-up places
-- included) on sessions not cancelled + its expired make-up credits whose missed session is still
-- marked excused, through a place of the same enrolment, and not cancelled (spec 01: an expired
-- credit counts as a used session). The count keys on that attendance mark, not on the credit's
-- kind, so each missed session counts at most once whatever happened later: corrected to present
-- (already in the first count), absent (idem; an 'exception' credit stands on an absent mark, row
-- 162) or the session cancelled (not used at all). An excused absence with a live credit is not
-- used. Same rule as app_earned_tuition_inputs (below). Bought = the enrolment's sessions
-- purchased, else the course's session count (an enrolment saved or imported without it, as
-- app_earned_tuition_inputs does); NULL for courses sold by months. Left = greatest(0, bought -
-- used), NULL for courses sold by months. Invoker (the caller's row security): the
-- student-records roles, or the system actor inside a definer (current_user iem_owner, where
-- attendance_owner_select admits it); anyone else, including a direct system call through the app
-- role (which reads no attendance), 42501 sessions_left_role, since they would get a wrong count
-- from rows they cannot see. Not capped: the list pages its ids.
CREATE FUNCTION app_enrolment_sessions_left(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, sessions_purchased integer, sessions_used integer, sessions_left integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF NOT (public.app_can_see_student_records()
          OR (coalesce(public.app_current_actor_type() = 'system', false) AND current_user = 'iem_owner')) THEN
    RAISE EXCEPTION 'sessions left are read by the student-records roles'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sessions_left_role';
  END IF;
  RETURN QUERY
  SELECT u.id, u.bought, u.used,
         CASE WHEN u.bought IS NULL THEN NULL ELSE GREATEST(0, u.bought - u.used) END
    FROM (SELECT e.id,
                 CASE WHEN c.billing_unit = 'sessions'
                      THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS bought,
                 ((SELECT count(*) FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE ce.tenant_id = e.tenant_id AND ce.enrolment_id = e.id
                      AND a.status IN ('present', 'late', 'absent') AND cs.status <> 'cancelled')
                  + (SELECT count(*) FROM public.makeup_credit m
                      WHERE m.tenant_id = e.tenant_id AND m.enrolment_id = e.id AND m.status = 'expired'
                        AND EXISTS (SELECT 1 FROM public.attendance a
                                      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                                      JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                                     WHERE a.tenant_id = m.tenant_id AND a.class_session_id = m.missed_class_session_id
                                       AND ce.enrolment_id = m.enrolment_id AND a.status = 'excused'
                                       AND cs.status <> 'cancelled')))::integer AS used
            FROM public.enrolment e
            JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
           WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = ANY (p_enrolment_ids)) u;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_sessions_left(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_sessions_left(uuid[]) TO iem_app;
--> statement-breakpoint
-- app_renewal_sync(as_of) (#127 AC2): run daily by the renewal job as the system actor (every
-- branch of its tenant), or by the owner or a branch manager for their branches (e.g. right after
-- changing a rule). Sales cannot run it: it creates tasks assigned to other people. Only the
-- system actor may pass a date other than today (tenant calendar); a user passes NULL or today,
-- else 42501 renewal_sync_as_of. Serialised per tenant. In order:
-- 1. open renewals whose enrolment was cancelled or transferred away are closed ('closed');
-- 2. renewed renewals whose renewing enrolment was cancelled open again ('reopened');
-- 3. every active enrolment without a renewal whose course has a rule at its branch, once the rule
--    is reached as of as_of (end - days_before_end <= as_of, the end being the enrolment's end
--    date, else start + the course's months - 1 day; or sessions left <= sessions_left_threshold),
--    gets a renewal due as of least(as_of, today), with the rule's next course and the enrolment's
--    salesperson ('created'). A student who already enrolled again (as the match trigger would
--    count it, with an enrolment that renews no other renewal) gets it as 'renewed' at once
--    ('renewed');
-- 4. every open renewal for which such an enrolment exists becomes 'renewed' ('renewed'): the
--    same match as step 3 and the trigger (one renewal per enrolment, next-course renewals first,
--    then by due date), skipping the enrolment staff unlinked from it (unlinked_enrolment_id).
--    It catches an enrolment saved while this sync was creating the renewal (the trigger's
--    advisory lock makes that rare), one whose trigger was refused, and a renewal reopened by the
--    sync in step 2 when another later enrolment exists;
-- 5. every open renewal without an open or done task gets a renewal task due that day, assigned
--    to the credited salesperson when app_renewal_assignable() accepts them, else to the first
--    active branch manager of the branch (by id), else unassigned ('task'; follow_up_task_id set).
-- Returns one row per change for the job's audit entries (follow_up_task.created for 'task').
-- SECURITY DEFINER because renewals have no INSERT grant and the system actor reads attendance
-- only through the owner-role policy (0031/0033); it is bound by the renewal and task policies in
-- the caller's context and returns ids only.
CREATE FUNCTION app_renewal_sync(p_as_of date)
  RETURNS TABLE (renewal_id uuid, follow_up_task_id uuid, enrolment_id uuid, branch_id uuid, change text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_actor text := public.app_current_actor_type();
  v_today date;
  v_as_of date;
  v_ids uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT (coalesce(v_actor = 'system', false)
                              OR (coalesce(v_actor = 'user', false)
                                  AND coalesce(public.app_current_role() IN ('owner', 'branch_manager'), false))) THEN
    RAISE EXCEPTION 'renewals are synced by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_sync_role';
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  IF p_as_of IS NOT NULL AND p_as_of IS DISTINCT FROM v_today AND v_actor <> 'system' THEN
    RAISE EXCEPTION 'only the renewal job syncs renewals as of another day'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_sync_as_of';
  END IF;
  v_as_of := coalesce(p_as_of, v_today);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('renewal_sync:' || v_tenant::text, 0));

  -- 1. Closed: the enrolment was cancelled or transferred away.
  RETURN QUERY
  WITH closed AS (
    UPDATE public.renewal r SET status = 'closed'
     WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND public.app_can_write_renewal(r.branch_id)
       AND EXISTS (SELECT 1 FROM public.enrolment e
                    WHERE e.tenant_id = r.tenant_id AND e.id = r.enrolment_id
                      AND (e.status = 'cancelled'
                           OR EXISTS (SELECT 1 FROM public.transfer t
                                       WHERE t.tenant_id = e.tenant_id AND t.from_enrolment_id = e.id)))
    RETURNING r.id, r.enrolment_id, r.branch_id
  )
  SELECT c.id, NULL::uuid, c.enrolment_id, c.branch_id, 'closed' FROM closed c;

  -- 2. Reopened: the renewing enrolment was cancelled.
  RETURN QUERY
  WITH reopened AS (
    UPDATE public.renewal r SET status = 'due'
     WHERE r.tenant_id = v_tenant AND r.status = 'renewed' AND public.app_can_write_renewal(r.branch_id)
       AND EXISTS (SELECT 1 FROM public.enrolment e
                    WHERE e.tenant_id = r.tenant_id AND e.id = r.renewed_enrolment_id AND e.status = 'cancelled')
    RETURNING r.id, r.enrolment_id, r.branch_id
  )
  SELECT o.id, NULL::uuid, o.enrolment_id, o.branch_id, 'reopened' FROM reopened o;

  -- 3. New renewals.
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.status = 'active' AND public.app_can_write_renewal(e.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.renewal r WHERE r.tenant_id = v_tenant AND r.enrolment_id = e.id)
     AND EXISTS (SELECT 1 FROM public.renewal_rule rr
                  WHERE rr.tenant_id = v_tenant AND rr.course_id = e.course_id AND rr.branch_id = e.branch_id);
  RETURN QUERY
  WITH due AS (
    SELECT e.id, e.branch_id, e.student_id, e.salesperson_user_id, e.start_date, e.created_at, rr.next_course_id,
           CASE WHEN rr.days_before_end IS NOT NULL
                     AND coalesce(e.end_date,
                                  CASE WHEN c.billing_unit = 'months'
                                       THEN (e.start_date + pg_catalog.make_interval(months => c.month_count::integer))::date - 1 END)
                         - rr.days_before_end <= v_as_of THEN 'days_before_end'
                WHEN rr.sessions_left_threshold IS NOT NULL AND sl.sessions_left IS NOT NULL
                     AND sl.sessions_left <= rr.sessions_left_threshold THEN 'sessions_left' END AS reason
      FROM public.enrolment e
      JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
      JOIN public.renewal_rule rr ON rr.tenant_id = e.tenant_id AND rr.course_id = e.course_id AND rr.branch_id = e.branch_id
      LEFT JOIN public.app_enrolment_sessions_left(v_ids) sl ON sl.enrolment_id = e.id
     WHERE e.tenant_id = v_tenant AND e.id = ANY (v_ids)
  ), created AS (
    INSERT INTO public.renewal (tenant_id, branch_id, enrolment_id, student_id, next_course_id, due_on, due_reason,
                                status, salesperson_user_id, renewed_enrolment_id)
    SELECT v_tenant, d.branch_id, d.id, d.student_id, d.next_course_id, least(v_as_of, v_today), d.reason,
           CASE WHEN n.id IS NULL THEN 'due' ELSE 'renewed' END, d.salesperson_user_id, n.id
      FROM due d
      LEFT JOIN LATERAL (
        SELECT o.id FROM public.enrolment o
         WHERE o.tenant_id = v_tenant AND o.branch_id = d.branch_id AND o.student_id = d.student_id
           AND o.id <> d.id AND o.status <> 'cancelled' AND o.source = 'manual'
           AND (d.next_course_id IS NULL OR o.course_id = d.next_course_id)
           AND (o.start_date, o.created_at, o.id) > (d.start_date, d.created_at, d.id)
           AND NOT public.app_enrolment_is_transfer_target(o.id)
           AND NOT EXISTS (SELECT 1 FROM public.renewal x
                            WHERE x.tenant_id = v_tenant AND x.renewed_enrolment_id = o.id)
         ORDER BY o.start_date, o.created_at, o.id
         LIMIT 1) n ON true
     WHERE d.reason IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING id, enrolment_id, branch_id, status
  )
  SELECT c.id, NULL::uuid, c.enrolment_id, c.branch_id, CASE WHEN c.status = 'renewed' THEN 'renewed' ELSE 'created' END
    FROM created c;

  -- 4. Open renewals whose student enrolled again (the match the trigger makes, re-run).
  RETURN QUERY
  WITH cand AS (
    SELECT r.id AS rid, n.id AS nid, (r.next_course_id IS NULL) AS any_course, r.due_on
      FROM public.renewal r
      JOIN public.enrolment d ON d.tenant_id = r.tenant_id AND d.id = r.enrolment_id
      CROSS JOIN LATERAL (
        SELECT o.id FROM public.enrolment o
         WHERE o.tenant_id = v_tenant AND o.branch_id = r.branch_id AND o.student_id = r.student_id
           AND o.id <> r.enrolment_id AND o.status <> 'cancelled' AND o.source = 'manual'
           AND (r.next_course_id IS NULL OR o.course_id = r.next_course_id)
           AND o.id IS DISTINCT FROM r.unlinked_enrolment_id
           AND (o.start_date, o.created_at, o.id) > (d.start_date, d.created_at, d.id)
           AND NOT public.app_enrolment_is_transfer_target(o.id)
           AND NOT EXISTS (SELECT 1 FROM public.renewal x
                            WHERE x.tenant_id = v_tenant AND x.renewed_enrolment_id = o.id)
         ORDER BY o.start_date, o.created_at, o.id
         LIMIT 1) n
     WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND public.app_can_write_renewal(r.branch_id)
  ), pick AS (
    SELECT DISTINCT ON (c.nid) c.rid, c.nid FROM cand c ORDER BY c.nid, c.any_course, c.due_on, c.rid
  ), matched AS (
    UPDATE public.renewal r SET status = 'renewed', renewed_enrolment_id = p.nid
      FROM pick p
     WHERE r.tenant_id = v_tenant AND r.id = p.rid
    RETURNING r.id, r.enrolment_id, r.branch_id
  )
  SELECT m.id, NULL::uuid, m.enrolment_id, m.branch_id, 'renewed' FROM matched m;

  -- 5. Tasks for open renewals without an open or done one.
  RETURN QUERY
  WITH task AS (
    INSERT INTO public.follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, renewal_id,
                                       assigned_user_id, due_on)
    SELECT v_tenant, r.branch_id, r.enrolment_id, r.student_id, 'renewal', r.id,
           coalesce(CASE WHEN public.app_renewal_assignable(r.salesperson_user_id, r.branch_id)
                         THEN r.salesperson_user_id END,
                    (SELECT u.id FROM public.app_user u
                       JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
                      WHERE u.tenant_id = v_tenant AND u.role = 'branch_manager' AND u.status = 'active'
                        AND ub.branch_id = r.branch_id
                      ORDER BY u.id LIMIT 1)),
           least(v_as_of, v_today)
      FROM public.renewal r
     WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND public.app_can_write_renewal(r.branch_id)
       AND NOT EXISTS (SELECT 1 FROM public.follow_up_task t
                        WHERE t.tenant_id = v_tenant AND t.enrolment_id = r.enrolment_id AND t.kind = 'renewal'
                          AND (t.status = 'open' OR (t.status = 'done' AND t.renewal_id = r.id)))
    ON CONFLICT DO NOTHING
    RETURNING id, renewal_id, enrolment_id, branch_id
  )
  SELECT k.renewal_id, k.id, k.enrolment_id, k.branch_id, 'task' FROM task k;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_sync(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_sync(date) TO iem_app;
--> statement-breakpoint

-- ===== 8. makeup_credit (#115 AC1; #125, #126; defaults row 5) =================================
-- Read by the student-records roles (owner, branch manager, accountant, sales; #124's earned
-- tuition counts expired credits) and the system actor; inserted by the owner, branch managers
-- (exceptions) and the system actor; updated (scheduling, expiry, use) by them and sales. HR and
-- teachers nothing (defaults rows 23, 42; teachers see the roster tag only). No DELETE.
-- INSERT/UPDATE not TO iem_app: the definers #125/#126 add (credits from saved attendance, "used"
-- when the make-up is attended) are bound by the same rules in their caller's context unless that
-- story's migration adds owner-role twins, reviewed by the architect. SELECT is TO iem_app, with an
-- owner-role twin that also admits a teacher for the credits of a session they teach (its
-- substitute if set, else its teacher: whose marks they write; inlined, not 0015's
-- app_attendance_teacher_may_write, so 0015's down script does not depend on 0063), so
-- attendance_makeup_credit_guard (a definer run when a teacher corrects a mark) sees the credits
-- standing on the mark; it answers yes or no only. Any other definer that reads makeup_credit must check the caller's role itself: inside a
-- definer this twin admits that teacher too.
ALTER TABLE "makeup_credit" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON makeup_credit
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY makeup_credit_select ON makeup_credit AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records() OR coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY makeup_credit_owner_select ON makeup_credit AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_student_records() OR coalesce(app_current_actor_type() = 'system', false)
         OR (coalesce(app_current_role() = 'teacher', false)
             AND EXISTS (SELECT 1 FROM class_session s
                          WHERE s.tenant_id = makeup_credit.tenant_id AND s.id = makeup_credit.missed_class_session_id
                            AND coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id())));
--> statement-breakpoint
CREATE POLICY makeup_credit_insert ON makeup_credit AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false)
              OR coalesce(app_current_role() IN ('owner', 'branch_manager'), false));
--> statement-breakpoint
CREATE POLICY makeup_credit_update ON makeup_credit AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false)
         OR coalesce(app_current_role() IN ('owner', 'branch_manager', 'sales'), false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false)
              OR coalesce(app_current_role() IN ('owner', 'branch_manager', 'sales'), false));
--> statement-breakpoint
CREATE POLICY makeup_credit_delete ON makeup_credit AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON makeup_credit TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, expires_at, scheduled_class_session_id, version, updated_at) ON makeup_credit TO iem_app;
--> statement-breakpoint
-- The lifecycle (spec 01): available -> scheduled -> used; available or scheduled -> expired;
-- scheduled -> available (slot cancelled, or absent at the make-up); scheduled -> scheduled
-- (moved to another session). used and expired are final. The status values themselves are the
-- CHECK makeup_credit_status_check; this function is the order (#115 AC1).
CREATE FUNCTION app_makeup_credit_transition_ok(p_from text, p_to text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce((p_from, p_to) IN (('available', 'scheduled'), ('available', 'expired'),
                                           ('scheduled', 'used'), ('scheduled', 'available'),
                                           ('scheduled', 'expired'), ('scheduled', 'scheduled'),
                                           ('available', 'available')), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_credit_transition_ok(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_credit_transition_ok(text, text) TO iem_app;
--> statement-breakpoint
-- makeup_credit_guard (BEFORE): stamps and the lifecycle.
-- * Insert: 'available' only (23514 makeup_credit_initial_status); an exception is granted by the
--   owner or a branch manager (42501 makeup_credit_exception_role; granted_by stamped), an
--   excused credit has no grantor; created_by stamped (NULL for the system).
-- * Never changes: enrolment, student, branch, missed session, kind, reason, grantor, creator
--   (23514 makeup_credit_immutable). used and expired are final (23514 makeup_credit_final).
--   Moves outside app_makeup_credit_transition_ok are 23514 makeup_credit_transition.
-- * Who: expiring and marking used is for the system actor, the owner, branch managers or a
--   definer (42501 makeup_credit_role); sales schedule, move and unschedule; expires_at is changed
--   by the owner or a branch manager only (42501 makeup_credit_role).
-- * Stamps: scheduled_at/by when (re)scheduled, cleared when back to available; used_at;
--   expired_at (an expired credit loses its slot).
-- * The make-up session is not cancelled (23514 makeup_credit_session_cancelled).
-- * expires_at, when set (insert) or changed, is not before the missed session's start (23514
--   makeup_credit_expires_before_session).
CREATE FUNCTION makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
BEGIN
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
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.used_at := NULL;
    NEW.expired_at := NULL;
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
  IF OLD.status IN ('used', 'expired') THEN
    RAISE EXCEPTION 'a used or expired make-up credit does not change'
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
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (v_definer OR v_manager) THEN
    RAISE EXCEPTION 'the owner or a branch manager changes a credit''s expiry'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;

  IF NEW.status = 'expired' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.expired_at := pg_catalog.now();
  ELSIF NEW.status = 'available' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
  ELSIF NEW.status = 'used' THEN
    NEW.scheduled_class_session_id := OLD.scheduled_class_session_id;
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
    NEW.used_at := pg_catalog.now();
  ELSIF NEW.scheduled_class_session_id IS DISTINCT FROM OLD.scheduled_class_session_id OR OLD.status <> 'scheduled' THEN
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
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION makeup_credit_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER makeup_credit_guard BEFORE INSERT OR UPDATE ON makeup_credit
  FOR EACH ROW EXECUTE FUNCTION makeup_credit_guard();
--> statement-breakpoint
-- makeup_credit_missed (AFTER INSERT, so row security refuses another branch first): the student
-- was on the missed session's roster through this enrolment, the session is not cancelled, and
-- the mark is 'excused' for an excused credit or 'absent' for an exception (an excused absence
-- earns an excused credit, never an exception: row 162); else 23514 makeup_credit_not_missed. The
-- attendance is read with the writer's rights: the owner and branch managers read it; the system
-- actor only inside a definer (attendance_owner_select admits it, 0033), so a job creates credits
-- through #125's definer, not by a direct insert. It first takes the advisory lock
-- 'makeup_mark:' || tenant || ':' || session || ':' || student that attendance_makeup_credit_guard
-- takes too, so a mark corrected at the same time is either seen here or sees this credit.
CREATE FUNCTION makeup_credit_missed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'makeup_mark:' || NEW.tenant_id::text || ':' || NEW.missed_class_session_id::text || ':' || NEW.student_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.attendance a
                   JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                   JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                  WHERE a.tenant_id = NEW.tenant_id AND a.class_session_id = NEW.missed_class_session_id
                    AND a.student_id = NEW.student_id AND ce.enrolment_id = NEW.enrolment_id
                    AND cs.status <> 'cancelled'
                    AND a.status = CASE NEW.kind WHEN 'exception' THEN 'absent' ELSE 'excused' END) THEN
    RAISE EXCEPTION 'the student missed this session through this enrolment (excused for an excused credit, absent for an exception)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_not_missed';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION makeup_credit_missed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER makeup_credit_missed AFTER INSERT ON makeup_credit
  FOR EACH ROW EXECUTE FUNCTION makeup_credit_missed();
--> statement-breakpoint
CREATE TRIGGER makeup_credit_touch_updated_at BEFORE UPDATE ON makeup_credit
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- attendance_makeup_credit_guard (BEFORE UPDATE OF status, BEFORE DELETE on attendance): the mark
-- a make-up credit stands on (same tenant, session and student) does not change status and is not
-- deleted while that credit is available, scheduled or used (23514 attendance_makeup_credit).
-- Otherwise a student would keep a make-up for a session they attended, or have made one up for
-- it. To correct such a mark, a manager first expires the credit (an expired credit counts as a
-- used session only while its mark is still 'excused', so the correction is then counted once).
-- Expired credits do not block. A delete cascading from another (attendance's only cascading
-- foreign key is the tenant's: offboarding, the seed) is not checked. SECURITY DEFINER: the
-- teacher who corrects a mark cannot read makeup_credit through the app role
-- (makeup_credit_owner_select admits them for that session; tenant and branch policies still
-- apply); it answers by refusing or not. Same advisory lock as
-- makeup_credit_missed, so a credit created at the same time is seen.
CREATE FUNCTION attendance_makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  -- pg_trigger_depth() > 1 stands in for "a cascade from the tenant's deletion", today the only
  -- way a nested statement deletes attendance (the cascading foreign keys onto attendance are the
  -- tenant's). A future trigger that deletes attendance (itself or through a function it calls)
  -- would also run at depth > 1 and bypass this check: such a change must test for the cascade
  -- explicitly instead.
  IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'makeup_mark:' || OLD.tenant_id::text || ':' || OLD.class_session_id::text || ':' || OLD.student_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.makeup_credit m
              WHERE m.tenant_id = OLD.tenant_id AND m.missed_class_session_id = OLD.class_session_id
                AND m.student_id = OLD.student_id AND m.status IN ('available', 'scheduled', 'used')) THEN
    RAISE EXCEPTION 'this mark has a make-up credit; expire the credit before changing the mark'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_makeup_credit';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION attendance_makeup_credit_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER attendance_makeup_credit_guard BEFORE UPDATE OF status OR DELETE ON attendance
  FOR EACH ROW EXECUTE FUNCTION attendance_makeup_credit_guard();
--> statement-breakpoint

-- ===== 8b. Earned tuition counts expired make-up credits (#124 contract, 0052) =================
-- 0052 returned expired_credits_open/close as 0 until makeup_credit existed and asked the migration
-- that creates it to fill them (same signature, so the TypeScript rule is unchanged). Everything
-- else is 0052's body verbatim. Make-up places do not exist yet (class_enrolment.tag is 'regular'
-- only): when #125/#126 add them at another branch, their attendance is at the class's branch and
-- a home-branch-only finance user misses it in att; that story must record the use on the credit
-- (status 'used', at the home branch) and count it here, with a home-branch-only DB test.
CREATE OR REPLACE FUNCTION app_earned_tuition_inputs(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
                 enrolment_status text, billing_unit text, start_date date,
                 agreed_price_vnd bigint, sessions_purchased integer, period_days integer,
                 pauses jsonb, end_on date, end_reason text,
                 attended_open integer, attended_close integer,
                 expired_credits_open integer, expired_credits_close integer,
                 paid_open_vnd bigint, paid_close_vnd bigint,
                 released_open_vnd bigint, released_close_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_open date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a period needs both dates in order, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_open := p_from - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH en AS (
    SELECT e.id, e.branch_id, e.student_id, e.course_id, e.status, c.billing_unit, e.start_date,
           CASE WHEN c.billing_unit = 'sessions'
                THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS sessions_purchased,
           CASE WHEN c.billing_unit = 'months'
                THEN ((e.start_date + pg_catalog.make_interval(months => c.month_count::integer))::date
                      - e.start_date) END AS period_days
      FROM public.enrolment e
      JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant
       AND (p_branch_ids IS NULL OR e.branch_id = ANY (p_branch_ids))
       AND public.app_can_read_finance(e.branch_id)
  ),
  ids AS (
    SELECT coalesce(pg_catalog.array_agg(en.id), '{}'::uuid[]) AS a FROM en
  ),
  pr AS (
    SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
      FROM public.enrolment_price ep, ids
     WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = ANY (ids.a)
     ORDER BY ep.enrolment_id, ep.revision DESC
  ),
  ev AS (
    SELECT DISTINCT ON (x.enrolment_id) x.enrolment_id, x.end_on, x.end_reason
      FROM (SELECT r.enrolment_id, r.effective_on AS end_on, 'refund'::text AS end_reason
              FROM public.refund r, ids
             WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a)
               AND r.status = 'approved' AND r.ends_enrolment
            UNION ALL
            SELECT t.from_enrolment_id, t.transfer_on, 'transfer'::text
              FROM public.transfer t, ids
             WHERE t.tenant_id = v_tenant AND t.from_enrolment_id = ANY (ids.a)) x
     ORDER BY x.enrolment_id, x.end_on, x.end_reason
  ),
  att AS (
    SELECT ce.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE s.local_day <= v_open)::integer AS attended_open,
           pg_catalog.count(*)::integer AS attended_close
      FROM public.attendance a
      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
      JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
      CROSS JOIN LATERAL (SELECT (cs.starts_at AT TIME ZONE v_tz)::date AS local_day) s
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = ce.enrolment_id
     WHERE a.tenant_id = v_tenant
       AND ce.tenant_id = v_tenant AND ce.enrolment_id = ANY (ids.a)
       AND a.status IN ('present', 'late', 'absent')
       AND cs.status <> 'cancelled'
       AND s.local_day <= p_to
       AND (ev.end_on IS NULL OR s.local_day < ev.end_on)
     GROUP BY ce.enrolment_id
  ),
  -- Expired make-up credits (defaults rows 5, 29, 162): counted only while the missed session is
  -- still marked 'excused' through a place of the same enrolment and is not cancelled, whatever
  -- the credit's kind, so a missed session is in att or here, never both and never neither
  -- (same rule as app_enrolment_sessions_left). Dated by expired_at, the moment it was marked
  -- expired, in the tenant calendar: never earlier than that, so a late expiry job does not move
  -- earned tuition into a month already reported (a credit planned to expire on the last day of a
  -- month and marked the next day counts in the next month). The credit and its missed session are
  -- at the enrolment's branch (makeup_credit_enrolment_fk, makeup_credit_missed_session_fk), so a
  -- home-branch-only caller sees both.
  ex AS (
    SELECT mc.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE x.local_day <= v_open)::integer AS expired_open,
           pg_catalog.count(*)::integer AS expired_close
      FROM public.makeup_credit mc
      CROSS JOIN LATERAL (SELECT (mc.expired_at AT TIME ZONE v_tz)::date AS local_day) x
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = mc.enrolment_id
     WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
       AND mc.status = 'expired'
       AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')
       AND x.local_day <= p_to
       AND (ev.end_on IS NULL OR x.local_day < ev.end_on)
     GROUP BY mc.enrolment_id
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd AS (
    SELECT p.enrolment_id,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
     GROUP BY p.enrolment_id
  ),
  rf AS (
    SELECT r.enrolment_id,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_released,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_released
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
     GROUP BY r.enrolment_id
  ),
  -- No join to `transfer`: it is visible at the old branch only (section 1).
  tr AS (
    SELECT ta.enrolment_id,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= v_open) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= p_to) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= v_open) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= p_to) AS close_released
      FROM public.transfer_amount ta, ids
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id
  ),
  m AS (
    SELECT en.id,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      LEFT JOIN pd ON pd.enrolment_id = en.id
      LEFT JOIN rf ON rf.enrolment_id = en.id
      LEFT JOIN tr ON tr.enrolment_id = en.id
  )
  SELECT en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         coalesce(ex.expired_open, 0), coalesce(ex.expired_close, 0),
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id
    LEFT JOIN ex ON ex.enrolment_id = en.id
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= p_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY en.branch_id, en.id;
END
$$;
--> statement-breakpoint

-- ===== 8c. Import undo reports renewals (app_import_used_records, 0051) ========================
-- app_renewal_sync creates renewals (and renewal tasks) for active enrolments whatever their
-- source, imports included: the pilot center's current students arrive by import and must be
-- followed up for renewal. A renewal (and its task) references the enrolment with NO ACTION, so
-- the undo of that enrolment import would fail on renewal_enrolment_fk (23503). Decision: the undo
-- is refused cleanly instead, like any other use of the record: an enrolment the job created
-- that has a renewal, or that staff linked as the renewing enrolment of a renewal, returns
-- ('enrolment', id, student, 'renewal') (UNDO_BLOCK_REASONS in src/features/import). Renewal
-- tasks always name their renewal, so the renewal covers them. Not chosen: skipping imported
-- enrolments in the sync (they would never get a renewal) or deleting untouched renewals in the
-- undo (more moving parts for a short undo window). Students jobs need nothing: a created student
-- with an enrolment is already 'enrolment'. The callers (owner, branch manager, sales) read
-- renewals of every branch here, as the function widens app.branch_ids. Everything else is 0051's
-- definition unchanged (marked "0063"); the rollback restores it.
CREATE OR REPLACE FUNCTION app_import_used_records(p_job_id uuid)
  RETURNS TABLE (record_kind text, record_id uuid, student_id uuid, reason text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_caller_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_kind text;
  v_xact xid8;
  v_course uuid;
  v_branch uuid;
  v_enrolment uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'sales', 'accountant') THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The job, under the caller's own branches (and tuition rights for a payment import, 0048).
  SELECT j.kind, j.committed_xact, j.course_id, j.branch_id INTO v_kind, v_xact, v_course, v_branch
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = p_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import job not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- Payment imports (#87): the importer's rights (a tuition writer of the job's branch whose role
  -- is in payments.record_roles); the accountant for this kind only.
  IF v_kind = 'payments' THEN
    IF NOT public.app_can_write_tuition(v_branch)
       OR NOT (v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                                             ARRAY['owner', 'branch_manager', 'accountant', 'sales']))) THEN
      RAISE EXCEPTION 'a payment import is undone by the roles that may import payments at its branch'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_import_role';
    END IF;
  ELSIF v_role = 'accountant' THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- A syllabus job is checked (and so undone) only by its course's syllabus editors (#91 AC5),
  -- judged with the caller's own branches, before the widening below.
  IF v_kind = 'syllabus' AND NOT coalesce(public.app_can_manage_course(v_course), false) THEN
    RAISE EXCEPTION 'a syllabus import is undone only by a user who may edit the course''s syllabus'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches
    FROM public.branch b WHERE b.tenant_id = v_tenant;
  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);

  IF v_kind = 'students' THEN
    PERFORM 1 FROM public.student s
      WHERE s.tenant_id = v_tenant
        AND (s.import_job_id = p_job_id
             OR s.id IN (SELECT r.student_id FROM public.import_row r
                         WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                           AND r.student_id IS NOT NULL
                           AND pg_catalog.jsonb_typeof(r.undo_data -> 'filled') = 'array'
                           AND pg_catalog.jsonb_array_length(r.undo_data -> 'filled') > 0))
      ORDER BY s.id FOR UPDATE;
    PERFORM 1 FROM public.guardian g
      WHERE g.tenant_id = v_tenant AND g.import_job_id = p_job_id ORDER BY g.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT s.id, s.last_write_xact FROM public.student s
       WHERE s.tenant_id = v_tenant AND s.import_job_id = p_job_id
    ),
    filled AS (
      SELECT DISTINCT s.id, s.last_write_xact FROM public.import_row r
        JOIN public.student s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
         AND pg_catalog.jsonb_typeof(r.undo_data -> 'filled') = 'array'
         AND pg_catalog.jsonb_array_length(r.undo_data -> 'filled') > 0
    ),
    -- Guardians the undo deletes: created by the job, linked to no student outside it.
    doomed AS (
      SELECT g.id, g.last_write_xact FROM public.guardian g
       WHERE g.tenant_id = v_tenant AND g.import_job_id = p_job_id
         AND NOT EXISTS (SELECT 1 FROM public.student_guardian sg
                         WHERE sg.tenant_id = g.tenant_id AND sg.guardian_id = g.id
                           AND sg.student_id NOT IN (SELECT c.id FROM created c))
    ),
    doomed_students AS (
      SELECT d.id AS guardian_id, sg.student_id FROM doomed d
        LEFT JOIN public.student_guardian sg ON sg.tenant_id = v_tenant AND sg.guardian_id = d.id
    ),
    used AS (
      SELECT 'student'::text AS k, c.id AS rid, c.id AS sid, 'edited'::text AS why
        FROM created c
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, c.id, c.last_write_xact)
      UNION ALL
      SELECT 'student', c.id, c.id, 'edited' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.student_guardian sg
                     WHERE sg.tenant_id = v_tenant AND sg.student_id = c.id
                       AND (sg.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL))
      UNION ALL
      SELECT 'student', c.id, c.id, 'enrolment' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'class' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_enrolment ce WHERE ce.tenant_id = v_tenant AND ce.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a WHERE a.tenant_id = v_tenant AND a.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'consent' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.consent_record cr WHERE cr.tenant_id = v_tenant AND cr.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'portal_account' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.portal_account pa WHERE pa.tenant_id = v_tenant AND pa.student_id = c.id)
          OR EXISTS (SELECT 1 FROM public.portal_account_student ps WHERE ps.tenant_id = v_tenant AND ps.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'lead' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = c.id)
      UNION ALL
      SELECT 'student', f.id, f.id, 'edited' FROM filled f
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, f.id, f.last_write_xact)
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'edited' FROM doomed d JOIN doomed_students ds ON ds.guardian_id = d.id
       WHERE d.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL OR ds.student_id IS NULL
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'consent' FROM doomed_students ds
       WHERE EXISTS (SELECT 1 FROM public.consent_record cr WHERE cr.tenant_id = v_tenant AND cr.guardian_id = ds.guardian_id)
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'portal_account' FROM doomed_students ds
       WHERE EXISTS (SELECT 1 FROM public.portal_account pa WHERE pa.tenant_id = v_tenant AND pa.guardian_id = ds.guardian_id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'enrolments' THEN
    PERFORM 1 FROM public.enrolment e
      WHERE e.tenant_id = v_tenant AND e.import_job_id = p_job_id ORDER BY e.id FOR UPDATE;
    PERFORM 1 FROM public.student s
      WHERE s.tenant_id = v_tenant
        AND s.id IN (SELECT r.student_id FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.student_id IS NOT NULL AND r.undo_data ? 'previousStudentStatus')
      ORDER BY s.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT e.id, e.student_id, e.last_write_xact FROM public.enrolment e
       WHERE e.tenant_id = v_tenant AND e.import_job_id = p_job_id
    ),
    restored AS (
      SELECT DISTINCT s.id, s.last_write_xact FROM public.import_row r
        JOIN public.student s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id AND r.undo_data ? 'previousStudentStatus'
    ),
    used AS (
      SELECT 'enrolment'::text AS k, c.id AS rid, c.student_id AS sid, 'edited'::text AS why
        FROM created c WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'price_changed' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.enrolment_price p
                     WHERE p.tenant_id = v_tenant AND p.enrolment_id = c.id
                       AND (p.revision > 1 OR p.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL))
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'class' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_enrolment ce WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'payment' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.payment p WHERE p.tenant_id = v_tenant AND p.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a
                       JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                      WHERE a.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'renewal' FROM created c -- 0063
       WHERE EXISTS (SELECT 1 FROM public.renewal rn
                     WHERE rn.tenant_id = v_tenant AND (rn.enrolment_id = c.id OR rn.renewed_enrolment_id = c.id))
      UNION ALL
      SELECT 'student', r.id, r.id, 'edited' FROM restored r
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, r.id, r.last_write_xact)
      UNION ALL
      SELECT 'student', r.id, r.id, 'enrolment' FROM restored r
       WHERE EXISTS (SELECT 1 FROM public.enrolment e
                     WHERE e.tenant_id = v_tenant AND e.student_id = r.id AND e.status = 'active'
                       AND e.import_job_id IS DISTINCT FROM p_job_id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'syllabus' THEN
    -- The syllabus row first (the lock the editor takes too), then the job's lessons.
    PERFORM 1 FROM public.syllabus s
      WHERE s.tenant_id = v_tenant AND s.course_id = v_course FOR UPDATE;
    PERFORM 1 FROM public.syllabus_lesson l
      WHERE l.tenant_id = v_tenant
        AND l.id IN (SELECT r.syllabus_lesson_id FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.syllabus_lesson_id IS NOT NULL)
      ORDER BY l.id FOR UPDATE;

    RETURN QUERY
    WITH
    syl AS (
      SELECT s.id, s.last_write_xact FROM public.syllabus s
       WHERE s.tenant_id = v_tenant AND s.course_id = v_course
    ),
    created AS (
      SELECT l.id, l.last_write_xact FROM public.import_row r
        JOIN public.syllabus_lesson l ON l.tenant_id = r.tenant_id AND l.id = r.syllabus_lesson_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
    ),
    used AS (
      SELECT 'syllabus'::text AS k, s.id AS rid, NULL::uuid AS sid, 'edited'::text AS why
        FROM syl s WHERE s.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'syllabus', s.id, NULL, 'edited' FROM syl s
       WHERE EXISTS (SELECT 1 FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.status = 'imported' AND r.syllabus_lesson_id IS NULL)
      UNION ALL
      SELECT 'course', v_course, NULL, 'edited' WHERE NOT EXISTS (SELECT 1 FROM syl)
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'edited' FROM created c
       WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'taught' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_session cs
                     WHERE cs.tenant_id = v_tenant AND cs.syllabus_lesson_id = c.id AND cs.status = 'taught')
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'lesson_report' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.lesson_report lr
                     WHERE lr.tenant_id = v_tenant AND lr.syllabus_lesson_id = c.id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'payments' THEN
    -- The enrolment locks of 0038 first, in enrolment order (the order every multi-enrolment
    -- caller uses), then the job's payments, so a concurrent void or correction either finished
    -- before (and is reported) or waits for the undo.
    FOR v_enrolment IN SELECT DISTINCT p.enrolment_id FROM public.payment p
                        WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id
                        ORDER BY p.enrolment_id LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
    END LOOP;
    PERFORM 1 FROM public.payment p
      WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id ORDER BY p.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT p.id, e.student_id, p.voided_at, p.last_write_xact FROM public.payment p
        JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
       WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id
    ),
    used AS (
      SELECT 'payment'::text AS k, c.id AS rid, c.student_id AS sid, 'voided'::text AS why
        FROM created c WHERE c.voided_at IS NOT NULL
      UNION ALL
      SELECT 'payment', c.id, c.student_id, 'edited' FROM created c
       WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;
  END IF;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN;
END
$$;
--> statement-breakpoint

-- ===== 9. assessment (#115 AC3; #173, #165; defaults row 23) ==================================
-- app_teacher_teaches_class(class): the signed-in teacher is the class teacher, or teaches or
-- substitutes a session of it. Invoker (a teacher sees those classes and sessions).
CREATE FUNCTION app_teacher_teaches_class(p_class_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_role() = 'teacher' AND EXISTS (
           SELECT 1 FROM public.class c
            WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_class_id
              AND (c.teacher_id = public.app_current_teacher_id()
                   OR EXISTS (SELECT 1 FROM public.class_session s
                               WHERE s.tenant_id = c.tenant_id AND s.class_id = c.id
                                 AND public.app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id)))), false) $$;
--> statement-breakpoint
-- app_teacher_class_student(class, student): the class is the signed-in teacher's
-- (app_teacher_teaches_class) and the student holds or held a place in it. SECURITY DEFINER:
-- teachers cannot read class_enrolment (class_enrolment_not_teacher is TO iem_app); the owner role
-- is still bound by the tenant and branch policies. Answers true or false only.
CREATE FUNCTION app_teacher_class_student(p_class_id uuid, p_student_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_teacher_teaches_class(p_class_id) AND EXISTS (
           SELECT 1 FROM public.class_enrolment ce
            WHERE ce.tenant_id = public.app_current_tenant_id() AND ce.class_id = p_class_id
              AND ce.student_id = p_student_id), false) $$;
--> statement-breakpoint
-- app_teacher_teaches_student(student): the student holds or held a place in a class the
-- signed-in teacher teaches (class teacher, or teacher or substitute of one of its sessions).
-- SECURITY DEFINER for the same reason; true or false only.
CREATE FUNCTION app_teacher_teaches_student(p_student_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_role() = 'teacher' AND EXISTS (
           SELECT 1 FROM public.class_enrolment ce
             JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
            WHERE ce.tenant_id = public.app_current_tenant_id() AND ce.student_id = p_student_id
              AND (c.teacher_id = public.app_current_teacher_id()
                   OR EXISTS (SELECT 1 FROM public.class_session s
                               WHERE s.tenant_id = c.tenant_id AND s.class_id = c.id
                                 AND public.app_current_teacher_id() IN (s.teacher_id, s.substitute_teacher_id)))), false) $$;
--> statement-breakpoint
-- Readers: the student-records roles of the branch; a teacher for students of their classes.
-- Writers (insert, app_can_write_assessment): the owner and branch managers (any kind); sales
-- (placement only, #165); a teacher for a class test (mid_course or end_of_course, never a
-- placement) of a class they teach and a student of its roster (#173). Changing or deleting a
-- result (app_can_change_assessment): the owner and branch managers any; a teacher or salesperson
-- only a result they entered themselves and could still insert (so a teacher never edits a result
-- the owner or another teacher entered). HR, the portal and jobs nothing (the portal reads come
-- with #174 through a definer).
CREATE FUNCTION app_can_read_assessment(p_student_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT public.app_can_see_student_records()
            OR coalesce(public.app_current_role() = 'teacher' AND public.app_teacher_teaches_student(p_student_id), false) $$;
--> statement-breakpoint
CREATE FUNCTION app_can_write_assessment(p_kind text, p_class_id uuid, p_student_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_role() IN ('owner', 'branch_manager')
                        OR (public.app_current_role() = 'sales' AND p_kind = 'placement')
                        OR (public.app_current_role() = 'teacher' AND p_kind <> 'placement' AND p_class_id IS NOT NULL
                            AND public.app_teacher_class_student(p_class_id, p_student_id)), false) $$;
--> statement-breakpoint
CREATE FUNCTION app_can_change_assessment(p_kind text, p_class_id uuid, p_student_id uuid, p_entered_by uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_role() IN ('owner', 'branch_manager')
                        OR (public.app_current_role() IN ('teacher', 'sales')
                            AND p_entered_by = public.app_current_user_id()
                            AND public.app_can_write_assessment(p_kind, p_class_id, p_student_id)), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_teacher_teaches_class(uuid), app_teacher_class_student(uuid, uuid),
  app_teacher_teaches_student(uuid), app_can_read_assessment(uuid), app_can_write_assessment(text, uuid, uuid),
  app_can_change_assessment(text, uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_teacher_teaches_class(uuid), app_teacher_class_student(uuid, uuid),
  app_teacher_teaches_student(uuid), app_can_read_assessment(uuid), app_can_write_assessment(text, uuid, uuid),
  app_can_change_assessment(text, uuid, uuid, uuid) TO iem_app;
--> statement-breakpoint
ALTER TABLE "assessment" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON assessment
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY assessment_select ON assessment AS RESTRICTIVE FOR SELECT
  USING (app_can_read_assessment(student_id));
--> statement-breakpoint
CREATE POLICY assessment_insert ON assessment AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_assessment(kind, class_id, student_id));
--> statement-breakpoint
CREATE POLICY assessment_update ON assessment AS RESTRICTIVE FOR UPDATE
  USING (app_can_change_assessment(kind, class_id, student_id, entered_by))
  WITH CHECK (app_can_change_assessment(kind, class_id, student_id, entered_by));
--> statement-breakpoint
CREATE POLICY assessment_delete ON assessment AS RESTRICTIVE FOR DELETE
  USING (app_can_change_assessment(kind, class_id, student_id, entered_by));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON assessment TO iem_app;
--> statement-breakpoint
GRANT UPDATE (assessed_on, score, max_score, scale, level, teacher_comment, version, updated_at) ON assessment TO iem_app;
--> statement-breakpoint
-- assessment_stamp (BEFORE): entered_by is the signed-in user (NULL for any other actor, which the
-- NOT NULL refuses) and never changes.
CREATE FUNCTION assessment_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.entered_by := public.app_current_user_id();
  ELSE
    NEW.entered_by := OLD.entered_by;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION assessment_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER assessment_stamp BEFORE INSERT OR UPDATE ON assessment
  FOR EACH ROW EXECUTE FUNCTION assessment_stamp();
--> statement-breakpoint
-- assessment_student (AFTER INSERT, so row security refuses another branch first): a writer who
-- reads student records must see the student at the assessment's branch (the student's current
-- branch); a teacher's right was already checked on the class roster (app_can_write_assessment).
-- Else 23514 assessment_student_branch.
CREATE FUNCTION assessment_student() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF public.app_can_see_student_records()
     AND NOT EXISTS (SELECT 1 FROM public.student s
                      WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the student belongs to the assessment''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assessment_student_branch';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION assessment_student() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER assessment_student AFTER INSERT ON assessment
  FOR EACH ROW EXECUTE FUNCTION assessment_student();
--> statement-breakpoint
CREATE TRIGGER assessment_touch_updated_at BEFORE UPDATE ON assessment
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 10. inbound_message and absence_conversation (#115 AC4; #135, #136) =====================
-- Tenant-scoped (no branch: an unmatched message has none, and a conversation may not know the
-- child yet). Readers (AC4): the owner (unmatched messages too); branch managers and sales who
-- can see the conversation's student, or, before the student is known (and for messages), one
-- of the guardian's children, through their own row security on student (the fact is read on a
-- row of their own branch). The system actor (webhook, AI worker) reads and writes all of its
-- tenant's. The accountant, HR, teachers, the portal and anonymous contexts nothing.
CREATE FUNCTION app_can_see_family_message(p_guardian_id uuid, p_student_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'system', false)
            OR coalesce(public.app_current_role() = 'owner', false)
            OR coalesce(public.app_current_role() IN ('branch_manager', 'sales')
                        AND CASE WHEN p_student_id IS NOT NULL THEN
                                   EXISTS (SELECT 1 FROM public.student s
                                            WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_student_id)
                                 WHEN p_guardian_id IS NOT NULL THEN
                                   EXISTS (SELECT 1 FROM public.student_guardian sg
                                             JOIN public.student s ON s.tenant_id = sg.tenant_id AND s.id = sg.student_id
                                            WHERE sg.tenant_id = public.app_current_tenant_id()
                                              AND sg.guardian_id = p_guardian_id)
                                 ELSE false END, false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_see_family_message(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_see_family_message(uuid, uuid) TO iem_app;
--> statement-breakpoint
ALTER TABLE "inbound_message" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON inbound_message
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY inbound_message_select ON inbound_message AS RESTRICTIVE FOR SELECT
  USING (app_can_see_family_message(matched_guardian_id, NULL));
--> statement-breakpoint
CREATE POLICY inbound_message_insert ON inbound_message AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY inbound_message_update ON inbound_message AS RESTRICTIVE FOR UPDATE
  USING (app_can_see_family_message(matched_guardian_id, NULL))
  WITH CHECK (app_can_see_family_message(matched_guardian_id, NULL));
--> statement-breakpoint
CREATE POLICY inbound_message_delete ON inbound_message AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON inbound_message TO iem_app;
--> statement-breakpoint
GRANT UPDATE (matched_guardian_id, status, absence_conversation_id, version, updated_at) ON inbound_message TO iem_app;
--> statement-breakpoint
-- inbound_message_stamp (BEFORE): a status change by staff stamps reviewed_by/at (the system
-- leaves them); a new message has no reviewer.
CREATE FUNCTION inbound_message_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND public.app_current_user_id() IS NOT NULL THEN
    NEW.reviewed_by := public.app_current_user_id();
    NEW.reviewed_at := pg_catalog.now();
  ELSE
    NEW.reviewed_by := OLD.reviewed_by;
    NEW.reviewed_at := OLD.reviewed_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION inbound_message_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER inbound_message_stamp BEFORE INSERT OR UPDATE ON inbound_message
  FOR EACH ROW EXECUTE FUNCTION inbound_message_stamp();
--> statement-breakpoint
CREATE TRIGGER inbound_message_touch_updated_at BEFORE UPDATE ON inbound_message
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
ALTER TABLE "absence_conversation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON absence_conversation
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY absence_conversation_select ON absence_conversation AS RESTRICTIVE FOR SELECT
  USING (app_can_see_family_message(guardian_id, student_id));
--> statement-breakpoint
CREATE POLICY absence_conversation_insert ON absence_conversation AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY absence_conversation_update ON absence_conversation AS RESTRICTIVE FOR UPDATE
  USING (app_can_see_family_message(guardian_id, student_id))
  WITH CHECK (app_can_see_family_message(guardian_id, student_id));
--> statement-breakpoint
CREATE POLICY absence_conversation_delete ON absence_conversation AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON absence_conversation TO iem_app;
--> statement-breakpoint
GRANT UPDATE (state, student_id, extracted, follow_ups_asked, absence_report_id, review_reason, last_message_at,
              version, updated_at) ON absence_conversation TO iem_app;
--> statement-breakpoint
-- absence_conversation_guard (BEFORE): closed_at follows the state (completed or cancelled);
-- staff (any signed-in user) change only the state, the student and the absence report (42501
-- absence_conversation_staff: the extracted fields, follow-up count, review reason and message
-- time are the AI worker's) and are stamped as resolved_by when they complete or cancel it;
-- follow_ups_asked only grows (23514 absence_conversation_follow_ups). The guardian and channel
-- never change (no UPDATE grant).
CREATE FUNCTION absence_conversation_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_user uuid := public.app_current_user_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.resolved_by := NULL;
    NEW.closed_at := CASE WHEN NEW.state IN ('completed', 'cancelled') THEN pg_catalog.now() END;
    RETURN NEW;
  END IF;
  IF v_user IS NOT NULL
     AND (NEW.extracted, NEW.follow_ups_asked, NEW.review_reason, NEW.last_message_at)
         IS DISTINCT FROM (OLD.extracted, OLD.follow_ups_asked, OLD.review_reason, OLD.last_message_at) THEN
    RAISE EXCEPTION 'staff set the state, the student and the absence report only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'absence_conversation_staff';
  END IF;
  IF NEW.follow_ups_asked < OLD.follow_ups_asked THEN
    RAISE EXCEPTION 'the follow-up count only grows'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_follow_ups';
  END IF;
  IF NEW.state IN ('completed', 'cancelled') THEN
    IF OLD.state NOT IN ('completed', 'cancelled') THEN
      NEW.closed_at := pg_catalog.now();
      NEW.resolved_by := v_user;
    ELSE
      NEW.closed_at := OLD.closed_at;
      NEW.resolved_by := OLD.resolved_by;
    END IF;
  ELSE
    NEW.closed_at := NULL;
    NEW.resolved_by := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION absence_conversation_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER absence_conversation_guard BEFORE INSERT OR UPDATE ON absence_conversation
  FOR EACH ROW EXECUTE FUNCTION absence_conversation_guard();
--> statement-breakpoint
-- absence_conversation_links (AFTER, staff writers only): the student is a child of the guardian
-- (23514 absence_conversation_student) and the absence report is that student's (23514
-- absence_conversation_report), as the writer can see them. The system actor cannot read
-- student_guardian or absence_report through the app role; #136's worker writes these through
-- its own definer, which must check the same.
CREATE FUNCTION absence_conversation_links() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF public.app_current_user_id() IS NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.student_id IS NOT NULL AND NEW.student_id IS DISTINCT FROM OLD.student_id
     AND NOT EXISTS (SELECT 1 FROM public.student_guardian sg
                      WHERE sg.tenant_id = NEW.tenant_id AND sg.guardian_id = NEW.guardian_id
                        AND sg.student_id = NEW.student_id) THEN
    RAISE EXCEPTION 'the student is a child of the conversation''s guardian'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_student';
  END IF;
  IF NEW.absence_report_id IS NOT NULL
     AND (NEW.absence_report_id IS DISTINCT FROM OLD.absence_report_id OR NEW.student_id IS DISTINCT FROM OLD.student_id)
     AND NOT EXISTS (SELECT 1 FROM public.absence_report ar
                      WHERE ar.tenant_id = NEW.tenant_id AND ar.id = NEW.absence_report_id
                        AND ar.student_id = NEW.student_id) THEN
    RAISE EXCEPTION 'the absence report is for the conversation''s student'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_report';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION absence_conversation_links() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER absence_conversation_links AFTER UPDATE ON absence_conversation
  FOR EACH ROW EXECUTE FUNCTION absence_conversation_links();
--> statement-breakpoint
CREATE TRIGGER absence_conversation_touch_updated_at BEFORE UPDATE ON absence_conversation
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 11. Force row security on the new tables =================================================
ALTER TABLE "renewal_rule" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "renewal" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "makeup_credit" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "assessment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inbound_message" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "absence_conversation" FORCE ROW LEVEL SECURITY;
