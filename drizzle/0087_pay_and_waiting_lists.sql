CREATE TABLE "pay_rate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"unit" text NOT NULL,
	"amount_vnd" bigint NOT NULL,
	"course_id" uuid,
	"level" text,
	"effective_from" date NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_rate_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pay_rate_tenant_id_id_branch_teacher_key" UNIQUE("tenant_id","id","branch_id","teacher_id"),
	CONSTRAINT "pay_rate_tenant_teacher_branch_scope_key" UNIQUE NULLS NOT DISTINCT("tenant_id","teacher_id","branch_id","course_id","level","effective_from"),
	CONSTRAINT "pay_rate_unit_check" CHECK ("pay_rate"."unit" in ('per_session', 'per_hour')),
	CONSTRAINT "pay_rate_amount_check" CHECK ("pay_rate"."amount_vnd" between 1 and 999999999999),
	CONSTRAINT "pay_rate_scope_check" CHECK (("pay_rate"."course_id" is null or "pay_rate"."level" is null)
          and ("pay_rate"."level" is null or (btrim("pay_rate"."level") <> '' and char_length("pay_rate"."level") <= 50)))
);
--> statement-breakpoint
CREATE TABLE "pay_statement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_statement_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pay_statement_tenant_id_id_branch_teacher_key" UNIQUE("tenant_id","id","branch_id","teacher_id"),
	CONSTRAINT "pay_statement_tenant_period_teacher_branch_key" UNIQUE("tenant_id","period_id","teacher_id","branch_id"),
	CONSTRAINT "pay_statement_status_check" CHECK ("pay_statement"."status" in ('draft', 'approved')),
	CONSTRAINT "pay_statement_approved_check" CHECK (("pay_statement"."status" = 'approved') = ("pay_statement"."approved_at" is not null)
          and ("pay_statement"."status" = 'approved') = ("pay_statement"."approved_by" is not null))
);
--> statement-breakpoint
CREATE TABLE "pay_statement_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"class_session_id" uuid,
	"pay_rate_id" uuid,
	"unit" text,
	"quantity" integer,
	"rate_vnd" bigint,
	"amount_vnd" bigint,
	"corrects_line_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_statement_line_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pay_statement_line_tenant_id_id_branch_teacher_key" UNIQUE("tenant_id","id","branch_id","teacher_id"),
	CONSTRAINT "pay_statement_line_kind_check" CHECK ("pay_statement_line"."kind" in ('session', 'adjustment')),
	CONSTRAINT "pay_statement_line_unit_check" CHECK ("pay_statement_line"."unit" is null or "pay_statement_line"."unit" in ('per_session', 'per_hour')),
	CONSTRAINT "pay_statement_line_shape_check" CHECK (("pay_statement_line"."kind" = 'session' and "pay_statement_line"."class_session_id" is not null and "pay_statement_line"."corrects_line_id" is null
           and "pay_statement_line"."quantity" between 1 and 100000
           and (("pay_statement_line"."pay_rate_id" is not null and "pay_statement_line"."unit" is not null and "pay_statement_line"."rate_vnd" between 1 and 999999999999
                 and "pay_statement_line"."amount_vnd" between 0 and 999999999999
                 and ("pay_statement_line"."unit" <> 'per_session' or ("pay_statement_line"."quantity" = 1 and "pay_statement_line"."amount_vnd" = "pay_statement_line"."rate_vnd")))
                or ("pay_statement_line"."pay_rate_id" is null and "pay_statement_line"."unit" is null and "pay_statement_line"."rate_vnd" is null and "pay_statement_line"."amount_vnd" is null)))
          or ("pay_statement_line"."kind" = 'adjustment' and "pay_statement_line"."class_session_id" is null and "pay_statement_line"."pay_rate_id" is null and "pay_statement_line"."unit" is null and "pay_statement_line"."quantity" is null
              and "pay_statement_line"."rate_vnd" is null and "pay_statement_line"."note" is not null and "pay_statement_line"."amount_vnd" <> 0
              and "pay_statement_line"."amount_vnd" between -999999999999 and 999999999999)),
	CONSTRAINT "pay_statement_line_note_check" CHECK ("pay_statement_line"."note" is null or (btrim("pay_statement_line"."note") <> '' and char_length("pay_statement_line"."note") <= 1000))
);
--> statement-breakpoint
CREATE TABLE "payroll_period" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_period_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payroll_period_tenant_starts_key" UNIQUE("tenant_id","starts_on"),
	CONSTRAINT "payroll_period_dates_check" CHECK ("payroll_period"."ends_on" >= "payroll_period"."starts_on" and "payroll_period"."ends_on" - "payroll_period"."starts_on" < 366),
	CONSTRAINT "payroll_period_status_check" CHECK ("payroll_period"."status" in ('open', 'in_review', 'approved')),
	CONSTRAINT "payroll_period_approved_check" CHECK (("payroll_period"."status" = 'approved') = ("payroll_period"."approved_at" is not null)
          and ("payroll_period"."status" = 'approved') = ("payroll_period"."approved_by" is not null))
);
--> statement-breakpoint
CREATE TABLE "waiting_list_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"note" text,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_changed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waiting_list_entry_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "waiting_list_entry_status_check" CHECK ("waiting_list_entry"."status" in ('waiting', 'placed', 'withdrawn')),
	CONSTRAINT "waiting_list_entry_note_check" CHECK ("waiting_list_entry"."note" is null or (btrim("waiting_list_entry"."note") <> '' and char_length("waiting_list_entry"."note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "pay_rate" ADD CONSTRAINT "pay_rate_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_rate" ADD CONSTRAINT "pay_rate_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_rate" ADD CONSTRAINT "pay_rate_teacher_fk" FOREIGN KEY ("tenant_id","teacher_id") REFERENCES "public"."teacher"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_rate" ADD CONSTRAINT "pay_rate_course_fk" FOREIGN KEY ("tenant_id","course_id") REFERENCES "public"."course"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_rate" ADD CONSTRAINT "pay_rate_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement" ADD CONSTRAINT "pay_statement_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement" ADD CONSTRAINT "pay_statement_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement" ADD CONSTRAINT "pay_statement_period_fk" FOREIGN KEY ("tenant_id","period_id") REFERENCES "public"."payroll_period"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement" ADD CONSTRAINT "pay_statement_teacher_fk" FOREIGN KEY ("tenant_id","teacher_id") REFERENCES "public"."teacher"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement" ADD CONSTRAINT "pay_statement_approved_by_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement" ADD CONSTRAINT "pay_statement_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement_line" ADD CONSTRAINT "pay_statement_line_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement_line" ADD CONSTRAINT "pay_statement_line_statement_fk" FOREIGN KEY ("tenant_id","statement_id","branch_id","teacher_id") REFERENCES "public"."pay_statement"("tenant_id","id","branch_id","teacher_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement_line" ADD CONSTRAINT "pay_statement_line_class_session_fk" FOREIGN KEY ("tenant_id","class_session_id","branch_id") REFERENCES "public"."class_session"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement_line" ADD CONSTRAINT "pay_statement_line_pay_rate_fk" FOREIGN KEY ("tenant_id","pay_rate_id","branch_id","teacher_id") REFERENCES "public"."pay_rate"("tenant_id","id","branch_id","teacher_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement_line" ADD CONSTRAINT "pay_statement_line_corrects_fk" FOREIGN KEY ("tenant_id","corrects_line_id","branch_id","teacher_id") REFERENCES "public"."pay_statement_line"("tenant_id","id","branch_id","teacher_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_statement_line" ADD CONSTRAINT "pay_statement_line_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_period" ADD CONSTRAINT "payroll_period_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_period" ADD CONSTRAINT "payroll_period_approved_by_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_period" ADD CONSTRAINT "payroll_period_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_class_fk" FOREIGN KEY ("tenant_id","class_id","branch_id") REFERENCES "public"."class"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_added_by_fk" FOREIGN KEY ("tenant_id","added_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pay_rate_tenant_branch_teacher_idx" ON "pay_rate" USING btree ("tenant_id","branch_id","teacher_id","effective_from");--> statement-breakpoint
CREATE INDEX "pay_rate_tenant_course_idx" ON "pay_rate" USING btree ("tenant_id","course_id") WHERE "pay_rate"."course_id" is not null;--> statement-breakpoint
CREATE INDEX "pay_rate_tenant_created_by_idx" ON "pay_rate" USING btree ("tenant_id","created_by") WHERE "pay_rate"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "pay_statement_tenant_branch_period_idx" ON "pay_statement" USING btree ("tenant_id","branch_id","period_id");--> statement-breakpoint
CREATE INDEX "pay_statement_tenant_teacher_period_idx" ON "pay_statement" USING btree ("tenant_id","teacher_id","period_id");--> statement-breakpoint
CREATE INDEX "pay_statement_tenant_approved_by_idx" ON "pay_statement" USING btree ("tenant_id","approved_by") WHERE "pay_statement"."approved_by" is not null;--> statement-breakpoint
CREATE INDEX "pay_statement_tenant_created_by_idx" ON "pay_statement" USING btree ("tenant_id","created_by") WHERE "pay_statement"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "pay_statement_line_tenant_statement_idx" ON "pay_statement_line" USING btree ("tenant_id","statement_id");--> statement-breakpoint
CREATE INDEX "pay_statement_line_tenant_class_session_idx" ON "pay_statement_line" USING btree ("tenant_id","class_session_id") WHERE "pay_statement_line"."class_session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "pay_statement_line_tenant_session_key" ON "pay_statement_line" USING btree ("tenant_id","class_session_id") WHERE "pay_statement_line"."kind" = 'session';--> statement-breakpoint
CREATE INDEX "pay_statement_line_tenant_pay_rate_idx" ON "pay_statement_line" USING btree ("tenant_id","pay_rate_id") WHERE "pay_statement_line"."pay_rate_id" is not null;--> statement-breakpoint
CREATE INDEX "pay_statement_line_tenant_corrects_idx" ON "pay_statement_line" USING btree ("tenant_id","corrects_line_id") WHERE "pay_statement_line"."corrects_line_id" is not null;--> statement-breakpoint
CREATE INDEX "pay_statement_line_tenant_created_by_idx" ON "pay_statement_line" USING btree ("tenant_id","created_by") WHERE "pay_statement_line"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "payroll_period_tenant_approved_by_idx" ON "payroll_period" USING btree ("tenant_id","approved_by") WHERE "payroll_period"."approved_by" is not null;--> statement-breakpoint
CREATE INDEX "payroll_period_tenant_created_by_idx" ON "payroll_period" USING btree ("tenant_id","created_by") WHERE "payroll_period"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "waiting_list_entry_tenant_class_status_idx" ON "waiting_list_entry" USING btree ("tenant_id","class_id","status","added_at");--> statement-breakpoint
CREATE UNIQUE INDEX "waiting_list_entry_tenant_class_student_waiting_key" ON "waiting_list_entry" USING btree ("tenant_id","class_id","student_id") WHERE "waiting_list_entry"."status" = 'waiting';--> statement-breakpoint
CREATE INDEX "waiting_list_entry_tenant_student_idx" ON "waiting_list_entry" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE INDEX "waiting_list_entry_tenant_branch_status_idx" ON "waiting_list_entry" USING btree ("tenant_id","branch_id","status");--> statement-breakpoint
CREATE INDEX "waiting_list_entry_tenant_added_by_idx" ON "waiting_list_entry" USING btree ("tenant_id","added_by") WHERE "waiting_list_entry"."added_by" is not null;--> statement-breakpoint
-- ===== #116 hand-written part ==================================================================
-- Schema v4 part 3: pay rates, payroll periods, pay statements and waiting lists (slice C; issue
-- #116 for the stories #141, #142, #143, #170 and the waiting list of spec 03; defaults rows 8,
-- 13, 33, 40, 64, 210-213). Above: generated by drizzle-kit from src/db/schema.ts (five tables,
-- their keys, checks, foreign keys and indexes). Below: hand-written. Journal idx 73 (`when`
-- 1796787000000), after 0086_availability_leave_rooms (snapshot chained after 0086's). Rollback:
-- drizzle/down/0087_pay_and_waiting_lists.sql (refuses while any row of the five tables exists).
-- architecture.md §4 "Migrated: pay and waiting lists (#116)".
--
-- Families (ADR 0006 §2, roles.md "Teacher pay", defaults rows 210-213):
-- * pay (new; app_can_read_pay / app_can_write_pay): pay_rate, pay_statement, pay_statement_line,
--   all per branch. Read: owner, branch managers, accountants and HR of the branch; a teacher only
--   their own rows (teacher_id = app_current_teacher_id(): the active profile linked to the
--   login), statements and lines only once approved, and those also at branches no longer in
--   their list (architecture.md §5 item "own statements from former branches", decided here:
--   read through the definers app_my_pay_statements / app_my_pay_statement_lines and the
--   owner-role policies pay_statement_own_select / pay_statement_line_own_select; the app role's
--   own policies stay branch-scoped). Write: owner, accountants and HR
--   of the branch; branch managers, teachers, sales, the portal and jobs never. The only definers
--   reading pay tables are section 7's (the caller's own approved rows); the system actor is not
--   named (no pay job yet).
-- * payroll_period: tenant-level, no figures. Read: the pay roles and teachers; write: owner,
--   accountants and HR (app_can_read_payroll_period / app_can_write_payroll_period).
-- * waiting_list_entry: branch-scoped student records (app_can_see_student_records to read,
--   app_can_write_student_records to write, as student, 0004 and 0018).
-- Who taught a session is class_session.coalesce(substitute_teacher_id, teacher_id) (defaults row
-- 40, #56). 0086's substitution table (#76) is not referenced: it is a log written by the
-- class_session_substitution_log trigger whenever substitute_teacher_id changes (who assigned and
-- when), and #76 AC4 keeps class_session.substitute_teacher_id the single source the pay basis
-- reads (0086 adds no trigger or policy on class_session or teacher that changes it; its
-- class_session_room_clash trigger only checks rooms and times). Leave (leave_request_part) has no
-- pay effect here. No audit action is added: #141 and #143 add theirs (category 'pay' in
-- app_audit_action_category, which app_can_read_audit_category (0034) already reads as owner,
-- branch managers, accountants and HR of the entry's branch).

-- ===== 1. Helpers ==============================================================================
-- Pay family read (ADR 0006 §2, amended: rows carry teacher_id, the teacher profile, instead of a
-- copied app_user id: a rate is often set before the teacher has a login, and the profile's link
-- can change). Every caller holds the branch; teachers only their own rows.
CREATE FUNCTION app_can_read_pay(p_branch_id uuid, p_teacher_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND public.app_current_actor_type() = 'user'
                        AND (public.app_current_role() IN ('owner', 'branch_manager', 'accountant', 'hr')
                             OR (public.app_current_role() = 'teacher'
                                 AND p_teacher_id = public.app_current_teacher_id())), false) $$;
--> statement-breakpoint
-- Pay family write: owner, accountants and HR of the branch. Never branch managers or teachers.
CREATE FUNCTION app_can_write_pay(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND public.app_current_actor_type() = 'user'
                        AND public.app_current_role() IN ('owner', 'accountant', 'hr'), false) $$;
--> statement-breakpoint
-- A signed-in teacher's own pay rows, at any branch of the center (no branch check, on purpose:
-- used only together with status = 'approved' on statements and their lines, defaults row 210).
CREATE FUNCTION app_can_read_own_pay(p_teacher_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_current_role() = 'teacher'
                        AND p_teacher_id = public.app_current_teacher_id(), false) $$;
--> statement-breakpoint
-- Payroll periods (dates and status, no figures): the pay roles and teachers read them.
CREATE FUNCTION app_can_read_payroll_period() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_current_role() IN ('owner', 'branch_manager', 'accountant', 'hr', 'teacher'), false) $$;
--> statement-breakpoint
-- The owner, accountants and HR (holding at least one branch) open and move periods.
CREATE FUNCTION app_can_write_payroll_period() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_current_role() IN ('owner', 'accountant', 'hr')
                        AND pg_catalog.cardinality(public.app_current_branch_ids()) > 0, false) $$;
--> statement-breakpoint
-- The shared VND rounding of defaults row 33, in SQL: numerator / denominator rounded to a
-- multiple of p_unit, `nearest` half up, `up`, or `down`. The same arithmetic as roundVnd in
-- src/lib/money/round-core.ts (exact: numeric, no float); tests/db/pay-waiting-lists.test.ts
-- compares the two. 22023 for NaN or Infinity, a negative or fractional numerator, a denominator
-- that is not a positive whole number, a unit below 1 or an unknown mode (roundVnd throws
-- RangeError for the numbers; its type admits only the three modes and it rounds any other as
-- `nearest`). STRICT: NULL in, NULL out. Used by pay_statement_line_guard for per_hour lines;
-- other calculations stay in TypeScript and may call it later.
CREATE FUNCTION app_round_vnd(p_numerator numeric, p_denominator numeric, p_unit integer, p_mode text)
  RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_d numeric;
  v_q numeric;
BEGIN
  -- numeric accepts 'NaN' (equal to itself, above every number) and 'Infinity': refused explicitly.
  IF p_numerator IN ('NaN'::numeric, 'Infinity'::numeric) OR p_denominator IN ('NaN'::numeric, 'Infinity'::numeric)
     OR p_numerator < 0 OR p_numerator <> trunc(p_numerator)
     OR p_denominator <= 0 OR p_denominator <> trunc(p_denominator) OR p_unit < 1 THEN
    RAISE EXCEPTION 'app_round_vnd: whole numerator >= 0, whole denominator > 0 and unit >= 1'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_d := p_denominator * p_unit;
  IF p_mode = 'down' THEN
    v_q := div(p_numerator, v_d);
  ELSIF p_mode = 'up' THEN
    v_q := div(p_numerator + v_d - 1, v_d);
  ELSIF p_mode = 'nearest' THEN
    v_q := div(2 * p_numerator + v_d, 2 * v_d);
  ELSE
    RAISE EXCEPTION 'app_round_vnd: mode is nearest, up or down'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_q * p_unit)::bigint;
END
$$;
--> statement-breakpoint
-- The center's rounding rule (settings money.rounding_unit_vnd, default 1, and money.rounding_mode,
-- default nearest; registry src/lib/settings/registry.ts, db "sql"). A stored value the registry
-- would refuse raises 22023 (a broken setting is noticed, as app_setting_int). The defaults when
-- not set or without a tenant context.
CREATE FUNCTION app_vnd_rounding_unit() RETURNS integer
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'money.rounding_unit_vnd';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN 1;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'number'
     OR (v_value #>> '{}')::numeric NOT IN (1, 100, 500, 1000) THEN
    RAISE EXCEPTION 'tenant setting money.rounding_unit_vnd must be 1, 100, 500 or 1000'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN ((v_value #>> '{}')::numeric)::integer;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_vnd_rounding_mode() RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'money.rounding_mode';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN 'nearest';
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'string' OR (v_value #>> '{}') NOT IN ('nearest', 'up', 'down') THEN
    RAISE EXCEPTION 'tenant setting money.rounding_mode must be nearest, up or down'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN v_value #>> '{}';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_read_pay(uuid, uuid), app_can_write_pay(uuid), app_can_read_own_pay(uuid),
  app_can_read_payroll_period(), app_can_write_payroll_period(), app_round_vnd(numeric, numeric, integer, text),
  app_vnd_rounding_unit(), app_vnd_rounding_mode() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_pay(uuid, uuid), app_can_write_pay(uuid), app_can_read_own_pay(uuid),
  app_can_read_payroll_period(), app_can_write_payroll_period(), app_round_vnd(numeric, numeric, integer, text),
  app_vnd_rounding_unit(), app_vnd_rounding_mode() TO iem_app;
--> statement-breakpoint

-- ===== 2. payroll_period =======================================================================
ALTER TABLE payroll_period ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE payroll_period FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON payroll_period
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY payroll_period_select ON payroll_period AS RESTRICTIVE FOR SELECT
  USING (app_can_read_payroll_period());
--> statement-breakpoint
CREATE POLICY payroll_period_insert ON payroll_period AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_payroll_period());
--> statement-breakpoint
CREATE POLICY payroll_period_update ON payroll_period AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_payroll_period()) WITH CHECK (app_can_write_payroll_period());
--> statement-breakpoint
-- Only an open period, and only while no statement points at it (pay_statement_period_fk).
CREATE POLICY payroll_period_delete ON payroll_period AS RESTRICTIVE FOR DELETE
  USING (app_can_write_payroll_period() AND status = 'open');
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON payroll_period TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, version, updated_at) ON payroll_period TO iem_app;
--> statement-breakpoint
CREATE TRIGGER payroll_period_touch_updated_at BEFORE UPDATE ON payroll_period
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: open, created_by the user; periods of the tenant never overlap (23P01
-- payroll_period_overlap; inserts of one tenant are serialised by a transaction-level advisory
-- lock, so two concurrent inserts cannot both pass; the writers read every period of the tenant).
-- Update: dates never change (payroll_period_immutable); an approved period is locked
-- (payroll_period_locked); approved only from in_review (55000 payroll_period_not_in_review), by
-- a caller holding every active branch of the center (42501 payroll_period_approve_scope:
-- otherwise the check below could miss drafts it cannot see; closed branches do not count, so a
-- draft left at a closed branch the approver does not hold is not seen: the service approves or
-- discards a branch's drafts before closing it, architecture.md §5 follow-ups of 0087), when no
-- statement of the period is a draft (55000 payroll_period_draft_statements); stamps
-- approved_by / approved_at. Statements lock the period FOR SHARE while they are written or
-- approved (pay_statement_guard), so an approval and a new or approved statement run one after the
-- other. A service that both changes a period and approves its statements in one transaction locks
-- the period FOR UPDATE first (two such transactions holding FOR SHARE would deadlock on upgrade).
CREATE FUNCTION payroll_period_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'open';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payroll_period:' || NEW.tenant_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.payroll_period p
                WHERE p.tenant_id = NEW.tenant_id AND p.starts_on <= NEW.ends_on AND NEW.starts_on <= p.ends_on) THEN
      RAISE EXCEPTION 'payroll periods of a center never overlap'
        USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'payroll_period_overlap';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.starts_on, NEW.ends_on, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.starts_on, OLD.ends_on, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a payroll period''s dates never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_period_immutable';
  END IF;
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'an approved payroll period is locked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_period_locked';
  END IF;
  IF NEW.status = 'approved' THEN
    IF OLD.status <> 'in_review' THEN
      RAISE EXCEPTION 'a payroll period is approved after review'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'payroll_period_not_in_review';
    END IF;
    IF EXISTS (SELECT 1 FROM public.branch b
                WHERE b.tenant_id = NEW.tenant_id AND b.status = 'active'
                  AND NOT coalesce(public.app_branch_allowed(b.id), false)) THEN
      RAISE EXCEPTION 'only someone holding every branch approves a payroll period'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payroll_period_approve_scope';
    END IF;
    IF EXISTS (SELECT 1 FROM public.pay_statement s
                WHERE s.tenant_id = NEW.tenant_id AND s.period_id = NEW.id AND s.status = 'draft') THEN
      RAISE EXCEPTION 'a statement of this period is still a draft'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'payroll_period_draft_statements';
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
REVOKE ALL ON FUNCTION payroll_period_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER payroll_period_guard BEFORE INSERT OR UPDATE ON payroll_period
  FOR EACH ROW EXECUTE FUNCTION payroll_period_guard();
--> statement-breakpoint

-- ===== 3. pay_rate (#141) ======================================================================
ALTER TABLE pay_rate ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pay_rate FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON pay_rate
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- Teachers read their own rates at their branches, read-only (#141 AC4).
CREATE POLICY restricted_pay_select ON pay_rate AS RESTRICTIVE FOR SELECT
  USING (app_can_read_pay(branch_id, teacher_id));
--> statement-breakpoint
CREATE POLICY restricted_pay_insert ON pay_rate AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_pay(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_pay_update ON pay_rate AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_pay(branch_id)) WITH CHECK (app_can_write_pay(branch_id));
--> statement-breakpoint
-- A rate any line uses cannot be deleted (pay_statement_line_pay_rate_fk).
CREATE POLICY restricted_pay_delete ON pay_rate AS RESTRICTIVE FOR DELETE
  USING (app_can_write_pay(branch_id));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON pay_rate TO iem_app;
--> statement-breakpoint
GRANT UPDATE (unit, amount_vnd, effective_from, version, updated_at) ON pay_rate TO iem_app;
--> statement-breakpoint
CREATE TRIGGER pay_rate_touch_updated_at BEFORE UPDATE ON pay_rate
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: created_by the user; the teacher teaches at the rate's branch (23514
-- pay_rate_teacher_branch, teacher_branch, readable tenant-wide; checked on insert only, as
-- class_guard: a teacher who later leaves the branch keeps their rates and pay history). Update:
-- teacher, branch, course and level never change
-- (pay_rate_immutable: add a new rate instead); unit, amount and start day change only while no
-- line of an approved statement uses the rate (pay_rate_locked). The UPDATE holds the rate's row
-- lock before this body runs and pay_statement_guard locks the rates of a statement FOR SHARE
-- before its checks, so an approval and a correction of one of its rates run one after the other.
-- The writer reads every line and statement of the rate's branch (same branch: foreign keys).
CREATE FUNCTION pay_rate_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Another center's row is left to row security (its WITH CHECK runs after this trigger), and
    -- a teacher id that is not a teacher of the center to pay_rate_teacher_fk.
    IF NEW.tenant_id = public.app_current_tenant_id()
       AND EXISTS (SELECT 1 FROM public.teacher t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.teacher_id)
       AND NOT EXISTS (SELECT 1 FROM public.teacher_branch tb
                    WHERE tb.tenant_id = NEW.tenant_id AND tb.teacher_id = NEW.teacher_id
                      AND tb.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'the teacher does not teach at this branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_rate_teacher_branch';
    END IF;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.teacher_id, NEW.course_id, NEW.level, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.teacher_id, OLD.course_id, OLD.level,
                       OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a pay rate''s teacher, branch, course and level never change; add a new rate'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_rate_immutable';
  END IF;
  IF (NEW.unit, NEW.amount_vnd, NEW.effective_from) IS DISTINCT FROM (OLD.unit, OLD.amount_vnd, OLD.effective_from)
     AND EXISTS (SELECT 1 FROM public.pay_statement_line l
                   JOIN public.pay_statement s ON s.tenant_id = l.tenant_id AND s.id = l.statement_id
                  WHERE l.tenant_id = OLD.tenant_id AND l.pay_rate_id = OLD.id AND s.status <> 'draft') THEN
    RAISE EXCEPTION 'an approved statement uses this rate; add a new rate from a later day instead'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_rate_locked';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pay_rate_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER pay_rate_guard BEFORE INSERT OR UPDATE ON pay_rate
  FOR EACH ROW EXECUTE FUNCTION pay_rate_guard();
--> statement-breakpoint

-- ===== 4. pay_statement (#142, #143) ===========================================================
ALTER TABLE pay_statement ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pay_statement FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON pay_statement
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- A teacher's own approved statements at branches no longer in their list (defaults row 210,
-- architecture.md §5 decided by #116), for the owner role only: the app role never gets a
-- branchless permissive policy (tests/db/branch-isolation.test.ts); the teacher reaches these rows
-- only through the definers app_my_pay_statements / app_my_pay_statement_lines (section 7), which
-- return the caller's own rows only. Read only; listed in BRANCHLESS_PERMISSIVE_POLICIES
-- (tests/db/catalog.ts).
CREATE POLICY pay_statement_own_select ON pay_statement FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND status = 'approved' AND app_can_read_own_pay(teacher_id));
--> statement-breakpoint
-- Teachers: own and approved only (#142 AC6, #143 AC3); through the app role at their branches
-- (the branch policy), through section 7's definers at any branch. Everyone else: the pay readers
-- of the branch, drafts included.
CREATE POLICY restricted_pay_select ON pay_statement AS RESTRICTIVE FOR SELECT
  USING ((status = 'approved' AND app_can_read_own_pay(teacher_id))
         OR (app_current_role() IS DISTINCT FROM 'teacher' AND app_can_read_pay(branch_id, teacher_id)));
--> statement-breakpoint
CREATE POLICY restricted_pay_insert ON pay_statement AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_pay(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_pay_update ON pay_statement AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_pay(branch_id)) WITH CHECK (app_can_write_pay(branch_id));
--> statement-breakpoint
-- A draft may be discarded (its lines go with it); an approved statement never.
CREATE POLICY restricted_pay_delete ON pay_statement AS RESTRICTIVE FOR DELETE
  USING (app_can_write_pay(branch_id) AND status = 'draft');
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON pay_statement TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, version, updated_at) ON pay_statement TO iem_app;
--> statement-breakpoint
CREATE TRIGGER pay_statement_touch_updated_at BEFORE UPDATE ON pay_statement
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: draft, created_by the user, into a period that is not approved (55000
-- pay_statement_period_locked; the period is locked FOR SHARE). Update: branch, period and teacher
-- never change (pay_statement_immutable); an approved statement is locked (pay_statement_locked);
-- draft -> approved (by the write roles of the branch, the update policy) refuses a session line
-- with no rate (23514 pay_statement_unpriced, #142 AC2) and a line whose rate was changed after it
-- was built or does not apply on the session's day (23514 pay_statement_rate_stale: rebuild
-- first), and a session line whose session is no longer taught, no longer taught by the
-- statement's teacher (teacher or substitute) or no longer on a day of the period (23514
-- pay_statement_session_stale, also when an hourly line's minutes no longer match the session's
-- length: rebuild first); it locks the period, the rates and the sessions
-- FOR SHARE first, in that order. Stamps approved_by / approved_at.
-- Delete: drafts only (also the delete policy); a cascade from tenant offboarding is not checked
-- (pg_trigger_depth() > 1). INVOKER: the writer reads every line, rate and session of the
-- statement's branch.
CREATE FUNCTION pay_statement_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_period text;
  v_tz text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- A cascade (tenant offboarding) runs inside the foreign key's trigger: not checked.
    IF pg_catalog.pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'an approved pay statement is locked'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_locked';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'draft';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    SELECT p.status INTO v_period FROM public.payroll_period p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id
       FOR SHARE;
    IF FOUND AND v_period = 'approved' THEN
      RAISE EXCEPTION 'the payroll period is approved; add corrections to a later period'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'pay_statement_period_locked';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.period_id, NEW.teacher_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.period_id, OLD.teacher_id, OLD.created_by,
                       OLD.created_at) THEN
    RAISE EXCEPTION 'a pay statement''s branch, period and teacher never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_immutable';
  END IF;
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'an approved pay statement is locked'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_locked';
  END IF;
  IF NEW.status = 'approved' THEN
    SELECT p.status INTO v_period FROM public.payroll_period p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id
       FOR SHARE;
    IF FOUND AND v_period = 'approved' THEN
      RAISE EXCEPTION 'the payroll period is approved'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'pay_statement_period_locked';
    END IF;
    PERFORM 1 FROM public.pay_rate r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.id IN (SELECT l.pay_rate_id FROM public.pay_statement_line l
                     WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id AND l.pay_rate_id IS NOT NULL)
     ORDER BY r.id
       FOR SHARE OF r;
    -- Then the sessions of its session lines (after the pay rows: session writers never lock pay
    -- rows, so the order cannot cycle). A row lock needs the class_session UPDATE policy
    -- (planners), so it holds for the owner; for accountants and HR row security leaves the rows
    -- unlocked and a session change committed during the approval counts as a change after it
    -- (architecture.md §5, follow-ups of 0087). The check below reads them either way.
    PERFORM 1 FROM public.class_session cs
     WHERE cs.tenant_id = NEW.tenant_id
       AND cs.id IN (SELECT l.class_session_id FROM public.pay_statement_line l
                      WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id AND l.kind = 'session')
     ORDER BY cs.id
       FOR SHARE OF cs;
    IF EXISTS (SELECT 1 FROM public.pay_statement_line l
                WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id
                  AND l.kind = 'session' AND l.amount_vnd IS NULL) THEN
      RAISE EXCEPTION 'a session on this statement has no pay rate'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_unpriced';
    END IF;
    SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = NEW.tenant_id;
    IF EXISTS (SELECT 1 FROM public.pay_statement_line l
                 JOIN public.pay_rate r ON r.tenant_id = l.tenant_id AND r.id = l.pay_rate_id
                 JOIN public.class_session cs ON cs.tenant_id = l.tenant_id AND cs.id = l.class_session_id
                WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id
                  AND ((r.unit, r.amount_vnd) IS DISTINCT FROM (l.unit, l.rate_vnd)
                       OR r.effective_from > (cs.starts_at AT TIME ZONE coalesce(v_tz, 'Asia/Ho_Chi_Minh'))::date)) THEN
      RAISE EXCEPTION 'a pay rate on this statement changed since it was calculated; calculate it again'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_rate_stale';
    END IF;
    -- Each session line's session as the line guard checked it on insert: still taught, still
    -- taught by the statement's teacher (as teacher or substitute, defaults row 40), still on a
    -- day of the period, and for an hourly line still as many minutes long as the line pays. A
    -- session the caller cannot read counts as changed (fails closed).
    IF EXISTS (SELECT 1 FROM public.pay_statement_line l
                 JOIN public.payroll_period p ON p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id
                 LEFT JOIN public.class_session cs ON cs.tenant_id = l.tenant_id AND cs.id = l.class_session_id
                WHERE l.tenant_id = NEW.tenant_id AND l.statement_id = NEW.id AND l.kind = 'session'
                  AND (cs.id IS NULL
                       OR cs.status <> 'taught'
                       OR coalesce(cs.substitute_teacher_id, cs.teacher_id) IS DISTINCT FROM NEW.teacher_id
                       OR (cs.starts_at AT TIME ZONE coalesce(v_tz, 'Asia/Ho_Chi_Minh'))::date
                          NOT BETWEEN p.starts_on AND p.ends_on
                       OR (l.unit = 'per_hour'
                           AND l.quantity IS DISTINCT FROM
                               pg_catalog.floor((EXTRACT(EPOCH FROM cs.ends_at) - EXTRACT(EPOCH FROM cs.starts_at)) / 60)::integer))) THEN
      RAISE EXCEPTION 'a session on this statement changed since it was calculated; calculate it again'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_session_stale';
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
REVOKE ALL ON FUNCTION pay_statement_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER pay_statement_guard BEFORE INSERT OR UPDATE OR DELETE ON pay_statement
  FOR EACH ROW EXECUTE FUNCTION pay_statement_guard();
--> statement-breakpoint

-- ===== 5. pay_statement_line (#142, #143; #116 AC5) ============================================
ALTER TABLE pay_statement_line ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pay_statement_line FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON pay_statement_line
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- The lines of a teacher's own approved statements at branches no longer in their list (as
-- pay_statement_own_select, owner role only; the subquery reads pay_statement under its own
-- policies, which never read pay_statement_line, so there is no recursion).
CREATE POLICY pay_statement_line_own_select ON pay_statement_line FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_can_read_own_pay(teacher_id)
         AND EXISTS (SELECT 1 FROM pay_statement s
                      WHERE s.tenant_id = pay_statement_line.tenant_id AND s.id = pay_statement_line.statement_id
                        AND s.status = 'approved'));
--> statement-breakpoint
-- Branch managers: the lines of their branches (#142 AC6); teachers: own lines of approved
-- statements only.
CREATE POLICY restricted_pay_select ON pay_statement_line AS RESTRICTIVE FOR SELECT
  USING ((app_can_read_own_pay(teacher_id)
          AND EXISTS (SELECT 1 FROM pay_statement s
                       WHERE s.tenant_id = pay_statement_line.tenant_id AND s.id = pay_statement_line.statement_id
                         AND s.status = 'approved'))
         OR (app_current_role() IS DISTINCT FROM 'teacher' AND app_can_read_pay(branch_id, teacher_id)));
--> statement-breakpoint
CREATE POLICY restricted_pay_insert ON pay_statement_line AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_pay(branch_id));
--> statement-breakpoint
-- Lines are never updated (no UPDATE grant either).
CREATE POLICY pay_statement_line_no_update ON pay_statement_line AS RESTRICTIVE FOR UPDATE
  USING (false) WITH CHECK (false);
--> statement-breakpoint
-- Lines of a draft only (rebuilding a draft, removing an adjustment); never of an approved
-- statement.
CREATE POLICY restricted_pay_delete ON pay_statement_line AS RESTRICTIVE FOR DELETE
  USING (app_can_write_pay(branch_id)
         AND EXISTS (SELECT 1 FROM pay_statement s
                      WHERE s.tenant_id = pay_statement_line.tenant_id AND s.id = pay_statement_line.statement_id
                        AND s.status = 'draft'));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON pay_statement_line TO iem_app;
--> statement-breakpoint
-- Insert (into a draft only, 23514 pay_statement_line_locked; the statement is locked FOR SHARE,
-- so an approval and a new line run one after the other; and not while the period is approved,
-- 55000 pay_statement_period_locked, the period locked FOR SHARE after the statement): created_by
-- the user. A session line needs a taught session (pay_statement_line_untaught, defaults row 8;
-- cancelled and untaught sessions are not paid, #142 AC4) taught by the statement's teacher, as
-- teacher or substitute (pay_statement_line_teacher, defaults row 40), on a day of the period in
-- the tenant's time zone (pay_statement_line_period); an hourly line's quantity is the session's
-- whole minutes, seconds dropped (pay_statement_line_minutes); a per-session line's is 1 (shape
-- check). A rate must be copied as it is (pay_statement_line_rate_mismatch) and apply on the
-- session's day (pay_statement_line_rate_not_effective). An hourly line's amount is
-- app_round_vnd(quantity x rate, 60, the center's rounding rule)
-- (pay_statement_line_amount_rounding, defaults row 33; read when the line is added: a draft built
-- before the rule changed keeps its amounts until it is rebuilt); a per-session line's is its rate
-- (shape check); an adjustment names no session (shape check). A correction
-- (corrects_line_id) names a line of an approved statement of an earlier period
-- (pay_statement_line_correction, #116 AC5). Same branch and teacher throughout: foreign keys.
-- Update: never (pay_statement_line_immutable). Delete: drafts only (pay_statement_line_locked;
-- the statement is locked FOR SHARE, so a line cannot leave a statement being approved); a
-- cascade (a discarded draft's lines, tenant offboarding) is not checked (pg_trigger_depth() > 1).
-- Rows this guard cannot read are left to row-level security and the foreign keys.
CREATE FUNCTION pay_statement_line_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_status text;
  v_period uuid;
  v_from date;
  v_to date;
  v_tz text;
  v_session_status text;
  v_taught_by uuid;
  v_day date;
  v_minutes integer;
  v_period_status text;
  v_unit text;
  v_rate bigint;
  v_effective date;
  v_rate_owner_ok boolean := false;
  v_c_status text;
  v_c_from date;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'pay statement lines never change; remove the line from the draft and add it again'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- A cascade (a discarded draft's lines, tenant offboarding) runs inside the foreign key's
    -- trigger: not checked (row security does not apply to it either).
    IF pg_catalog.pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    SELECT s.status INTO v_status FROM public.pay_statement s
     WHERE s.tenant_id = OLD.tenant_id AND s.id = OLD.statement_id
       FOR SHARE;
    IF FOUND AND v_status <> 'draft' THEN
      RAISE EXCEPTION 'the lines of an approved pay statement never change'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_locked';
    END IF;
    RETURN OLD;
  END IF;
  NEW.created_by := public.app_current_user_id();
  NEW.created_at := pg_catalog.now();
  SELECT s.status, s.period_id INTO v_status, v_period FROM public.pay_statement s
   WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.statement_id
     FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'the pay statement is approved; add corrections to a later period'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_locked';
  END IF;
  -- The period after the statement (the order of pay_statement_guard): a draft left in an approved
  -- period (a closed branch's, architecture.md §5 follow-ups of 0087) takes no new lines.
  SELECT p.starts_on, p.ends_on, p.status INTO v_from, v_to, v_period_status FROM public.payroll_period p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = v_period
     FOR SHARE;
  IF FOUND AND v_period_status = 'approved' THEN
    RAISE EXCEPTION 'the payroll period is approved; add corrections to a later period'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'pay_statement_period_locked';
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = NEW.tenant_id;
  IF NEW.class_session_id IS NOT NULL THEN
    -- Minutes taught: the scheduled length, whole minutes, seconds dropped (floor; sessions are
    -- planned on whole minutes, so nothing is dropped in practice and pay never covers time that
    -- was not scheduled). The same expression in pay_statement_guard; the builder computes
    -- Math.floor((endsAt - startsAt) / 60000).
    SELECT cs.status, coalesce(cs.substitute_teacher_id, cs.teacher_id),
           (cs.starts_at AT TIME ZONE coalesce(v_tz, 'Asia/Ho_Chi_Minh'))::date,
           pg_catalog.floor((EXTRACT(EPOCH FROM cs.ends_at) - EXTRACT(EPOCH FROM cs.starts_at)) / 60)::integer
      INTO v_session_status, v_taught_by, v_day, v_minutes
      FROM public.class_session cs
     WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.class_session_id;
    IF FOUND AND NEW.kind = 'session' THEN
      IF v_session_status <> 'taught' THEN
        RAISE EXCEPTION 'only taught sessions are paid'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_untaught';
      END IF;
      IF v_taught_by IS DISTINCT FROM NEW.teacher_id THEN
        RAISE EXCEPTION 'the session was taught by another teacher'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_teacher';
      END IF;
      IF v_day < v_from OR v_day > v_to THEN
        RAISE EXCEPTION 'the session is not in the statement''s payroll period'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_period';
      END IF;
    END IF;
  END IF;
  IF NEW.pay_rate_id IS NOT NULL THEN
    SELECT r.unit, r.amount_vnd, r.effective_from, (r.teacher_id = NEW.teacher_id AND r.branch_id = NEW.branch_id)
      INTO v_unit, v_rate, v_effective, v_rate_owner_ok
      FROM public.pay_rate r
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.pay_rate_id;
    IF FOUND THEN
      IF (v_unit, v_rate) IS DISTINCT FROM (NEW.unit, NEW.rate_vnd) THEN
        RAISE EXCEPTION 'a line copies its pay rate''s unit and amount'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_rate_mismatch';
      END IF;
      IF v_day IS NOT NULL AND v_effective > v_day THEN
        RAISE EXCEPTION 'the pay rate starts after the session'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_rate_not_effective';
      END IF;
    END IF;
  END IF;
  -- An hourly line pays the session's minutes (a per-session line's quantity is 1: shape check);
  -- checked after the rate, like the amount below (a rate of another teacher or branch is left to
  -- the foreign key). An unpriced session line (no rate, unit or amount) accepts any quantity in
  -- the shape check's range: approval refuses it (pay_statement_unpriced), so the statement must
  -- be rebuilt with a rate, which checks the quantity again, before it is paid.
  IF NEW.kind = 'session' AND NEW.unit = 'per_hour' AND v_rate_owner_ok AND v_session_status IS NOT NULL
     AND NEW.quantity IS DISTINCT FROM v_minutes THEN
    RAISE EXCEPTION 'an hourly line''s quantity is the session''s minutes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_minutes';
  END IF;
  -- An hourly line's amount is its minutes x the hourly rate / 60, rounded by the center's rule
  -- (defaults row 33, app_round_vnd; the same as roundVnd(quantity x rate, 60, rule) in
  -- TypeScript). A per-session line's amount is its rate (quantity 1,
  -- pay_statement_line_shape_check).
  -- A rate of another teacher or branch is left to pay_statement_line_pay_rate_fk.
  IF NEW.kind = 'session' AND NEW.unit = 'per_hour' AND NEW.quantity IS NOT NULL AND NEW.rate_vnd IS NOT NULL
     AND v_rate_owner_ok
     AND NEW.amount_vnd IS DISTINCT FROM public.app_round_vnd(NEW.quantity::numeric * NEW.rate_vnd, 60,
                                                              public.app_vnd_rounding_unit(),
                                                              public.app_vnd_rounding_mode()) THEN
    RAISE EXCEPTION 'an hourly line''s amount is its minutes times the rate over 60, rounded by the center''s rule'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_amount_rounding';
  END IF;
  IF NEW.corrects_line_id IS NOT NULL THEN
    SELECT s.status, p.starts_on INTO v_c_status, v_c_from
      FROM public.pay_statement_line l
      JOIN public.pay_statement s ON s.tenant_id = l.tenant_id AND s.id = l.statement_id
      JOIN public.payroll_period p ON p.tenant_id = s.tenant_id AND p.id = s.period_id
     WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.corrects_line_id;
    IF FOUND AND (v_c_status <> 'approved' OR v_c_from >= v_from) THEN
      RAISE EXCEPTION 'a correction names a line of an approved statement of an earlier period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'pay_statement_line_correction';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pay_statement_line_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER pay_statement_line_guard BEFORE INSERT OR UPDATE OR DELETE ON pay_statement_line
  FOR EACH ROW EXECUTE FUNCTION pay_statement_line_guard();
--> statement-breakpoint

-- ===== 6. waiting_list_entry (spec 03 "Opening new classes") ===================================
ALTER TABLE waiting_list_entry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE waiting_list_entry FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON waiting_list_entry
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_student_records ON waiting_list_entry AS RESTRICTIVE FOR SELECT
  USING (app_can_see_student_records());
--> statement-breakpoint
CREATE POLICY student_records_insert ON waiting_list_entry AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_student_records());
--> statement-breakpoint
CREATE POLICY student_records_update ON waiting_list_entry AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_student_records()) WITH CHECK (app_can_write_student_records());
--> statement-breakpoint
CREATE POLICY student_records_delete ON waiting_list_entry AS RESTRICTIVE FOR DELETE
  USING (app_can_write_student_records());
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON waiting_list_entry TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, note, version, updated_at) ON waiting_list_entry TO iem_app;
--> statement-breakpoint
CREATE TRIGGER waiting_list_entry_touch_updated_at BEFORE UPDATE ON waiting_list_entry
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
-- Insert: waiting, added_by the user, added_at now; the student must be one the caller can read
-- (42501 waiting_list_entry_student_hidden: the foreign key alone would accept any student id of
-- the center). Update: class, student and who added it never change
-- (waiting_list_entry_immutable); status_changed_at is stamped when the status changes.
CREATE FUNCTION waiting_list_entry_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.student s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id) THEN
      RAISE EXCEPTION 'the student is not one of your students'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'waiting_list_entry_student_hidden';
    END IF;
    NEW.status := 'waiting';
    NEW.status_changed_at := NULL;
    NEW.added_by := public.app_current_user_id();
    NEW.added_at := pg_catalog.now();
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
    NEW.status_changed_at := pg_catalog.now();
  ELSE
    NEW.status_changed_at := OLD.status_changed_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION waiting_list_entry_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER waiting_list_entry_guard BEFORE INSERT OR UPDATE ON waiting_list_entry
  FOR EACH ROW EXECUTE FUNCTION waiting_list_entry_guard();

--> statement-breakpoint

-- ===== 7. A teacher's own approved pay, at every branch (#143 AC3; defaults row 210) ============
-- SECURITY DEFINER (owner role, pinned search_path, EXECUTE for the app role only): the owner role
-- reaches the teacher's own approved statements and lines at branches no longer in their list
-- through pay_statement_own_select / pay_statement_line_own_select; the restrictive policies still
-- apply (approved and own for a teacher). Refused (42501 pay_own_teacher_only) unless the caller
-- is a signed-in teacher with an active profile linked to the login. Both return only rows of
-- that profile: never another teacher's, never a draft. Figures are as stored (no rounding here).
--
-- app_my_pay_statements(): one row per approved statement of the teacher, newest period first,
-- with the period's dates, the branch, the number of lines and their total (may be negative).
CREATE FUNCTION app_my_pay_statements()
  RETURNS TABLE (statement_id uuid, period_id uuid, starts_on date, ends_on date, branch_id uuid,
                 approved_at timestamptz, line_count integer, total_vnd bigint)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_teacher uuid := public.app_current_teacher_id();
BEGIN
  IF v_teacher IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'only a signed-in teacher reads their own pay'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pay_own_teacher_only';
  END IF;
  RETURN QUERY
    SELECT s.id, s.period_id, p.starts_on, p.ends_on, s.branch_id, s.approved_at,
           (SELECT pg_catalog.count(*)::integer FROM public.pay_statement_line l
             WHERE l.tenant_id = s.tenant_id AND l.statement_id = s.id),
           (SELECT coalesce(pg_catalog.sum(l.amount_vnd), 0)::bigint FROM public.pay_statement_line l
             WHERE l.tenant_id = s.tenant_id AND l.statement_id = s.id)
      FROM public.pay_statement s
      JOIN public.payroll_period p ON p.tenant_id = s.tenant_id AND p.id = s.period_id
     WHERE s.tenant_id = public.app_current_tenant_id() AND s.teacher_id = v_teacher AND s.status = 'approved'
     ORDER BY p.starts_on DESC, s.branch_id, s.id;
END
$$;
--> statement-breakpoint
-- app_my_pay_statement_lines(period): the lines of the teacher's approved statements of one
-- period, every branch, by branch then time added.
CREATE FUNCTION app_my_pay_statement_lines(p_period_id uuid)
  RETURNS TABLE (line_id uuid, statement_id uuid, branch_id uuid, kind text, class_session_id uuid,
                 unit text, quantity integer, rate_vnd bigint, amount_vnd bigint, corrects_line_id uuid,
                 note text, created_at timestamptz)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_teacher uuid := public.app_current_teacher_id();
BEGIN
  IF v_teacher IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'only a signed-in teacher reads their own pay'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'pay_own_teacher_only';
  END IF;
  RETURN QUERY
    SELECT l.id, l.statement_id, l.branch_id, l.kind, l.class_session_id, l.unit, l.quantity, l.rate_vnd,
           l.amount_vnd, l.corrects_line_id, l.note, l.created_at
      FROM public.pay_statement s
      JOIN public.pay_statement_line l ON l.tenant_id = s.tenant_id AND l.statement_id = s.id
     WHERE s.tenant_id = public.app_current_tenant_id() AND s.period_id = p_period_id
       AND s.teacher_id = v_teacher AND s.status = 'approved' AND l.teacher_id = v_teacher
     ORDER BY l.branch_id, l.created_at, l.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_my_pay_statements(), app_my_pay_statement_lines(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_my_pay_statements(), app_my_pay_statement_lines(uuid) TO iem_app;
