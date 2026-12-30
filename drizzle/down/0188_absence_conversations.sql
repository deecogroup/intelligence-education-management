-- Rollback of 0188_absence_conversations (#136). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a message, template or setting of type absence_follow_up exists (history is never deleted by a
-- rollback), or a conversation still waits for a parent's answer (nothing would end it). Deletes the built-in templates of the type
-- (written again by the template sync), restores the functions and policy of 0063, 0037, 0135 and 0187 and the CHECK
-- lists, and drops the rest. Conversations, reports and messages stay. Deploy the previous app first.
-- FORCE RLS applies to the owner too; lifted for the checks and the delete only (same transaction).
ALTER TABLE "message" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_template" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_setting" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_template_default" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "absence_conversation" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "message" WHERE "message_type" = 'absence_follow_up')
     OR EXISTS (SELECT 1 FROM "message_template" WHERE "message_type" = 'absence_follow_up')
     OR EXISTS (SELECT 1 FROM "message_setting" WHERE "message_type" = 'absence_follow_up') THEN
    RAISE EXCEPTION 'absence_follow_up messages, templates or settings exist; remove them by hand before rolling back 0188';
  END IF;
  IF EXISTS (SELECT 1 FROM "absence_conversation" WHERE "state" = 'awaiting_reply') THEN
    RAISE EXCEPTION 'absence conversations still wait for a parent; close them before rolling back 0188';
  END IF;
END $$;
DELETE FROM "message_template_default" WHERE "message_type" = 'absence_follow_up';
ALTER TABLE "absence_conversation" FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_template_default" FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_setting" FORCE ROW LEVEL SECURITY;
ALTER TABLE "message_template" FORCE ROW LEVEL SECURITY;
ALTER TABLE "message" FORCE ROW LEVEL SECURITY;

-- The functions and the policy as before 0188.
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
       'zalo_follow_invite'])) THEN -- 0187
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
               'zalo_follow_invite:student') -- 0187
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
         END, false) $function$;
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
                                              > (a.created_at AT TIME ZONE t.time_zone)::date))))), false) $function$;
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
    recipient_allowed := v_type = 'consent_request' OR message_recipient IN ('parent', 'both') OR v_reply;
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
         ELSE false END $function$;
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
$function$;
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
                                                 pa.kind, coalesce(pa.guardian_id, pa.student_id)) e(id))), false));

DROP FUNCTION app_absence_conversation_record(uuid, uuid, date, date, text);
DROP FUNCTION app_absence_candidates(uuid, integer);
DROP TRIGGER absence_conversation_system_links ON absence_conversation;
DROP FUNCTION absence_conversation_system_links();

ALTER TABLE "inbound_message" DROP CONSTRAINT "inbound_message_process_attempts_check";
ALTER TABLE "inbound_message" DROP COLUMN "process_attempts";
ALTER TABLE "absence_conversation" DROP CONSTRAINT "absence_conversation_review_due_check";
DROP INDEX "absence_conversation_tenant_review_due_idx";
ALTER TABLE "absence_conversation" DROP COLUMN "review_due_at";
ALTER TABLE "message" DROP CONSTRAINT "message_absence_follow_up_check";
ALTER TABLE "absence_conversation" DROP CONSTRAINT "absence_conversation_review_reason_check";
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_review_reason_check" CHECK ("absence_conversation"."review_reason" is null or ("absence_conversation"."review_reason" = btrim("absence_conversation"."review_reason") and char_length("absence_conversation"."review_reason") between 1 and 500));
ALTER TABLE "message" DROP CONSTRAINT "message_message_type_check";
ALTER TABLE "message" ADD CONSTRAINT "message_message_type_check" CHECK ("message"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));
ALTER TABLE "message" DROP CONSTRAINT "message_related_type_check";
ALTER TABLE "message" ADD CONSTRAINT "message_related_type_check" CHECK ("message"."related_type" in ('student', 'enrolment', 'class_session', 'lesson_report', 'exercise', 'absence_report', 'schedule_notice', 'class_enrolment'));
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student', 'trial_confirmation:class_session', 'class_change:class_enrolment', 'zalo_follow_invite:student'));
ALTER TABLE "message_setting" DROP CONSTRAINT "message_setting_message_type_check";
ALTER TABLE "message_setting" ADD CONSTRAINT "message_setting_message_type_check" CHECK ("message_setting"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));
ALTER TABLE "message_template" DROP CONSTRAINT "message_template_message_type_check";
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_message_type_check" CHECK ("message_template"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));
ALTER TABLE "message_template_default" DROP CONSTRAINT "message_template_default_message_type_check";
ALTER TABLE "message_template_default" ADD CONSTRAINT "message_template_default_message_type_check" CHECK ("message_template_default"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));
