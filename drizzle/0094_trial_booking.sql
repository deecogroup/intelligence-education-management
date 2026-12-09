ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_message_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";--> statement-breakpoint
ALTER TABLE "message_setting" DROP CONSTRAINT "message_setting_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template" DROP CONSTRAINT "message_template_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template_default" DROP CONSTRAINT "message_template_default_message_type_check";--> statement-breakpoint
CREATE INDEX "class_enrolment_tenant_class_idx" ON "class_enrolment" USING btree ("tenant_id","class_id");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_message_type_check" CHECK ("message"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:class_session', 'consent_request:student', 'trial_confirmation:class_session'));--> statement-breakpoint
ALTER TABLE "message_setting" ADD CONSTRAINT "message_setting_message_type_check" CHECK ("message_setting"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation'));--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_message_type_check" CHECK ("message_template"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation'));--> statement-breakpoint
ALTER TABLE "message_template_default" ADD CONSTRAINT "message_template_default_message_type_check" CHECK ("message_template_default"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation'));--> statement-breakpoint

-- ===== #154 hand-written part ==================================================================
-- Trial lessons (issue #154, slice D; spec 02 "Stages", spec 03 "Trial lessons"; defaults rows 6,
-- 24, 43, 209, 222 and 227-234; architecture.md §4 "Migrated: trial lessons (#154)"). Above:
-- generated by drizzle-kit from src/db/schema.ts: the audit action list (0093's, i.e. 0092's plus
-- the six payroll_period.* / pay_statement.* actions of #142, plus trial.booked and
-- trial.cancelled), the message type `trial_confirmation` in the five message CHECKs (related
-- record class_session), and class_enrolment_tenant_class_idx (every place of a class, whatever
-- its tag: since 0086 the (class, enrolment) key is partial). Journal idx 78 (`when`
-- 1796794000000), tag 0094_trial_booking, after 0093_pay_statement_build (idx 77, #142; snapshot
-- chained after 0093's). First numbered 0093; renumbered 0094 when #142 landed 0093 first. The
-- audit list is the only object both migrations replace (app_audit_action_category stays 0093's).
--
-- A trial is a 0086 roster place: class_enrolment with tag `trial`, no enrolment, one day
-- (joined_on = left_on = the session's local day), for a student of the class's branch. No new
-- table: booking inserts the place (class_enrolment_plan_insert: owner, branch manager, sales),
-- cancelling deletes it while it has no attendance (attendance_class_enrolment_fk refuses
-- otherwise), and "done" is derived: attendance present or late on the place. What this part adds:
--   1. app_trial_sync_done(session): called by the attendance save; moves each lead whose trial
--      place on that session is marked present or late from `trial` to `trial_done`, with its
--      history row, also when the saver is the session's teacher, who neither reads nor writes
--      leads. The lead policies get owner-role twins that admit that one function.
--   2. app_class_roster: a teacher no longer gets trial places (a lead's name only on the roster
--      of the session itself, app_session_roster, which already returns the tag).
--   3. The trial_confirmation message: who may file it (owner, branch manager, sales), the
--      queue's settings read (app_message_rules), what it is about (a class_session the student
--      has a place on that day), what the worker renders (as makeup_confirmation, without a portal
--      link) and when it is obsolete (the session was cancelled or has started).
-- Rollback: drizzle/down/0094_trial_booking.sql.

-- ===== 1. Trial done: lead policies with an owner-role twin =====================================
-- 0051's lead_read, lead_update, lead_stage_event_read and lead_stage_event_insert were RESTRICTIVE
-- for every role (PUBLIC), so the definers app_lead_* were bound by them too. They become TO
-- iem_app with the same expression, plus a twin TO iem_owner (the role definers run as) with the
-- same expression OR app_trial_done_writer(): the setting app.trial_done_writer = 'on' with a
-- signed-in user. app_trial_sync_done turns the setting on around its own lead writes only, after
-- its own checks, and puts the caller's value back. The setting is not the boundary (any session
-- can set a custom setting): the role is. The twins apply only to iem_owner, never to the app role,
-- and the other owner-role code that reads leads (app_lead_move, app_lead_assign,
-- app_lead_assign_round_robin, lead_created_event, app_import_used_records) refuses every role
-- that does not already read and write leads before it reads one, so a caller who sets the flag
-- gains nothing there. The tenant and branch policy (tenant_branch_isolation, permissive) is
-- untouched: the function reaches only leads of the caller's branches.
CREATE FUNCTION app_trial_done_writer() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(pg_catalog.current_setting('app.trial_done_writer', true) = 'on'
                        AND public.app_current_actor_type() = 'user', false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_trial_done_writer() FROM PUBLIC;
--> statement-breakpoint
DROP POLICY lead_read ON lead;
--> statement-breakpoint
CREATE POLICY lead_read ON lead AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records());
--> statement-breakpoint
CREATE POLICY lead_read_owner ON lead AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_student_records() OR app_trial_done_writer());
--> statement-breakpoint
DROP POLICY lead_update ON lead;
--> statement-breakpoint
CREATE POLICY lead_update ON lead AS RESTRICTIVE FOR UPDATE TO iem_app
  USING (app_can_write_student_records()) WITH CHECK (app_can_write_student_records());
--> statement-breakpoint
CREATE POLICY lead_update_owner ON lead AS RESTRICTIVE FOR UPDATE TO iem_owner
  USING (app_can_write_student_records() OR app_trial_done_writer())
  WITH CHECK (app_can_write_student_records() OR app_trial_done_writer());
--> statement-breakpoint
DROP POLICY lead_stage_event_read ON lead_stage_event;
--> statement-breakpoint
CREATE POLICY lead_stage_event_read ON lead_stage_event AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_see_student_records()
         AND EXISTS (SELECT 1 FROM lead l
                      WHERE l.tenant_id = lead_stage_event.tenant_id
                        AND l.student_id = lead_stage_event.student_id));
--> statement-breakpoint
CREATE POLICY lead_stage_event_read_owner ON lead_stage_event AS RESTRICTIVE FOR SELECT TO iem_owner
  USING ((app_can_see_student_records() OR app_trial_done_writer())
         AND EXISTS (SELECT 1 FROM lead l
                      WHERE l.tenant_id = lead_stage_event.tenant_id
                        AND l.student_id = lead_stage_event.student_id));
--> statement-breakpoint
DROP POLICY lead_stage_event_insert ON lead_stage_event;
--> statement-breakpoint
CREATE POLICY lead_stage_event_insert ON lead_stage_event AS RESTRICTIVE FOR INSERT TO iem_app
  WITH CHECK (app_can_write_student_records()
              AND EXISTS (SELECT 1 FROM lead l
                           WHERE l.tenant_id = lead_stage_event.tenant_id
                             AND l.student_id = lead_stage_event.student_id));
--> statement-breakpoint
CREATE POLICY lead_stage_event_insert_owner ON lead_stage_event AS RESTRICTIVE FOR INSERT TO iem_owner
  WITH CHECK ((app_can_write_student_records() OR app_trial_done_writer())
              AND EXISTS (SELECT 1 FROM lead l
                           WHERE l.tenant_id = lead_stage_event.tenant_id
                             AND l.student_id = lead_stage_event.student_id));
--> statement-breakpoint
-- app_trial_sync_done(p_class_session_id) (#154 AC4): called by the attendance save
-- (saveAttendance, in its savepoint, after the marks are written) once per save. For every trial
-- place of the session's class on the session's local day whose mark on this session is present
-- or late, and whose student's lead is in stage `trial`, it moves the lead to `trial_done` and
-- writes the history row (kind stage, by the saving user, no note); one row per lead moved, for
-- the lead.moved audit entry the service writes (automatic, trialPlaceId). Idempotent: a lead
-- already moved, a lead in any other stage (enquiry when the center does not use the trial stages,
-- moved on by hand, enrolled, lost), an absent or excused mark, or a corrected mark moves nothing
-- and nothing moves back (defaults row 230).
-- Callers: a signed-in owner or branch manager of the session's branch, or the session's
-- effective teacher inside the attendance window (app_attendance_teacher_may_write), exactly the
-- attendance writers; anyone else 42501 trial_done_role, also for a session the caller cannot see.
-- A cancelled session returns nothing. Leads are locked in student order (FOR UPDATE), after the
-- session row the save already locked; nothing here locks a class or a student. SECURITY DEFINER
-- (owner iem_owner, pinned search_path); EXECUTE to iem_app only. Returns ids only.
CREATE FUNCTION app_trial_sync_done(p_class_session_id uuid)
  RETURNS TABLE (student_id uuid, branch_id uuid, class_enrolment_id uuid, event_id uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_writer text := pg_catalog.current_setting('app.trial_done_writer', true);
  v_class uuid;
  v_day date;
  v_status text;
  r record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_role IS NULL
     OR v_role NOT IN ('owner', 'branch_manager', 'teacher') THEN
    RAISE EXCEPTION 'a trial is marked done by the attendance of the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'trial_done_role';
  END IF;
  SELECT s.class_id, (s.starts_at AT TIME ZONE t.time_zone)::date, s.status INTO v_class, v_day, v_status
    FROM public.class_session s
    JOIN public.tenant t ON t.id = s.tenant_id
   WHERE s.tenant_id = v_tenant AND s.id = p_class_session_id
     AND public.app_branch_allowed(s.branch_id)
     AND (v_role IN ('owner', 'branch_manager') OR public.app_attendance_teacher_may_write(s.id));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a trial is marked done by the attendance of the session''s teacher, the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'trial_done_role';
  END IF;
  IF v_status = 'cancelled' THEN
    RETURN;
  END IF;
  -- On for the lead writes below only; a failing statement aborts the (sub)transaction, which
  -- undoes the set_config too.
  PERFORM pg_catalog.set_config('app.trial_done_writer', 'on', true);
  FOR r IN SELECT l.student_id AS sid, l.branch_id AS bid, ce.id AS ceid
             FROM public.class_enrolment ce
             JOIN public.attendance a
               ON a.tenant_id = ce.tenant_id AND a.class_enrolment_id = ce.id
              AND a.class_session_id = p_class_session_id AND a.status IN ('present', 'late')
             JOIN public.lead l ON l.tenant_id = ce.tenant_id AND l.student_id = ce.student_id
            WHERE ce.tenant_id = v_tenant AND ce.class_id = v_class AND ce.tag = 'trial'
              AND ce.joined_on = v_day AND l.stage = 'trial'
            ORDER BY l.student_id
              FOR UPDATE OF l
  LOOP
    UPDATE public.lead
       SET stage = 'trial_done', stage_changed_at = now(), version = version + 1
     WHERE tenant_id = v_tenant AND student_id = r.sid AND stage = 'trial';
    INSERT INTO public.lead_stage_event (tenant_id, student_id, kind, from_stage, to_stage, by_user_id, occurred_at)
    VALUES (v_tenant, r.sid, 'stage', 'trial', 'trial_done', public.app_current_user_id(), pg_catalog.clock_timestamp())
    RETURNING id INTO event_id;
    student_id := r.sid;
    branch_id := r.bid;
    class_enrolment_id := r.ceid;
    RETURN NEXT;
  END LOOP;
  PERFORM pg_catalog.set_config('app.trial_done_writer', coalesce(v_writer, ''), true);
  RETURN;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_trial_sync_done(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_trial_sync_done(uuid) TO iem_app;
--> statement-breakpoint

-- ===== 2. Teachers see a trial place only on the session's roster ===============================
-- 0054's app_class_roster, verbatim but for one predicate: a trial place is listed only to the
-- student-records roles (owner, branch manager, accountant, sales). A teacher of the class gets a
-- lead's name on the roster of the session itself (app_session_roster: attendance sheet, session
-- detail), with the tag, and nowhere else (#154 AC5; defaults row 232).
CREATE OR REPLACE FUNCTION app_class_roster(p_class_id uuid, p_on date)
  RETURNS TABLE (class_enrolment_id uuid, student_id uuid, student_code text, full_name text,
                 joined_on date, left_on date, tag text, paused_from date, paused_to date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT ce.id, st.id, st.student_code, st.full_name, ce.joined_on, ce.left_on, ce.tag,
               pz.starts_on, pz.ends_on
        FROM public.class c
        JOIN public.tenant t ON t.id = c.tenant_id
        JOIN public.class_enrolment ce ON ce.tenant_id = c.tenant_id AND ce.class_id = c.id
        JOIN public.student st ON st.tenant_id = ce.tenant_id AND st.id = ce.student_id
        LEFT JOIN LATERAL (
          SELECT p.starts_on, p.ends_on FROM public.pause p
           WHERE p.tenant_id = ce.tenant_id AND p.enrolment_id = ce.enrolment_id AND p.status = 'active'
             AND p.ends_on >= coalesce(p_on, (now() AT TIME ZONE t.time_zone)::date)
           ORDER BY p.starts_on LIMIT 1) pz ON true
        WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_class_id
          AND public.app_current_actor_type() = 'user'
          AND (public.app_can_see_student_records()
               OR (public.app_current_role() = 'teacher'
                   AND (c.teacher_id = public.app_current_teacher_id()
                        OR EXISTS (SELECT 1 FROM public.class_session s
                                   WHERE s.tenant_id = c.tenant_id AND s.class_id = c.id
                                     AND s.teacher_id = public.app_current_teacher_id()))))
          AND (ce.tag <> 'trial' OR public.app_can_see_student_records())
          AND CASE WHEN p_on IS NULL
                   THEN ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date
                   ELSE ce.joined_on <= p_on AND (ce.left_on IS NULL OR ce.left_on >= p_on) END
        ORDER BY st.full_name, st.student_code $$;
--> statement-breakpoint

-- ===== 3. The trial_confirmation message (#154 AC3) =============================================
-- Who files it: owner and branch manager (every type) and sales; never a teacher, accountant or HR
-- (0030's app_message_type_allowed, verbatim but for the sales list; MESSAGE_TYPES_BY_ROLE).
CREATE OR REPLACE FUNCTION app_message_type_allowed(p_message_type text) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user' AND CASE public.app_current_role()
           WHEN 'owner' THEN true
           WHEN 'branch_manager' THEN true
           WHEN 'accountant' THEN p_message_type IN ('payment_reminder', 'overdue_reminder')
           WHEN 'sales' THEN p_message_type IN ('absence_confirmation', 'makeup_confirmation', 'makeup_reminder',
                                                'payment_reminder', 'overdue_reminder', 'renewal_reminder',
                                                'consent_request', 'trial_confirmation')
           WHEN 'teacher' THEN p_message_type IN ('absent_notice', 'lesson_report_ready', 'homework_reminder',
                                                  'makeup_confirmation', 'makeup_reminder', 'schedule_change')
           ELSE false
         END, false) $$;
--> statement-breakpoint
-- The queue's settings read knows the type: 0030's app_message_rules, verbatim but for its list
-- of types (an unknown type raises 22023). The center may switch trial_confirmation off or put it
-- on staff approval (message_setting) like any other type.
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
       'consent_request', 'trial_confirmation'])) THEN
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
-- What it is about: 0054's app_message_related_holds, verbatim but for the type list: a
-- trial_confirmation is about a class_session, and holds while the student has a place (any tag,
-- here the trial place) in the session's class on its local day. A trial cancelled before the
-- worker picks the message up fails it (related_mismatch); app_message_related_belongs (0030, the
-- enqueue check) already admits any type whose related record is a session of a class the student
-- has a place in.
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
               'makeup_reminder:class_session', 'schedule_change:class_session', 'consent_request:student',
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
           ELSE false
         END, false) $$;
--> statement-breakpoint
-- When it is no longer due: 0043's app_message_obsolete, verbatim plus one rule: a
-- trial_confirmation whose session was cancelled or has started is `cancelled` by the worker
-- (ADR 0011 §3c), e.g. a message held by quiet hours past the lesson.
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
         ELSE false END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_obsolete(text, text, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- What the worker renders: 0043's app_message_render_values, verbatim but for one list (dropped
-- and created again, as 0043 did, so the statement does not depend on the row type it replaces):
-- trial_confirmation gets the branch name like the make-up messages (student, class, branch,
-- session start, center; catalog.ts). No portal account: the template has no link (a lead's family
-- usually has no portal account yet, defaults row 43), so app_portal_link_create (0040) and
-- PORTAL_LINK_MESSAGE_TYPES are unchanged.
DROP FUNCTION app_message_render_values(uuid);
--> statement-breakpoint
CREATE FUNCTION app_message_render_values(p_message_id uuid)
  RETURNS TABLE (related_ok boolean, center_name text, student_name text, class_name text, branch_name text,
                 session_starts_at timestamptz, previous_starts_at timestamptz, due_date date,
                 absence_from date, absence_to date, course_name text, amount_due_vnd bigint,
                 payment_due_date date, sessions_left integer, portal_account_id uuid, cancelled boolean,
                 class_session_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
  v_class uuid;
  v_session uuid;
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
