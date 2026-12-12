ALTER TABLE "message" DROP CONSTRAINT "message_message_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_related_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";--> statement-breakpoint
ALTER TABLE "message_setting" DROP CONSTRAINT "message_setting_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template" DROP CONSTRAINT "message_template_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template_default" DROP CONSTRAINT "message_template_default_message_type_check";--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_message_type_check" CHECK ("message"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_related_type_check" CHECK ("message"."related_type" in ('student', 'enrolment', 'class_session', 'lesson_report', 'exercise', 'absence_report', 'schedule_notice', 'class_enrolment'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student', 'trial_confirmation:class_session', 'class_change:class_enrolment'));--> statement-breakpoint
ALTER TABLE "message_setting" ADD CONSTRAINT "message_setting_message_type_check" CHECK ("message_setting"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change'));--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_message_type_check" CHECK ("message_template"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change'));--> statement-breakpoint
ALTER TABLE "message_template_default" ADD CONSTRAINT "message_template_default_message_type_check" CHECK ("message_template_default"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change'));
--> statement-breakpoint

-- ===== #378 hand-written part ==================================================================
-- The family is told when a student moves to another class of the same course (issue #378,
-- follow-up of #144 AC3; spec 03 "Classes"; defaults rows 41 and 321; ADR 0011 §3;
-- architecture.md §4 "Migrated: class change message (#378)"). Generated above from
-- src/db/schema.ts: the message type `class_change` in the four type lists (message,
-- message_setting, message_template, message_template_default), the new related type
-- `class_enrolment` (message_related_type_check) and the pair `class_change:class_enrolment`
-- (message_type_related_check): the six message CHECKs, rebuilt from 0133's.
--
-- What the message is about: the NEW roster place a move inserted (0120: class_enrolment with
-- moved_from_id naming the old place), not a session. The old class is read through moved_from_id;
-- the first session of the new class is derived when the worker renders, so a session cancelled
-- or moved between the move and the send does not fail or mislead the message, a move into a class
-- whose sessions are not generated yet can still be filed, and one move gives one message (the
-- queue's idempotency key holds the place id). `schedule_change` (0133) stays about sessions that
-- changed, not about one student's place. Filed by C's moveStudentToClass in the move's own
-- transaction (staff request, recipient kind `student`: the worker fans it out to the family,
-- checks consent and quiet hours, ADR 0011 §3a); whether it is filed at all is the center rule
-- `messaging.class_change_enabled` (TypeScript only, defaults row 321) and the dialog's tick box.
-- Hand-written below:
--
--   1. app_message_type_allowed: sales may file class_change (owner and branch manager already
--      may file every type). Teachers, accountants and HR may not: they cannot move students.
--   2. app_message_rules: the type list.
--   3. app_class_change_first_session(place, at): the first session still to come (invoker; the
--      app may call it under its own row security).
--   4. app_message_related_belongs (staff enqueue check): the class_enrolment case.
--   5. The worker's reads: app_message_related_holds, app_message_obsolete and
--      app_message_render_values (0133's, plus class_change; render values gain the column
--      previous_class_name).
--
-- No table, policy or audit action: the audit list stays 0132's (the move already writes
-- class.student_moved, 0120). No new definer (render values keeps its signature), so the definer
-- inventory is unchanged.
--
-- Numbering: 0135 at journal idx 104 (`when` 1796930000000), after 0133_schedule_notices (#139,
-- idx 103; snapshot 0135_snapshot.json chained after 0133_snapshot.json). 0134 is claimed by
-- another branch not yet on main: whichever of the two merges second rechains its journal entry
-- and snapshot after the other and, if both replace the same message function, unions the bodies.
-- Rollback: drizzle/down/0135_class_change_message.sql.

-- ===== 1. Who files it ==========================================================================
-- 0094's app_message_type_allowed, verbatim but for the sales list (+ class_change): owner and
-- branch manager (every type) and sales, the roles that move students (#144, defaults row 41).
-- Never a teacher, accountant or HR. MESSAGE_TYPES_BY_ROLE in src/db/schema.ts is kept equal.
CREATE OR REPLACE FUNCTION app_message_type_allowed(p_message_type text) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user' AND CASE public.app_current_role()
           WHEN 'owner' THEN true
           WHEN 'branch_manager' THEN true
           WHEN 'accountant' THEN p_message_type IN ('payment_reminder', 'overdue_reminder')
           WHEN 'sales' THEN p_message_type IN ('absence_confirmation', 'makeup_confirmation', 'makeup_reminder',
                                                'payment_reminder', 'overdue_reminder', 'renewal_reminder',
                                                'consent_request', 'trial_confirmation', 'class_change')
           WHEN 'teacher' THEN p_message_type IN ('absent_notice', 'lesson_report_ready', 'homework_reminder',
                                                  'makeup_confirmation', 'makeup_reminder', 'schedule_change')
           ELSE false
         END, false) $$;
--> statement-breakpoint
-- ===== 2. The queue's settings read knows the type =============================================
-- 0094's app_message_rules, verbatim but for its list of types (an unknown type raises 22023).
-- The center may switch class_change off or put it on staff approval (message_setting).
CREATE OR REPLACE FUNCTION app_message_rules(p_message_type text, p_at timestamptz DEFAULT now())
  RETURNS TABLE (message_type text, sending_mode text, enabled boolean, quiet_hours_start time,
                 quiet_hours_end time, time_zone text, quiet_until timestamptz)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_zone text;
  v_start integer;
  v_end integer;
  v_local timestamp;
  v_minute integer;
BEGIN
  IF p_message_type IS NULL OR NOT (p_message_type = ANY (ARRAY['absent_notice', 'absence_confirmation',
       'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder',
       'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change',
       'consent_request', 'trial_confirmation', 'class_change'])) THEN
    RAISE EXCEPTION 'unknown message type %', p_message_type USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_tenant IS NULL OR p_at IS NULL THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_zone FROM public.tenant t WHERE t.id = v_tenant;
  IF v_zone IS NULL THEN
    RETURN;
  END IF;
  v_start := public.app_setting_int('messaging.quiet_hours_start_minute', 1260, 0, 1439);
  v_end := public.app_setting_int('messaging.quiet_hours_end_minute', 420, 0, 1439);

  message_type := p_message_type;
  SELECT s.sending_mode, s.enabled INTO sending_mode, enabled
    FROM public.message_setting s WHERE s.tenant_id = v_tenant AND s.message_type = p_message_type;
  IF NOT FOUND THEN
    sending_mode := 'automatic';
    enabled := true;
  END IF;
  quiet_hours_start := pg_catalog.make_time(v_start / 60, v_start % 60, 0);
  quiet_hours_end := pg_catalog.make_time(v_end / 60, v_end % 60, 0);
  time_zone := v_zone;

  v_local := p_at AT TIME ZONE v_zone;
  v_minute := pg_catalog.date_part('hour', v_local)::integer * 60 + pg_catalog.date_part('minute', v_local)::integer;
  quiet_until := NULL;
  IF v_start > v_end THEN
    -- Across midnight (21:00-07:00): quiet from the start until midnight, and from midnight to the end.
    IF v_minute >= v_start THEN
      quiet_until := ((v_local::date + 1) + pg_catalog.make_interval(mins => v_end)) AT TIME ZONE v_zone;
    ELSIF v_minute < v_end THEN
      quiet_until := (v_local::date + pg_catalog.make_interval(mins => v_end)) AT TIME ZONE v_zone;
    END IF;
  ELSIF v_start < v_end AND v_minute >= v_start AND v_minute < v_end THEN
    quiet_until := (v_local::date + pg_catalog.make_interval(mins => v_end)) AT TIME ZONE v_zone;
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
-- ===== 3. The first session of the new class ===================================================
-- app_class_change_first_session(place, at): the first session of the place's class that is not
-- cancelled, starts after p_at, falls on a local day (tenant time zone) within the place's dates
-- (joined_on .. left_on) and on which the place's enrolment is not paused (0054). Nothing for a
-- place that is not a move (moved_from_id NULL), for another tenant's place, or when no such session
-- exists (none generated yet, all cancelled, the place ended). "After p_at" and not "from the move
-- date": a move dated in the past tells the next session to come, never one already held.
-- Invoker: reads under the caller's row security. Called by the definers below (iem_owner under the
-- system actor), and by moveStudentToClass (app role, the mover's context) to decide whether there
-- is anything to tell before it files the message: one rule for both.
CREATE FUNCTION app_class_change_first_session(p_class_enrolment_id uuid, p_at timestamptz)
  RETURNS TABLE (class_session_id uuid, starts_at timestamptz, room_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT cs.id, cs.starts_at, cs.room_id
          FROM public.class_enrolment ce
          JOIN public.tenant t ON t.id = ce.tenant_id
          JOIN public.class_session cs ON cs.tenant_id = ce.tenant_id AND cs.class_id = ce.class_id
         WHERE ce.tenant_id = public.app_current_tenant_id() AND ce.id = p_class_enrolment_id
           AND ce.moved_from_id IS NOT NULL AND p_at IS NOT NULL
           AND cs.status <> 'cancelled' AND cs.starts_at > p_at
           AND (cs.starts_at AT TIME ZONE t.time_zone)::date >= ce.joined_on
           AND (ce.left_on IS NULL OR (cs.starts_at AT TIME ZONE t.time_zone)::date <= ce.left_on)
           AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (cs.starts_at AT TIME ZONE t.time_zone)::date)
         ORDER BY cs.starts_at, cs.id
         LIMIT 1 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_class_change_first_session(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_class_change_first_session(uuid, timestamptz) TO iem_app;
--> statement-breakpoint
-- ===== 4. The staff enqueue check ===============================================================
-- 0030's app_message_related_belongs, verbatim plus one case: a class_enrolment belongs when it is
-- the student's place in the message's branch and was made by a move (moved_from_id set). Only
-- class_change is about a class_enrolment (message_type_related_check). The caller's row security
-- still applies (FORCE RLS on the owner role): a place of another branch or tenant is not found.
CREATE OR REPLACE FUNCTION app_message_related_belongs(p_related_type text, p_related_id uuid, p_student_id uuid,
                                            p_branch_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT public.app_current_tenant_id() IS NOT NULL
         AND p_related_id IS NOT NULL AND p_student_id IS NOT NULL AND p_branch_id IS NOT NULL
         AND coalesce(public.app_branch_allowed(p_branch_id), false)
         AND CASE p_related_type
           WHEN 'student' THEN p_related_id = p_student_id
           WHEN 'enrolment' THEN coalesce(public.app_can_read_tuition(p_branch_id), false) AND EXISTS (
             SELECT 1 FROM public.enrolment e
              WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_related_id
                AND e.student_id = p_student_id AND e.branch_id = p_branch_id)
           WHEN 'absence_report' THEN coalesce(public.app_can_see_student_records(), false) AND EXISTS (
             SELECT 1 FROM public.absence_report a
              WHERE a.tenant_id = public.app_current_tenant_id() AND a.id = p_related_id
                AND a.student_id = p_student_id AND a.branch_id = p_branch_id)
           WHEN 'class_session' THEN EXISTS (
             SELECT 1 FROM public.class_session cs
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
              WHERE cs.tenant_id = public.app_current_tenant_id() AND cs.id = p_related_id
                AND cs.branch_id = p_branch_id)
           WHEN 'lesson_report' THEN EXISTS (
             SELECT 1 FROM public.lesson_report lr
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = lr.tenant_id AND ce.class_id = lr.class_id AND ce.student_id = p_student_id
              WHERE lr.tenant_id = public.app_current_tenant_id() AND lr.id = p_related_id
                AND lr.branch_id = p_branch_id)
           WHEN 'exercise' THEN EXISTS (
             SELECT 1 FROM public.exercise x
               JOIN public.class_session cs ON cs.tenant_id = x.tenant_id AND cs.id = x.class_session_id
               JOIN public.class_enrolment ce
                 ON ce.tenant_id = cs.tenant_id AND ce.class_id = cs.class_id AND ce.student_id = p_student_id
              WHERE x.tenant_id = public.app_current_tenant_id() AND x.id = p_related_id
                AND x.branch_id = p_branch_id)
           WHEN 'class_enrolment' THEN EXISTS (
             SELECT 1 FROM public.class_enrolment ce
              WHERE ce.tenant_id = public.app_current_tenant_id() AND ce.id = p_related_id
                AND ce.student_id = p_student_id AND ce.branch_id = p_branch_id
                AND ce.moved_from_id IS NOT NULL)
           ELSE false
         END $$;
--> statement-breakpoint
-- ===== 5. The worker's reads ===================================================================
-- What it is about: 0133's app_message_related_holds, verbatim but for the pair list and one case:
-- a class_enrolment holds while it is the student's moved place in the message's branch. A place
-- deleted before the worker picks the message up (a move undone) fails it (related_mismatch), as a
-- cancelled trial does (0094).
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
               'trial_confirmation:class_session', 'class_change:class_enrolment')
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
           WHEN 'class_enrolment' THEN EXISTS (
             SELECT 1 FROM public.class_enrolment ce
              WHERE ce.tenant_id = public.app_current_tenant_id() AND ce.id = p_related_id
                AND ce.student_id = p_student_id AND ce.branch_id = p_branch_id
                AND ce.moved_from_id IS NOT NULL)
           ELSE false
         END, false) $$;
--> statement-breakpoint
-- When it is no longer due: 0133's app_message_obsolete, verbatim plus one rule: a class_change
-- is `cancelled` by the worker when the student has since been moved out of the new place again
-- (the later move files its own message), or when the new class has no session left to tell
-- (app_class_change_first_session (3) at pickup: none generated, all cancelled, the place ended
-- or the enrolment paused for every remaining one).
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
           WHEN p_message_type = 'class_change' AND p_related_type = 'class_enrolment' THEN
           EXISTS (SELECT 1 FROM public.class_enrolment x
                    WHERE x.tenant_id = public.app_current_tenant_id() AND x.moved_from_id = p_related_id)
           OR NOT EXISTS (SELECT 1 FROM public.app_class_change_first_session(p_related_id, now()))
         ELSE false END $$;
--> statement-breakpoint
-- What the worker renders: 0133's app_message_render_values, verbatim but for class_change (dropped
-- and created again for the new column previous_class_name): class_name is the new class,
-- previous_class_name the class of the place named by moved_from_id (NULL for every other type),
-- session_starts_at and room_name the first session still to come (3) and its room (NULL when
-- the session has no room), branch_name the message's branch, and the portal link account as for
-- schedule_change. Never a teacher, a figure, an enrolment or a lesson offset.
DROP FUNCTION app_message_render_values(uuid);
--> statement-breakpoint
CREATE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean,
                 class_session_id uuid, change_kind text, change_count integer, room_name text,
                 previous_class_name text)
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
  v_previous_class uuid;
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
  ELSIF m.related_type = 'class_enrolment' THEN
    -- 0135 (#378): the new place of a move; the old class through moved_from_id; the first
    -- session of the new class still to come (app_class_change_first_session) and its room.
    SELECT ce.class_id, o.class_id INTO v_class, v_previous_class
      FROM public.class_enrolment ce
      LEFT JOIN public.class_enrolment o ON o.tenant_id = ce.tenant_id AND o.id = ce.moved_from_id
     WHERE ce.tenant_id = v_tenant AND ce.id = m.related_id;
    SELECT c.name INTO class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_class;
    SELECT c.name INTO previous_class_name FROM public.class c WHERE c.tenant_id = v_tenant AND c.id = v_previous_class;
    SELECT f.starts_at, f.room_id INTO session_starts_at, v_room
      FROM public.app_class_change_first_session(m.related_id, now()) f;
    IF v_room IS NOT NULL THEN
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
  IF m.message_type IN ('makeup_confirmation', 'makeup_reminder', 'trial_confirmation', 'class_change') THEN
    SELECT b.name INTO branch_name FROM public.branch b WHERE b.tenant_id = v_tenant AND b.id = m.branch_id;
  END IF;

  IF m.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                        'consent_request', 'class_change') THEN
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
