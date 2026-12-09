CREATE TABLE "makeup_credit_withheld" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"missed_class_session_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"held_count" integer,
	"max_held" integer,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "makeup_credit_withheld_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "makeup_credit_withheld_tenant_enrolment_session_key" UNIQUE("tenant_id","enrolment_id","missed_class_session_id"),
	CONSTRAINT "makeup_credit_withheld_reason_check" CHECK ("makeup_credit_withheld"."reason" in ('disabled', 'limit_reached')),
	CONSTRAINT "makeup_credit_withheld_limit_check" CHECK (("makeup_credit_withheld"."reason" = 'limit_reached') = ("makeup_credit_withheld"."max_held" is not null)
          and ("makeup_credit_withheld"."max_held" is null) = ("makeup_credit_withheld"."held_count" is null)
          and ("makeup_credit_withheld"."max_held" is null or ("makeup_credit_withheld"."max_held" >= 1 and "makeup_credit_withheld"."held_count" >= "makeup_credit_withheld"."max_held")))
);
--> statement-breakpoint
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_tenant_enrolment_session_key";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_status_check";--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "makeup_credit_withheld" ADD CONSTRAINT "makeup_credit_withheld_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit_withheld" ADD CONSTRAINT "makeup_credit_withheld_enrolment_fk" FOREIGN KEY ("tenant_id","enrolment_id","branch_id","student_id") REFERENCES "public"."enrolment"("tenant_id","id","branch_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_credit_withheld" ADD CONSTRAINT "makeup_credit_withheld_missed_session_fk" FOREIGN KEY ("tenant_id","missed_class_session_id","branch_id") REFERENCES "public"."class_session"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "makeup_credit_withheld_tenant_student_idx" ON "makeup_credit_withheld" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE INDEX "makeup_credit_withheld_tenant_missed_session_idx" ON "makeup_credit_withheld" USING btree ("tenant_id","missed_class_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "makeup_credit_tenant_enrolment_session_live_key" ON "makeup_credit" USING btree ("tenant_id","enrolment_id","missed_class_session_id") WHERE "makeup_credit"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "makeup_credit_tenant_available_expires_idx" ON "makeup_credit" USING btree ("tenant_id","expires_at") WHERE "makeup_credit"."status" = 'available' and "makeup_credit"."expires_at" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled'));--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_cancelled_check" CHECK (("makeup_credit"."status" = 'cancelled') = ("makeup_credit"."cancelled_at" is not null));--> statement-breakpoint
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_status_check" CHECK ("makeup_credit"."status" in ('available', 'scheduled', 'used', 'expired', 'cancelled'));--> statement-breakpoint

-- ===== #125 hand-written part ==================================================================
-- Make-up credits from excused absences (issue #125, slice B; spec 01 "Make-up lessons"; defaults
-- rows 5, 162, 163 and 194-198; architecture.md §4 "Migrated: make-up credits from attendance
-- (#125)"). Above: generated by drizzle-kit from src/db/schema.ts (makeup_credit_withheld with its
-- keys, checks and indexes; makeup_credit.cancelled_at with makeup_credit_cancelled_check and the
-- `cancelled` status; the unique key on (tenant, enrolment, missed session) becomes a partial
-- unique index over live credits, so a credit cancelled when its mark was corrected stays as
-- history and the mark can earn a new one; the audit action list = 0079's plus the five
-- makeup_credit.* actions). Below: hand-written. Journal idx 68 (`when` 1796780000000), tag
-- 0082_makeup_credits, after 0079_promotions (snapshot chained after 0079's; written as 0078
-- before 0079 merged, renumbered; 0080 and 0081 are held by other branches). A migration that lands after this one and changes the audit
-- action list or app_audit_action_category rechains after it, as a union of both.
-- app_can_read_audit_category is 0079's, unchanged here.
--
-- In short:
-- 1. Settings readers for makeup.credit_for_excused, makeup.credit_valid_days and
--    makeup.max_credits_held (registered db: "sql"), and app_makeup_credit_expires_at(session).
-- 2. The lifecycle gains `cancelled` (available -> cancelled only, set only by the system inside
--    a definer: attendance_makeup_credit_guard). makeup_credit_guard is 0063's plus that rule.
-- 3. attendance_makeup_credit_guard: a corrected mark cancels the AVAILABLE credit standing on it
--    (defaults row 163 as revised by #125) instead of refusing; a scheduled or used credit still
--    freezes the mark (23514 attendance_makeup_credit), and a delete is still refused while any
--    live credit stands on the mark.
-- 4. app_makeup_credit_sync_marks(session, students) (SECURITY DEFINER): called by
--    saveAttendance in its savepoint after the marks are written; creates the excused credits (or
--    records why not in makeup_credit_withheld) and reports the credits the save cancelled.
-- 5. app_makeup_credit_expire_due(): the daily job's step, as the system actor (available
--    credits only; a booked make-up is honoured, defaults row 196).
-- 6. makeup_credit_withheld row security and grants (SELECT for the student-records roles and
--    the system actor; written only by the system inside a definer; no DELETE).
-- 7. Audit categories: 0079's function plus the five makeup_credit.* actions (tuition family).
-- No backfill: excused marks saved before this migration earn no credit (they keep counting as
-- not used, defaults row 29); credits start with the first save after deployment.
--
-- Rollback: drizzle/down/0082_makeup_credits.sql. It refuses while audit_log holds a
-- makeup_credit.* entry or a credit is `cancelled` (student-care history is never deleted by a
-- rollback; withheld decisions are also audit entries, so the table's rows alone do not block),
-- then restores 0063's functions and key and 0079's audit list and category function verbatim.

-- ===== 1. Settings readers and the expiry =====================================================
-- JSON values written through the settings screen (ADR 0013); registered in
-- src/lib/settings/registry.ts with db: "sql". A stored value the registry would refuse raises
-- 22023 (invalid_parameter_value), like the other readers: the attendance save then fails loudly
-- instead of applying a wrong policy. EXECUTE for iem_app: settings hold no restricted figure.
CREATE FUNCTION app_makeup_credit_for_excused() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'makeup.credit_for_excused';
  IF v_value IS NULL THEN
    RETURN true;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RAISE EXCEPTION 'tenant setting makeup.credit_for_excused must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
-- Days a credit stays usable; NULL (no row, or JSON null) = never expires.
CREATE FUNCTION app_makeup_credit_valid_days() RETURNS integer
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'makeup.credit_valid_days';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN NULL;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'number'
     OR (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric)
     OR (v_value #>> '{}')::numeric NOT BETWEEN 1 AND 730 THEN
    RAISE EXCEPTION 'tenant setting makeup.credit_valid_days must be a whole number from 1 to 730'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN ((v_value #>> '{}')::numeric)::integer;
END
$$;
--> statement-breakpoint
-- Most unused (available or scheduled) credits an enrolment holds; NULL = no limit.
CREATE FUNCTION app_makeup_max_credits_held() RETURNS integer
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'makeup.max_credits_held';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN NULL;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'number'
     OR (v_value #>> '{}')::numeric <> trunc((v_value #>> '{}')::numeric)
     OR (v_value #>> '{}')::numeric NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'tenant setting makeup.max_credits_held must be a whole number from 1 to 50'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN ((v_value #>> '{}')::numeric)::integer;
END
$$;
--> statement-breakpoint
-- When a credit for this missed session stops being usable (defaults row 194): usable through the
-- local day (session's local date + makeup.credit_valid_days), so it expires at the start of the
-- next local day in the tenant's time zone. NULL when the setting is empty (never expires) or the
-- session is not visible to the caller. The profile shows "valid until" = that local date
-- ((expires_at AT TIME ZONE tz)::date - 1). Invoker: the definer below (as the system actor) and
-- the exception grant (owner, branch manager) both see the session.
CREATE FUNCTION app_makeup_credit_expires_at(p_class_session_id uuid) RETURNS timestamptz
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_days integer := public.app_makeup_credit_valid_days();
  v_out timestamptz;
BEGIN
  IF v_days IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT ((((s.starts_at AT TIME ZONE t.time_zone)::date + v_days + 1)::timestamp) AT TIME ZONE t.time_zone)
    INTO v_out
    FROM public.class_session s
    JOIN public.tenant t ON t.id = s.tenant_id
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id;
  RETURN v_out;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_credit_for_excused(), app_makeup_credit_valid_days(),
  app_makeup_max_credits_held(), app_makeup_credit_expires_at(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_credit_for_excused(), app_makeup_credit_valid_days(),
  app_makeup_max_credits_held(), app_makeup_credit_expires_at(uuid) TO iem_app;
--> statement-breakpoint

-- ===== 2. Lifecycle: `cancelled` ==============================================================
-- 0063's moves plus available -> cancelled. cancelled is final.
CREATE OR REPLACE FUNCTION app_makeup_credit_transition_ok(p_from text, p_to text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce((p_from, p_to) IN (('available', 'scheduled'), ('available', 'expired'),
                                           ('scheduled', 'used'), ('scheduled', 'available'),
                                           ('scheduled', 'expired'), ('scheduled', 'scheduled'),
                                           ('available', 'available'), ('available', 'cancelled')), false) $$;
--> statement-breakpoint
-- 0063's guard with: cancelled is final like used and expired (23514 makeup_credit_final); only
-- the system actor inside a definer cancels (42501 makeup_credit_role: the owner, managers and
-- sales never do; a manager who wants to withdraw a credit expires it, which counts the session);
-- cancelled_at stamped, and cleared for every other status.
CREATE OR REPLACE FUNCTION makeup_credit_guard() RETURNS trigger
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
  IF OLD.status IN ('used', 'expired', 'cancelled') THEN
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
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    IF NEW.status = 'expired' THEN
      NEW.expired_at := pg_catalog.now();
    ELSE
      NEW.cancelled_at := pg_catalog.now();
    END IF;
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
  IF NEW.status <> 'cancelled' THEN
    NEW.cancelled_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- ===== 3. A corrected mark cancels its available credit =======================================
-- attendance_makeup_credit_guard (BEFORE UPDATE OF status, BEFORE DELETE on attendance; trigger
-- unchanged, function replaced). 0063 refused any change of a mark with a live credit (defaults
-- row 163). #125 creates credits at the moment attendance is saved, so a teacher who corrects a
-- mark in their window (a child marked excused from a parent's report turns up late) would be
-- refused for a credit nobody has touched. Now:
-- * UPDATE that changes the status: a `scheduled` or `used` credit on (tenant, session, student)
--   still refuses (23514 attendance_makeup_credit: the make-up is unbooked first, #126); otherwise
--   every `available` credit there is set `cancelled` (an excused credit when the mark leaves
--   excused, an exception when it leaves absent). The mark then counts as it now says (present,
--   late and absent count as used; excused earns a new credit through
--   app_makeup_credit_sync_marks, which the partial unique index allows).
-- * DELETE (not at trigger depth > 1, see 0063): refused while an available, scheduled or used
--   credit stands on the mark, as in 0063 (no app path deletes marks).
-- The update runs as the `system` actor inside this definer (the caller may be a teacher, who
-- has no write on makeup_credit; makeup_credit_guard lets only the system inside a definer cancel):
-- the four context settings are switched for that one statement (tenant unchanged, branch list =
-- the mark's branch, where the credit is: same branch by makeup_credit_missed_session_fk) and put
-- back. Precedent: 0027's lesson-report relink. A failure aborts the statement and its
-- (sub)transaction, which also undoes the settings. Same advisory lock as makeup_credit_missed.
-- Nothing is returned to the caller here; app_makeup_credit_sync_marks reports the cancellations.
CREATE OR REPLACE FUNCTION attendance_makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_actor text;
  v_user text;
  v_role text;
  v_branches text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  -- pg_trigger_depth() > 1 stands in for "a cascade from the tenant's deletion" (0063).
  IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'makeup_mark:' || OLD.tenant_id::text || ':' || OLD.class_session_id::text || ':' || OLD.student_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.makeup_credit m
              WHERE m.tenant_id = OLD.tenant_id AND m.missed_class_session_id = OLD.class_session_id
                AND m.student_id = OLD.student_id
                AND m.status IN (CASE WHEN TG_OP = 'DELETE' THEN 'available' ELSE 'scheduled' END, 'scheduled', 'used')) THEN
    RAISE EXCEPTION 'this mark has a make-up credit that is booked or used; unbook it before changing the mark'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_makeup_credit';
  END IF;
  IF TG_OP = 'UPDATE'
     AND EXISTS (SELECT 1 FROM public.makeup_credit m
                  WHERE m.tenant_id = OLD.tenant_id AND m.missed_class_session_id = OLD.class_session_id
                    AND m.student_id = OLD.student_id AND m.status = 'available') THEN
    v_actor := current_setting('app.actor_type', true);
    v_user := current_setting('app.user_id', true);
    v_role := current_setting('app.role', true);
    v_branches := current_setting('app.branch_ids', true);
    PERFORM pg_catalog.set_config('app.actor_type', 'system', true),
            pg_catalog.set_config('app.user_id', '', true),
            pg_catalog.set_config('app.role', '', true),
            pg_catalog.set_config('app.branch_ids', OLD.branch_id::text, true);
    UPDATE public.makeup_credit m
       SET status = 'cancelled', version = m.version + 1
     WHERE m.tenant_id = OLD.tenant_id AND m.missed_class_session_id = OLD.class_session_id
       AND m.student_id = OLD.student_id AND m.status = 'available';
    PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
            pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
            pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
            pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint

-- ===== 4. Credits from saved attendance ========================================================
-- app_makeup_credit_sync_marks(session, students) (#125 AC1, AC2; defaults rows 5, 195):
-- saveAttendance calls it in its savepoint, after inserting and correcting the marks, with the
-- students whose mark it inserted or changed (any status). Caller: a `user` who may write this
-- session's marks: the owner or a branch manager of its branch, or the teacher inside their
-- window (app_attendance_teacher_may_write); else 42501 makeup_credit_sync_role (also for a
-- session the caller cannot see). A cancelled session returns nothing.
-- For each listed student whose mark on the session is now `excused` (in student id order):
-- * `not_eligible`: the mark's place has no enrolment, or the enrolment is at another branch than
--   the session (a credit lives at the enrolment's branch and names a session of that branch).
-- * `existing`: a live (not cancelled) credit already stands on (enrolment, session).
-- * `withheld`: makeup.credit_for_excused is off (reason `disabled`), or the enrolment already
--   holds makeup.max_credits_held unused (available or scheduled) credits of any kind (reason
--   `limit_reached`, with the count and limit). The decision is stored in makeup_credit_withheld
--   (one row per enrolment and session, replaced by the latest decision).
-- * `created`: an `excused` credit, `available`, expires_at = app_makeup_credit_expires_at.
-- And for each listed student, every credit on this session that a correction of this
-- transaction cancelled (cancelled_at = now(), the transaction's start: the save's own
-- corrections, attendance_makeup_credit_guard) is returned as `cancelled`.
-- The decision is taken only when a mark is inserted or changed: re-saving an unchanged excused
-- mark (or a mark saved before 0082) never creates a credit. The limit is counted under an
-- advisory lock per enrolment ('makeup_enrolment:' || tenant || ':' || enrolment), so two saves
-- of different sessions cannot both pass it. Exception grants do not take it: they ignore the
-- limit (defaults row 197).
-- SECURITY DEFINER: the credit and the withheld row are written as the `system` actor (the four
-- context settings switched, branch list = the session's branch, and put back before returning),
-- because teachers save attendance and have no write on makeup_credit (0063 "#125 needs a
-- definer"). created_by is NULL (system); the audit entry names the user who saved. Returns per
-- row: ids, the outcome, the credit's kind and last usable local day (valid_until = expiry's local
-- date - 1; NULL = no expiry) and, for `withheld`, the reason code; never counts, limits or other
-- students' credits (a teacher calls it; the service shows none of it to teachers, it feeds the
-- audit entries).
CREATE FUNCTION app_makeup_credit_sync_marks(p_class_session_id uuid, p_student_ids uuid[])
  RETURNS TABLE (student_id uuid, enrolment_id uuid, attendance_id uuid, credit_id uuid, outcome text,
                 kind text, valid_until date, withheld_reason text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_actor text := current_setting('app.actor_type', true);
  v_user text := current_setting('app.user_id', true);
  v_branches text := current_setting('app.branch_ids', true);
  v_branch uuid;
  v_status text;
  v_on boolean;
  v_max integer;
  v_expires timestamptz;
  v_valid_until date;
  v_held integer;
  v_id uuid;
  r record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_role IS NULL
     OR v_role NOT IN ('owner', 'branch_manager', 'teacher') THEN
    RAISE EXCEPTION 'make-up credits follow attendance saved by the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_sync_role';
  END IF;
  -- The caller's own right to write this session's marks (their context, as the attendance policies).
  SELECT s.branch_id, s.status INTO v_branch, v_status
    FROM public.class_session s
   WHERE s.tenant_id = v_tenant AND s.id = p_class_session_id
     AND public.app_branch_allowed(s.branch_id)
     AND (v_role IN ('owner', 'branch_manager') OR public.app_attendance_teacher_may_write(s.id));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'make-up credits follow attendance saved by the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_sync_role';
  END IF;
  IF v_status = 'cancelled' OR p_student_ids IS NULL OR cardinality(p_student_ids) = 0 THEN
    RETURN;
  END IF;
  v_on := public.app_makeup_credit_for_excused();
  v_max := public.app_makeup_max_credits_held();
  v_expires := public.app_makeup_credit_expires_at(p_class_session_id);
  SELECT (v_expires AT TIME ZONE t.time_zone)::date - 1 INTO v_valid_until FROM public.tenant t WHERE t.id = v_tenant;

  PERFORM pg_catalog.set_config('app.actor_type', 'system', true),
          pg_catalog.set_config('app.user_id', '', true),
          pg_catalog.set_config('app.role', '', true),
          pg_catalog.set_config('app.branch_ids', v_branch::text, true);

  -- Credits this transaction's corrections cancelled (attendance_makeup_credit_guard).
  FOR r IN SELECT m.student_id AS sid, m.enrolment_id AS eid, a.id AS aid, m.id AS mid, m.kind AS mkind,
                  (m.expires_at AT TIME ZONE t.time_zone)::date - 1 AS until
             FROM public.makeup_credit m
             JOIN public.tenant t ON t.id = m.tenant_id
             LEFT JOIN public.attendance a ON a.tenant_id = m.tenant_id AND a.class_session_id = m.missed_class_session_id
                                          AND a.student_id = m.student_id
            WHERE m.tenant_id = v_tenant AND m.missed_class_session_id = p_class_session_id
              AND m.student_id = ANY (p_student_ids) AND m.status = 'cancelled'
              AND m.cancelled_at = pg_catalog.now()
            ORDER BY m.student_id, m.id LOOP
    student_id := r.sid; enrolment_id := r.eid; attendance_id := r.aid; credit_id := r.mid; outcome := 'cancelled';
    kind := r.mkind; valid_until := r.until; withheld_reason := NULL;
    RETURN NEXT;
  END LOOP;

  FOR r IN SELECT a.id AS aid, a.student_id AS sid, ce.enrolment_id AS eid, e.branch_id AS ebranch
             FROM public.attendance a
             JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
             LEFT JOIN public.enrolment e ON e.tenant_id = ce.tenant_id AND e.id = ce.enrolment_id
            WHERE a.tenant_id = v_tenant AND a.class_session_id = p_class_session_id
              AND a.student_id = ANY (p_student_ids) AND a.status = 'excused'
            ORDER BY a.student_id LOOP
    student_id := r.sid; enrolment_id := r.eid; attendance_id := r.aid; credit_id := NULL;
    kind := NULL; valid_until := NULL; withheld_reason := NULL;
    IF r.eid IS NULL OR r.ebranch IS DISTINCT FROM v_branch THEN
      outcome := 'not_eligible';
      RETURN NEXT;
      CONTINUE;
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'makeup_enrolment:' || v_tenant::text || ':' || r.eid::text, 0));
    SELECT m.id, m.kind, (m.expires_at AT TIME ZONE t.time_zone)::date - 1 INTO v_id, kind, valid_until
      FROM public.makeup_credit m JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant AND m.enrolment_id = r.eid AND m.missed_class_session_id = p_class_session_id
       AND m.status <> 'cancelled';
    IF FOUND THEN
      credit_id := v_id;
      outcome := 'existing';
      RETURN NEXT;
      CONTINUE;
    END IF;
    v_held := NULL;
    IF v_on AND v_max IS NOT NULL THEN
      SELECT count(*)::integer INTO v_held FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.enrolment_id = r.eid AND m.status IN ('available', 'scheduled');
    END IF;
    IF NOT v_on OR (v_max IS NOT NULL AND v_held >= v_max) THEN
      INSERT INTO public.makeup_credit_withheld AS w
             (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, reason, held_count, max_held)
      VALUES (v_tenant, v_branch, r.eid, r.sid, p_class_session_id,
              CASE WHEN v_on THEN 'limit_reached' ELSE 'disabled' END,
              CASE WHEN v_on THEN v_held END, CASE WHEN v_on THEN v_max END)
      ON CONFLICT ON CONSTRAINT makeup_credit_withheld_tenant_enrolment_session_key DO UPDATE
        SET reason = EXCLUDED.reason, held_count = EXCLUDED.held_count, max_held = EXCLUDED.max_held,
            decided_at = pg_catalog.now(), version = w.version + 1;
      outcome := 'withheld';
      withheld_reason := CASE WHEN v_on THEN 'limit_reached' ELSE 'disabled' END;
      RETURN NEXT;
      CONTINUE;
    END IF;
    INSERT INTO public.makeup_credit
           (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, status, expires_at)
    VALUES (v_tenant, v_branch, r.eid, r.sid, p_class_session_id, 'excused', 'available', v_expires)
    RETURNING id INTO v_id;
    credit_id := v_id;
    outcome := 'created';
    kind := 'excused';
    valid_until := v_valid_until;
    RETURN NEXT;
  END LOOP;

  PERFORM pg_catalog.set_config('app.actor_type', coalesce(v_actor, ''), true),
          pg_catalog.set_config('app.user_id', coalesce(v_user, ''), true),
          pg_catalog.set_config('app.role', coalesce(v_role, ''), true),
          pg_catalog.set_config('app.branch_ids', coalesce(v_branches, ''), true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_credit_sync_marks(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_credit_sync_marks(uuid, uuid[]) TO iem_app;
--> statement-breakpoint

-- ===== 5. The daily expiry ====================================================================
-- app_makeup_credit_expire_due() (#125 AC3; defaults rows 194, 196): run by the daily job as the
-- system actor (every branch of its tenant, withSystemActor). Marks `expired` every `available`
-- credit whose expires_at has passed (now(); expires_at is a local midnight, so the tenant's time
-- zone is already in it). A `scheduled` credit is left alone: a make-up booked before the expiry
-- is honoured, and #126 marks it used, or unbooks it (back to available, then expired on the next
-- run). Returns what it expired, for the audit entries. Idempotent: a second run the same day
-- expires nothing. Invoker: the system reads and updates makeup_credit through the app role
-- (0063 policies; makeup_credit_guard stamps expired_at). Anyone else: 42501
-- makeup_credit_expire_role (managers expire one credit by hand through an UPDATE).
CREATE FUNCTION app_makeup_credit_expire_due()
  RETURNS TABLE (credit_id uuid, branch_id uuid, enrolment_id uuid, student_id uuid,
                 missed_class_session_id uuid, kind text, expires_at timestamptz)
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'make-up credits are expired by the daily job'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_expire_role';
  END IF;
  RETURN QUERY
  WITH x AS (
    UPDATE public.makeup_credit m
       SET status = 'expired', version = m.version + 1
     WHERE m.tenant_id = public.app_current_tenant_id() AND m.status = 'available'
       AND m.expires_at IS NOT NULL AND m.expires_at <= pg_catalog.now()
    RETURNING m.id, m.branch_id, m.enrolment_id, m.student_id, m.missed_class_session_id, m.kind, m.expires_at)
  SELECT x.id, x.branch_id, x.enrolment_id, x.student_id, x.missed_class_session_id, x.kind, x.expires_at
    FROM x ORDER BY x.branch_id, x.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_makeup_credit_expire_due() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_makeup_credit_expire_due() TO iem_app;

--> statement-breakpoint

-- ===== 6. makeup_credit_withheld: row security ================================================
-- Read like makeup_credit (the student-records roles and the system actor; no teacher clause:
-- no definer reads it for a teacher). Written only by the system actor inside a definer
-- (app_makeup_credit_sync_marks; current_user iem_owner): the app role has SELECT only. No DELETE.
ALTER TABLE "makeup_credit_withheld" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON makeup_credit_withheld
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY makeup_credit_withheld_select ON makeup_credit_withheld AS RESTRICTIVE FOR SELECT
  USING (app_can_see_student_records() OR coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY makeup_credit_withheld_insert ON makeup_credit_withheld AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false) AND current_user = 'iem_owner');
--> statement-breakpoint
CREATE POLICY makeup_credit_withheld_update ON makeup_credit_withheld AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false) AND current_user = 'iem_owner')
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false) AND current_user = 'iem_owner');
--> statement-breakpoint
CREATE POLICY makeup_credit_withheld_delete ON makeup_credit_withheld AS RESTRICTIVE FOR DELETE USING (false);
--> statement-breakpoint
GRANT SELECT ON makeup_credit_withheld TO iem_app;
--> statement-breakpoint
CREATE TRIGGER makeup_credit_withheld_touch_updated_at BEFORE UPDATE ON makeup_credit_withheld
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
ALTER TABLE "makeup_credit_withheld" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ===== 7. Audit categories =====================================================================
-- 0079's function plus the five makeup_credit.* actions (tuition family: the credit readers).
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
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled')
             THEN 'tuition'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;
