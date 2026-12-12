CREATE TABLE "schedule_notice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"changed_by" uuid,
	"window_starts_at" timestamp with time zone NOT NULL,
	"window_ends_at" timestamp with time zone NOT NULL,
	"formed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "schedule_notice_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "schedule_notice_tenant_id_branch_key" UNIQUE("tenant_id","id","branch_id"),
	CONSTRAINT "schedule_notice_window_check" CHECK ("schedule_notice"."window_ends_at" > "schedule_notice"."window_starts_at")
);
--> statement-breakpoint
CREATE TABLE "schedule_notice_change" (
	"tenant_id" uuid NOT NULL,
	"schedule_change_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	CONSTRAINT "schedule_notice_change_pkey" PRIMARY KEY("tenant_id","schedule_change_id")
);
--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_related_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_notice" ADD CONSTRAINT "schedule_notice_changed_by_fk" FOREIGN KEY ("tenant_id","changed_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_notice_change" ADD CONSTRAINT "schedule_notice_change_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_notice_change" ADD CONSTRAINT "schedule_notice_change_notice_fk" FOREIGN KEY ("tenant_id","notice_id","branch_id") REFERENCES "public"."schedule_notice"("tenant_id","id","branch_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_notice_change" ADD CONSTRAINT "schedule_notice_change_change_fk" FOREIGN KEY ("tenant_id","schedule_change_id") REFERENCES "public"."schedule_change"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_notice_tenant_branch_formed_idx" ON "schedule_notice" USING btree ("tenant_id","branch_id","formed_at");--> statement-breakpoint
CREATE INDEX "schedule_notice_tenant_changed_by_idx" ON "schedule_notice" USING btree ("tenant_id","changed_by") WHERE "schedule_notice"."changed_by" is not null;--> statement-breakpoint
CREATE INDEX "schedule_notice_change_tenant_notice_idx" ON "schedule_notice_change" USING btree ("tenant_id","notice_id");--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_related_type_check" CHECK ("message"."related_type" in ('student', 'enrolment', 'class_session', 'lesson_report', 'exercise', 'absence_report', 'schedule_notice'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student', 'trial_confirmation:class_session'));
--> statement-breakpoint
-- ===== #139 hand-written part ==================================================================
-- Parents are told when a session moves, is cancelled, changes room or gets a substitute (issue
-- #139, slice C; spec 03 "Schedule change alerts"; defaults rows 60 and 269-274; ADR 0011 §3f;
-- architecture.md §4 "Migrated: schedule change messages (#139)"). Generated above from
-- src/db/schema.ts: the tables schedule_notice and schedule_notice_change, the related type
-- `schedule_notice` (message_related_type_check) and the pair `schedule_change:schedule_notice`
-- replacing `schedule_change:class_session` (message_type_related_check; no message of that type
-- was ever filed: no code enqueued one before #139). Hand-written below:
--
--   1. RLS and grants of the two tables: written only by app_schedule_notice_collect (system),
--      read by the system actor and the owner and branch managers of the branch.
--   2. schedule_change_portal_read: the portal's marks (5) read the log through a definer.
--   3. app_schedule_notice_student_items(notice, student, at): what changed for one student, the
--      rule every reader below shares (invoker helper, not callable by the app).
--   4. app_schedule_notice_obsolete(notice, student, at): the message is no longer due.
--   5. app_schedule_notice_collect(at): the job's entry point (system actor only): gathers the
--      changes of each staff member and branch whose window has closed into notices and returns
--      the students to message. The job files the messages (ADR 0011 §3: system inserts).
--   6. The worker's reads: app_message_related_holds, app_message_obsolete and
--      app_message_render_values (0094's, plus schedule_notice), and
--      app_schedule_notice_message_items(message) (every item, with class and room names).
--   7. app_portal_session_changes(account, student, sessions): the portal timetable's marks.
--
-- Numbering: 0133 at journal idx 103 (`when` 1796928000000), after 0132_makeup_scheduling (#126,
-- idx 102; snapshot 0133_snapshot.json chained after 0132_snapshot.json, which follows 0130's).
-- Renumbered from 0126, then from 0131 when 0132 (#126) landed on main first, so the newest
-- migration carries the highest number (drizzle-kit takes the last snapshot by file name). 0130 changes only login, reset-link and user-branch
-- functions and two token policies, none of them touched here. 0132 changes make-up credit, place,
-- booking, sessions-used and audit-category functions and the audit action list; it leaves the
-- message CHECKs and the message functions replaced here alone, and its make-up messages keep the
-- makeup_confirmation / makeup_reminder types about a class_session, which the CHECKs below keep.
-- This migration adds no audit action, so the audit list stays 0132's. 0129 touches none of the objects this
-- migration creates or replaces; its anonymous-actor policies on teacher, course and tenant_setting
-- are `TO iem_app` and so do not apply to app_portal_session_changes (SECURITY DEFINER, owner role),
-- which reads only class_session (substitute_teacher_id), never teacher.
-- Rollback: drizzle/down/0133_schedule_notices.sql.

-- ===== 1. schedule_notice, schedule_notice_change: RLS and grants ==============================
ALTER TABLE schedule_notice ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE schedule_notice FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON schedule_notice
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- Readers: the system actor (job, worker) and those who read messages (owner, branch managers).
CREATE POLICY schedule_notice_select ON schedule_notice AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager')), false));
--> statement-breakpoint
-- Writer: app_schedule_notice_collect() only (runs as iem_owner) for the system actor. The app
-- role has SELECT only; these hold even if a grant were added by mistake.
CREATE POLICY schedule_notice_insert ON schedule_notice AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY schedule_notice_update ON schedule_notice AS RESTRICTIVE FOR UPDATE
  USING (false) WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY schedule_notice_delete ON schedule_notice AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT ON schedule_notice TO iem_app;
--> statement-breakpoint
ALTER TABLE schedule_notice_change ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE schedule_notice_change FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON schedule_notice_change
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY schedule_notice_change_select ON schedule_notice_change AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager')), false));
--> statement-breakpoint
CREATE POLICY schedule_notice_change_insert ON schedule_notice_change AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY schedule_notice_change_update ON schedule_notice_change AS RESTRICTIVE FOR UPDATE
  USING (false) WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY schedule_notice_change_delete ON schedule_notice_change AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT ON schedule_notice_change TO iem_app;
--> statement-breakpoint

-- ===== 2. The portal reads the change log through its definer ==================================
-- Same shape as class_session_portal_read (0015): the owner role (definers) under the anonymous
-- actor of the tenant. Only app_portal_session_changes (7) reads schedule_change in a portal
-- request, for the sessions of the account's eligible student; the app role is unchanged.
CREATE POLICY schedule_change_portal_read ON schedule_change FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint

-- ===== 3. What changed for one student =========================================================
-- The items of notice p_notice_id for student p_student_id at p_at (defaults rows 60, 269-272).
-- Invoker; called by the definers below (iem_owner under the system actor). One row per session
-- whose state differs between what the family was last told and the newest gathered change:
--
--   * Sessions: those of the notice's changes, plus those of earlier notices of the branch
--     (formed within the horizon) addressed to this student whose message has not reached the
--     family yet (queued, waiting approval, held by quiet hours) or was cancelled (superseded or
--     undone): a later notice carries them, and the earlier message is then obsolete (4).
--   * Told: a notice whose message to this student is `sending` or `sent` (any recipient row).
--     A session's chain is its gathered changes (any notice of the branch) after the newest
--     change of a told notice; before = the state before the chain's first change, after = the
--     state after its last change. Changes not gathered yet are not in the chain: the next
--     notice tells them.
--   * Kind: `cancelled` (existed, now cancelled), `added` (an added or replacement session that
--     did not exist before), `moved` (start or end differs; room and teacher may differ too),
--     `room` (same times, other room), `teacher` (same times and room, other teacher or
--     substitute: coalesce(substitute, teacher)). Nothing when before and after are the same:
--     an undo leaves no item (AC3). A cancelled session and an added session of the same class
--     at exactly its times cancel out (a closure removed and its session put back, #102).
--   * Roster: the student holds a place in the session's class on its day (after, or before for
--     a cancelled one; tenant time zone), and the place's enrolment is not paused that day (0054).
--   * Horizon (AC2): the later of before and after starts after p_at, and the earlier one is at
--     most `messaging.schedule_change_horizon_days` (60) days after p_at.
-- The teacher before a chain without moves is the session's current one (the log keeps the
-- substitute in `substitute` rows and the class teacher in moves only); a move that hands the
-- session to its substitute therefore reads as a teacher change (defaults row 271).
CREATE FUNCTION app_schedule_notice_student_items(p_notice_id uuid, p_student_id uuid, p_at timestamptz)
  RETURNS TABLE (class_session_id uuid, class_id uuid, kind text,
                 previous_starts_at timestamptz, previous_ends_at timestamptz, previous_room_id uuid,
                 starts_at timestamptz, ends_at timestamptz, room_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  WITH n AS (
    SELECT sn.tenant_id, sn.id, sn.branch_id, sn.formed_at, t.time_zone,
           public.app_setting_int('messaging.schedule_change_horizon_days', 60, 1, 365) AS horizon
      FROM public.schedule_notice sn
      JOIN public.tenant t ON t.id = sn.tenant_id
     WHERE sn.tenant_id = public.app_current_tenant_id() AND sn.id = p_notice_id
       AND p_student_id IS NOT NULL AND p_at IS NOT NULL
  ), told AS (
    SELECT DISTINCT x.related_id AS notice_id
      FROM n JOIN public.message x
        ON x.tenant_id = n.tenant_id AND x.student_id = p_student_id AND x.branch_id = n.branch_id
       AND x.message_type = 'schedule_change' AND x.related_type = 'schedule_notice'
       AND x.status IN ('sending', 'sent')
  ), carried AS (
    SELECT m.id AS notice_id
      FROM n JOIN public.schedule_notice m
        ON m.tenant_id = n.tenant_id AND m.branch_id = n.branch_id
       AND (m.formed_at, m.id) < (n.formed_at, n.id)
       AND m.formed_at > p_at - pg_catalog.make_interval(days => n.horizon)
     WHERE EXISTS (SELECT 1 FROM public.message x
                    WHERE x.tenant_id = m.tenant_id AND x.related_type = 'schedule_notice' AND x.related_id = m.id
                      AND x.message_type = 'schedule_change' AND x.student_id = p_student_id
                      AND x.status IN ('queued', 'waiting_approval', 'held_quiet_hours', 'cancelled'))
       AND NOT EXISTS (SELECT 1 FROM told WHERE told.notice_id = m.id)
  ), sess AS (
    SELECT DISTINCT c.class_session_id AS session_id
      FROM n
      JOIN public.schedule_notice_change l
        ON l.tenant_id = n.tenant_id
       AND (l.notice_id = n.id OR l.notice_id IN (SELECT carried.notice_id FROM carried))
      JOIN public.schedule_change c ON c.tenant_id = l.tenant_id AND c.id = l.schedule_change_id
     WHERE c.class_session_id IS NOT NULL
  ), chg AS (
    SELECT c.id, c.class_session_id AS session_id, c.class_id AS cls, c.kind AS k, c.changed_at,
           c.previous_starts_at AS p_start, c.previous_ends_at AS p_end, c.previous_room_id AS p_room,
           c.previous_teacher_id AS p_teacher, c.starts_at AS n_start, c.ends_at AS n_end,
           c.room_id AS n_room, c.teacher_id AS n_teacher,
           max(CASE WHEN told.notice_id IS NOT NULL THEN c.changed_at END)
             OVER (PARTITION BY c.class_session_id) AS told_upto
      FROM n
      JOIN sess ON true
      JOIN public.schedule_change c ON c.tenant_id = n.tenant_id AND c.class_session_id = sess.session_id
      JOIN public.schedule_notice_change l ON l.tenant_id = c.tenant_id AND l.schedule_change_id = c.id
      LEFT JOIN told ON told.notice_id = l.notice_id
  ), agg AS (
    SELECT ch.session_id,
           (pg_catalog.array_agg(ch.cls))[1] AS cls,
           (pg_catalog.array_agg(ch.k ORDER BY ch.changed_at, ch.id))[1] AS first_kind,
           (pg_catalog.array_agg(ch.k ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS last_kind,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_start ELSE ch.n_start END
                                 ORDER BY ch.changed_at, ch.id))[1] AS b_start,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_end ELSE ch.n_end END
                                 ORDER BY ch.changed_at, ch.id))[1] AS b_end,
           (pg_catalog.array_agg(CASE WHEN ch.k IN ('moved', 'cancelled') THEN ch.p_room ELSE ch.n_room END
                                 ORDER BY ch.changed_at, ch.id))[1] AS b_room,
           (pg_catalog.array_agg(ch.n_start ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS a_start,
           (pg_catalog.array_agg(ch.n_end ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS a_end,
           (pg_catalog.array_agg(ch.n_room ORDER BY ch.changed_at DESC, ch.id DESC))[1] AS a_room,
           pg_catalog.bool_or(ch.k IN ('moved', 'cancelled')) AS has_move,
           (pg_catalog.array_agg(ch.p_teacher ORDER BY ch.changed_at, ch.id)
              FILTER (WHERE ch.k IN ('moved', 'cancelled')))[1] AS b_main,
           pg_catalog.bool_or(ch.k IN ('moved', 'added', 'replacement')) AS has_assign,
           (pg_catalog.array_agg(ch.n_teacher ORDER BY ch.changed_at DESC, ch.id DESC)
              FILTER (WHERE ch.k IN ('moved', 'added', 'replacement')))[1] AS a_main,
           pg_catalog.bool_or(ch.k = 'substitute') AS has_sub,
           (pg_catalog.array_agg(ch.p_teacher ORDER BY ch.changed_at, ch.id) FILTER (WHERE ch.k = 'substitute'))[1] AS b_sub,
           (pg_catalog.array_agg(ch.n_teacher ORDER BY ch.changed_at DESC, ch.id DESC)
              FILTER (WHERE ch.k = 'substitute'))[1] AS a_sub
      FROM chg ch
     WHERE ch.told_upto IS NULL OR ch.changed_at > ch.told_upto
     GROUP BY ch.session_id
  ), st AS (
    SELECT a.session_id, a.cls, a.b_start, a.b_end, a.b_room, a.a_start, a.a_end, a.a_room,
           a.first_kind NOT IN ('added', 'replacement') AS b_exists,
           a.last_kind <> 'cancelled' AS a_exists,
           coalesce(CASE WHEN a.has_sub THEN a.b_sub ELSE cs.substitute_teacher_id END,
                    CASE WHEN a.has_move THEN a.b_main ELSE cs.teacher_id END) AS b_teacher,
           coalesce(CASE WHEN a.has_sub THEN a.a_sub ELSE cs.substitute_teacher_id END,
                    CASE WHEN a.has_assign THEN a.a_main
                         WHEN a.has_move THEN a.b_main ELSE cs.teacher_id END) AS a_teacher
      FROM agg a
      JOIN public.class_session cs ON cs.tenant_id = public.app_current_tenant_id() AND cs.id = a.session_id
  ), k AS (
    SELECT st.*,
           CASE WHEN st.b_exists AND NOT st.a_exists THEN 'cancelled'
                WHEN NOT st.b_exists AND st.a_exists THEN 'added'
                WHEN st.b_exists AND st.a_exists AND (st.b_start, st.b_end) IS DISTINCT FROM (st.a_start, st.a_end) THEN 'moved'
                WHEN st.b_exists AND st.a_exists AND st.b_room IS DISTINCT FROM st.a_room THEN 'room'
                WHEN st.b_exists AND st.a_exists AND st.b_teacher IS DISTINCT FROM st.a_teacher THEN 'teacher'
           END AS kind
      FROM st
  ), paired AS (
    SELECT k.* FROM k
     WHERE k.kind IS NOT NULL
       AND NOT (k.kind = 'cancelled' AND EXISTS (
             SELECT 1 FROM k q WHERE q.kind = 'added' AND q.cls = k.cls AND q.a_start = k.b_start AND q.a_end = k.b_end))
       AND NOT (k.kind = 'added' AND EXISTS (
             SELECT 1 FROM k p WHERE p.kind = 'cancelled' AND p.cls = k.cls AND p.b_start = k.a_start AND p.b_end = k.a_end))
  )
  SELECT p.session_id, p.cls, p.kind,
         CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.b_exists THEN p.b_end END,
         CASE WHEN p.b_exists THEN p.b_room END,
         CASE WHEN p.a_exists THEN p.a_start END, CASE WHEN p.a_exists THEN p.a_end END,
         CASE WHEN p.a_exists THEN p.a_room END
    FROM paired p
    JOIN n ON true
   WHERE GREATEST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END) > p_at
     AND LEAST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END)
         <= p_at + pg_catalog.make_interval(days => n.horizon)
     AND EXISTS (
       SELECT 1 FROM public.class_enrolment ce
        WHERE ce.tenant_id = n.tenant_id AND ce.class_id = p.cls AND ce.student_id = p_student_id
          AND ce.joined_on <= ((CASE WHEN p.a_exists THEN p.a_start ELSE p.b_start END) AT TIME ZONE n.time_zone)::date
          AND (ce.left_on IS NULL
               OR ce.left_on >= ((CASE WHEN p.a_exists THEN p.a_start ELSE p.b_start END) AT TIME ZONE n.time_zone)::date)
          AND NOT public.app_enrolment_paused_on(ce.enrolment_id,
                ((CASE WHEN p.a_exists THEN p.a_start ELSE p.b_start END) AT TIME ZONE n.time_zone)::date))
   ORDER BY LEAST(CASE WHEN p.b_exists THEN p.b_start END, CASE WHEN p.a_exists THEN p.a_start END), p.session_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_schedule_notice_student_items(uuid, uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint

-- ===== 4. When the message is no longer due ====================================================
-- A later notice of the branch has a message for the student (it carries this one's sessions),
-- or nothing is left to tell (every change undone, the student left the class or is paused, the
-- sessions are past or beyond the horizon). Invoker, for app_message_obsolete.
CREATE FUNCTION app_schedule_notice_obsolete(p_notice_id uuid, p_student_id uuid, p_at timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (
           SELECT 1 FROM public.schedule_notice n
             JOIN public.schedule_notice m
               ON m.tenant_id = n.tenant_id AND m.branch_id = n.branch_id AND (m.formed_at, m.id) > (n.formed_at, n.id)
             JOIN public.message x
               ON x.tenant_id = m.tenant_id AND x.related_type = 'schedule_notice' AND x.related_id = m.id
              AND x.message_type = 'schedule_change' AND x.student_id = p_student_id
            WHERE n.tenant_id = public.app_current_tenant_id() AND n.id = p_notice_id)
         OR NOT EXISTS (SELECT 1 FROM public.app_schedule_notice_student_items(p_notice_id, p_student_id, p_at)) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_schedule_notice_obsolete(uuid, uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint

-- ===== 5. The job's entry point =================================================================
-- app_schedule_notice_collect(p_at): `system` actor with every branch of the center (42501
-- otherwise); one run per center at a time (advisory lock). Repeats: take the staff member and
-- branch whose oldest change not yet in a notice is oldest, if that change is at least the window
-- (`messaging.schedule_change_window_minutes`, 10) before p_at; make a notice of it and of every
-- change of theirs at that branch from it up to (not including) window later; return the
-- students to message: those with a place in a class of the notice's changes (any dates) who have
-- an item (3) and belong to the branch (app_message_recipient_in_branch, as message_insert
-- requires). The job inserts one student-kind `schedule_change` message per row (ADR 0011 §3a fans
-- it out). Only changes from the last day count: older ones (the job was off, the flag was off)
-- are never messaged. Changes whose session was deleted by a regeneration are skipped.
-- Returns ids only.
CREATE FUNCTION app_schedule_notice_collect(p_at timestamptz DEFAULT now())
  RETURNS TABLE (notice_id uuid, branch_id uuid, student_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_window interval;
  v_branch uuid;
  v_by uuid;
  v_first timestamptz;
  v_notice uuid;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'only the schedule notice job (system actor) gathers schedule changes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.branch b
              WHERE b.tenant_id = v_tenant AND NOT coalesce(public.app_branch_allowed(b.id), false)) THEN
    RAISE EXCEPTION 'the schedule notice job needs every branch of the center in its context'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'p_at is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('schedule_notice:' || v_tenant::text, 0));
  v_window := pg_catalog.make_interval(mins => public.app_setting_int('messaging.schedule_change_window_minutes', 10, 1, 120));

  LOOP
    SELECT c.branch_id, c.changed_by, min(c.changed_at)
      INTO v_branch, v_by, v_first
      FROM public.schedule_change c
     WHERE c.tenant_id = v_tenant
       AND c.changed_at > p_at - interval '1 day' AND c.changed_at <= p_at
       AND c.class_session_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.schedule_notice_change l
                        WHERE l.tenant_id = v_tenant AND l.schedule_change_id = c.id)
     GROUP BY c.branch_id, c.changed_by
    HAVING min(c.changed_at) + v_window <= p_at
     ORDER BY min(c.changed_at), c.branch_id, c.changed_by
     LIMIT 1;
    EXIT WHEN NOT FOUND;

    INSERT INTO public.schedule_notice AS sn (tenant_id, branch_id, changed_by, window_starts_at, window_ends_at)
    VALUES (v_tenant, v_branch, v_by, v_first, v_first + v_window)
    RETURNING sn.id INTO v_notice;

    INSERT INTO public.schedule_notice_change AS l (tenant_id, schedule_change_id, notice_id, branch_id)
    SELECT v_tenant, c.id, v_notice, c.branch_id
      FROM public.schedule_change c
     WHERE c.tenant_id = v_tenant AND c.branch_id = v_branch AND c.changed_by IS NOT DISTINCT FROM v_by
       AND c.changed_at >= v_first AND c.changed_at < v_first + v_window AND c.changed_at <= p_at
       AND c.class_session_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.schedule_notice_change x
                        WHERE x.tenant_id = v_tenant AND x.schedule_change_id = c.id);

    RETURN QUERY
      SELECT v_notice, v_branch, r.sid
        FROM (SELECT DISTINCT ce.student_id AS sid
                FROM public.class_enrolment ce
               WHERE ce.tenant_id = v_tenant
                 AND ce.class_id IN (SELECT c.class_id
                                       FROM public.schedule_notice_change l
                                       JOIN public.schedule_change c ON c.tenant_id = l.tenant_id AND c.id = l.schedule_change_id
                                      WHERE l.tenant_id = v_tenant AND l.notice_id = v_notice)) r
       WHERE EXISTS (SELECT 1 FROM public.app_schedule_notice_student_items(v_notice, r.sid, p_at))
         AND coalesce(public.app_message_recipient_in_branch(r.sid, NULL, v_branch), false)
       ORDER BY r.sid;
  END LOOP;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_schedule_notice_collect(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_schedule_notice_collect(timestamptz) TO iem_app;
--> statement-breakpoint

-- ===== 6. The worker's reads =====================================================================
-- What it is about: 0094's app_message_related_holds, verbatim but for the pair list (schedule_change
-- is about a schedule_notice now) and one case: a schedule_notice holds while it exists in the
-- message's branch. Whether the student is still concerned is the obsolete rule (4): a student
-- who left the class gets `cancelled`, not related_mismatch. app_message_related_belongs (the staff
-- enqueue check) has no schedule_notice case (ELSE false): staff never file these messages.
CREATE OR REPLACE FUNCTION app_message_related_holds(p_message_type text, p_related_type text, p_related_id uuid,
                                                     p_student_id uuid, p_branch_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_tenant_id() IS NOT NULL
         AND p_related_id IS NOT NULL AND p_student_id IS NOT NULL AND p_branch_id IS NOT NULL
         AND (p_message_type || ':' || p_related_type) IN ('absent_notice:class_session',
               'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report',
               'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment',
               'renewal_reminder:enrolment', 'makeup_confirmation:class_session',
               'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student',
               'trial_confirmation:class_session')
         AND CASE p_related_type
           WHEN 'student' THEN p_related_id = p_student_id
           WHEN 'enrolment' THEN EXISTS (
             SELECT 1 FROM public.enrolment e
              WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_related_id
                AND e.student_id = p_student_id AND e.branch_id = p_branch_id)
           WHEN 'absence_report' THEN EXISTS (
             SELECT 1 FROM public.absence_report a
              WHERE a.tenant_id = public.app_current_tenant_id() AND a.id = p_related_id
                AND a.student_id = p_student_id AND a.branch_id = p_branch_id)
           WHEN 'class_session' THEN EXISTS (
             SELECT 1 FROM public.class_session cs
               JOIN public.tenant t ON t.id = cs.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE cs.tenant_id = public.app_current_tenant_id() AND cs.id = p_related_id
                AND cs.branch_id = p_branch_id
                AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
           WHEN 'lesson_report' THEN EXISTS (
             SELECT 1 FROM public.lesson_report lr
               JOIN public.class_session cs ON cs.tenant_id = lr.tenant_id AND cs.id = lr.class_session_id
               JOIN public.tenant t ON t.id = lr.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = lr.tenant_id AND ce.class_id = lr.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE lr.tenant_id = public.app_current_tenant_id() AND lr.id = p_related_id
                AND lr.branch_id = p_branch_id
                AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
           WHEN 'exercise' THEN EXISTS (
             SELECT 1 FROM public.exercise x
               JOIN public.class_session cs ON cs.tenant_id = x.tenant_id AND cs.id = x.class_session_id
               JOIN public.tenant t ON t.id = cs.tenant_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
                AND ce.joined_on <= (cs.starts_at AT TIME ZONE t.time_zone)::date
                AND (ce.left_on IS NULL OR ce.left_on >= (cs.starts_at AT TIME ZONE t.time_zone)::date)
              WHERE x.tenant_id = public.app_current_tenant_id() AND x.id = p_related_id
                AND x.branch_id = p_branch_id
                AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date))
           WHEN 'schedule_notice' THEN EXISTS (
             SELECT 1 FROM public.schedule_notice sn
              WHERE sn.tenant_id = public.app_current_tenant_id() AND sn.id = p_related_id
                AND sn.branch_id = p_branch_id)
           ELSE false
         END, false) $$;
--> statement-breakpoint
-- When it is no longer due: 0094's app_message_obsolete, verbatim plus one rule: a schedule_change
-- message is `cancelled` by the worker when app_schedule_notice_obsolete (4) says so at pickup
-- (AC3: undone before sending; also superseded by a later notice, or nothing left for the student).
CREATE OR REPLACE FUNCTION app_message_obsolete(p_message_type text, p_related_type text, p_related_id uuid,
                                                p_student_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT CASE
           WHEN p_message_type = 'absent_notice' AND p_related_type = 'class_session' THEN
           NOT EXISTS (SELECT 1 FROM public.attendance a
                        WHERE a.tenant_id = public.app_current_tenant_id() AND a.class_session_id = p_related_id
                          AND a.student_id = p_student_id AND a.status = 'absent')
           OR EXISTS (SELECT 1 FROM public.class_session s
                        JOIN public.tenant t ON t.id = s.tenant_id
                        JOIN public.absence_report ar
                          ON ar.tenant_id = s.tenant_id AND ar.student_id = p_student_id AND ar.status = 'recorded'
                         AND (ar.class_session_id = s.id
                              OR (ar.class_session_id IS NULL
                                  AND ar.from_date <= (s.starts_at AT TIME ZONE t.time_zone)::date
                                  AND ar.to_date >= (s.starts_at AT TIME ZONE t.time_zone)::date))
                       WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_related_id)
           WHEN p_message_type = 'lesson_report_ready' AND p_related_type = 'lesson_report' THEN
           EXISTS (SELECT 1 FROM public.student st
                    WHERE st.tenant_id = public.app_current_tenant_id() AND st.id = p_student_id
                      AND st.status = 'left')
           WHEN p_message_type = 'trial_confirmation' AND p_related_type = 'class_session' THEN
           EXISTS (SELECT 1 FROM public.class_session s
                    WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_related_id
                      AND (s.status = 'cancelled' OR s.starts_at <= now()))
           WHEN p_message_type = 'schedule_change' AND p_related_type = 'schedule_notice' THEN
           public.app_schedule_notice_obsolete(p_related_id, p_student_id, now())
         ELSE false END $$;
--> statement-breakpoint
-- What the worker renders: 0094's app_message_render_values, verbatim but for the schedule_change
-- values (dropped and created again, as 0043 and 0094 did, for the new columns): the FIRST item
-- (3) of the message's student (by its earlier start) gives class_name, previous_starts_at (before;
-- NULL for `added`), session_starts_at (after; NULL for `cancelled`), room_name (after, for
-- `moved` and `room`) and change_kind; change_count is the number of items. Every item with
-- names: app_schedule_notice_message_items (below). change_kind, change_count, room_name are NULL
-- for every other type.
DROP FUNCTION app_message_render_values(uuid);
--> statement-breakpoint
CREATE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean,
                 class_session_id uuid, change_kind text, change_count integer, room_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
  v_class uuid;
  v_session uuid;
  v_room uuid;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message values are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.message_type, x.recipient_kind, x.branch_id, x.student_id, x.guardian_id, x.related_type, x.related_id
    INTO m
    FROM public.message x WHERE x.tenant_id = v_tenant AND x.id = p_message_id
     AND x.status NOT IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  related_ok := public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                 m.branch_id);
  IF NOT related_ok THEN
    RETURN NEXT;
    RETURN;
  END IF;
  cancelled := public.app_message_obsolete(m.message_type, m.related_type, m.related_id, m.student_id);

  SELECT t.name INTO center_name FROM public.tenant t WHERE t.id = v_tenant;
  IF m.message_type NOT IN ('payment_reminder', 'overdue_reminder') THEN
    SELECT s.full_name INTO student_name FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = m.student_id;
  END IF;

  -- The session and class the message is about.
  IF m.related_type = 'class_session' THEN
    v_session := m.related_id;
  ELSIF m.related_type = 'lesson_report' THEN
    SELECT lr.class_session_id INTO v_session
      FROM public.lesson_report lr WHERE lr.tenant_id = v_tenant AND lr.id = m.related_id;
  ELSIF m.related_type = 'exercise' THEN
    SELECT x.class_session_id, x.due_date INTO v_session, due_date
      FROM public.exercise x WHERE x.tenant_id = v_tenant AND x.id = m.related_id;
  ELSIF m.message_type = 'renewal_reminder' THEN
    SELECT c.name,
           CASE WHEN e.sessions_purchased IS NOT NULL THEN GREATEST(0, e.sessions_purchased - (
             SELECT count(*) FROM public.attendance a
               JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
              WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = e.id
                AND a.status IN ('present', 'late', 'absent'))::integer) END
      INTO course_name, sessions_left
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
  ELSIF m.related_type = 'absence_report' THEN
    SELECT a.from_date, a.to_date INTO absence_from, absence_to
      FROM public.absence_report a WHERE a.tenant_id = v_tenant AND a.id = m.related_id;
  ELSIF m.related_type = 'schedule_notice' THEN
    -- 0133 (#139): the first item and the number of items (3).
    SELECT i.class_id, i.kind, i.previous_starts_at, i.starts_at, i.room_id, (count(*) OVER ())::integer
      INTO v_class, change_kind, previous_starts_at, session_starts_at, v_room, change_count
      FROM public.app_schedule_notice_student_items(m.related_id, m.student_id, now()) i
     ORDER BY LEAST(i.previous_starts_at, i.starts_at), i.class_session_id
     LIMIT 1;
    IF v_class IS NOT NULL THEN
      SELECT c.name INTO class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_class;
    ELSE
      change_count := 0;
    END IF;
    IF v_room IS NOT NULL AND change_kind IN ('moved', 'room') THEN
      SELECT r.name INTO room_name FROM public.room r WHERE r.tenant_id = v_tenant AND r.id = v_room;
    END IF;
  END IF;
  IF v_session IS NOT NULL THEN
    SELECT cs.class_id, cs.starts_at INTO v_class, session_starts_at
      FROM public.class_session cs WHERE cs.tenant_id = v_tenant AND cs.id = v_session;
    SELECT c.name INTO class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_class;
    IF m.message_type = 'homework_reminder' THEN
      session_starts_at := NULL; -- the homework text names the due date, not the session
    END IF;
    -- 0043: the session whose portal lesson page the link opens (#94).
    IF m.message_type IN ('lesson_report_ready', 'homework_reminder') THEN
      class_session_id := v_session;
    END IF;
  END IF;
  IF m.message_type IN ('makeup_confirmation', 'makeup_reminder', 'trial_confirmation') THEN
    SELECT b.name INTO branch_name FROM public.branch b WHERE b.tenant_id = v_tenant AND b.id = m.branch_id;
  END IF;

  IF m.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                        'consent_request') THEN
    SELECT pa.id INTO portal_account_id
      FROM public.portal_account pa
     WHERE pa.tenant_id = v_tenant AND pa.status = 'active' AND pa.phone IS NOT NULL
       AND ((m.recipient_kind = 'guardian' AND pa.kind = 'guardian' AND pa.guardian_id = m.guardian_id
             AND EXISTS (SELECT 1 FROM public.guardian g
                          WHERE g.tenant_id = v_tenant AND g.id = m.guardian_id AND g.phone = pa.phone))
            OR (m.recipient_kind = 'student' AND pa.kind = 'student' AND pa.student_id = m.student_id
                AND EXISTS (SELECT 1 FROM public.student s
                             WHERE s.tenant_id = v_tenant AND s.id = m.student_id AND s.phone = pa.phone)))
       AND m.student_id IN (SELECT e.id FROM public.app_portal_eligible_students(
                              pa.kind, coalesce(pa.guardian_id, pa.student_id)) e(id));
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_render_values(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_message_render_values(uuid) TO iem_app;
--> statement-breakpoint
-- Every item of a schedule_change message, for a text that lists them (#139): `system` actor of
-- the tenant only (42501), no row for another type, an unknown id, another tenant's or a final
-- message, or when the related notice no longer holds. Class and room names, UTC instants, kinds
-- (3); never a teacher, a reason or a note. Ordered by the earlier start.
CREATE FUNCTION app_schedule_notice_message_items(p_message_id uuid)
  RETURNS TABLE (class_session_id uuid, class_name text, kind text,
                 previous_starts_at timestamptz, previous_ends_at timestamptz, previous_room_name text,
                 starts_at timestamptz, ends_at timestamptz, room_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message values are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.message_type, x.branch_id, x.student_id, x.related_type, x.related_id INTO m
    FROM public.message x WHERE x.tenant_id = v_tenant AND x.id = p_message_id
     AND x.message_type = 'schedule_change' AND x.related_type = 'schedule_notice'
     AND x.status NOT IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled');
  IF NOT FOUND OR NOT public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                          m.branch_id) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT i.class_session_id, c.name, i.kind, i.previous_starts_at, i.previous_ends_at, pr.name,
           i.starts_at, i.ends_at, r.name
      FROM public.app_schedule_notice_student_items(m.related_id, m.student_id, now()) i
      JOIN public.class c ON c.tenant_id = v_tenant AND c.id = i.class_id
      LEFT JOIN public.room pr ON pr.tenant_id = v_tenant AND pr.id = i.previous_room_id
      LEFT JOIN public.room r ON r.tenant_id = v_tenant AND r.id = i.room_id
     ORDER BY LEAST(i.previous_starts_at, i.starts_at), i.class_session_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_schedule_notice_message_items(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_schedule_notice_message_items(uuid) TO iem_app;
--> statement-breakpoint

-- ===== 7. Portal timetable marks (AC4) ==========================================================
-- app_portal_session_changes(account, student, session ids): for each given session the student
-- may see in the portal (a place in its class on its day, paused or not, or a make-up booked on
-- it: the sessions app_portal_student_sessions lists), how it differs from the plan, from the
-- whole change log (not "since the family was told"): original start and end when a move changed
-- them, whether it was added (`added`, or `replacement` for a cancelled one), whether the room
-- differs from the original one, whether a substitute teaches it, and when it last changed.
-- Sessions without a log row are not returned. Anonymous portal actor only (42501 through
-- app_portal_account_student_ids); at most 50 ids (54000). No names, reasons or notes.
CREATE FUNCTION app_portal_session_changes(p_portal_account_id uuid, p_student_id uuid, p_session_ids uuid[])
  RETURNS TABLE (class_session_id uuid, original_starts_at timestamptz, original_ends_at timestamptz,
                 added_as text, room_changed boolean, substitute boolean, last_changed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF pg_catalog.cardinality(p_session_ids) > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_session_ids IS NULL OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    WITH seen AS (
      SELECT s.id, s.starts_at, s.ends_at, s.room_id, s.substitute_teacher_id
        FROM public.class_session s
        JOIN public.tenant t ON t.id = s.tenant_id
       WHERE s.tenant_id = v_tenant AND s.id = ANY (p_session_ids)
         AND (EXISTS (SELECT 1 FROM public.class_enrolment ce
                       WHERE ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id AND ce.student_id = p_student_id
                         AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
                         AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date))
              OR EXISTS (SELECT 1 FROM public.makeup_credit mc
                          WHERE mc.tenant_id = s.tenant_id AND mc.student_id = p_student_id
                            AND mc.scheduled_class_session_id = s.id AND mc.status IN ('scheduled', 'used')))
    ), log AS (
      SELECT c.class_session_id AS sid,
             (pg_catalog.array_agg(c.kind ORDER BY c.changed_at, c.id))[1] AS first_kind,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_starts_at ELSE c.starts_at END
                                   ORDER BY c.changed_at, c.id))[1] AS o_start,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_ends_at ELSE c.ends_at END
                                   ORDER BY c.changed_at, c.id))[1] AS o_end,
             (pg_catalog.array_agg(CASE WHEN c.kind IN ('moved', 'cancelled') THEN c.previous_room_id ELSE c.room_id END
                                   ORDER BY c.changed_at, c.id))[1] AS o_room,
             max(c.changed_at) AS last_at
        FROM public.schedule_change c
       WHERE c.tenant_id = v_tenant AND c.class_session_id IN (SELECT seen.id FROM seen)
       GROUP BY c.class_session_id
    )
    SELECT s.id,
           CASE WHEN l.first_kind NOT IN ('added', 'replacement')
                     AND (l.o_start, l.o_end) IS DISTINCT FROM (s.starts_at, s.ends_at) THEN l.o_start END,
           CASE WHEN l.first_kind NOT IN ('added', 'replacement')
                     AND (l.o_start, l.o_end) IS DISTINCT FROM (s.starts_at, s.ends_at) THEN l.o_end END,
           CASE WHEN l.first_kind IN ('added', 'replacement') THEN l.first_kind END,
           l.first_kind NOT IN ('added', 'replacement') AND l.o_room IS DISTINCT FROM s.room_id,
           s.substitute_teacher_id IS NOT NULL,
           l.last_at
      FROM seen s JOIN log l ON l.sid = s.id
     ORDER BY s.starts_at, s.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_session_changes(uuid, uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_session_changes(uuid, uuid, uuid[]) TO iem_app;
