CREATE TABLE "commission_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"sales_user_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payment_id" uuid,
	"refund_id" uuid,
	"accrual_job_id" uuid NOT NULL,
	"statement_id" uuid,
	"earned_on" date NOT NULL,
	"base_vnd" bigint NOT NULL,
	"amount_vnd" bigint NOT NULL,
	"enrolment_kind" text NOT NULL,
	"percent_rule_id" uuid,
	"percent_bp" integer,
	"fixed_rule_id" uuid,
	"fixed_vnd" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_line_tenant_payment_kind_key" UNIQUE("tenant_id","payment_id","kind"),
	CONSTRAINT "commission_line_tenant_refund_user_key" UNIQUE("tenant_id","refund_id","sales_user_id"),
	CONSTRAINT "commission_line_kind_check" CHECK ("commission_line"."kind" in ('payment', 'payment_void', 'refund')),
	CONSTRAINT "commission_line_subject_check" CHECK (("commission_line"."kind" in ('payment', 'payment_void') and "commission_line"."payment_id" is not null and "commission_line"."refund_id" is null)
          or ("commission_line"."kind" = 'refund' and "commission_line"."refund_id" is not null and "commission_line"."payment_id" is null)),
	CONSTRAINT "commission_line_sign_check" CHECK ("commission_line"."base_vnd" between -999999999999 and 999999999999 and "commission_line"."amount_vnd" between -999999999999 and 999999999999
          and (("commission_line"."kind" = 'payment' and "commission_line"."base_vnd" > 0 and "commission_line"."amount_vnd" >= 0)
               or ("commission_line"."kind" <> 'payment' and "commission_line"."base_vnd" <= 0 and "commission_line"."amount_vnd" <= 0))),
	CONSTRAINT "commission_line_enrolment_kind_check" CHECK ("commission_line"."enrolment_kind" in ('new', 'renewal')),
	CONSTRAINT "commission_line_rules_check" CHECK (("commission_line"."percent_rule_id" is null) = ("commission_line"."percent_bp" is null)
          and ("commission_line"."percent_bp" is null or "commission_line"."percent_bp" between 1 and 10000)
          and ("commission_line"."fixed_rule_id" is null) = ("commission_line"."fixed_vnd" is null))
);
--> statement-breakpoint
CREATE TABLE "commission_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"course_id" uuid,
	"enrolment_kind" text DEFAULT 'any' NOT NULL,
	"percent_bp" integer,
	"amount_vnd" bigint,
	"threshold_vnd" bigint,
	"from_month" date NOT NULL,
	"to_month" date,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_rule_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "commission_rule_tenant_id_id_branch_id_key" UNIQUE("tenant_id","id","branch_id"),
	CONSTRAINT "commission_rule_kind_check" CHECK ("commission_rule"."kind" in ('percent', 'fixed_per_enrolment', 'tier_bonus')),
	CONSTRAINT "commission_rule_enrolment_kind_check" CHECK ("commission_rule"."enrolment_kind" in ('any', 'new', 'renewal')),
	CONSTRAINT "commission_rule_months_check" CHECK (extract(day from "commission_rule"."from_month") = 1
          and ("commission_rule"."to_month" is null or (extract(day from "commission_rule"."to_month") = 1 and "commission_rule"."to_month" >= "commission_rule"."from_month"))),
	CONSTRAINT "commission_rule_shape_check" CHECK (("commission_rule"."kind" = 'percent' and "commission_rule"."percent_bp" between 1 and 10000 and "commission_rule"."amount_vnd" is null and "commission_rule"."threshold_vnd" is null)
          or ("commission_rule"."kind" = 'fixed_per_enrolment' and "commission_rule"."percent_bp" is null and "commission_rule"."amount_vnd" between 1 and 999999999999
              and "commission_rule"."threshold_vnd" is null)
          or ("commission_rule"."kind" = 'tier_bonus' and "commission_rule"."course_id" is null and "commission_rule"."enrolment_kind" = 'any'
              and "commission_rule"."threshold_vnd" between 0 and 999999999999
              and (("commission_rule"."percent_bp" between 1 and 10000 and "commission_rule"."amount_vnd" is null)
                   or ("commission_rule"."percent_bp" is null and "commission_rule"."amount_vnd" between 1 and 999999999999))))
);
--> statement-breakpoint
CREATE TABLE "commission_statement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"sales_user_id" uuid NOT NULL,
	"period_month" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"tier_bonus_vnd" bigint DEFAULT 0 NOT NULL,
	"tier_rule_id" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_statement_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "commission_statement_tenant_id_id_branch_user_key" UNIQUE("tenant_id","id","branch_id","sales_user_id"),
	CONSTRAINT "commission_statement_tenant_branch_user_month_key" UNIQUE("tenant_id","branch_id","sales_user_id","period_month"),
	CONSTRAINT "commission_statement_month_check" CHECK (extract(day from "commission_statement"."period_month") = 1),
	CONSTRAINT "commission_statement_status_check" CHECK ("commission_statement"."status" in ('draft', 'approved')),
	CONSTRAINT "commission_statement_approved_check" CHECK (("commission_statement"."status" = 'approved') = ("commission_statement"."approved_at" is not null)
          and ("commission_statement"."status" = 'approved') = ("commission_statement"."approved_by" is not null)),
	CONSTRAINT "commission_statement_tier_bonus_check" CHECK ("commission_statement"."tier_bonus_vnd" between 0 and 999999999999 and ("commission_statement"."tier_bonus_vnd" = 0 or "commission_statement"."tier_rule_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "discount_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"requested_amount_vnd" bigint NOT NULL,
	"reason" text NOT NULL,
	"proposed_by" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decided_amount_vnd" bigint,
	"decision_note" text,
	"price_revision" smallint,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_request_requested_amount_vnd_check" CHECK ("discount_request"."requested_amount_vnd" between 1 and 999999999999),
	CONSTRAINT "discount_request_reason_check" CHECK (char_length(btrim("discount_request"."reason")) between 1 and 500),
	CONSTRAINT "discount_request_status_check" CHECK ("discount_request"."status" in ('pending', 'approved', 'declined', 'withdrawn')),
	CONSTRAINT "discount_request_decision_check" CHECK (("discount_request"."status" = 'pending') = ("discount_request"."decided_at" is null)
          and ("discount_request"."status" = 'pending' or "discount_request"."decided_by" is not null)
          and ("discount_request"."status" = 'approved') = ("discount_request"."decided_amount_vnd" is not null)
          and ("discount_request"."decided_amount_vnd" is null or "discount_request"."decided_amount_vnd" between 1 and 999999999999)
          and ("discount_request"."decision_note" is null or char_length(btrim("discount_request"."decision_note")) between 1 and 500)
          and ("discount_request"."status" <> 'declined' or "discount_request"."decision_note" is not null)
          and ("discount_request"."price_revision" is null or "discount_request"."status" = 'approved'))
);
--> statement-breakpoint
CREATE TABLE "enrolment_gift" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"description" text NOT NULL,
	"value_vnd" bigint,
	"promotion_id" uuid,
	"voucher_id" uuid,
	"given_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enrolment_gift_description_check" CHECK (char_length(btrim("enrolment_gift"."description")) between 1 and 200),
	CONSTRAINT "enrolment_gift_value_vnd_check" CHECK ("enrolment_gift"."value_vnd" is null or "enrolment_gift"."value_vnd" between 0 and 999999999999)
);
--> statement-breakpoint
CREATE TABLE "referral" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"referring_guardian_id" uuid NOT NULL,
	"status" text DEFAULT 'recorded' NOT NULL,
	"reward_kind" text,
	"reward_value_vnd" bigint,
	"reward_note" text,
	"rewarded_at" timestamp with time zone,
	"rewarded_by" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "referral_tenant_student_key" UNIQUE("tenant_id","student_id"),
	CONSTRAINT "referral_status_check" CHECK ("referral"."status" in ('recorded', 'rewarded')),
	CONSTRAINT "referral_reward_check" CHECK (("referral"."reward_kind" is null or "referral"."reward_kind" in ('discount', 'gift'))
          and ("referral"."reward_value_vnd" is null or "referral"."reward_value_vnd" between 0 and 999999999999)
          and ("referral"."reward_note" is null or char_length("referral"."reward_note") between 1 and 500)
          and ("referral"."status" = 'rewarded'
               or ("referral"."reward_kind" is null and "referral"."reward_value_vnd" is null and "referral"."reward_note" is null))
          and ("referral"."status" = 'recorded' or "referral"."reward_kind" is not null)
          and ("referral"."reward_kind" is distinct from 'discount' or "referral"."reward_value_vnd" > 0)
          and ("referral"."reward_kind" is distinct from 'gift' or "referral"."reward_note" is not null)),
	CONSTRAINT "referral_rewarded_check" CHECK (("referral"."status" = 'rewarded') = ("referral"."rewarded_at" is not null)
          and ("referral"."status" = 'rewarded' or "referral"."rewarded_by" is null))
);
--> statement-breakpoint
CREATE TABLE "sales_target" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"month" date NOT NULL,
	"sales_user_id" uuid,
	"revenue_target_vnd" bigint,
	"enrolment_target" integer,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_target_tenant_branch_month_user_key" UNIQUE NULLS NOT DISTINCT("tenant_id","branch_id","month","sales_user_id"),
	CONSTRAINT "sales_target_month_check" CHECK (extract(day from "sales_target"."month") = 1),
	CONSTRAINT "sales_target_values_check" CHECK (("sales_target"."revenue_target_vnd" is not null or "sales_target"."enrolment_target" is not null)
          and ("sales_target"."revenue_target_vnd" is null or "sales_target"."revenue_target_vnd" between 0 and 999999999999)
          and ("sales_target"."enrolment_target" is null or "sales_target"."enrolment_target" between 0 and 100000))
);
--> statement-breakpoint
CREATE TABLE "voucher" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"code" text NOT NULL,
	"discount_type" text NOT NULL,
	"percent_bp" integer,
	"amount_vnd" bigint,
	"expires_on" date NOT NULL,
	"usage_limit" integer DEFAULT 1 NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "voucher_tenant_id_id_branch_id_key" UNIQUE("tenant_id","id","branch_id"),
	CONSTRAINT "voucher_tenant_code_key" UNIQUE("tenant_id","code"),
	CONSTRAINT "voucher_code_check" CHECK ("voucher"."code" ~ '^[A-Z0-9][A-Z0-9-]{1,30}[A-Z0-9]$'),
	CONSTRAINT "voucher_discount_type_check" CHECK ("voucher"."discount_type" in ('percent', 'amount')),
	CONSTRAINT "voucher_value_check" CHECK (("voucher"."discount_type" = 'percent' and "voucher"."amount_vnd" is null and "voucher"."percent_bp" between 1 and 10000)
          or ("voucher"."discount_type" = 'amount' and "voucher"."percent_bp" is null and "voucher"."amount_vnd" > 0 and "voucher"."amount_vnd" < 1000000000000)),
	CONSTRAINT "voucher_usage_check" CHECK ("voucher"."usage_limit" between 1 and 1000000 and "voucher"."used_count" >= 0 and "voucher"."used_count" <= "voucher"."usage_limit"),
	CONSTRAINT "voucher_status_check" CHECK ("voucher"."status" in ('active', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD COLUMN "outcome" text;--> statement-breakpoint
-- Existing requests are numbered in storage order; all of them are pending-or-done requests of
-- 0050 that the first run processes in that order (ties of one transaction are rare there).
ALTER TABLE "commission_accrual_job" ADD COLUMN "seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "commission_accrual_job_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
-- A refund request's money paid before the refund (stamped on insert, section 10); NULL for every
-- existing request (the job falls back to the paid total for those).
ALTER TABLE "commission_accrual_job" ADD COLUMN "paid_before_vnd" bigint;--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_tenant_id_id_branch_id_key" UNIQUE("tenant_id","id","branch_id");--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_sales_user_fk" FOREIGN KEY ("tenant_id","sales_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_payment_fk" FOREIGN KEY ("tenant_id","payment_id","branch_id") REFERENCES "public"."payment"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_refund_fk" FOREIGN KEY ("tenant_id","refund_id","branch_id") REFERENCES "public"."refund"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_accrual_job_fk" FOREIGN KEY ("tenant_id","accrual_job_id","branch_id") REFERENCES "public"."commission_accrual_job"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_statement_fk" FOREIGN KEY ("tenant_id","statement_id","branch_id","sales_user_id") REFERENCES "public"."commission_statement"("tenant_id","id","branch_id","sales_user_id") ON DELETE SET NULL ("statement_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_percent_rule_fk" FOREIGN KEY ("tenant_id","percent_rule_id","branch_id") REFERENCES "public"."commission_rule"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line" ADD CONSTRAINT "commission_line_fixed_rule_fk" FOREIGN KEY ("tenant_id","fixed_rule_id","branch_id") REFERENCES "public"."commission_rule"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rule" ADD CONSTRAINT "commission_rule_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rule" ADD CONSTRAINT "commission_rule_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rule" ADD CONSTRAINT "commission_rule_course_fk" FOREIGN KEY ("tenant_id","course_id") REFERENCES "public"."course"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rule" ADD CONSTRAINT "commission_rule_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_statement" ADD CONSTRAINT "commission_statement_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_statement" ADD CONSTRAINT "commission_statement_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_statement" ADD CONSTRAINT "commission_statement_sales_user_fk" FOREIGN KEY ("tenant_id","sales_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_statement" ADD CONSTRAINT "commission_statement_tier_rule_fk" FOREIGN KEY ("tenant_id","tier_rule_id","branch_id") REFERENCES "public"."commission_rule"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_statement" ADD CONSTRAINT "commission_statement_approved_by_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_statement" ADD CONSTRAINT "commission_statement_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_price_fk" FOREIGN KEY ("tenant_id","enrolment_id","price_revision") REFERENCES "public"."enrolment_price"("tenant_id","enrolment_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_proposed_by_fk" FOREIGN KEY ("tenant_id","proposed_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrolment_gift" ADD CONSTRAINT "enrolment_gift_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrolment_gift" ADD CONSTRAINT "enrolment_gift_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrolment_gift" ADD CONSTRAINT "enrolment_gift_promotion_fk" FOREIGN KEY ("tenant_id","promotion_id") REFERENCES "public"."promotion"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrolment_gift" ADD CONSTRAINT "enrolment_gift_voucher_fk" FOREIGN KEY ("tenant_id","voucher_id","branch_id") REFERENCES "public"."voucher"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrolment_gift" ADD CONSTRAINT "enrolment_gift_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_lead_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."lead"("tenant_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referring_guardian_fk" FOREIGN KEY ("tenant_id","referring_guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_rewarded_by_fk" FOREIGN KEY ("tenant_id","rewarded_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_target" ADD CONSTRAINT "sales_target_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_target" ADD CONSTRAINT "sales_target_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_target" ADD CONSTRAINT "sales_target_sales_user_fk" FOREIGN KEY ("tenant_id","sales_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_target" ADD CONSTRAINT "sales_target_updated_by_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher" ADD CONSTRAINT "voucher_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher" ADD CONSTRAINT "voucher_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher" ADD CONSTRAINT "voucher_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commission_line_tenant_branch_earned_idx" ON "commission_line" USING btree ("tenant_id","branch_id","earned_on");--> statement-breakpoint
CREATE INDEX "commission_line_tenant_sales_user_earned_idx" ON "commission_line" USING btree ("tenant_id","sales_user_id","earned_on");--> statement-breakpoint
CREATE INDEX "commission_line_tenant_enrolment_idx" ON "commission_line" USING btree ("tenant_id","enrolment_id");--> statement-breakpoint
CREATE INDEX "commission_line_tenant_accrual_job_idx" ON "commission_line" USING btree ("tenant_id","accrual_job_id");--> statement-breakpoint
CREATE INDEX "commission_line_tenant_statement_idx" ON "commission_line" USING btree ("tenant_id","statement_id") WHERE "commission_line"."statement_id" is not null;--> statement-breakpoint
CREATE INDEX "commission_line_tenant_percent_rule_idx" ON "commission_line" USING btree ("tenant_id","percent_rule_id") WHERE "commission_line"."percent_rule_id" is not null;--> statement-breakpoint
CREATE INDEX "commission_line_tenant_fixed_rule_idx" ON "commission_line" USING btree ("tenant_id","fixed_rule_id") WHERE "commission_line"."fixed_rule_id" is not null;--> statement-breakpoint
CREATE INDEX "commission_rule_tenant_branch_kind_idx" ON "commission_rule" USING btree ("tenant_id","branch_id","kind","from_month");--> statement-breakpoint
CREATE INDEX "commission_rule_tenant_course_idx" ON "commission_rule" USING btree ("tenant_id","course_id") WHERE "commission_rule"."course_id" is not null;--> statement-breakpoint
CREATE INDEX "commission_rule_tenant_created_by_idx" ON "commission_rule" USING btree ("tenant_id","created_by") WHERE "commission_rule"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "commission_statement_tenant_sales_user_month_idx" ON "commission_statement" USING btree ("tenant_id","sales_user_id","period_month");--> statement-breakpoint
CREATE INDEX "commission_statement_tenant_tier_rule_idx" ON "commission_statement" USING btree ("tenant_id","tier_rule_id") WHERE "commission_statement"."tier_rule_id" is not null;--> statement-breakpoint
CREATE INDEX "commission_statement_tenant_approved_by_idx" ON "commission_statement" USING btree ("tenant_id","approved_by") WHERE "commission_statement"."approved_by" is not null;--> statement-breakpoint
CREATE INDEX "commission_statement_tenant_created_by_idx" ON "commission_statement" USING btree ("tenant_id","created_by") WHERE "commission_statement"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "discount_request_tenant_enrolment_idx" ON "discount_request" USING btree ("tenant_id","enrolment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "discount_request_tenant_enrolment_pending_key" ON "discount_request" USING btree ("tenant_id","enrolment_id") WHERE "discount_request"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "discount_request_tenant_branch_status_idx" ON "discount_request" USING btree ("tenant_id","branch_id","status","created_at");--> statement-breakpoint
CREATE INDEX "discount_request_tenant_proposed_by_idx" ON "discount_request" USING btree ("tenant_id","proposed_by");--> statement-breakpoint
CREATE INDEX "discount_request_tenant_decided_by_idx" ON "discount_request" USING btree ("tenant_id","decided_by") WHERE "discount_request"."decided_by" is not null;--> statement-breakpoint
CREATE INDEX "enrolment_gift_tenant_enrolment_idx" ON "enrolment_gift" USING btree ("tenant_id","enrolment_id");--> statement-breakpoint
CREATE INDEX "enrolment_gift_tenant_branch_created_idx" ON "enrolment_gift" USING btree ("tenant_id","branch_id","created_at");--> statement-breakpoint
CREATE INDEX "enrolment_gift_tenant_promotion_idx" ON "enrolment_gift" USING btree ("tenant_id","promotion_id") WHERE "enrolment_gift"."promotion_id" is not null;--> statement-breakpoint
CREATE INDEX "enrolment_gift_tenant_voucher_idx" ON "enrolment_gift" USING btree ("tenant_id","voucher_id") WHERE "enrolment_gift"."voucher_id" is not null;--> statement-breakpoint
CREATE INDEX "enrolment_gift_tenant_created_by_idx" ON "enrolment_gift" USING btree ("tenant_id","created_by") WHERE "enrolment_gift"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "referral_tenant_branch_status_idx" ON "referral" USING btree ("tenant_id","branch_id","status","created_at");--> statement-breakpoint
CREATE INDEX "referral_tenant_referring_guardian_idx" ON "referral" USING btree ("tenant_id","referring_guardian_id");--> statement-breakpoint
CREATE INDEX "referral_tenant_rewarded_by_idx" ON "referral" USING btree ("tenant_id","rewarded_by") WHERE "referral"."rewarded_by" is not null;--> statement-breakpoint
CREATE INDEX "referral_tenant_created_by_idx" ON "referral" USING btree ("tenant_id","created_by") WHERE "referral"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "sales_target_tenant_sales_user_month_idx" ON "sales_target" USING btree ("tenant_id","sales_user_id","month") WHERE "sales_target"."sales_user_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_target_tenant_updated_by_idx" ON "sales_target" USING btree ("tenant_id","updated_by") WHERE "sales_target"."updated_by" is not null;--> statement-breakpoint
CREATE INDEX "voucher_tenant_branch_status_idx" ON "voucher" USING btree ("tenant_id","branch_id","status","expires_on");--> statement-breakpoint
CREATE INDEX "voucher_tenant_created_by_idx" ON "voucher" USING btree ("tenant_id","created_by") WHERE "voucher"."created_by" is not null;--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_outcome_check" CHECK (("commission_accrual_job"."outcome" is null or "commission_accrual_job"."outcome" in ('accrued', 'no_salesperson', 'nothing_to_reverse', 'reversal_off'))
          and ("commission_accrual_job"."status" = 'done' or "commission_accrual_job"."outcome" is null));--> statement-breakpoint
ALTER TABLE "commission_accrual_job" ADD CONSTRAINT "commission_accrual_job_paid_before_check" CHECK ("commission_accrual_job"."paid_before_vnd" is null
          or ("commission_accrual_job"."event" = 'refund_recorded' and "commission_accrual_job"."paid_before_vnd" between 1 and 999999999999));--> statement-breakpoint
-- ===== Schema v4 part 4, hand-written part (issue #117) ========================================
-- Referrals, vouchers, gifts, manual discount requests, sales targets and commission (slice D;
-- defaults rows 9, 10, 34, 36, 120, 140-142). The tables, indexes, foreign keys and checks above
-- are generated by drizzle-kit from src/db/schema.ts (the statement foreign key's ON DELETE
-- SET NULL ("statement_id") column list is hand-edited, architecture.md §1). Everything below is
-- hand-written. Journal idx 52, after 0054_pause_rosters (snapshot chained after 0054's).
-- Rollback: drizzle/down/0055_commission_referrals.sql (refuses while any row of the new tables
-- exists; the requests' outcome, seq and paid_before_vnd columns are dropped). architecture.md §4 "Migrated: referrals,
-- vouchers, discount requests, targets and commission".
--
-- Families (ADR 0006 §2, roles.md, defaults rows 34 and 36):
-- * commission (new; app_can_read_commission / app_can_write_commission, both naming the system
--   actor, architecture.md §5): sales_target, commission_rule, commission_statement,
--   commission_line. Read: owner, branch managers and accountants of the branch (the accountant's
--   "All" = assigned branches, row 34), sales their own rows only; HR, teachers, the portal and
--   anonymous contexts nothing. Write: owner, accountant, system; finer rules per table below.
-- * tuition-like (app_can_read_tuition): referral, voucher, enrolment_gift.
-- * discount_request: owner, branch managers and accountants of the branch; sales only on the
--   enrolments they are credited with (row 36, #147 AC4).
-- No audit action is added: the stories that write these tables (#147-#153) add theirs and put
-- the ones carrying figures in the restricted categories of app_audit_action_category.

-- ===== 1. Helpers ==============================================================================
-- Commission family read (ADR 0006 §2, architecture.md §5): every caller must hold the branch; the
-- system actor (accrual job) because INSERT ... RETURNING and UPDATE ... WHERE apply SELECT
-- policies too; staff by role; sales only for their own rows (p_sales_user_id = the user).
CREATE FUNCTION app_can_read_commission(p_branch_id uuid, p_sales_user_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_actor_type() = 'system'
                             OR (public.app_current_actor_type() = 'user'
                                 AND (public.app_current_role() IN ('owner', 'branch_manager', 'accountant')
                                      OR (public.app_current_role() = 'sales'
                                          AND p_sales_user_id = public.app_current_user_id())))), false) $$;
--> statement-breakpoint
-- Commission family write: owner and accountant of the branch, and the system actor. Branch
-- managers and sales never write commission rows (sales never their own).
CREATE FUNCTION app_can_write_commission(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_actor_type() = 'system'
                             OR (public.app_current_actor_type() = 'user'
                                 AND public.app_current_role() IN ('owner', 'accountant'))), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_read_commission(uuid, uuid), app_can_write_commission(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_commission(uuid, uuid), app_can_write_commission(uuid) TO iem_app;
--> statement-breakpoint
-- Setting readers of this migration: a missing or invalid value reads as the registry default
-- (src/lib/settings/registry.ts) instead of raising. Two of them run inside row policies and the
-- third inside the accrual job, where an error would refuse every read of the table or stall every
-- request of the tenant on each run; the settings screen validates what it writes.
--
-- commission.sales_see_rules: JSON boolean, default false (defaults row 36: may sales see the
-- commission rules?). Called by the commission_rule read policy, so EXECUTE for the app role.
CREATE FUNCTION app_commission_sales_see_rules() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'commission.sales_see_rules';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RETURN false;
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
-- sales.targets_branch_manager_edit: JSON boolean, default false (#150 AC3, defaults row 141).
-- Called by the sales_target write policies, so EXECUTE for the app role.
CREATE FUNCTION app_sales_targets_branch_manager_edit() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'sales.targets_branch_manager_edit';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RETURN false;
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
-- commission.refund_reversal: JSON string 'proportional' (default, defaults rows 9 and 120) or
-- 'none' (refunds take no commission back). Read by the accrual job only (no app EXECUTE).
CREATE FUNCTION app_commission_refund_reversal() RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'commission.refund_reversal';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'string'
     OR (v_value #>> '{}') NOT IN ('proportional', 'none') THEN
    RETURN 'proportional';
  END IF;
  RETURN v_value #>> '{}';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_commission_sales_see_rules(), app_sales_targets_branch_manager_edit(),
  app_commission_refund_reversal() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_commission_sales_see_rules(), app_sales_targets_branch_manager_edit() TO iem_app;
--> statement-breakpoint
-- commission_rule read: the commission readers of the branch except sales (rules are not anyone's
-- own rows), plus sales of the branch when commission.sales_see_rules is on.
CREATE FUNCTION app_can_read_commission_rule(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_actor_type() = 'system'
                             OR (public.app_current_actor_type() = 'user'
                                 AND (public.app_current_role() IN ('owner', 'branch_manager', 'accountant')
                                      OR (public.app_current_role() = 'sales'
                                          AND public.app_commission_sales_see_rules())))), false) $$;
--> statement-breakpoint
-- sales_target write (#150 AC1, AC3): the owner of the branch's center, or a branch manager of
-- the branch when sales.targets_branch_manager_edit is on. Not the accountant, not the system.
CREATE FUNCTION app_can_set_sales_target(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND public.app_current_actor_type() = 'user'
                        AND (public.app_current_role() = 'owner'
                             OR (public.app_current_role() = 'branch_manager'
                                 AND public.app_sales_targets_branch_manager_edit())), false) $$;
--> statement-breakpoint
-- discount_request read (defaults row 36, #147 AC4, AC6): owner, branch managers and accountants
-- of the branch; sales only on enrolments credited to them (read through enrolment, which every
-- staff role of the branch reads).
CREATE FUNCTION app_can_read_discount_request(p_branch_id uuid, p_enrolment_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND public.app_current_actor_type() = 'user'
                        AND (public.app_current_role() IN ('owner', 'branch_manager', 'accountant')
                             OR (public.app_current_role() = 'sales'
                                 AND EXISTS (SELECT 1 FROM public.enrolment e
                                              WHERE e.tenant_id = public.app_current_tenant_id()
                                                AND e.id = p_enrolment_id
                                                AND e.salesperson_user_id = public.app_current_user_id()))), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_read_commission_rule(uuid), app_can_set_sales_target(uuid),
  app_can_read_discount_request(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_commission_rule(uuid), app_can_set_sales_target(uuid),
  app_can_read_discount_request(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 2. referral (#149, defaults row 10) =====================================================
ALTER TABLE referral ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE referral FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON referral
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- Read: tuition roles of the branch, and the system actor (it marks referrals rewarded, #149 AC2).
CREATE POLICY referral_select ON referral AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() = 'system');
--> statement-breakpoint
CREATE POLICY referral_insert ON referral AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_student_records());
--> statement-breakpoint
CREATE POLICY referral_update ON referral AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_student_records() OR app_current_actor_type() = 'system')
  WITH CHECK (app_can_write_student_records() OR app_current_actor_type() = 'system');
--> statement-breakpoint
-- A referral recorded by mistake is removed by the owner or a branch manager before its reward.
CREATE POLICY referral_delete ON referral AS RESTRICTIVE FOR DELETE
  USING (app_current_role() IN ('owner', 'branch_manager') AND status = 'recorded');
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON referral TO iem_app;
--> statement-breakpoint
GRANT UPDATE (referring_guardian_id, status, reward_kind, reward_value_vnd, reward_note, version, updated_at)
  ON referral TO iem_app;
--> statement-breakpoint
CREATE TRIGGER referral_touch_updated_at BEFORE UPDATE ON referral
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- On insert: recorded, no reward, created_by = the user, the referred student's current branch
-- (23514 referral_student_branch), and a guardian who is not the referred student's own
-- (23514 referral_own_guardian). On update: the subject never changes; `rewarded` is final; the
-- move to rewarded stamps rewarded_at and rewarded_by (NULL for the system actor); the guardian
-- may be corrected only while recorded.
CREATE FUNCTION referral_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'recorded';
    NEW.reward_kind := NULL;
    NEW.reward_value_vnd := NULL;
    NEW.reward_note := NULL;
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
  ELSE
    IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.student_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a referral''s student and branch never change'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_immutable';
    END IF;
    IF OLD.status = 'rewarded' THEN
      IF (NEW.status, NEW.referring_guardian_id, NEW.reward_kind, NEW.reward_value_vnd, NEW.reward_note)
         IS DISTINCT FROM (OLD.status, OLD.referring_guardian_id, OLD.reward_kind, OLD.reward_value_vnd, OLD.reward_note) THEN
        RAISE EXCEPTION 'a rewarded referral is final'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_rewarded_final';
      END IF;
      NEW.rewarded_at := OLD.rewarded_at;
      NEW.rewarded_by := OLD.rewarded_by;
      RETURN NEW;
    END IF;
    IF NEW.status = 'rewarded' THEN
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
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION referral_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER referral_guard BEFORE INSERT OR UPDATE ON referral
  FOR EACH ROW EXECUTE FUNCTION referral_guard();
--> statement-breakpoint

-- ===== 3. voucher (#148) =======================================================================
ALTER TABLE voucher ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE voucher FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON voucher
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY voucher_select ON voucher AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
-- Created by the owner only (#148 roles); used (used_count + 1) by any tuition writer of the
-- branch, everything else again by the owner only (voucher_guard); deleted by the owner if unused.
CREATE POLICY voucher_insert ON voucher AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_current_role() = 'owner' AND app_current_actor_type() = 'user');
--> statement-breakpoint
CREATE POLICY voucher_update ON voucher AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_tuition(branch_id)) WITH CHECK (app_can_write_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY voucher_delete ON voucher AS RESTRICTIVE FOR DELETE
  USING (app_current_role() = 'owner' AND used_count = 0);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON voucher TO iem_app;
--> statement-breakpoint
GRANT UPDATE (expires_on, usage_limit, used_count, status, version, updated_at) ON voucher TO iem_app;
--> statement-breakpoint
CREATE TRIGGER voucher_touch_updated_at BEFORE UPDATE ON voucher
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: code trimmed and upper-cased, used_count 0, created_by the user. Update: code and value
-- never change (voucher_immutable); used_count only goes up by one (voucher_used_count_step), and
-- only while the voucher is active and not past its expiry in the tenant's calendar
-- (voucher_unavailable); a non-owner may change nothing else (42501 voucher_owner_only).
CREATE FUNCTION voucher_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_today date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.code := pg_catalog.upper(pg_catalog.btrim(NEW.code));
    NEW.used_count := 0;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.code, NEW.discount_type, NEW.percent_bp, NEW.amount_vnd,
      NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.code, OLD.discount_type, OLD.percent_bp,
                       OLD.amount_vnd, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a voucher''s code and value never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'voucher_immutable';
  END IF;
  IF NEW.used_count <> OLD.used_count AND NEW.used_count <> OLD.used_count + 1 THEN
    RAISE EXCEPTION 'a voucher is used once at a time and never given back'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'voucher_used_count_step';
  END IF;
  IF public.app_current_role() IS DISTINCT FROM 'owner'
     AND (NEW.expires_on, NEW.usage_limit, NEW.status) IS DISTINCT FROM (OLD.expires_on, OLD.usage_limit, OLD.status) THEN
    RAISE EXCEPTION 'only the owner changes a voucher'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'voucher_owner_only';
  END IF;
  IF NEW.used_count = OLD.used_count + 1 THEN
    SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
      FROM public.tenant t WHERE t.id = NEW.tenant_id;
    IF OLD.status <> 'active' OR NEW.status <> 'active' OR OLD.expires_on < v_today THEN
      RAISE EXCEPTION 'this voucher is withdrawn or expired'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'voucher_unavailable';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION voucher_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER voucher_guard BEFORE INSERT OR UPDATE ON voucher
  FOR EACH ROW EXECUTE FUNCTION voucher_guard();
--> statement-breakpoint

-- ===== 4. enrolment_gift (#148 AC3) ============================================================
ALTER TABLE enrolment_gift ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE enrolment_gift FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON enrolment_gift
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON enrolment_gift AS RESTRICTIVE FOR SELECT
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
-- Recorded and marked given by the owner, branch managers and sales of the branch (not the
-- accountant, who reads); removed by the owner or a branch manager while not yet given.
CREATE POLICY enrolment_gift_insert ON enrolment_gift AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_tuition(branch_id) AND app_can_write_student_records());
--> statement-breakpoint
CREATE POLICY enrolment_gift_update ON enrolment_gift AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_tuition(branch_id) AND app_can_write_student_records())
  WITH CHECK (app_can_write_tuition(branch_id) AND app_can_write_student_records());
--> statement-breakpoint
CREATE POLICY enrolment_gift_delete ON enrolment_gift AS RESTRICTIVE FOR DELETE
  USING (app_current_role() IN ('owner', 'branch_manager') AND given_at IS NULL);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON enrolment_gift TO iem_app;
--> statement-breakpoint
GRANT UPDATE (given_at, version, updated_at) ON enrolment_gift TO iem_app;
--> statement-breakpoint
CREATE TRIGGER enrolment_gift_touch_updated_at BEFORE UPDATE ON enrolment_gift
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- created_by = the user on insert; given_at, once set, stays (enrolment_gift_given_final).
CREATE FUNCTION enrolment_gift_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.description := pg_catalog.btrim(NEW.description);
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.description, NEW.value_vnd, NEW.promotion_id,
      NEW.voucher_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.description, OLD.value_vnd,
                       OLD.promotion_id, OLD.voucher_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a gift only records when it was given'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_gift_immutable';
  END IF;
  IF OLD.given_at IS NOT NULL AND NEW.given_at IS DISTINCT FROM OLD.given_at THEN
    RAISE EXCEPTION 'a gift given stays given'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_gift_given_final';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION enrolment_gift_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER enrolment_gift_guard BEFORE INSERT OR UPDATE ON enrolment_gift
  FOR EACH ROW EXECUTE FUNCTION enrolment_gift_guard();
--> statement-breakpoint

-- ===== 5. discount_request (#147, defaults row 36) =============================================
ALTER TABLE discount_request ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE discount_request FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON discount_request
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY discount_request_select ON discount_request AS RESTRICTIVE FOR SELECT
  USING (app_can_read_discount_request(branch_id, enrolment_id));
--> statement-breakpoint
-- Proposed by the owner or a branch manager (#147 AC1, AC4: sales cannot); decided by the owner,
-- withdrawn by the proposer (discount_request_guard). Never deleted (append-only apart from the
-- decision; removed only with its enrolment).
CREATE POLICY discount_request_insert ON discount_request AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'));
--> statement-breakpoint
CREATE POLICY discount_request_update ON discount_request AS RESTRICTIVE FOR UPDATE
  USING (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'))
  WITH CHECK (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'));
--> statement-breakpoint
CREATE POLICY discount_request_delete ON discount_request AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON discount_request TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, decided_amount_vnd, decision_note, price_revision, version, updated_at)
  ON discount_request TO iem_app;
--> statement-breakpoint
CREATE TRIGGER discount_request_touch_updated_at BEFORE UPDATE ON discount_request
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: pending, proposed_by = the user, no decision; the enrolment must be active
-- (discount_request_enrolment_not_active). Update: the request itself never changes
-- (discount_request_immutable); pending -> approved / declined by the owner only (42501
-- discount_request_decide_role; approved without an amount takes the requested one, and never
-- more than was requested: discount_request_decided_exceeds_requested); pending ->
-- withdrawn by the proposer or the owner (42501 discount_request_withdraw_role); decided_by and
-- decided_at are stamped; afterwards only an approved request's price_revision may be set, once,
-- by the owner (discount_request_final).
CREATE FUNCTION discount_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_user uuid := public.app_current_user_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reason := pg_catalog.btrim(NEW.reason);
    NEW.status := 'pending';
    NEW.proposed_by := v_user;
    NEW.decided_by := NULL;
    NEW.decided_at := NULL;
    NEW.decided_amount_vnd := NULL;
    NEW.decision_note := NULL;
    NEW.price_revision := NULL;
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    -- Only a visible enrolment that is not active is refused here; one at a branch the proposer
    -- cannot see is left to the policies (42501) and the composite foreign key.
    IF EXISTS (SELECT 1 FROM public.enrolment e
                WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status <> 'active') THEN
      RAISE EXCEPTION 'a discount is requested for an active enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_enrolment_not_active';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.requested_amount_vnd, NEW.reason,
      NEW.proposed_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.requested_amount_vnd,
                       OLD.reason, OLD.proposed_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a discount request never changes; decide it or withdraw it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_immutable';
  END IF;
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'declined') THEN
    IF v_role IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'only the owner decides a discount request'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_decide_role';
    END IF;
    IF NEW.status = 'approved' THEN
      NEW.decided_amount_vnd := coalesce(NEW.decided_amount_vnd, OLD.requested_amount_vnd);
      -- The owner may grant less than was asked, not more: a larger discount is a new request
      -- (its reason is what the owner approves).
      IF NEW.decided_amount_vnd > OLD.requested_amount_vnd THEN
        RAISE EXCEPTION 'an approved discount is at most the requested amount'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_decided_exceeds_requested';
      END IF;
    ELSE
      NEW.decided_amount_vnd := NULL;
    END IF;
    NEW.decision_note := NULLIF(pg_catalog.btrim(NEW.decision_note), '');
    NEW.decided_by := v_user;
    NEW.decided_at := pg_catalog.now();
    IF NEW.price_revision IS NOT NULL AND NEW.status <> 'approved' THEN
      RAISE EXCEPTION 'only an approved request has a price revision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'withdrawn' THEN
    IF v_role IS DISTINCT FROM 'owner' AND v_user IS DISTINCT FROM OLD.proposed_by THEN
      RAISE EXCEPTION 'only the proposer or the owner withdraws a discount request'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_withdraw_role';
    END IF;
    IF NEW.decided_amount_vnd IS NOT NULL OR NEW.price_revision IS NOT NULL THEN
      RAISE EXCEPTION 'a withdrawn request has no decision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
    END IF;
    NEW.decision_note := NULLIF(pg_catalog.btrim(NEW.decision_note), '');
    NEW.decided_by := v_user;
    NEW.decided_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  -- No status change: only an approved request's price revision, set once, by the owner.
  IF NEW.status IS DISTINCT FROM OLD.status
     OR (NEW.decided_amount_vnd, NEW.decision_note, NEW.decided_by, NEW.decided_at)
        IS DISTINCT FROM (OLD.decided_amount_vnd, OLD.decision_note, OLD.decided_by, OLD.decided_at)
     OR (NEW.price_revision IS DISTINCT FROM OLD.price_revision
         AND (OLD.status <> 'approved' OR OLD.price_revision IS NOT NULL OR v_role IS DISTINCT FROM 'owner')) THEN
    RAISE EXCEPTION 'a decided discount request is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION discount_request_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER discount_request_guard BEFORE INSERT OR UPDATE ON discount_request
  FOR EACH ROW EXECUTE FUNCTION discount_request_guard();
--> statement-breakpoint

-- ===== 6. sales_target (#150) ===================================================================
ALTER TABLE sales_target ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sales_target FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON sales_target
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_commission_select ON sales_target AS RESTRICTIVE FOR SELECT
  USING (app_can_read_commission(branch_id, sales_user_id));
--> statement-breakpoint
CREATE POLICY sales_target_insert ON sales_target AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_set_sales_target(branch_id));
--> statement-breakpoint
CREATE POLICY sales_target_update ON sales_target AS RESTRICTIVE FOR UPDATE
  USING (app_can_set_sales_target(branch_id)) WITH CHECK (app_can_set_sales_target(branch_id));
--> statement-breakpoint
CREATE POLICY sales_target_delete ON sales_target AS RESTRICTIVE FOR DELETE
  USING (app_can_set_sales_target(branch_id));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON sales_target TO iem_app;
--> statement-breakpoint
GRANT UPDATE (revenue_target_vnd, enrolment_target, version, updated_at) ON sales_target TO iem_app;
--> statement-breakpoint
CREATE TRIGGER sales_target_touch_updated_at BEFORE UPDATE ON sales_target
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- updated_by = the user on every write. A salesperson's target names an active user who works at
-- the branch (user_branch) or the owner (23514 sales_target_user); branch, month and person never
-- change (sales_target_immutable).
CREATE FUNCTION sales_target_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  NEW.updated_by := public.app_current_user_id();
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    IF NEW.sales_user_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.app_user u
          WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.sales_user_id AND u.status = 'active'
            AND (u.role = 'owner'
                 OR EXISTS (SELECT 1 FROM public.user_branch ub
                             WHERE ub.tenant_id = u.tenant_id AND ub.user_id = u.id AND ub.branch_id = NEW.branch_id))) THEN
      RAISE EXCEPTION 'a salesperson''s target names an active user of the branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_target_user';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.month, NEW.sales_user_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.month, OLD.sales_user_id, OLD.created_at) THEN
    RAISE EXCEPTION 'a target''s branch, month and salesperson never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_target_immutable';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sales_target_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER sales_target_guard BEFORE INSERT OR UPDATE ON sales_target
  FOR EACH ROW EXECUTE FUNCTION sales_target_guard();
--> statement-breakpoint

-- ===== 7. commission_rule (#151; a tenant setting as rows, defaults rows 9, 36, 140) =============
ALTER TABLE commission_rule ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE commission_rule FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON commission_rule
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_commission_select ON commission_rule AS RESTRICTIVE FOR SELECT
  USING (app_can_read_commission_rule(branch_id));
--> statement-breakpoint
-- Written by the owner only (center rules are the owner's, issue #78; #151 roles).
CREATE POLICY commission_rule_insert ON commission_rule AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_commission(branch_id) AND app_current_role() = 'owner');
--> statement-breakpoint
CREATE POLICY commission_rule_update ON commission_rule AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_commission(branch_id) AND app_current_role() = 'owner')
  WITH CHECK (app_can_write_commission(branch_id) AND app_current_role() = 'owner');
--> statement-breakpoint
CREATE POLICY commission_rule_delete ON commission_rule AS RESTRICTIVE FOR DELETE
  USING (app_can_write_commission(branch_id) AND app_current_role() = 'owner');
--> statement-breakpoint
-- A rule is immutable but for its end month (#151 AC3: a change is a new rule from a chosen
-- month); a rule used by a line or a statement cannot be deleted (foreign keys).
GRANT SELECT, INSERT, DELETE ON commission_rule TO iem_app;
--> statement-breakpoint
GRANT UPDATE (to_month, version, updated_at) ON commission_rule TO iem_app;
--> statement-breakpoint
CREATE TRIGGER commission_rule_touch_updated_at BEFORE UPDATE ON commission_rule
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE FUNCTION commission_rule_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.kind, NEW.course_id, NEW.enrolment_kind, NEW.percent_bp,
      NEW.amount_vnd, NEW.threshold_vnd, NEW.from_month, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.kind, OLD.course_id, OLD.enrolment_kind,
                       OLD.percent_bp, OLD.amount_vnd, OLD.threshold_vnd, OLD.from_month, OLD.created_by,
                       OLD.created_at) THEN
    RAISE EXCEPTION 'a commission rule only gets an end month; add a new rule for a change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_rule_immutable';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION commission_rule_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER commission_rule_guard BEFORE INSERT OR UPDATE ON commission_rule
  FOR EACH ROW EXECUTE FUNCTION commission_rule_guard();
--> statement-breakpoint

-- ===== 8. commission_statement (#153) ===========================================================
ALTER TABLE commission_statement ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE commission_statement FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON commission_statement
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- Sales read their own statements once approved (#153 AC2, spec 06 "each salesperson then sees
-- their own").
CREATE POLICY restricted_commission_select ON commission_statement AS RESTRICTIVE FOR SELECT
  USING (app_can_read_commission(branch_id, sales_user_id)
         AND (app_current_role() IS DISTINCT FROM 'sales' OR status = 'approved'));
--> statement-breakpoint
CREATE POLICY restricted_commission_insert ON commission_statement AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_commission(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_commission_update ON commission_statement AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_commission(branch_id)) WITH CHECK (app_can_write_commission(branch_id));
--> statement-breakpoint
CREATE POLICY commission_statement_delete ON commission_statement AS RESTRICTIVE FOR DELETE
  USING (app_can_write_commission(branch_id) AND status = 'draft');
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON commission_statement TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, tier_bonus_vnd, tier_rule_id, version, updated_at) ON commission_statement TO iem_app;
--> statement-breakpoint
CREATE TRIGGER commission_statement_touch_updated_at BEFORE UPDATE ON commission_statement
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: draft, created_by the user (NULL for the system actor). Update: branch, person and
-- month never change (commission_statement_immutable); an approved statement never changes
-- (commission_statement_locked); draft -> approved by the owner only (42501
-- commission_statement_approve_role), stamping approved_by / approved_at. On both, tier_rule_id
-- names a tier_bonus rule only (commission_statement_tier_rule_kind; the foreign key already
-- holds it to the statement's branch).
CREATE FUNCTION commission_statement_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.tier_rule_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.tier_rule_id IS DISTINCT FROM OLD.tier_rule_id)
     AND EXISTS (SELECT 1 FROM public.commission_rule r
                  WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.tier_rule_id AND r.kind <> 'tier_bonus') THEN
    RAISE EXCEPTION 'a statement''s tier bonus comes from a tier bonus rule'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_statement_tier_rule_kind';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'draft';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.sales_user_id, NEW.period_month, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.sales_user_id, OLD.period_month,
                       OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a statement''s branch, salesperson and month never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_statement_immutable';
  END IF;
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'an approved commission statement is locked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_statement_locked';
  END IF;
  IF NEW.status = 'approved' THEN
    IF public.app_current_role() IS DISTINCT FROM 'owner' OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
      RAISE EXCEPTION 'only the owner approves a commission statement'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_statement_approve_role';
    END IF;
    NEW.approved_by := public.app_current_user_id();
    NEW.approved_at := pg_catalog.now();
  ELSE
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION commission_statement_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER commission_statement_guard BEFORE INSERT OR UPDATE ON commission_statement
  FOR EACH ROW EXECUTE FUNCTION commission_statement_guard();
--> statement-breakpoint

-- ===== 9. commission_line (#152) ================================================================
-- Written only by the accrual job (section 11) as the system actor: the app role has no INSERT
-- grant, the INSERT policy needs app_can_write_commission and commission_line_guard refuses every
-- other actor. Read with app_can_read_commission by the app role (TO iem_app). The owner role
-- (definers) reads through its own twin, which also admits a signed-in salesperson's lines of the
-- branch (other salespeople's included): only app_sales_leaderboard reads commission_line as a
-- salesperson, and it returns ranks without amounts to sales (#164 AC1). A new definer that reads
-- commission_line must say so in its migration (tests/db/commission.test.ts lists them).
ALTER TABLE commission_line ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE commission_line FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON commission_line
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_commission_select ON commission_line AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_commission(branch_id, sales_user_id));
--> statement-breakpoint
CREATE POLICY restricted_commission_owner_select ON commission_line AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_commission(branch_id, sales_user_id)
         OR (app_current_actor_type() = 'user' AND app_current_role() = 'sales'));
--> statement-breakpoint
CREATE POLICY restricted_commission_insert ON commission_line AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_commission(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_commission_update ON commission_line AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_commission(branch_id)) WITH CHECK (app_can_write_commission(branch_id));
--> statement-breakpoint
CREATE POLICY append_only_delete ON commission_line AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT ON commission_line TO iem_app;
--> statement-breakpoint
GRANT UPDATE (statement_id) ON commission_line TO iem_app;
--> statement-breakpoint
-- Insert: the system actor only (42501 commission_line_system_only); created_at = now(). Update:
-- only statement_id (commission_line_immutable); a line leaves or joins only a draft statement
-- (commission_line_statement_locked), and joins one whose month is not before the line's
-- (commission_line_statement_month). A line released by deleting its draft statement (ON DELETE
-- SET NULL) passes: the statement is gone.
CREATE FUNCTION commission_line_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_status text;
  v_month date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
      RAISE EXCEPTION 'commission lines are written by the accrual job only'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_line_system_only';
    END IF;
    NEW.statement_id := NULL;
    NEW.created_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.sales_user_id, NEW.enrolment_id, NEW.kind, NEW.payment_id,
      NEW.refund_id, NEW.accrual_job_id, NEW.earned_on, NEW.base_vnd, NEW.amount_vnd, NEW.enrolment_kind,
      NEW.percent_rule_id, NEW.percent_bp, NEW.fixed_rule_id, NEW.fixed_vnd, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.sales_user_id, OLD.enrolment_id, OLD.kind,
                       OLD.payment_id, OLD.refund_id, OLD.accrual_job_id, OLD.earned_on, OLD.base_vnd,
                       OLD.amount_vnd, OLD.enrolment_kind, OLD.percent_rule_id, OLD.percent_bp, OLD.fixed_rule_id,
                       OLD.fixed_vnd, OLD.created_at) THEN
    RAISE EXCEPTION 'a commission line only changes its statement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_immutable';
  END IF;
  IF NEW.statement_id IS NOT DISTINCT FROM OLD.statement_id THEN
    RETURN NEW;
  END IF;
  IF OLD.statement_id IS NOT NULL THEN
    SELECT s.status INTO v_status FROM public.commission_statement s
     WHERE s.tenant_id = OLD.tenant_id AND s.id = OLD.statement_id;
    IF FOUND AND v_status <> 'draft' THEN
      RAISE EXCEPTION 'a line of an approved statement never moves'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_statement_locked';
    END IF;
  END IF;
  IF NEW.statement_id IS NOT NULL THEN
    SELECT s.status, s.period_month INTO v_status, v_month FROM public.commission_statement s
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.statement_id;
    IF NOT FOUND OR v_status <> 'draft' THEN
      RAISE EXCEPTION 'lines join a draft statement only'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_statement_locked';
    END IF;
    IF NEW.earned_on >= (v_month + INTERVAL '1 month')::date THEN
      RAISE EXCEPTION 'a line joins the statement of its month or a later one'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commission_line_statement_month';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION commission_line_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER commission_line_guard BEFORE INSERT OR UPDATE ON commission_line
  FOR EACH ROW EXECUTE FUNCTION commission_line_guard();
--> statement-breakpoint

-- ===== 10. commission_accrual_job: the outcome =================================================
-- As 0050, with outcome kept on every update but the pending -> done move (it is set by the job
-- in that same update, and NULL while pending), and paid_before_vnd stamped on insert and never
-- changed. paid_before_vnd of a refund_recorded request = the enrolment's paid total in the
-- inserting transaction (app_enrolment_money_rows, read as the caller: app_refund_approve's
-- context, which has just read the same figure to check the refund) plus the refund when it is
-- already approved there (it is: app_refund_approve queues after approving), i.e. the money paid
-- just before the refund (defaults row 140). Fixed at the event, so the job's share does not
-- depend on when it runs. NULL when the caller cannot read the enrolment's money.
CREATE OR REPLACE FUNCTION commission_accrual_job_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_refund public.refund%ROWTYPE;
  v_paid bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.processed_at := NULL;
    NEW.outcome := NULL;
    NEW.paid_before_vnd := NULL;
    IF NEW.event = 'refund_recorded' THEN
      SELECT * INTO v_refund FROM public.refund r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.refund_id;
      IF FOUND THEN
        SELECT m.paid_vnd INTO v_paid FROM public.app_enrolment_money_rows(ARRAY[v_refund.enrolment_id]) m;
        IF v_paid IS NOT NULL THEN
          v_paid := v_paid + CASE WHEN v_refund.status = 'approved' THEN v_refund.amount_vnd ELSE 0 END;
          NEW.paid_before_vnd := NULLIF(GREATEST(v_paid, 0), 0);
        END IF;
      END IF;
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.payment_id, NEW.refund_id, NEW.event, NEW.paid_before_vnd,
      NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.payment_id, OLD.refund_id, OLD.event,
                       OLD.paid_before_vnd, OLD.created_at) THEN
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
    NEW.outcome := OLD.outcome;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- ===== 11. The accrual job (#152, AC4 of #117; defaults rows 9, 110, 120, 140) =================
-- app_commission_accrue_pending(p_limit) is called by the worker's commission.accrue job
-- (src/jobs/commission-accrual.ts) per active tenant, as the system actor. It takes the tenant's
-- accrual lock, then handles up to p_limit pending requests in the order they were queued (seq), each in
-- app_commission_accrue_job (internal), and marks each done with its outcome. Idempotent: a done
-- request is never handled again, and the lines' unique keys (payment and kind; refund and
-- salesperson) make a second write a no-op (ON CONFLICT DO NOTHING) even if it were.
--
-- payment_recorded: the enrolment's credited salesperson (enrolment.salesperson_user_id when the
--   job runs) gets one `payment` line: base = the payment's amount (money actually paid, after
--   discounts); amount = the percent rule's rate of it, rounded half up to whole đồng, plus the
--   fixed-per-enrolment rule's amount when no earlier fixed amount of the enrolment still stands.
--   The rules are those of the payment's branch in force in the month of paid_at (tenant time
--   zone), the most specific first (course rule over all-courses, new/renewal over any, then the
--   latest from_month). No rule: a line with amount 0 (the revenue still counts for targets and
--   the leaderboard). No salesperson: no line, outcome no_salesperson (the owner's unassigned
--   list, #152 AC4).
-- payment_voided: the payment's line (if any) is reversed by a `payment_void` line for the same
--   salesperson, on the day of the void: its base and amount, each capped at what that
--   salesperson still holds on the enrolment (net of the lines of earlier requests), so a refund
--   that already took part of it back is not taken back twice and the net never goes below zero.
--   fixed_vnd is mirrored in full (the payment that earned the fixed amount is gone, so the next
--   payment of the enrolment may earn it). No line: nothing_to_reverse (imported payments never
--   had a request, 0048).
-- refund_recorded: with commission.refund_reversal = 'proportional' (default), each salesperson
--   with lines on the enrolment gets a `refund` line taking back the refunded share: base and
--   amount held (net of the lines of earlier requests, by seq) × refund / the money paid on the
--   enrolment just before the refund (the request's paid_before_vnd, stamped when the refund was
--   approved, section 10; for a request queued before this migration, paid now + this refund),
--   rounded half up, never more than what they still hold; on the refund's payment day. Payments,
--   voids and transfers after the refund do not change it, whenever the job runs. 'none':
--   reversal_off (an invalid value reads as the default, section 1).
-- "Earlier requests" = lower seq. Requests are handled in seq order under the tenant's lock, so
-- the lines present are those of earlier requests except in one known limit: seq is drawn at
-- insert, so two concurrent transactions can commit in the other order, and a request with a
-- lower seq may become visible after a later one was handled. Then a payment's fixed amount may go
-- to the later payment, and a refund handled before the earlier payment's line exists does not
-- count that line. Payments of one enrolment are recorded by people one at a time, so this is
-- accepted rather than serialising every payment on a lock (architecture.md §4).
-- "New or renewal" (defaults row 140): renewal when the student has another enrolment that is not
-- cancelled, started earlier (or the same day and was created earlier), and is not the one this
-- enrolment was transferred from.
CREATE FUNCTION app_commission_enrolment_kind(p_enrolment_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM public.enrolment e
             JOIN public.enrolment o ON o.tenant_id = e.tenant_id AND o.student_id = e.student_id AND o.id <> e.id
            WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_enrolment_id
              AND o.status <> 'cancelled'
              AND (o.start_date, o.created_at, o.id) < (e.start_date, e.created_at, e.id)
              AND NOT EXISTS (SELECT 1 FROM public.transfer t
                               WHERE t.tenant_id = e.tenant_id AND t.to_enrolment_id = e.id
                                 AND t.from_enrolment_id = o.id))
         THEN 'renewal' ELSE 'new' END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_commission_enrolment_kind(uuid) FROM PUBLIC;
--> statement-breakpoint
-- One request, locked; returns its outcome (the stored one when it was already done). Internal:
-- no EXECUTE for the app role; runs as the owner role inside app_commission_accrue_pending.
CREATE FUNCTION app_commission_accrue_job(p_job_id uuid) RETURNS text
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_job public.commission_accrual_job%ROWTYPE;
  v_payment public.payment%ROWTYPE;
  v_refund public.refund%ROWTYPE;
  v_enrolment public.enrolment%ROWTYPE;
  v_line public.commission_line%ROWTYPE;
  v_tz text;
  v_month date;
  v_kind text;
  v_pct public.commission_rule%ROWTYPE;
  v_fixed public.commission_rule%ROWTYPE;
  v_pct_vnd bigint := 0;
  v_fixed_vnd bigint;
  v_paid numeric;
  v_held_base bigint;
  v_held_amount bigint;
  v_s record;
  v_base bigint;
  v_amount bigint;
  v_outcome text;
  v_pending uuid;
BEGIN
  SELECT * INTO v_job FROM public.commission_accrual_job j
   WHERE j.tenant_id = v_tenant AND j.id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission accrual request not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_job.status = 'done' THEN
    RETURN v_job.outcome;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  IF v_job.event = 'payment_recorded' THEN
    SELECT * INTO v_payment FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = v_job.payment_id;
    SELECT * INTO v_enrolment FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.id = v_payment.enrolment_id;
    IF v_enrolment.salesperson_user_id IS NULL THEN
      v_outcome := 'no_salesperson';
    ELSE
      v_month := pg_catalog.date_trunc('month', v_payment.paid_at AT TIME ZONE v_tz)::date;
      v_kind := public.app_commission_enrolment_kind(v_enrolment.id);
      SELECT * INTO v_pct FROM public.commission_rule r
       WHERE r.tenant_id = v_tenant AND r.branch_id = v_payment.branch_id AND r.kind = 'percent'
         AND r.from_month <= v_month AND (r.to_month IS NULL OR r.to_month >= v_month)
         AND (r.course_id IS NULL OR r.course_id = v_enrolment.course_id)
         AND r.enrolment_kind IN ('any', v_kind)
       ORDER BY (r.course_id IS NOT NULL) DESC, (r.enrolment_kind <> 'any') DESC, r.from_month DESC,
                r.created_at DESC, r.id
       LIMIT 1;
      IF v_pct.id IS NOT NULL THEN
        v_pct_vnd := ((v_payment.amount_vnd::numeric * v_pct.percent_bp) / 10000)::numeric(20, 0);
      END IF;
      SELECT * INTO v_fixed FROM public.commission_rule r
       WHERE r.tenant_id = v_tenant AND r.branch_id = v_payment.branch_id AND r.kind = 'fixed_per_enrolment'
         AND r.from_month <= v_month AND (r.to_month IS NULL OR r.to_month >= v_month)
         AND (r.course_id IS NULL OR r.course_id = v_enrolment.course_id)
         AND r.enrolment_kind IN ('any', v_kind)
       ORDER BY (r.course_id IS NOT NULL) DESC, (r.enrolment_kind <> 'any') DESC, r.from_month DESC,
                r.created_at DESC, r.id
       LIMIT 1;
      IF v_fixed.id IS NOT NULL AND coalesce((SELECT pg_catalog.sum(l.fixed_vnd) FROM public.commission_line l
                                               WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_enrolment.id), 0) <= 0 THEN
        v_fixed_vnd := v_fixed.amount_vnd;
      ELSE
        v_fixed.id := NULL;
        v_fixed_vnd := NULL;
      END IF;
      INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id,
                                          accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind,
                                          percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd)
      VALUES (v_tenant, v_payment.branch_id, v_enrolment.salesperson_user_id, v_enrolment.id, 'payment',
              v_payment.id, v_job.id, (v_payment.paid_at AT TIME ZONE v_tz)::date, v_payment.amount_vnd,
              v_pct_vnd + coalesce(v_fixed_vnd, 0), v_kind, v_pct.id, v_pct.percent_bp, v_fixed.id, v_fixed_vnd)
      ON CONFLICT DO NOTHING;
      v_outcome := 'accrued';
    END IF;

  ELSIF v_job.event = 'payment_voided' THEN
    -- The payment's own request first, if it is somehow still pending (one lock per tenant makes
    -- this rare: only a limit that cut the batch between the two).
    SELECT j.id INTO v_pending FROM public.commission_accrual_job j
     WHERE j.tenant_id = v_tenant AND j.payment_id = v_job.payment_id AND j.event = 'payment_recorded'
       AND j.status = 'pending';
    IF v_pending IS NOT NULL THEN
      PERFORM public.app_commission_accrue_job(v_pending);
    END IF;
    SELECT * INTO v_payment FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = v_job.payment_id;
    SELECT * INTO v_line FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.payment_id = v_job.payment_id AND l.kind = 'payment';
    IF NOT FOUND THEN
      v_outcome := 'nothing_to_reverse';
    ELSE
      -- What the salesperson still holds on the enrolment (earlier requests' lines, the payment's
      -- own included): a refund may already have taken part of this payment back.
      SELECT coalesce(pg_catalog.sum(l.base_vnd), 0), coalesce(pg_catalog.sum(l.amount_vnd), 0)
        INTO v_held_base, v_held_amount
        FROM public.commission_line l
        JOIN public.commission_accrual_job j ON j.tenant_id = l.tenant_id AND j.id = l.accrual_job_id
       WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_line.enrolment_id
         AND l.sales_user_id = v_line.sales_user_id AND j.seq < v_job.seq;
      INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id,
                                          accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind,
                                          percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd)
      VALUES (v_tenant, v_line.branch_id, v_line.sales_user_id, v_line.enrolment_id, 'payment_void',
              v_line.payment_id, v_job.id, (coalesce(v_payment.voided_at, pg_catalog.now()) AT TIME ZONE v_tz)::date,
              -LEAST(v_line.base_vnd, GREATEST(v_held_base, 0)), -LEAST(v_line.amount_vnd, GREATEST(v_held_amount, 0)),
              v_line.enrolment_kind, v_line.percent_rule_id, v_line.percent_bp, v_line.fixed_rule_id, -v_line.fixed_vnd)
      ON CONFLICT DO NOTHING;
      v_outcome := 'accrued';
    END IF;

  ELSE -- refund_recorded
    IF public.app_commission_refund_reversal() = 'none' THEN
      v_outcome := 'reversal_off';
    ELSE
      SELECT * INTO v_refund FROM public.refund r WHERE r.tenant_id = v_tenant AND r.id = v_job.refund_id;
      -- The money paid just before the refund, fixed when it was approved (section 10). Only a
      -- request queued before 0055 lacks it; for those, the paid total now plus this refund.
      v_paid := v_job.paid_before_vnd;
      IF v_paid IS NULL THEN
        SELECT m.paid_vnd INTO v_paid FROM public.app_enrolment_money_rows(ARRAY[v_refund.enrolment_id]) m;
        v_paid := coalesce(v_paid, 0) + v_refund.amount_vnd;
      END IF;
      v_outcome := 'nothing_to_reverse';
      IF v_paid > 0 AND v_refund.amount_vnd > 0 THEN
        v_kind := public.app_commission_enrolment_kind(v_refund.enrolment_id);
        FOR v_s IN
          SELECT l.sales_user_id, pg_catalog.sum(l.base_vnd) AS base_vnd, pg_catalog.sum(l.amount_vnd) AS amount_vnd
            FROM public.commission_line l
            JOIN public.commission_accrual_job j ON j.tenant_id = l.tenant_id AND j.id = l.accrual_job_id
           WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_refund.enrolment_id AND j.seq < v_job.seq
           GROUP BY l.sales_user_id
          HAVING pg_catalog.sum(l.base_vnd) > 0
           ORDER BY l.sales_user_id
        LOOP
          v_base := LEAST(v_s.base_vnd, ((v_s.base_vnd::numeric * v_refund.amount_vnd) / v_paid)::numeric(20, 0));
          v_amount := GREATEST(LEAST(v_s.amount_vnd, ((v_s.amount_vnd::numeric * v_refund.amount_vnd) / v_paid)::numeric(20, 0)), 0);
          INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, refund_id,
                                              accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind)
          VALUES (v_tenant, v_refund.branch_id, v_s.sales_user_id, v_refund.enrolment_id, 'refund', v_refund.id,
                  v_job.id, (coalesce(v_refund.paid_at, pg_catalog.now()) AT TIME ZONE v_tz)::date, -v_base, -v_amount,
                  v_kind)
          ON CONFLICT DO NOTHING;
          v_outcome := 'accrued';
        END LOOP;
      END IF;
    END IF;
  END IF;

  UPDATE public.commission_accrual_job j SET status = 'done', outcome = v_outcome
   WHERE j.tenant_id = v_tenant AND j.id = v_job.id;
  RETURN v_outcome;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_commission_accrue_job(uuid) FROM PUBLIC;
--> statement-breakpoint
-- The job's entry point (EXECUTE for the app role; refused, 42501 commission_accrual_actor, to
-- every actor but `system`). SECURITY DEFINER because the system actor reads no payment, refund
-- or enrolment money through the app role: inside, the owner role reads them through the tuition
-- owner twins (0050, which admit `system`) and writes lines through the commission policies (which
-- name `system`). Returns ids, events and outcomes only, never an amount. A request that fails
-- rolls the batch back and is re-raised with the same SQLSTATE and constraint and a message naming
-- only the request (id and seq), so the worker's log says which one (src/jobs/commission-accrual.ts;
-- the original message and detail, which may carry figures, are not passed on).
CREATE FUNCTION app_commission_accrue_pending(p_limit integer)
  RETURNS TABLE (accrual_job_id uuid, event text, outcome text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_job record;
  v_current uuid;
  v_current_seq bigint;
  v_state text;
  v_constraint text;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'commission is accrued by the system job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'commission_accrual_actor';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'the batch size must be 1 to 10000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('commission_accrual:' || v_tenant::text, 0));
  BEGIN
    FOR v_job IN
      SELECT j.id, j.seq, j.event FROM public.commission_accrual_job j
       WHERE j.tenant_id = v_tenant AND j.status = 'pending'
       -- Insertion order (seq), not created_at: requests of one transaction share created_at, and
       -- the order decides which payment of an enrolment earns its fixed amount.
       ORDER BY j.seq
       LIMIT p_limit
    LOOP
      v_current := v_job.id;
      v_current_seq := v_job.seq;
      accrual_job_id := v_job.id;
      event := v_job.event;
      outcome := public.app_commission_accrue_job(v_job.id);
      RETURN NEXT;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    IF v_current IS NULL THEN
      RAISE;
    END IF;
    RAISE EXCEPTION 'commission accrual request % (seq %) failed', v_current, v_current_seq
      USING ERRCODE = v_state, CONSTRAINT = coalesce(v_constraint, '');
  END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_commission_accrue_pending(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_commission_accrue_pending(integer) TO iem_app;
--> statement-breakpoint

-- ===== 12. The leaderboard (#164 AC1, AC5 of #117) =============================================
-- Ranks of the salespeople with lines in a month, per branch, by revenue credited (the sum of
-- base_vnd: payments less voids and refunds), highest first; ties share a rank. The owner, branch
-- managers and accountants of the branch get the revenue too; sales get ranks only (revenue_vnd
-- NULL), for every salesperson of their branches (through the owner-role twin on commission_line;
-- the branch policy still applies). HR, teachers and every other actor: 42501
-- sales_leaderboard_role. p_branch_ids NULL = every branch of the context.
CREATE FUNCTION app_sales_leaderboard(p_month date, p_branch_ids uuid[])
  RETURNS TABLE (branch_id uuid, sales_user_id uuid, rank integer, revenue_vnd bigint, is_me boolean)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_month date;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'accountant', 'sales') THEN
    RAISE EXCEPTION 'the leaderboard is for sales and those who see commission'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sales_leaderboard_role';
  END IF;
  IF p_month IS NULL THEN
    RAISE EXCEPTION 'a month is required' USING ERRCODE = 'null_value_not_allowed';
  END IF;
  v_month := pg_catalog.date_trunc('month', p_month)::date;
  RETURN QUERY
  SELECT x.branch_id, x.sales_user_id,
         (pg_catalog.rank() OVER (PARTITION BY x.branch_id ORDER BY x.revenue DESC))::integer,
         CASE WHEN v_role = 'sales' THEN NULL ELSE x.revenue END,
         x.sales_user_id = public.app_current_user_id()
    FROM (SELECT l.branch_id, l.sales_user_id, pg_catalog.sum(l.base_vnd)::bigint AS revenue
            FROM public.commission_line l
           WHERE l.tenant_id = v_tenant
             AND l.earned_on >= v_month AND l.earned_on < (v_month + INTERVAL '1 month')::date
             AND (p_branch_ids IS NULL OR l.branch_id = ANY (p_branch_ids))
           GROUP BY l.branch_id, l.sales_user_id) x
   ORDER BY 1, 3, 2;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sales_leaderboard(date, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_sales_leaderboard(date, uuid[]) TO iem_app;
