CREATE TABLE "leave_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"home_branch_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"reason" text,
	"status" text DEFAULT 'active' NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_request_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leave_request_tenant_id_id_teacher_home_key" UNIQUE("tenant_id","id","teacher_id","home_branch_id"),
	CONSTRAINT "leave_request_dates_check" CHECK ("leave_request"."ends_on" >= "leave_request"."starts_on" and "leave_request"."ends_on" - "leave_request"."starts_on" < 366),
	CONSTRAINT "leave_request_reason_check" CHECK ("leave_request"."reason" is null or (btrim("leave_request"."reason") <> '' and char_length("leave_request"."reason") <= 1000)),
	CONSTRAINT "leave_request_status_check" CHECK ("leave_request"."status" in ('active', 'withdrawn')),
	CONSTRAINT "leave_request_withdrawn_check" CHECK (("leave_request"."status" = 'withdrawn') = ("leave_request"."withdrawn_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "leave_request_part" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"leave_request_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"home_branch_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_request_part_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leave_request_part_tenant_request_branch_key" UNIQUE("tenant_id","leave_request_id","branch_id"),
	CONSTRAINT "leave_request_part_status_check" CHECK ("leave_request_part"."status" in ('pending', 'approved', 'declined')),
	CONSTRAINT "leave_request_part_decided_check" CHECK (("leave_request_part"."status" = 'pending') = ("leave_request_part"."decided_at" is null) and ("leave_request_part"."decided_by" is null or "leave_request_part"."decided_at" is not null)),
	CONSTRAINT "leave_request_part_note_check" CHECK ("leave_request_part"."note" is null or (btrim("leave_request_part"."note") <> '' and char_length("leave_request_part"."note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "room_booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"purpose" text NOT NULL,
	"teacher_id" uuid,
	"note" text,
	"status" text DEFAULT 'booked' NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_booking_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "room_booking_tenant_id_id_branch_id_key" UNIQUE("tenant_id","id","branch_id"),
	CONSTRAINT "room_booking_times_check" CHECK ("room_booking"."ends_at" > "room_booking"."starts_at" and "room_booking"."ends_at" - "room_booking"."starts_at" <= interval '24 hours'),
	CONSTRAINT "room_booking_purpose_check" CHECK ("room_booking"."purpose" in ('placement_test', 'trial', 'makeup', 'meeting', 'event')),
	CONSTRAINT "room_booking_status_check" CHECK ("room_booking"."status" in ('booked', 'cancelled')),
	CONSTRAINT "room_booking_note_check" CHECK ("room_booking"."note" is null or (btrim("room_booking"."note") <> '' and char_length("room_booking"."note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "substitution" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"class_session_id" uuid NOT NULL,
	"teacher_id" uuid,
	"substitute_teacher_id" uuid,
	"assigned_by" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "substitution_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "teacher_availability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"teacher_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"kind" text NOT NULL,
	"start_time" time,
	"end_time" time,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teacher_availability_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "teacher_availability_weekday_check" CHECK ("teacher_availability"."weekday" between 1 and 7),
	CONSTRAINT "teacher_availability_kind_check" CHECK ("teacher_availability"."kind" in ('available', 'day_off')),
	CONSTRAINT "teacher_availability_times_check" CHECK (("teacher_availability"."start_time" is null) = ("teacher_availability"."end_time" is null)
          and ("teacher_availability"."end_time" is null or "teacher_availability"."end_time" > "teacher_availability"."start_time")
          and ("teacher_availability"."kind" = 'day_off' or "teacher_availability"."start_time" is not null)),
	CONSTRAINT "teacher_availability_dates_check" CHECK ("teacher_availability"."valid_to" is null or "teacher_availability"."valid_to" >= "teacher_availability"."valid_from")
);
--> statement-breakpoint
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_tenant_class_enrolment_key";--> statement-breakpoint
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_tag_check";--> statement-breakpoint
ALTER TABLE "teacher_busy_slot" DROP CONSTRAINT "teacher_busy_slot_source_type_check";--> statement-breakpoint
ALTER TABLE "class_enrolment" ALTER COLUMN "enrolment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_teacher_fk" FOREIGN KEY ("tenant_id","teacher_id") REFERENCES "public"."teacher"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_home_branch_fk" FOREIGN KEY ("tenant_id","home_branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE SET NULL ("created_by") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request_part" ADD CONSTRAINT "leave_request_part_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request_part" ADD CONSTRAINT "leave_request_part_request_fk" FOREIGN KEY ("tenant_id","leave_request_id","teacher_id","home_branch_id") REFERENCES "public"."leave_request"("tenant_id","id","teacher_id","home_branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request_part" ADD CONSTRAINT "leave_request_part_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request_part" ADD CONSTRAINT "leave_request_part_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE SET NULL ("decided_by") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_booking" ADD CONSTRAINT "room_booking_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_booking" ADD CONSTRAINT "room_booking_room_fk" FOREIGN KEY ("tenant_id","room_id","branch_id") REFERENCES "public"."room"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_booking" ADD CONSTRAINT "room_booking_teacher_branch_fk" FOREIGN KEY ("tenant_id","teacher_id","branch_id") REFERENCES "public"."teacher_branch"("tenant_id","teacher_id","branch_id") ON DELETE SET NULL ("teacher_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_booking" ADD CONSTRAINT "room_booking_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE SET NULL ("created_by") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "substitution" ADD CONSTRAINT "substitution_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "substitution" ADD CONSTRAINT "substitution_session_fk" FOREIGN KEY ("tenant_id","class_session_id","branch_id") REFERENCES "public"."class_session"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "substitution" ADD CONSTRAINT "substitution_teacher_fk" FOREIGN KEY ("tenant_id","teacher_id") REFERENCES "public"."teacher"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "substitution" ADD CONSTRAINT "substitution_substitute_fk" FOREIGN KEY ("tenant_id","substitute_teacher_id") REFERENCES "public"."teacher"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "substitution" ADD CONSTRAINT "substitution_assigned_by_fk" FOREIGN KEY ("tenant_id","assigned_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE SET NULL ("assigned_by") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_availability" ADD CONSTRAINT "teacher_availability_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_availability" ADD CONSTRAINT "teacher_availability_teacher_branch_fk" FOREIGN KEY ("tenant_id","teacher_id","branch_id") REFERENCES "public"."teacher_branch"("tenant_id","teacher_id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teacher_availability" ADD CONSTRAINT "teacher_availability_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_request_tenant_teacher_starts_idx" ON "leave_request" USING btree ("tenant_id","teacher_id","starts_on");--> statement-breakpoint
CREATE INDEX "leave_request_tenant_home_branch_idx" ON "leave_request" USING btree ("tenant_id","home_branch_id","starts_on");--> statement-breakpoint
CREATE INDEX "leave_request_tenant_created_by_idx" ON "leave_request" USING btree ("tenant_id","created_by") WHERE "leave_request"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "leave_request_part_tenant_branch_status_idx" ON "leave_request_part" USING btree ("tenant_id","branch_id","status");--> statement-breakpoint
CREATE INDEX "leave_request_part_tenant_teacher_idx" ON "leave_request_part" USING btree ("tenant_id","teacher_id");--> statement-breakpoint
CREATE INDEX "leave_request_part_tenant_home_branch_idx" ON "leave_request_part" USING btree ("tenant_id","home_branch_id");--> statement-breakpoint
CREATE INDEX "leave_request_part_tenant_decided_by_idx" ON "leave_request_part" USING btree ("tenant_id","decided_by") WHERE "leave_request_part"."decided_by" is not null;--> statement-breakpoint
CREATE INDEX "room_booking_tenant_branch_starts_idx" ON "room_booking" USING btree ("tenant_id","branch_id","starts_at");--> statement-breakpoint
CREATE INDEX "room_booking_tenant_room_starts_idx" ON "room_booking" USING btree ("tenant_id","room_id","starts_at");--> statement-breakpoint
CREATE INDEX "room_booking_tenant_teacher_idx" ON "room_booking" USING btree ("tenant_id","teacher_id","branch_id") WHERE "room_booking"."teacher_id" is not null;--> statement-breakpoint
CREATE INDEX "room_booking_tenant_created_by_idx" ON "room_booking" USING btree ("tenant_id","created_by") WHERE "room_booking"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "substitution_tenant_session_idx" ON "substitution" USING btree ("tenant_id","class_session_id","assigned_at");--> statement-breakpoint
CREATE INDEX "substitution_tenant_branch_idx" ON "substitution" USING btree ("tenant_id","branch_id","assigned_at");--> statement-breakpoint
CREATE INDEX "substitution_tenant_teacher_idx" ON "substitution" USING btree ("tenant_id","teacher_id") WHERE "substitution"."teacher_id" is not null;--> statement-breakpoint
CREATE INDEX "substitution_tenant_substitute_idx" ON "substitution" USING btree ("tenant_id","substitute_teacher_id") WHERE "substitution"."substitute_teacher_id" is not null;--> statement-breakpoint
CREATE INDEX "substitution_tenant_assigned_by_idx" ON "substitution" USING btree ("tenant_id","assigned_by") WHERE "substitution"."assigned_by" is not null;--> statement-breakpoint
CREATE INDEX "teacher_availability_tenant_teacher_idx" ON "teacher_availability" USING btree ("tenant_id","teacher_id","branch_id","weekday");--> statement-breakpoint
CREATE INDEX "teacher_availability_tenant_branch_idx" ON "teacher_availability" USING btree ("tenant_id","branch_id","weekday");--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."student"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "class_enrolment_tenant_class_enrolment_key" ON "class_enrolment" USING btree ("tenant_id","class_id","enrolment_id") WHERE "class_enrolment"."tag" = 'regular';--> statement-breakpoint
CREATE UNIQUE INDEX "class_enrolment_tenant_class_student_day_key" ON "class_enrolment" USING btree ("tenant_id","class_id","student_id","joined_on") WHERE "class_enrolment"."tag" <> 'regular';--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_trial_check" CHECK (("class_enrolment"."tag" = 'trial') = ("class_enrolment"."enrolment_id" is null));--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_one_day_check" CHECK ("class_enrolment"."tag" = 'regular' or ("class_enrolment"."left_on" is not null and "class_enrolment"."left_on" = "class_enrolment"."joined_on"));--> statement-breakpoint
ALTER TABLE "class_enrolment" ADD CONSTRAINT "class_enrolment_tag_check" CHECK ("class_enrolment"."tag" in ('regular', 'makeup', 'trial'));--> statement-breakpoint
ALTER TABLE "teacher_busy_slot" ADD CONSTRAINT "teacher_busy_slot_source_type_check" CHECK ("teacher_busy_slot"."source_type" in ('class_session', 'room_booking', 'leave_request_part'));--> statement-breakpoint

-- ===== #76 hand-written part ===================================================================
-- Schema v3 part 5 (issue #76, slice C; spec 03 and 04; defaults rows 12, 35, 40, 54, 207, 208 and 209;
-- architecture.md §4 "Migrated: availability, leave requests, substitutions and room bookings").
-- Above: generated by drizzle-kit from src/db/schema.ts (five tables with keys, checks and
-- indexes; class_enrolment: enrolment_id nullable, tags makeup and trial, one-day and trial
-- checks, the student key, the one-regular-place key as a partial unique index under its old
-- name, one make-up or trial place per student, class and day; the busy-slot source list). The
-- SET NULL keys were edited by hand to name their column (architecture.md §1). Below:
-- hand-written. Journal idx 72 (`when` 1796786000000), tag 0086_availability_leave_rooms, after
-- 0085_portal_attendance (idx 71; snapshot chained after 0085's). No audit actions: each story
-- adds its own (architecture.md §4 lists the names).
--
-- In short:
-- 1. Double bookings of a room (class sessions that are not cancelled and booked room bookings)
--    are refused by AFTER ROW triggers that take a transaction advisory lock per room and look
--    for an overlap (23P01, constraint name room_double_booking), as 0015 does for rosters; no
--    exclusion constraint, which would need btree_gist (ADR 0005). Writes must run at READ
--    COMMITTED (the app's level); other levels are refused (55000 room_clash_isolation).
-- 2. teacher_busy_slot: the app reads every column but source_type and source_id (column
--    grants), so no role learns that a slot is leave (defaults row 35); app_teacher_timetable
--    becomes SECURITY DEFINER to keep using source_id. New sources: booked room bookings with a
--    teacher, approved parts of active leave requests (whole local days, branch of the part).
--    app_teacher_timetable answers signed-in staff only (the `user` actor).
-- 3. Leave: requests and parts are written only by app_leave_request_submit(); parts are decided
--    by the owner or a branch manager of the part's branch; requests are withdrawn by the
--    teacher, HR of the home branch or the owner. A decision and a withdrawal of one request
--    take the same advisory lock (READ COMMITTED only, 55000 leave_request_isolation).
-- 4. Substitutions: a log written by a trigger whenever class_session.substitute_teacher_id is
--    set, changed or cleared; the column stays the single source (#56).
-- 5. Rosters: make-up and trial places (one day), trial without an enrolment.
-- 6. Make-up credits: an excused mark on a make-up or trial place earns none
--    (app_makeup_credit_sync_marks, 0082's function with that one change: `not_eligible`).
-- 7. Portal: 0085's attendance history and timetable mark the session of a make-up place
--    is_makeup (they already list make-up and trial places for their one day).

-- ===== updated_at triggers (ADR 0005) =========================================================
CREATE TRIGGER teacher_availability_touch_updated_at BEFORE UPDATE ON teacher_availability
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER leave_request_touch_updated_at BEFORE UPDATE ON leave_request
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER leave_request_part_touch_updated_at BEFORE UPDATE ON leave_request_part
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER room_booking_touch_updated_at BEFORE UPDATE ON room_booking
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== Helpers (STABLE, revoked from PUBLIC, granted to iem_app) ==============================
-- Who writes a teacher's availability at a branch (#76 AC1): the teacher themself, and the
-- owner, HR and branch managers, at a branch in the caller's list.
CREATE FUNCTION app_can_write_availability(p_teacher_id uuid, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_role() IN ('owner', 'hr', 'branch_manager')
                             OR (public.app_current_role() = 'teacher'
                                 AND p_teacher_id = public.app_current_teacher_id())), false) $$;
--> statement-breakpoint
-- Who decides one branch's part of a leave request (#76 AC2): the owner or a branch manager of
-- that branch. HR reads every part but decides none.
CREATE FUNCTION app_can_decide_leave(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_role() IN ('owner', 'branch_manager')
                        AND public.app_branch_allowed(p_branch_id), false) $$;
--> statement-breakpoint
-- The instants of whole local leave days: [first day 00:00, day after the last day 00:00) in
-- the tenant's time zone. NULL without a tenant context.
CREATE FUNCTION app_leave_bounds(p_starts_on date, p_ends_on date)
  RETURNS TABLE (starts_at timestamptz, ends_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT (p_starts_on::timestamp AT TIME ZONE t.time_zone),
               ((p_ends_on + 1)::timestamp AT TIME ZONE t.time_zone)
          FROM public.tenant t WHERE t.id = public.app_current_tenant_id() $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_write_availability(uuid, uuid), app_can_decide_leave(uuid),
  app_leave_bounds(date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_write_availability(uuid, uuid), app_can_decide_leave(uuid),
  app_leave_bounds(date, date) TO iem_app;
--> statement-breakpoint

-- ===== teacher_availability ===================================================================
-- Branch-scoped. Every staff role of the branch reads it (planners check it), a teacher only
-- their own rows; writes app_can_write_availability(). teacher_id and branch_id are fixed after
-- insert (column grants): moving a row is delete + insert. The key to teacher_branch keeps the
-- teacher at the branch.
ALTER TABLE teacher_availability ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE teacher_availability FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON teacher_availability
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY teacher_availability_teacher_select ON teacher_availability AS RESTRICTIVE FOR SELECT
  USING (app_current_role() IS DISTINCT FROM 'teacher' OR teacher_id = app_current_teacher_id());
--> statement-breakpoint
CREATE POLICY teacher_availability_write_insert ON teacher_availability AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_availability(teacher_id, branch_id));
--> statement-breakpoint
CREATE POLICY teacher_availability_write_update ON teacher_availability AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_availability(teacher_id, branch_id))
  WITH CHECK (app_can_write_availability(teacher_id, branch_id));
--> statement-breakpoint
CREATE POLICY teacher_availability_write_delete ON teacher_availability AS RESTRICTIVE FOR DELETE
  USING (app_can_write_availability(teacher_id, branch_id));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON teacher_availability TO iem_app;
--> statement-breakpoint
GRANT UPDATE (weekday, kind, start_time, end_time, valid_from, valid_to, version, updated_at)
  ON teacher_availability TO iem_app;
--> statement-breakpoint

-- ===== leave_request_part =====================================================================
-- Branch-scoped; the app role reads only through the branch policy (no branchless policy may
-- apply to it, tests/db/catalog.ts). Two documented owner-role policies serve the definers:
-- * tenant_branch_isolation: staff of the part's branch;
-- * leave_request_part_read (restrictive): only the owner, branch managers, HR and the teacher
--   themself; sales and accountants read no part (defaults row 35);
-- * leave_request_part_decide (restrictive UPDATE): app_can_decide_leave(branch_id);
-- * leave_request_part_submit_insert (TO iem_owner, tenant only): the rows written by
--   app_leave_request_submit() (the app role has no INSERT grant), which must create parts at
--   branches the caller does not hold (HR or the teacher at the home branch, sessions elsewhere);
-- * leave_request_part_reader (TO iem_owner, SELECT, only while app.leave_request_reader = 'on'):
--   every part of a request, for app_leave_request_parts() (the teacher, the owner, HR of the
--   home branch: spec 04 "HR sees the whole request and every decision") and for the withdrawal
--   trigger. Those definers turn the setting on only for those callers and put it back; the
--   policy never applies to iem_app, and only the owner role's definers read this table.
-- No DELETE grant: parts are removed only with their request (offboarding).
ALTER TABLE leave_request_part ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE leave_request_part FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON leave_request_part
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY leave_request_part_reader ON leave_request_part FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id()
         AND pg_catalog.current_setting('app.leave_request_reader', true) = 'on');
--> statement-breakpoint
CREATE POLICY leave_request_part_submit_insert ON leave_request_part FOR INSERT TO iem_owner
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY leave_request_part_read ON leave_request_part AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_role() IN ('owner', 'branch_manager', 'hr')
                  OR (app_current_role() = 'teacher' AND teacher_id = app_current_teacher_id()), false));
--> statement-breakpoint
CREATE POLICY leave_request_part_decide ON leave_request_part AS RESTRICTIVE FOR UPDATE
  USING (app_can_decide_leave(branch_id))
  WITH CHECK (app_can_decide_leave(branch_id));
--> statement-breakpoint
GRANT SELECT ON leave_request_part TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, note, version, updated_at) ON leave_request_part TO iem_app;
--> statement-breakpoint

-- ===== leave_request ==========================================================================
-- Tenant-level (the teacher spans branches). Read only by the teacher, HR of the home branch and
-- whoever reads one of its parts (the part policies above decide: the owner, managers and HR of
-- an affected branch); so the reason never reaches another branch, sales or accountants
-- (defaults row 35). The part policies do not read leave_request, so there is no policy
-- recursion. Inserted only by app_leave_request_submit() (no app INSERT grant; the
-- tenant policy admits the definer). The app only withdraws a request: the teacher, or HR or
-- the owner holding the home branch (they read every part, so the withdrawal trigger finds
-- every busy slot of the request).
ALTER TABLE leave_request ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE leave_request FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON leave_request
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY leave_request_read ON leave_request AS RESTRICTIVE FOR SELECT
  USING (teacher_id = app_current_teacher_id()
         OR (app_current_role() = 'hr' AND app_branch_allowed(home_branch_id))
         OR EXISTS (SELECT 1 FROM leave_request_part p
                     WHERE p.tenant_id = leave_request.tenant_id AND p.leave_request_id = leave_request.id));
--> statement-breakpoint
CREATE POLICY leave_request_withdraw ON leave_request AS RESTRICTIVE FOR UPDATE
  USING (coalesce(teacher_id = app_current_teacher_id()
                  OR (app_current_role() IN ('owner', 'hr') AND app_branch_allowed(home_branch_id)), false))
  WITH CHECK (coalesce(teacher_id = app_current_teacher_id()
                       OR (app_current_role() IN ('owner', 'hr') AND app_branch_allowed(home_branch_id)), false));
--> statement-breakpoint
GRANT SELECT ON leave_request TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, version, updated_at) ON leave_request TO iem_app;
--> statement-breakpoint
-- One request at a time (withdrawal against a part's decision). Both paths take the same
-- transaction-level advisory lock, 'leave_request:' || tenant || ':' || request, in their BEFORE
-- ROW trigger and hold it to commit: leave_request_guard when the status changes (a withdrawal),
-- leave_request_part_guard on every update of a part. It is the only lock the two paths share
-- (the decision never locks the request row, the withdrawal never locks a part row), so there is
-- no lock-order cycle. Once it holds the lock, the part guard re-reads the request's status
-- (a new statement, so at READ COMMITTED it sees a withdrawal committed meanwhile) and the
-- withdrawal's AFTER trigger deletes the slots of every part (seeing a decision committed
-- meanwhile). Either the decision lands first and the withdrawal removes its slot, or the
-- withdrawal lands first and the decision is refused (leave_request_part_withdrawn). At
-- REPEATABLE READ or SERIALIZABLE the re-read would use the transaction's snapshot, so both
-- guards refuse those levels (55000 leave_request_isolation); the app runs at READ COMMITTED.
--
-- leave_request_guard (BEFORE UPDATE): the only change is active -> withdrawn, which stamps
-- withdrawn_at (23514 leave_request_withdraw_only otherwise).
CREATE FUNCTION leave_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'leave requests are changed at READ COMMITTED only'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'leave_request_isolation';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('leave_request:' || OLD.tenant_id::text || ':' || OLD.id::text, 0));
    IF NOT (OLD.status = 'active' AND NEW.status = 'withdrawn') THEN
      RAISE EXCEPTION 'a leave request can only be withdrawn'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'leave_request_withdraw_only';
    END IF;
    NEW.withdrawn_at := now();
  ELSE
    NEW.withdrawn_at := OLD.withdrawn_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION leave_request_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leave_request_guard BEFORE UPDATE ON leave_request
  FOR EACH ROW EXECUTE FUNCTION leave_request_guard();
--> statement-breakpoint
-- leave_request_part_guard (BEFORE INSERT OR UPDATE):
-- * insert: a new part is pending (status and decision forced);
-- * update: takes the request's lock (above), then the request must be active (23514
--   leave_request_part_withdrawn, re-read after the lock); a decided part does
--   not go back to pending (23514 leave_request_part_decided); a status change stamps
--   decided_by and decided_at, otherwise they keep their values (never set by the app).
CREATE FUNCTION leave_request_part_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.decided_by := NULL;
    NEW.decided_at := NULL;
    RETURN NEW;
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'leave requests are changed at READ COMMITTED only'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'leave_request_isolation';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('leave_request:' || NEW.tenant_id::text || ':' || NEW.leave_request_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.leave_request r
                  WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.leave_request_id AND r.status = 'active') THEN
    RAISE EXCEPTION 'the leave request was withdrawn'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'leave_request_part_withdrawn';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'pending' THEN
      RAISE EXCEPTION 'a decided leave part does not go back to pending'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'leave_request_part_decided';
    END IF;
    NEW.decided_by := public.app_current_user_id();
    NEW.decided_at := now();
  ELSE
    NEW.decided_by := OLD.decided_by;
    NEW.decided_at := OLD.decided_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION leave_request_part_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leave_request_part_guard BEFORE INSERT OR UPDATE ON leave_request_part
  FOR EACH ROW EXECUTE FUNCTION leave_request_part_guard();
--> statement-breakpoint

-- ===== teacher_busy_slot: busy, nothing more (defaults row 35) ================================
-- The app keeps reading when and where a teacher is busy, but no longer what made them busy:
-- source_type and source_id are readable by the owner role only (the sync triggers and
-- app_teacher_timetable). A slot of an approved leave part looks like any other slot.
REVOKE SELECT ON teacher_busy_slot FROM iem_app;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, teacher_id, branch_id, starts_at, ends_at, created_at) ON teacher_busy_slot TO iem_app;
--> statement-breakpoint
-- 0005's function, now SECURITY DEFINER (pinned search_path) so it may read source_type and
-- source_id. Signed-in staff only (app_current_actor_type() = 'user'; no rows for any other
-- actor): the owner role also passes class_session_portal_read (0015, TO iem_owner, anonymous
-- actor), so without this check an anonymous or portal context would get every session of any
-- teacher; no job reads a timetable, so the system actor gets nothing either. For a user, the
-- rows are those of 0005: the other class_session policies (tenant and branch, the teacher
-- restriction) apply to every role, none is declared TO iem_app, and the context settings are
-- the caller's. Every slot that is not a session the caller may see stays 'busy' with its branch
-- and times only (leave included).
CREATE OR REPLACE FUNCTION app_teacher_timetable(p_teacher_id uuid, p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (kind text, starts_at timestamptz, ends_at timestamptz, branch_id uuid,
                 class_session_id uuid, class_id uuid, room_id uuid, status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT CASE WHEN s.substitute_teacher_id = p_teacher_id THEN 'substitute'
                    WHEN s.substitute_teacher_id IS NOT NULL THEN 'replaced'
                    ELSE 'teacher' END,
               s.starts_at, s.ends_at, s.branch_id, s.id, s.class_id, s.room_id, s.status
        FROM public.class_session s
        WHERE s.tenant_id = public.app_current_tenant_id()
          AND public.app_current_actor_type() = 'user'
          AND p_teacher_id IN (s.teacher_id, s.substitute_teacher_id)
          AND s.starts_at < p_to AND s.ends_at > p_from
        UNION ALL
        SELECT 'busy', b.starts_at, b.ends_at, b.branch_id, NULL, NULL, NULL, NULL
        FROM public.teacher_busy_slot b
        WHERE b.tenant_id = public.app_current_tenant_id() AND b.teacher_id = p_teacher_id
          AND public.app_current_actor_type() = 'user'
          AND b.starts_at < p_to AND b.ends_at > p_from
          AND NOT (b.source_type = 'class_session' AND EXISTS (
                SELECT 1 FROM public.class_session s
                WHERE s.tenant_id = b.tenant_id AND s.id = b.source_id))
        ORDER BY 2, 3 $$;
--> statement-breakpoint
-- Busy slots of approved leave parts (SECURITY DEFINER like class_session_busy_sync, bound by
-- the tenant-only busy_slot_sync_* policies): one slot per approved part of an active request,
-- the teacher, the part's branch, whole local days. Deleted when the part is declined, the
-- request withdrawn or the part removed.
CREATE FUNCTION leave_request_part_busy_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM public.teacher_busy_slot b
     WHERE b.tenant_id = OLD.tenant_id AND b.source_type = 'leave_request_part' AND b.source_id = OLD.id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'approved' THEN
    SELECT lb.starts_at, lb.ends_at INTO v_from, v_to
      FROM public.leave_request r
      CROSS JOIN LATERAL public.app_leave_bounds(r.starts_on, r.ends_on) lb
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.leave_request_id AND r.status = 'active';
    IF v_from IS NOT NULL THEN
      INSERT INTO public.teacher_busy_slot
        (tenant_id, teacher_id, branch_id, starts_at, ends_at, source_type, source_id)
      VALUES (NEW.tenant_id, NEW.teacher_id, NEW.branch_id, v_from, v_to, 'leave_request_part', NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION leave_request_part_busy_sync() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leave_request_part_busy_sync
  AFTER INSERT OR UPDATE OR DELETE ON leave_request_part
  FOR EACH ROW EXECUTE FUNCTION leave_request_part_busy_sync();
--> statement-breakpoint
-- A withdrawn request frees the teacher: the slots of all its parts go. The withdrawers (the
-- teacher, the owner, HR of the home branch: leave_request_withdraw above) may see every part,
-- so the trigger reads them through leave_request_part_reader, whatever branches are in the
-- caller's list.
CREATE FUNCTION leave_request_busy_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_reader text := pg_catalog.current_setting('app.leave_request_reader', true);
BEGIN
  IF NEW.status = 'withdrawn' AND OLD.status IS DISTINCT FROM 'withdrawn' THEN
    PERFORM pg_catalog.set_config('app.leave_request_reader', 'on', true);
    DELETE FROM public.teacher_busy_slot b
     WHERE b.tenant_id = NEW.tenant_id AND b.source_type = 'leave_request_part'
       AND b.source_id IN (SELECT p.id FROM public.leave_request_part p
                            WHERE p.tenant_id = NEW.tenant_id AND p.leave_request_id = NEW.id);
    PERFORM pg_catalog.set_config('app.leave_request_reader', coalesce(v_reader, ''), true);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION leave_request_busy_sync() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leave_request_busy_sync
  AFTER UPDATE OF status ON leave_request
  FOR EACH ROW EXECUTE FUNCTION leave_request_busy_sync();
--> statement-breakpoint

-- ===== app_leave_request_submit (#76 AC2, defaults row 54) ====================================
-- app_leave_request_submit(teacher, first day, last day, reason)
--   -> (leave_request_id, leave_request_part_id, branch_id), one row per part.
-- Creates the request and one pending part per branch where the teacher is busy with a class
-- session on those local days (teacher_busy_slot, sessions they teach or cover; a session already
-- handed to a substitute is not theirs); none -> one part at the home branch, for the record
-- (defaults row 54). Caller: a signed-in user who is the teacher (active profile linked to the
-- login), or app_can_manage_teacher(home branch) (owner, HR, home-branch manager); else 42501
-- leave_submit_role. Unknown or inactive teacher: 23514 leave_submit_teacher. Dates missing, in
-- the wrong order or 366 days or more apart: 22023 leave_submit_dates. The reason is trimmed;
-- empty = none. No overlap check with the teacher's other requests (the service warns, #104).
-- SECURITY DEFINER: the parts are written through leave_request_part_submit_insert (the caller
-- may not hold every branch); it uses no RETURNING, so a caller who may not read a part it
-- created (a home-branch manager) still gets its id.
CREATE FUNCTION app_leave_request_submit(p_teacher_id uuid, p_starts_on date, p_ends_on date, p_reason text)
  RETURNS TABLE (leave_request_id uuid, leave_request_part_id uuid, branch_id uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_home uuid;
  v_active boolean;
  v_request uuid := gen_random_uuid();
  v_from timestamptz;
  v_to timestamptz;
  v_branches uuid[];
  v_branch uuid;
  v_part uuid;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'leave is requested by a signed-in user'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'leave_submit_role';
  END IF;
  SELECT t.home_branch_id, t.is_active INTO v_home, v_active
    FROM public.teacher t WHERE t.tenant_id = v_tenant AND t.id = p_teacher_id;
  IF NOT FOUND OR NOT v_active THEN
    RAISE EXCEPTION 'the teacher was not found or is not active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'leave_submit_teacher';
  END IF;
  -- coalesce: app_current_teacher_id() is NULL for every other role, and NOT (NULL OR false) is NULL.
  IF NOT coalesce(p_teacher_id = public.app_current_teacher_id() OR public.app_can_manage_teacher(v_home), false) THEN
    RAISE EXCEPTION 'leave is requested by the teacher, or by the owner, HR or a manager of the home branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'leave_submit_role';
  END IF;
  IF p_starts_on IS NULL OR p_ends_on IS NULL OR p_ends_on < p_starts_on OR p_ends_on - p_starts_on >= 366 THEN
    RAISE EXCEPTION 'a leave request needs a first and a last day, in order, less than a year apart'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'leave_submit_dates';
  END IF;
  SELECT lb.starts_at, lb.ends_at INTO v_from, v_to FROM public.app_leave_bounds(p_starts_on, p_ends_on) lb;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT b.branch_id), '{}'::uuid[]) INTO v_branches
    FROM public.teacher_busy_slot b
   WHERE b.tenant_id = v_tenant AND b.teacher_id = p_teacher_id AND b.source_type = 'class_session'
     AND b.starts_at < v_to AND b.ends_at > v_from;
  IF pg_catalog.cardinality(v_branches) = 0 THEN
    v_branches := ARRAY[v_home];
  END IF;
  INSERT INTO public.leave_request (id, tenant_id, teacher_id, home_branch_id, starts_on, ends_on, reason, created_by)
  VALUES (v_request, v_tenant, p_teacher_id, v_home, p_starts_on, p_ends_on,
          NULLIF(pg_catalog.btrim(p_reason), ''), public.app_current_user_id());
  FOREACH v_branch IN ARRAY v_branches LOOP
    v_part := gen_random_uuid();
    INSERT INTO public.leave_request_part (id, tenant_id, leave_request_id, teacher_id, home_branch_id, branch_id)
    VALUES (v_part, v_tenant, v_request, p_teacher_id, v_home, v_branch);
    leave_request_id := v_request;
    leave_request_part_id := v_part;
    branch_id := v_branch;
    RETURN NEXT;
  END LOOP;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_request_submit(uuid, date, date, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave_request_submit(uuid, date, date, text) TO iem_app;
--> statement-breakpoint

-- app_leave_request_parts(request) -> (leave_request_part_id, branch_id, status, decided_by,
--   decided_at, note, version), ordered by branch: the parts of a request the caller may read
--   (else no rows). The teacher, the owner and HR of the home branch get every part, at any
--   branch (spec 04: HR sees the whole request and every decision; a teacher's own request);
--   anyone else (a branch manager, HR of an affected branch only) gets only what the branch
--   policy shows, i.e. the parts of their branches. SECURITY DEFINER: the first group reads
--   through leave_request_part_reader. The function sets app.leave_request_reader itself for
--   every caller ('' first, so a value the caller set beforehand never widens what it reads,
--   then 'on' only for that group) and puts the caller's value back before returning (VOLATILE
--   for that reason).
CREATE FUNCTION app_leave_request_parts(p_leave_request_id uuid)
  RETURNS TABLE (leave_request_part_id uuid, branch_id uuid, status text, decided_by uuid,
                 decided_at timestamptz, note text, version integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_reader text := pg_catalog.current_setting('app.leave_request_reader', true);
  v_teacher uuid;
  v_home uuid;
  v_all boolean;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RETURN;
  END IF;
  -- Never trust a caller-set marker: off for the request lookup and for everyone but v_all.
  PERFORM pg_catalog.set_config('app.leave_request_reader', '', true);
  SELECT r.teacher_id, r.home_branch_id INTO v_teacher, v_home
    FROM public.leave_request r
   WHERE r.tenant_id = public.app_current_tenant_id() AND r.id = p_leave_request_id;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.leave_request_reader', coalesce(v_reader, ''), true);
    RETURN;
  END IF;
  v_all := coalesce(v_teacher = public.app_current_teacher_id()
                    OR public.app_current_role() = 'owner'
                    OR (public.app_current_role() = 'hr' AND public.app_branch_allowed(v_home)), false);
  PERFORM pg_catalog.set_config('app.leave_request_reader', CASE WHEN v_all THEN 'on' ELSE '' END, true);
  RETURN QUERY
  SELECT p.id, p.branch_id, p.status, p.decided_by, p.decided_at, p.note, p.version
    FROM public.leave_request_part p
   WHERE p.tenant_id = public.app_current_tenant_id() AND p.leave_request_id = p_leave_request_id
   ORDER BY p.branch_id;
  PERFORM pg_catalog.set_config('app.leave_request_reader', coalesce(v_reader, ''), true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_request_parts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave_request_parts(uuid) TO iem_app;
--> statement-breakpoint

-- ===== substitution: the log of substitute assignments (#76 AC4) ==============================
-- Branch-scoped; read by the staff of the branch, a teacher only rows about sessions they teach
-- or cover. The app has SELECT only: rows are written by class_session_substitution_log, in the
-- caller's statement and under the caller's branch policy (the caller just wrote the session).
ALTER TABLE substitution ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE substitution FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON substitution
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY substitution_teacher_select ON substitution AS RESTRICTIVE FOR SELECT
  USING (app_current_role() IS DISTINCT FROM 'teacher'
         OR coalesce(app_current_teacher_id() IN (teacher_id, substitute_teacher_id), false));
--> statement-breakpoint
GRANT SELECT ON substitution TO iem_app;
--> statement-breakpoint
CREATE FUNCTION class_session_substitution_log() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.substitute_teacher_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.substitute_teacher_id IS DISTINCT FROM OLD.substitute_teacher_id) THEN
    INSERT INTO public.substitution
      (tenant_id, branch_id, class_session_id, teacher_id, substitute_teacher_id, assigned_by)
    VALUES (NEW.tenant_id, NEW.branch_id, NEW.id, NEW.teacher_id, NEW.substitute_teacher_id,
            public.app_current_user_id());
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_session_substitution_log() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_session_substitution_log
  AFTER INSERT OR UPDATE OF substitute_teacher_id ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_substitution_log();
--> statement-breakpoint
-- Backfill: one row per session that already has a substitute (who and when unknown: assigned_by
-- NULL, assigned_at = the session's last change). FORCE RLS lifted for this statement only.
ALTER TABLE substitution NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE class_session NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO substitution (tenant_id, branch_id, class_session_id, teacher_id, substitute_teacher_id, assigned_by, assigned_at)
SELECT s.tenant_id, s.branch_id, s.id, s.teacher_id, s.substitute_teacher_id, NULL, s.updated_at
  FROM class_session s WHERE s.substitute_teacher_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE class_session FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE substitution FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ===== room_booking (#76 AC5) =================================================================
-- Branch-scoped; every staff role of the branch reads the bookings (rooms are shown on
-- timetables), a teacher only those they lead; planned by app_can_plan_schedule() (owner, branch
-- managers, sales). branch_id is fixed after insert (column grants). created_by is stamped.
ALTER TABLE room_booking ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE room_booking FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON room_booking
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY room_booking_teacher_select ON room_booking AS RESTRICTIVE FOR SELECT
  USING (app_current_role() IS DISTINCT FROM 'teacher' OR teacher_id = app_current_teacher_id());
--> statement-breakpoint
CREATE POLICY room_booking_plan_insert ON room_booking AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_plan_schedule());
--> statement-breakpoint
CREATE POLICY room_booking_plan_update ON room_booking AS RESTRICTIVE FOR UPDATE
  USING (app_can_plan_schedule())
  WITH CHECK (app_can_plan_schedule());
--> statement-breakpoint
CREATE POLICY room_booking_plan_delete ON room_booking AS RESTRICTIVE FOR DELETE
  USING (app_can_plan_schedule());
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON room_booking TO iem_app;
--> statement-breakpoint
GRANT UPDATE (room_id, starts_at, ends_at, purpose, teacher_id, note, status, version, updated_at)
  ON room_booking TO iem_app;
--> statement-breakpoint
CREATE FUNCTION room_booking_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := public.app_current_user_id();
  ELSE
    NEW.created_by := OLD.created_by;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION room_booking_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_booking_stamp BEFORE INSERT OR UPDATE ON room_booking
  FOR EACH ROW EXECUTE FUNCTION room_booking_stamp();
--> statement-breakpoint

-- ===== No double booking of a room (#76 AC5, spec 03) =========================================
-- app_room_clash_check(tenant, room, starts, ends, class_session_id, room_booking_id): refuses
-- (23P01 exclusion_violation, constraint room_double_booking) when another class session that is
-- not cancelled, or another booked room booking, uses the room in an overlapping interval
-- ([starts, ends), so back-to-back use is fine). Pass the id of the row being written in its
-- slot (the other NULL). It first takes a transaction-level advisory lock on the room, so
-- concurrent writers of the same room run the check one after the other; under READ COMMITTED
-- (the app's isolation level) each statement of this function sees rows committed before the
-- lock was granted, so the second writer sees the first one's row. At REPEATABLE READ or
-- SERIALIZABLE the check would read the transaction's snapshot and miss it, so it refuses those
-- levels (55000 room_clash_isolation; nothing in the app, seed or tests uses them). Not an exclusion constraint:
-- that would need btree_gist for the uuid column (ADR 0005); the 0015 roster overlap check is
-- the precedent. SECURITY INVOKER: the writer sees every session and booking of the room's branch
-- (planners; a teacher's own write never changes a room or a time). It is the last line of
-- defence, not the clash check: checkClashes (#100) reads sessions and bookings to explain a
-- clash before saving, and maps 23P01 room_double_booking for a concurrent one.
CREATE FUNCTION app_room_clash_check(p_tenant_id uuid, p_room_id uuid, p_starts_at timestamptz,
                                     p_ends_at timestamptz, p_class_session_id uuid, p_room_booking_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'rooms are booked at READ COMMITTED only'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'room_clash_isolation';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('room:' || p_tenant_id::text || ':' || p_room_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.class_session s
              WHERE s.tenant_id = p_tenant_id AND s.room_id = p_room_id AND s.status <> 'cancelled'
                AND s.id IS DISTINCT FROM p_class_session_id
                AND s.starts_at < p_ends_at AND s.ends_at > p_starts_at)
     OR EXISTS (SELECT 1 FROM public.room_booking rb
                 WHERE rb.tenant_id = p_tenant_id AND rb.room_id = p_room_id AND rb.status = 'booked'
                   AND rb.id IS DISTINCT FROM p_room_booking_id
                   AND rb.starts_at < p_ends_at AND rb.ends_at > p_starts_at) THEN
    RAISE EXCEPTION 'the room is already in use at that time'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'room_double_booking';
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_room_clash_check(uuid, uuid, timestamptz, timestamptz, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- Called from the triggers below in the writer's own rights: class_session_room_clash and
-- room_booking_guard are SECURITY INVOKER, and a function called from a trigger function needs
-- EXECUTE for the current role (revoking it makes every room write fail with 42501), so the app
-- keeps EXECUTE. Calling it directly gives nothing a SELECT would not: it reads class_session and
-- room_booking under the caller's own policies (another tenant's or a hidden room looks free), and
-- its advisory lock is the same pg_advisory_xact_lock any role may take (#76 review).
GRANT EXECUTE ON FUNCTION app_room_clash_check(uuid, uuid, timestamptz, timestamptz, uuid, uuid) TO iem_app;
--> statement-breakpoint
-- class_session: checked when a session with a room is inserted, gets another room or time, or
-- comes back from cancelled. Other updates (marking taught, a substitute, a lesson link) and
-- cancelling skip the check, so sessions that already overlapped before 0086 (none in the seed)
-- block only a change that would keep them overlapping.
CREATE FUNCTION class_session_room_clash() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.room_id IS NULL OR NEW.status = 'cancelled' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.room_id IS NOT DISTINCT FROM OLD.room_id AND NEW.starts_at = OLD.starts_at
     AND NEW.ends_at = OLD.ends_at AND OLD.status <> 'cancelled' THEN
    RETURN NULL;
  END IF;
  PERFORM public.app_room_clash_check(NEW.tenant_id, NEW.room_id, NEW.starts_at, NEW.ends_at, NEW.id, NULL);
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_session_room_clash() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_session_room_clash
  AFTER INSERT OR UPDATE OF room_id, starts_at, ends_at, status ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_room_clash();
--> statement-breakpoint
-- room_booking_guard (AFTER INSERT OR UPDATE; after row-level security, like a constraint):
-- * a booking gets an active room (23514 room_booking_room_inactive) and an active teacher
--   (23514 room_booking_teacher_inactive) when it is made or they change; the key to
--   teacher_branch keeps the teacher at the room's branch;
-- * a booked booking is checked for double booking when made, moved, given another room or
--   booked again after a cancellation.
CREATE FUNCTION room_booking_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.room_id <> OLD.room_id)
     AND NOT EXISTS (SELECT 1 FROM public.room r
                      WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.room_id AND r.is_active) THEN
    RAISE EXCEPTION 'the room is not in use any more'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_room_inactive';
  END IF;
  IF NEW.teacher_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id)
     AND NOT EXISTS (SELECT 1 FROM public.teacher t
                      WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.teacher_id AND t.is_active) THEN
    RAISE EXCEPTION 'the teacher is not active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_teacher_inactive';
  END IF;
  IF NEW.status = 'booked'
     AND (TG_OP = 'INSERT' OR NEW.room_id <> OLD.room_id OR NEW.starts_at <> OLD.starts_at
          OR NEW.ends_at <> OLD.ends_at OR OLD.status <> 'booked') THEN
    PERFORM public.app_room_clash_check(NEW.tenant_id, NEW.room_id, NEW.starts_at, NEW.ends_at, NULL, NEW.id);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION room_booking_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_booking_guard
  AFTER INSERT OR UPDATE ON room_booking
  FOR EACH ROW EXECUTE FUNCTION room_booking_guard();
--> statement-breakpoint
-- Busy slot of a booking's teacher (SECURITY DEFINER like class_session_busy_sync): one slot per
-- booked booking with a teacher, at the booking's branch and times.
CREATE FUNCTION room_booking_busy_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.starts_at = OLD.starts_at AND NEW.ends_at = OLD.ends_at
     AND NEW.teacher_id IS NOT DISTINCT FROM OLD.teacher_id AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM public.teacher_busy_slot b
     WHERE b.tenant_id = OLD.tenant_id AND b.source_type = 'room_booking' AND b.source_id = OLD.id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.teacher_id IS NOT NULL AND NEW.status = 'booked' THEN
    INSERT INTO public.teacher_busy_slot
      (tenant_id, teacher_id, branch_id, starts_at, ends_at, source_type, source_id)
    VALUES (NEW.tenant_id, NEW.teacher_id, NEW.branch_id, NEW.starts_at, NEW.ends_at, 'room_booking', NEW.id);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION room_booking_busy_sync() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_booking_busy_sync
  AFTER INSERT OR UPDATE OR DELETE ON room_booking
  FOR EACH ROW EXECUTE FUNCTION room_booking_busy_sync();
--> statement-breakpoint
-- Sessions that already overlap in a room are left as they are (the UI allowed it before 0086;
-- refusing the migration would block a deploy): the check above refuses only a change that keeps
-- such a session overlapping. Find them with the self-join on class_session in architecture.md §4.

-- ===== Rosters: make-up and trial places (#76 AC6; closes the architecture.md §5 item) =========
-- class_enrolment_course_guard (AFTER INSERT OR UPDATE OF joined_on, left_on, tag; SECURITY
-- INVOKER), 0015's rules for regular places plus:
-- * the tag never changes after insert (23514 class_enrolment_tag_fixed): a place is made as
--   what it is;
-- * makeup: like a regular place, the enrolment's course is the class's course and the enrolment
--   is active, but it is a one-day place (class_enrolment_one_day_check) outside the overlap rule
--   (the student keeps their own class that day);
-- * trial: no enrolment (class_enrolment_trial_check); the student is a student of the class's
--   branch (23514 class_enrolment_trial_student), usually a lead;
-- * the overlap rule (one regular place of an enrolment per day, across classes) counts regular
--   rows only.
-- Whether a student sits in two sessions at the same time (a make-up or trial next to their own
-- class) is checkClashes' job (#100), like teacher clashes; capacity stays with the slice code.
CREATE OR REPLACE FUNCTION class_enrolment_course_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.tag IS DISTINCT FROM OLD.tag THEN
    RAISE EXCEPTION 'a roster place keeps its tag; remove it and add the place again'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'class_enrolment_tag_fixed';
  END IF;
  IF NEW.tag = 'trial' THEN
    IF TG_OP = 'INSERT' AND NOT EXISTS (
      SELECT 1 FROM public.student st
      WHERE st.tenant_id = NEW.tenant_id AND st.id = NEW.student_id AND st.branch_id = NEW.branch_id
    ) THEN
      RAISE EXCEPTION 'a trial place is for a student of the class''s branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'class_enrolment_trial_student';
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM public.enrolment e
    JOIN public.class c ON c.tenant_id = e.tenant_id AND c.course_id = e.course_id
    WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND c.id = NEW.class_id
  ) THEN
    RAISE EXCEPTION 'a student joins a class of the course they are enrolled in'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (TG_OP = 'INSERT'
      OR NEW.joined_on < OLD.joined_on
      OR (OLD.left_on IS NOT NULL AND (NEW.left_on IS NULL OR NEW.left_on > OLD.left_on)))
     AND NOT EXISTS (
       SELECT 1 FROM public.enrolment e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status = 'active'
     ) THEN
    RAISE EXCEPTION 'only an active enrolment can be placed in a class'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tag <> 'regular' THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('class_enrolment:' || NEW.tenant_id::text || ':' || NEW.enrolment_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.class_enrolment o
    WHERE o.tenant_id = NEW.tenant_id AND o.enrolment_id = NEW.enrolment_id AND o.id <> NEW.id
      AND o.tag = 'regular'
      AND o.joined_on <= coalesce(NEW.left_on, 'infinity'::date)
      AND NEW.joined_on <= coalesce(o.left_on, 'infinity'::date)
  ) THEN
    RAISE EXCEPTION 'an enrolment is on one class roster at a time; leave the other class the day before joining'
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
DROP TRIGGER class_enrolment_course_guard ON class_enrolment;
--> statement-breakpoint
CREATE TRIGGER class_enrolment_course_guard
  AFTER INSERT OR UPDATE OF joined_on, left_on, tag ON class_enrolment
  FOR EACH ROW EXECUTE FUNCTION class_enrolment_course_guard();
--> statement-breakpoint

-- ===== Make-up credits: only a regular place earns one (#76 review; 0082, #125) ==================
-- 0082's app_makeup_credit_sync_marks, unchanged but for one rule: an excused mark on a make-up
-- or trial place (class_enrolment.tag <> 'regular') is `not_eligible`, like a place without an
-- enrolment. A make-up place already uses a credit (or a session of the enrolment); excusing it
-- must not mint a new one, and a trial has no enrolment. CREATE OR REPLACE keeps 0082's grants.
-- The down script restores 0082's text verbatim.
CREATE OR REPLACE FUNCTION app_makeup_credit_sync_marks(p_class_session_id uuid, p_student_ids uuid[])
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

  FOR r IN SELECT a.id AS aid, a.student_id AS sid, ce.enrolment_id AS eid, e.branch_id AS ebranch, ce.tag AS tag
             FROM public.attendance a
             JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
             LEFT JOIN public.enrolment e ON e.tenant_id = ce.tenant_id AND e.id = ce.enrolment_id
            WHERE a.tenant_id = v_tenant AND a.class_session_id = p_class_session_id
              AND a.student_id = ANY (p_student_ids) AND a.status = 'excused'
            ORDER BY a.student_id LOOP
    student_id := r.sid; enrolment_id := r.eid; attendance_id := r.aid; credit_id := NULL;
    kind := NULL; valid_until := NULL; withheld_reason := NULL;
    IF r.eid IS NULL OR r.tag <> 'regular' OR r.ebranch IS DISTINCT FROM v_branch THEN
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

-- ===== Portal: make-up and trial places (#76 review; 0085, #133; defaults row 209) ============
-- 0085's app_portal_student_attendance and app_portal_student_sessions read every class_enrolment
-- row by one rule (roster dates, the enrolment's pause, and for the timetable the class status and
-- the left-before-today rule). That rule already fits the one-day places above: a make-up or trial
-- place covers exactly its day, a make-up place on a paused day of its enrolment is left out (the
-- attendance guard refuses a mark there too: attendance_enrolment_paused), and a trial place has
-- no enrolment, so no pause (app_enrolment_paused_on(NULL, ...) is false). What it missed is the
-- mark: is_makeup was true only when a credit pointed at the session. Both functions are redefined
-- with that one change (same signatures, result columns and rows; CREATE OR REPLACE keeps 0085's
-- grants; the down script restores 0085's text verbatim): is_makeup is also true for a session of
-- a class where the student has a `makeup` place on that local day. A trial session is listed as
-- an ordinary lesson (is_makeup false; no trial column, which would change the contract for #154).
-- has_report / teacher_note keep 0085's rule (a place of any tag in the class covering the day),
-- which is the rule of 0031's lesson page and lessons list: the child sat in that lesson, so its
-- report note to the class is theirs, and has_report true still means the lesson page answers. A
-- credit booked into a session without a place keeps has_report false (the lesson page answers
-- 404 there).
CREATE OR REPLACE FUNCTION app_portal_student_attendance(p_portal_account_id uuid, p_student_id uuid,
                                              p_before_starts_at timestamptz, p_before_session_id uuid,
                                              p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_code text, class_name text,
                 starts_at timestamptz, ends_at timestamptz, session_day date, session_status text,
                 attendance_status text, is_makeup boolean, has_report boolean, teacher_note text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_tz text;
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
    WITH expected AS (
      SELECT s.id AS session_id
        FROM public.class_enrolment ce
        JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
       WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
         AND s.starts_at <= pg_catalog.now()
         AND ce.joined_on <= (s.starts_at AT TIME ZONE v_tz)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE v_tz)::date)
         AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE v_tz)::date)
      UNION
      SELECT m.scheduled_class_session_id
        FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.student_id = p_student_id
         AND m.status IN ('scheduled', 'used') AND m.scheduled_class_session_id IS NOT NULL
    )
    SELECT s.id, c.id, c.code, c.name, s.starts_at, s.ends_at, (s.starts_at AT TIME ZONE v_tz)::date,
           s.status, a.status,
           EXISTS (SELECT 1 FROM public.makeup_credit m
                    WHERE m.tenant_id = s.tenant_id AND m.student_id = p_student_id
                      AND m.scheduled_class_session_id = s.id AND m.status IN ('scheduled', 'used'))
           OR EXISTS (SELECT 1 FROM public.class_enrolment ce
                       WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
                         AND ce.student_id = p_student_id AND ce.tag = 'makeup'
                         AND ce.joined_on = (s.starts_at AT TIME ZONE v_tz)::date),
           lr.id IS NOT NULL, lr.teacher_note
      FROM expected x
      JOIN public.class_session s ON s.tenant_id = v_tenant AND s.id = x.session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      LEFT JOIN public.attendance a
        ON a.tenant_id = s.tenant_id AND a.class_session_id = s.id AND a.student_id = p_student_id
      CROSS JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM public.class_enrolment ce
                        WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
                          AND ce.student_id = p_student_id
                          AND ce.joined_on <= (s.starts_at AT TIME ZONE v_tz)::date
                          AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE v_tz)::date))
          AS on_roster) r
      LEFT JOIN public.lesson_report lr
        ON lr.tenant_id = s.tenant_id AND lr.class_session_id = s.id AND r.on_roster
     WHERE s.starts_at <= pg_catalog.now()
       AND (p_before_starts_at IS NULL
            OR (s.starts_at, s.id) < (p_before_starts_at,
                                      coalesce(p_before_session_id, '00000000-0000-0000-0000-000000000000'::uuid)))
     ORDER BY s.starts_at DESC, s.id DESC
     LIMIT p_limit;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
  RETURNS TABLE (class_session_id uuid, class_id uuid, class_name text, starts_at timestamptz,
                 ends_at timestamptz, status text, branch_name text, room_name text,
                 teacher_display_name text, is_makeup boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    WITH upcoming AS (
      SELECT s.id AS session_id
        FROM public.class_enrolment ce
        JOIN public.tenant t ON t.id = ce.tenant_id
        JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
        JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
       WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
         AND s.ends_at > pg_catalog.now()
         AND c.status IN ('planned', 'open')
         AND (ce.left_on IS NULL OR ce.left_on >= (pg_catalog.now() AT TIME ZONE t.time_zone)::date)
         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
         AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE t.time_zone)::date)
      UNION
      SELECT m.scheduled_class_session_id
        FROM public.makeup_credit m
       WHERE m.tenant_id = v_tenant AND m.student_id = p_student_id
         AND m.status IN ('scheduled', 'used') AND m.scheduled_class_session_id IS NOT NULL
    )
    SELECT s.id, c.id, c.name, s.starts_at, s.ends_at, s.status, b.name, r.name, tc.display_name,
           EXISTS (SELECT 1 FROM public.makeup_credit m
                    WHERE m.tenant_id = s.tenant_id AND m.student_id = p_student_id
                      AND m.scheduled_class_session_id = s.id AND m.status IN ('scheduled', 'used'))
           OR EXISTS (SELECT 1 FROM public.class_enrolment ce JOIN public.tenant t ON t.id = ce.tenant_id
                       WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
                         AND ce.student_id = p_student_id AND ce.tag = 'makeup'
                         AND ce.joined_on = (s.starts_at AT TIME ZONE t.time_zone)::date)
      FROM upcoming x
      JOIN public.class_session s ON s.tenant_id = v_tenant AND s.id = x.session_id
      JOIN public.class c ON c.tenant_id = s.tenant_id AND c.id = s.class_id
      JOIN public.branch b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
      LEFT JOIN public.room r ON r.tenant_id = s.tenant_id AND r.id = s.room_id
      LEFT JOIN public.teacher tc
        ON tc.tenant_id = s.tenant_id AND tc.id = coalesce(s.substitute_teacher_id, s.teacher_id)
     WHERE s.ends_at > pg_catalog.now()
     ORDER BY s.starts_at, s.id
     LIMIT p_limit;
END
$$;
