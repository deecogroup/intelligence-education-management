-- Absence reports read from parents' Zalo messages (issue #136; ADR 0030).
-- Journal idx 153 (`when` 1800000000000), tag 0188_absence_conversations, after 0187_zalo_linking.
-- absence_conversation and inbound_message are 0063's.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * message type `absence_follow_up` about the new related type `absence_conversation`: the type lists, and
--     message_absence_follow_up_check (to a guardian, occasion q1..q9);
--   * absence_conversation.review_due_at (when an unanswered question goes to staff; required while
--     awaiting_reply) and review_reason as a list of codes (required in needs_review; nothing wrote it before);
--   * inbound_message.process_attempts.
-- Hand-written part:
--   1. column grants; absence_conversation_guard: staff do not set review_due_at;
--   2. absence_conversation_system_links: what the job writes names the parent's own child;
--   3. app_absence_candidates(): the parent's children, for the job;
--   4. app_absence_conversation_record(): the report and its confirmation; absence_report_owner_insert;
--   5. the queue's functions know the new type; an answer goes to the parent who wrote.
-- Restated functions are the live versions (0187, 0135, 0037, 0063) with the lines marked 0188.
-- Rollback: drizzle/down/0188_absence_conversations.sql (refuses while a message, template or setting of the new
-- type, or a conversation in awaiting_reply, exists).

ALTER TABLE "absence_conversation" DROP CONSTRAINT "absence_conversation_review_reason_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_message_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_related_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";--> statement-breakpoint
ALTER TABLE "message_setting" DROP CONSTRAINT "message_setting_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template" DROP CONSTRAINT "message_template_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template_default" DROP CONSTRAINT "message_template_default_message_type_check";--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD COLUMN "review_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbound_message" ADD COLUMN "process_attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "absence_conversation_tenant_review_due_idx" ON "absence_conversation" USING btree ("tenant_id","review_due_at") WHERE "absence_conversation"."state" = 'awaiting_reply';--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_review_due_check" CHECK ("absence_conversation"."state" <> 'awaiting_reply' or "absence_conversation"."review_due_at" is not null);--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_review_reason_check" CHECK (("absence_conversation"."review_reason" is null or "absence_conversation"."review_reason" in ('no_answer', 'follow_ups_used', 'no_consent', 'no_child', 'several_absences', 'in_past', 'session_started', 'session_marked', 'no_sessions', 'too_far_ahead', 'ai_timeout', 'ai_error', 'internal_error'))
          and ("absence_conversation"."state" <> 'needs_review' or "absence_conversation"."review_reason" is not null));--> statement-breakpoint
ALTER TABLE "inbound_message" ADD CONSTRAINT "inbound_message_process_attempts_check" CHECK ("inbound_message"."process_attempts" between 0 and 20);--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_absence_follow_up_check" CHECK ("message"."message_type" <> 'absence_follow_up' or ("message"."recipient_kind" = 'guardian' and "message"."occasion" ~ '^q[1-9]$'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_message_type_check" CHECK ("message"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite', 'absence_follow_up'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_related_type_check" CHECK ("message"."related_type" in ('student', 'enrolment', 'class_session', 'lesson_report', 'exercise', 'absence_report', 'schedule_notice', 'class_enrolment', 'absence_conversation'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student', 'trial_confirmation:class_session', 'class_change:class_enrolment', 'zalo_follow_invite:student', 'absence_follow_up:absence_conversation'));--> statement-breakpoint
ALTER TABLE "message_setting" ADD CONSTRAINT "message_setting_message_type_check" CHECK ("message_setting"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite', 'absence_follow_up'));--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_message_type_check" CHECK ("message_template"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite', 'absence_follow_up'));--> statement-breakpoint
ALTER TABLE "message_template_default" ADD CONSTRAINT "message_template_default_message_type_check" CHECK ("message_template_default"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite', 'absence_follow_up'));
--> statement-breakpoint

-- ===== #136 hand-written part ==================================================================
-- ===== 1. Grants and the guard =================================================================
GRANT UPDATE (review_due_at) ON absence_conversation TO iem_app;
--> statement-breakpoint
GRANT UPDATE (process_attempts) ON inbound_message TO iem_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION absence_conversation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := public.app_current_user_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.resolved_by := NULL;
    NEW.closed_at := CASE WHEN NEW.state IN ('completed', 'cancelled') THEN pg_catalog.now() END;
    RETURN NEW;
  END IF;
  IF v_user IS NOT NULL
     AND (NEW.extracted, NEW.follow_ups_asked, NEW.review_reason, NEW.last_message_at, NEW.review_due_at)
         IS DISTINCT FROM (OLD.extracted, OLD.follow_ups_asked, OLD.review_reason, OLD.last_message_at, OLD.review_due_at) THEN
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
$function$;
--> statement-breakpoint

-- ===== 2. The job names only the parent's own child ============================================
-- absence_conversation_links (0063) checks staff writers with their own row security. The system actor cannot
-- read family links, so this definer checks for it: a child id comes from a message anyone can type.
CREATE FUNCTION absence_conversation_system_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RETURN NULL;
  END IF;
  IF NEW.student_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.student_guardian sg
                      WHERE sg.tenant_id = NEW.tenant_id AND sg.guardian_id = NEW.guardian_id
                        AND sg.student_id = NEW.student_id) THEN
    RAISE EXCEPTION 'the student is a child of the conversation''s guardian'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_student';
  END IF;
  IF NEW.absence_report_id IS NOT NULL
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
REVOKE ALL ON FUNCTION absence_conversation_system_links() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER absence_conversation_system_links
  AFTER INSERT OR UPDATE OF student_id, absence_report_id ON absence_conversation
  FOR EACH ROW EXECUTE FUNCTION absence_conversation_system_links();
--> statement-breakpoint

-- ===== 3. The parent's children ================================================================
-- One row per child of the parent who is a lead or enrolled: name, home branch, the latest `messages` and
-- `data_use` consent (true only when granted) and the start times of their sessions from today (the center's day,
-- sessions already begun included) through p_days, at most 40. The app sends the AI the given name and
-- the session days only (ADR 0030 §3). System actor only (42501); 22023 for p_days outside 1 to 92.
CREATE FUNCTION app_absence_candidates(p_guardian_id uuid, p_days integer DEFAULT 31)
  RETURNS TABLE (student_id uuid, branch_id uuid, full_name text, messages_consent boolean, data_use_consent boolean,
                 session_starts timestamptz[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_today date;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'the children of a parent are read by the message job (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 92 THEN
    RAISE EXCEPTION 'p_days is 1 to 92' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO v_today FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
    SELECT s.id, s.branch_id, s.full_name,
           coalesce((SELECT c.decision = 'granted' FROM public.consent_record c
                      WHERE c.tenant_id = v_tenant AND c.student_id = s.id AND c.scope = 'messages'
                      ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1), false),
           coalesce((SELECT c.decision = 'granted' FROM public.consent_record c
                      WHERE c.tenant_id = v_tenant AND c.student_id = s.id AND c.scope = 'data_use'
                      ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1), false),
           ARRAY(SELECT x.starts_at FROM public.app_absence_sessions(s.id, v_today, v_today + p_days) x
                  ORDER BY x.starts_at LIMIT 40)
      FROM public.student_guardian sg
      JOIN public.student s ON s.tenant_id = sg.tenant_id AND s.id = sg.student_id
     WHERE sg.tenant_id = v_tenant AND sg.guardian_id = p_guardian_id
       AND s.status IN ('lead', 'enrolled')
     ORDER BY s.full_name, s.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_absence_candidates(uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_absence_candidates(uuid, integer) TO iem_app;
--> statement-breakpoint

-- ===== 4. Recording ============================================================================
ALTER POLICY absence_report_owner_insert ON absence_report
  WITH CHECK ((app_can_write_student_records() AND source <> 'portal')
              OR coalesce(app_current_actor_type() = 'anonymous'
                          AND source = 'portal' AND status = 'recorded' AND class_session_id IS NULL
                          AND original_message IS NULL AND recorded_by IS NULL
                          AND EXISTS (SELECT 1 FROM portal_account pa
                                        JOIN portal_account_student l
                                          ON l.tenant_id = pa.tenant_id AND l.portal_account_id = pa.id
                                       WHERE pa.tenant_id = absence_report.tenant_id
                                         AND pa.id = absence_report.portal_account_id
                                         AND pa.status = 'active'
                                         AND l.student_id = absence_report.student_id
                                         AND (EXISTS (SELECT 1 FROM guardian g
                                                       WHERE g.tenant_id = pa.tenant_id AND g.id = pa.guardian_id
                                                         AND g.phone = pa.phone)
                                              OR EXISTS (SELECT 1 FROM student s
                                                          WHERE s.tenant_id = pa.tenant_id AND s.id = pa.student_id
                                                            AND s.phone = pa.phone))
                                         AND absence_report.student_id IN (
                                               SELECT e.id FROM app_portal_eligible_students(
                                                 pa.kind, coalesce(pa.guardian_id, pa.student_id)) e(id))), false)
              -- 0188 (#136): app_absence_conversation_record, for the open conversation of a parent of the child
              OR coalesce(app_current_actor_type() = 'system'
                          AND source = 'zalo' AND status = 'recorded' AND class_session_id IS NULL
                          AND original_message IS NULL AND recorded_by IS NULL AND portal_account_id IS NULL
                          AND EXISTS (SELECT 1 FROM absence_conversation c
                                        JOIN student_guardian sg
                                          ON sg.tenant_id = c.tenant_id AND sg.guardian_id = c.guardian_id
                                       WHERE c.tenant_id = absence_report.tenant_id
                                         AND c.state IN ('collecting', 'awaiting_reply')
                                         AND sg.student_id = absence_report.student_id), false));
--> statement-breakpoint
-- app_absence_conversation_record(conversation, student, from, to, reason): the report of a complete
-- conversation, as app_portal_record_absence (0037) does for the portal. One row:
--   outcome  'recorded'          a new `zalo` report;
--            'already_recorded'  a `recorded` report of the child for whole days (any source) covers these dates;
--            and, with nothing written: 'not_open' (no such conversation, or it is closed or with staff),
--            'not_found' (not a child of the parent, or neither lead nor enrolled), 'invalid_range' (1 to 62 days),
--            'in_past', 'session_marked', 'session_started', 'no_sessions' (no lesson on these dates);
--   class_session_ids  the covered sessions, or the marked or started ones;
--   message_id  the confirmation to the parent who wrote, NULL when one was filed before.
-- The two recorded outcomes close the conversation (state, student, report). The caller marks the inbound
-- messages, audits and sends the job, in the same transaction.
-- The parent's words are not copied to absence_report.original_message: roles that read reports but not messages
-- (the accountant) would see them.
-- Raises 42501 outside the system context, 22023 for a blank reason or one over 500 characters.
CREATE FUNCTION app_absence_conversation_record(p_conversation_id uuid, p_student_id uuid, p_from date, p_to date,
                                                p_reason text)
  RETURNS TABLE (outcome text, absence_report_id uuid, branch_id uuid, class_session_ids uuid[], message_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_guardian uuid;
  v_branch uuid;
  v_report uuid;
  v_sessions uuid[];
  v_today date;
  v_new boolean := false;
  v_marked uuid[];
  v_started uuid[];
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'an absence conversation is recorded by the message job (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NULL OR p_reason !~ '[^[:space:][:cntrl:]]' OR char_length(p_reason) > 500 THEN
    RAISE EXCEPTION 'a reason of 1 to 500 characters is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  class_session_ids := '{}';
  SELECT c.guardian_id INTO v_guardian FROM public.absence_conversation c
   WHERE c.tenant_id = v_tenant AND c.id = p_conversation_id AND c.state IN ('collecting', 'awaiting_reply')
     FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'not_open'; RETURN NEXT; RETURN;
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 62 THEN
    outcome := 'invalid_range'; RETURN NEXT; RETURN;
  END IF;
  SELECT s.branch_id, (now() AT TIME ZONE t.time_zone)::date INTO v_branch, v_today
    FROM public.student s
    JOIN public.student_guardian sg ON sg.tenant_id = s.tenant_id AND sg.student_id = s.id AND sg.guardian_id = v_guardian
    JOIN public.tenant t ON t.id = s.tenant_id
   WHERE s.tenant_id = v_tenant AND s.id = p_student_id AND s.status IN ('lead', 'enrolled');
  IF NOT FOUND THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;
  -- The portal's lock (0037): one report per child at a time, whatever the channel.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('app_portal_record_absence:' || v_tenant::text || ':' || p_student_id::text, 0));
  SELECT coalesce(array_agg(x.class_session_id ORDER BY x.starts_at, x.class_session_id), '{}'),
         coalesce(array_agg(x.class_session_id ORDER BY x.starts_at, x.class_session_id) FILTER (WHERE x.attendance_taken), '{}'),
         coalesce(array_agg(x.class_session_id ORDER BY x.starts_at, x.class_session_id) FILTER (WHERE x.started), '{}')
    INTO v_sessions, v_marked, v_started
    FROM public.app_absence_sessions(p_student_id, p_from, p_to) x;
  SELECT a.id INTO v_report FROM public.absence_report a
   WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND a.branch_id = v_branch AND a.status = 'recorded'
     AND a.class_session_id IS NULL AND a.from_date <= p_from AND a.to_date >= p_to
   ORDER BY a.created_at, a.id LIMIT 1;
  IF v_report IS NULL THEN
    outcome := CASE WHEN p_from < v_today THEN 'in_past'
                    WHEN cardinality(v_marked) > 0 THEN 'session_marked'
                    WHEN cardinality(v_started) > 0 THEN 'session_started'
                    WHEN cardinality(v_sessions) = 0 THEN 'no_sessions' END;
    IF outcome IS NOT NULL THEN
      class_session_ids := CASE outcome WHEN 'session_marked' THEN v_marked WHEN 'session_started' THEN v_started
                                        ELSE '{}'::uuid[] END;
      RETURN NEXT; RETURN;
    END IF;
    v_new := true;
    v_report := gen_random_uuid();
    INSERT INTO public.absence_report (id, tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
    VALUES (v_report, v_tenant, v_branch, p_student_id, p_from, p_to, p_reason, 'zalo', 'recorded');
  END IF;
  absence_report_id := v_report;
  branch_id := v_branch;
  class_session_ids := v_sessions;
  outcome := CASE WHEN v_new THEN 'recorded' ELSE 'already_recorded' END;
  UPDATE public.absence_conversation c
     SET state = 'completed', student_id = p_student_id, absence_report_id = v_report,
         review_due_at = NULL, version = c.version + 1
   WHERE c.tenant_id = v_tenant AND c.id = p_conversation_id;
  IF NOT EXISTS (SELECT 1 FROM public.message m
                  WHERE m.tenant_id = v_tenant AND m.message_type = 'absence_confirmation'
                    AND m.related_type = 'absence_report' AND m.related_id = v_report
                    AND m.guardian_id = v_guardian) THEN
    message_id := gen_random_uuid();
    INSERT INTO public.message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                                related_type, related_id)
    VALUES (message_id, v_tenant, v_branch, 'absence_confirmation', 'guardian', p_student_id, v_guardian,
            'absence_report', v_report);
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_absence_conversation_record(uuid, uuid, date, date, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_absence_conversation_record(uuid, uuid, date, date, text) TO iem_app;
--> statement-breakpoint

-- ===== 5. The queue knows the new type =========================================================
CREATE OR REPLACE FUNCTION app_message_rules(p_message_type text, p_at timestamp with time zone DEFAULT now())
 RETURNS TABLE(message_type text, sending_mode text, enabled boolean, quiet_hours_start time without time zone, quiet_hours_end time without time zone, time_zone text, quiet_until timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
       'consent_request', 'trial_confirmation', 'class_change',
       'zalo_follow_invite', 'absence_follow_up'])) THEN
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_message_related_holds(p_message_type text, p_related_type text, p_related_id uuid, p_student_id uuid, p_branch_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT coalesce(public.app_current_tenant_id() IS NOT NULL
         AND p_related_id IS NOT NULL AND p_student_id IS NOT NULL AND p_branch_id IS NOT NULL
         AND (p_message_type || ':' || p_related_type) IN ('absent_notice:class_session',
               'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report',
               'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment',
               'renewal_reminder:enrolment', 'makeup_confirmation:class_session',
               'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student',
               'trial_confirmation:class_session', 'class_change:class_enrolment',
               'zalo_follow_invite:student', 'absence_follow_up:absence_conversation')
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
           WHEN 'absence_conversation' THEN EXISTS ( -- 0188: a child of the parent who wrote, at the child's own branch
             SELECT 1 FROM public.absence_conversation c
               JOIN public.student_guardian sg
                 ON sg.tenant_id = c.tenant_id AND sg.guardian_id = c.guardian_id AND sg.student_id = p_student_id
               JOIN public.student s ON s.tenant_id = c.tenant_id AND s.id = p_student_id AND s.branch_id = p_branch_id
              WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_related_id
                AND (c.student_id IS NULL OR c.student_id = p_student_id))
           ELSE false
         END, false) $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_message_portal_reply(p_message_type text, p_related_type text, p_related_id uuid, p_recipient_kind text, p_student_id uuid, p_guardian_id uuid, p_branch_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT coalesce(p_message_type = 'absence_confirmation' AND p_related_type = 'absence_report'
         AND EXISTS (
           SELECT 1 FROM public.absence_report a
             JOIN public.portal_account pa ON pa.tenant_id = a.tenant_id AND pa.id = a.portal_account_id
            WHERE a.tenant_id = public.app_current_tenant_id() AND a.id = p_related_id
              AND a.student_id = p_student_id AND a.branch_id = p_branch_id AND a.source = 'portal'
              AND pa.status = 'active'
              AND ((p_recipient_kind = 'guardian' AND pa.kind = 'guardian' AND pa.guardian_id = p_guardian_id)
                   OR (p_recipient_kind = 'student' AND p_guardian_id IS NULL AND pa.kind = 'student'
                       AND pa.student_id = p_student_id)
                   OR (p_recipient_kind = 'guardian' AND pa.kind = 'student' AND pa.student_id = p_student_id
                       AND EXISTS (SELECT 1 FROM public.student_guardian sg
                                    WHERE sg.tenant_id = a.tenant_id AND sg.student_id = p_student_id
                                      AND sg.guardian_id = p_guardian_id)
                       AND EXISTS (SELECT 1 FROM public.student s JOIN public.tenant t ON t.id = s.tenant_id
                                    WHERE s.tenant_id = a.tenant_id AND s.id = p_student_id
                                      AND (s.date_of_birth IS NULL
                                           OR s.date_of_birth + interval '18 years'
                                              > (a.created_at AT TIME ZONE t.time_zone)::date))))), false)
         -- 0188 (#136): an answer to the parent who wrote on Zalo: the question about their conversation, and the
         -- confirmation of the report that conversation led to (also a report recorded earlier or by staff).
         OR coalesce(p_recipient_kind = 'guardian' AND EXISTS (
           SELECT 1 FROM public.absence_conversation c
            WHERE c.tenant_id = public.app_current_tenant_id() AND c.guardian_id = p_guardian_id
              AND ((p_message_type = 'absence_follow_up' AND p_related_type = 'absence_conversation'
                    AND c.id = p_related_id)
                   OR (p_message_type = 'absence_confirmation' AND p_related_type = 'absence_report'
                       AND c.absence_report_id = p_related_id AND c.state = 'completed'
                       AND EXISTS (SELECT 1 FROM public.absence_report a
                                    WHERE a.tenant_id = c.tenant_id AND a.id = p_related_id
                                      AND a.student_id = p_student_id AND a.branch_id = p_branch_id)))), false) $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_message_recipient(p_message_id uuid)
 RETURNS TABLE(recipient_kind text, phone text, linked boolean, in_branch boolean, message_recipient text, recipient_allowed boolean, student_status text, messages_consent text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_kind text;
  v_type text;
  v_branch uuid;
  v_student uuid;
  v_guardian uuid;
  v_related_type text;
  v_related_id uuid;
  v_phone text;
  v_reply boolean;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT m.recipient_kind, m.message_type, m.branch_id, m.student_id, m.guardian_id, m.related_type, m.related_id
    INTO v_kind, v_type, v_branch, v_student, v_guardian, v_related_type, v_related_id
    FROM public.message m WHERE m.tenant_id = v_tenant AND m.id = p_message_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  recipient_kind := v_kind;
  v_reply := public.app_message_portal_reply(v_type, v_related_type, v_related_id, v_kind, v_student, v_guardian,
                                             v_branch);
  SELECT s.status, s.phone, s.message_recipient INTO student_status, v_phone, message_recipient
    FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = v_student;
  in_branch := EXISTS (SELECT 1 FROM public.student s
                        WHERE s.tenant_id = v_tenant AND s.id = v_student AND s.branch_id = v_branch)
            OR EXISTS (SELECT 1 FROM public.enrolment e
                        WHERE e.tenant_id = v_tenant AND e.student_id = v_student AND e.branch_id = v_branch);
  IF v_kind = 'guardian' THEN
    SELECT g.phone INTO v_phone FROM public.guardian g WHERE g.tenant_id = v_tenant AND g.id = v_guardian;
    linked := EXISTS (SELECT 1 FROM public.student_guardian sg
                      WHERE sg.tenant_id = v_tenant AND sg.student_id = v_student AND sg.guardian_id = v_guardian);
    recipient_allowed := CASE WHEN v_type = 'absence_follow_up' THEN v_reply -- 0188: only the parent who wrote
                              ELSE v_type = 'consent_request' OR message_recipient IN ('parent', 'both') OR v_reply END;
  ELSE
    linked := true;
    -- Never the consent request (the parent consents; also a CHECK on message).
    recipient_allowed := v_type <> 'consent_request' AND (message_recipient IN ('student', 'both') OR v_reply);
  END IF;
  phone := CASE WHEN linked AND in_branch AND coalesce(recipient_allowed, false) THEN v_phone END;
  SELECT c.decision INTO messages_consent
    FROM public.consent_record c
   WHERE c.tenant_id = v_tenant AND c.student_id = v_student AND c.scope = 'messages'
   ORDER BY c.occurred_at DESC, c.id DESC
   LIMIT 1;
  RETURN NEXT;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_message_obsolete(p_message_type text, p_related_type text, p_related_id uuid, p_student_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT CASE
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
           -- 0188: a question answered or handed to staff meanwhile
           WHEN p_message_type = 'absence_follow_up' AND p_related_type = 'absence_conversation' THEN
           NOT EXISTS (SELECT 1 FROM public.absence_conversation c
                        WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_related_id
                          AND c.state = 'awaiting_reply')
         ELSE false END $function$;
