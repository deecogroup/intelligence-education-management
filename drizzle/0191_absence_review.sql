-- The staff review queue of parents' absence messages (issue #134; ADR 0030 §8) and two fixes of #678.
-- Journal idx 155 (`when` 1800240000000), tag 0191_absence_review, after 0190_correction_day_counts.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * review_note on absence_conversation and inbound_message; an index for parents' messages without a conversation;
--   * review reason `questions_off`; the question is never held for approval (message_setting_automatic_only_check);
--   * the audit actions absence_review.list_viewed, absence_review.viewed, absence_review.dismissed.
-- Hand-written part:
--   1. grants and triggers of the notes: staff dismiss a conversation only with a note, complete it only with a report;
--   2. policies for the two functions below (owner role only; what the app role reads and writes does not change);
--   3. app_absence_review_record(): staff record the absence, from a conversation or from ordinary messages;
--   4. app_session_absence_flags(): the students of a session with an unclear report, for the roster;
--   5. app_message_type_allowed(): staff never file absence_follow_up (#678).
-- Restated functions are the live versions (0188, 0063, 0187) with the lines marked 0191.
-- Rollback: drizzle/down/0191_absence_review.sql (refuses while a note, the new reason or a new audit action exists).

ALTER TABLE "absence_conversation" DROP CONSTRAINT "absence_conversation_review_reason_check";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "inbound_message" ADD COLUMN "review_note" text;--> statement-breakpoint
CREATE INDEX "inbound_message_tenant_review_idx" ON "inbound_message" USING btree ("tenant_id","matched_guardian_id","received_at") WHERE "inbound_message"."status" = 'needs_review' and "inbound_message"."absence_conversation_id" is null and "inbound_message"."matched_guardian_id" is not null;--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_review_note_check" CHECK ("absence_conversation"."review_note" is null or ("absence_conversation"."review_note" = btrim("absence_conversation"."review_note") and char_length("absence_conversation"."review_note") between 1 and 500));--> statement-breakpoint
ALTER TABLE "absence_conversation" ADD CONSTRAINT "absence_conversation_review_reason_check" CHECK (("absence_conversation"."review_reason" is null or "absence_conversation"."review_reason" in ('no_answer', 'follow_ups_used', 'no_consent', 'no_child', 'several_absences', 'in_past', 'session_started', 'session_marked', 'no_sessions', 'too_far_ahead', 'ai_timeout', 'ai_error', 'internal_error', 'questions_off'))
          and ("absence_conversation"."state" <> 'needs_review' or "absence_conversation"."review_reason" is not null));--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.teacher_linked', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited', 'student_field.created', 'student_field.updated', 'student_field.archived', 'student_field.restored', 'inbound_message.list_viewed', 'inbound_message.reviewed', 'guardian.channel_linked', 'guardian.channel_unlinked', 'guardian.link_code_created', 'absence_review.list_viewed', 'absence_review.viewed', 'absence_review.dismissed'));--> statement-breakpoint
ALTER TABLE "inbound_message" ADD CONSTRAINT "inbound_message_review_note_check" CHECK ("inbound_message"."review_note" is null or ("inbound_message"."review_note" = btrim("inbound_message"."review_note") and char_length("inbound_message"."review_note") between 1 and 500));--> statement-breakpoint
-- The feature has never been on in production; a test center may have chosen approval for the question.
ALTER TABLE "message_setting" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "message_setting" SET "sending_mode" = 'automatic', "version" = "version" + 1
 WHERE "message_type" = 'absence_follow_up' AND "sending_mode" <> 'automatic';--> statement-breakpoint
ALTER TABLE "message_setting" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_setting" ADD CONSTRAINT "message_setting_automatic_only_check" CHECK ("message_setting"."message_type" not in ('absence_follow_up') or "message_setting"."sending_mode" = 'automatic');
--> statement-breakpoint

-- ===== #134 hand-written part ==================================================================
-- ===== 1. Notes ================================================================================
GRANT UPDATE (review_note) ON absence_conversation TO iem_app;
--> statement-breakpoint
GRANT UPDATE (review_note) ON inbound_message TO iem_app;
--> statement-breakpoint
-- 23514 absence_conversation_dismiss_note: staff dismiss (cancelled) only with a note.
-- 23514 absence_conversation_complete_report: staff complete only with the absence report.
-- The note is kept only from the staff change that closes the conversation. Reopening clears it, so a second dismissal
-- needs a note of its own; any other write leaves it as it was.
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
    NEW.review_note := NULL; -- 0191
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
      IF v_user IS NULL THEN -- 0191
        NEW.review_note := OLD.review_note;
      ELSIF NEW.state = 'cancelled' AND NEW.review_note IS NULL THEN
        RAISE EXCEPTION 'staff dismiss an absence conversation with a note'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_dismiss_note';
      ELSIF NEW.state = 'completed' AND NEW.absence_report_id IS NULL THEN
        RAISE EXCEPTION 'staff complete an absence conversation with its absence report'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'absence_conversation_complete_report';
      END IF;
    ELSE
      NEW.closed_at := OLD.closed_at;
      NEW.resolved_by := OLD.resolved_by;
      NEW.review_note := OLD.review_note; -- 0191
    END IF;
  ELSE
    NEW.closed_at := NULL;
    NEW.resolved_by := NULL;
    NEW.review_note := CASE WHEN OLD.state NOT IN ('completed', 'cancelled') THEN OLD.review_note END; -- 0191
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION inbound_message_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
    NEW.review_note := NULL; -- 0191
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND public.app_current_user_id() IS NOT NULL THEN
    NEW.reviewed_by := public.app_current_user_id();
    NEW.reviewed_at := pg_catalog.now();
  ELSE
    NEW.reviewed_by := OLD.reviewed_by;
    NEW.reviewed_at := OLD.reviewed_at;
    NEW.review_note := OLD.review_note; -- 0191
  END IF;
  RETURN NEW;
END
$function$;
--> statement-breakpoint

-- ===== 2. Policies of the owner role (the definers below) ======================================
-- The app role keeps the rules of 0063: a conversation is read by those who see the family, and opened by the system
-- actor only. The owner role gets twins with one more case each:
--   * SELECT: a teacher's context reads conversations waiting for staff, for app_session_absence_flags();
--   * INSERT: staff who see the family open one, for app_absence_review_record().
ALTER POLICY absence_conversation_select ON absence_conversation TO iem_app;
--> statement-breakpoint
CREATE POLICY absence_conversation_owner_select ON absence_conversation AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_family_message(guardian_id, student_id)
         OR coalesce(app_current_role() = 'teacher' AND state = 'needs_review', false));
--> statement-breakpoint
ALTER POLICY absence_conversation_insert ON absence_conversation TO iem_app;
--> statement-breakpoint
CREATE POLICY absence_conversation_owner_insert ON absence_conversation AS RESTRICTIVE FOR INSERT TO iem_owner
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false)
              OR (app_can_write_student_records() AND app_can_see_family_message(guardian_id, student_id)));
--> statement-breakpoint
-- A teacher's context, inside a definer only: the family links of the students they teach (which children a parent
-- has, when the message does not say which one is meant).
ALTER POLICY student_guardian_owner_select ON student_guardian
  USING (app_can_see_student_records() OR app_current_actor_type() IN ('anonymous', 'system')
         OR app_teacher_teaches_student(student_id));
--> statement-breakpoint

-- ===== 3. Staff record an absence ==============================================================
-- app_absence_review_record(): one absence from one item of the queue. The item is either
--   * a conversation in needs_review: p_conversation_id with p_version, the version the user saw; or
--   * a parent's messages without a conversation: p_guardian_id.
-- p_message_ids: the parent's messages in needs_review without a conversation that the user saw (required with
-- p_guardian_id; with a conversation: the later replies shown beside it). They are linked and closed with the item,
-- so a message that arrives meanwhile stays in the queue.
-- One row:
--   outcome  'recorded'          a new report (source = the channel, recorded_by = the user);
--            'already_recorded'  a `recorded` report of the child for whole days covers these dates;
--            and, with nothing written: 'stale' (closed, changed or a message handled meanwhile), 'not_found' (item or
--            child not visible to the user, or not a child of the parent), 'invalid_range' (1 to 62 days), 'too_old'
--            (starts more than 31 days ago), 'no_sessions' (no lesson on these dates);
--   class_session_ids   the covered sessions;
--   marked_session_ids  those with a saved attendance mark: the mark is not changed.
-- Unlike the job (app_absence_conversation_record, 0188), past days and sessions begun or marked are accepted: a late
-- report still counts, and a covering report withdraws absent notices not sent yet (app_message_obsolete, 0037).
-- The two recorded outcomes complete the conversation. Ordinary messages complete the parent's open conversation about the
-- same child (the question to the parent is then withdrawn), else a new one, so that the confirmation reaches the
-- Zalo user who wrote. The caller files the confirmation, audits and sends the job, in the same transaction.
-- Takes the job's lock of the parent first. Raises 42501 for anyone but owner, branch manager and sales; 22023 for
-- a bad item or a blank reason or one over 500 characters.
CREATE FUNCTION app_absence_review_record(p_conversation_id uuid, p_version integer, p_guardian_id uuid,
                                          p_message_ids uuid[], p_student_id uuid, p_from date, p_to date, p_reason text)
  RETURNS TABLE (outcome text, conversation_id uuid, guardian_id uuid, absence_report_id uuid, branch_id uuid,
                 class_session_ids uuid[], marked_session_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_ids uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_message_ids, '{}')) x WHERE x IS NOT NULL);
  v_guardian uuid;
  v_conversation uuid;
  v_channel text;
  v_last timestamptz;
  v_count integer;
  v_branch uuid;
  v_today date;
  v_sessions uuid[];
  v_marked uuid[];
  v_report uuid;
  v_outcome text;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(public.app_can_write_student_records(), false) THEN
    RAISE EXCEPTION 'the review queue is for owners, branch managers and sales'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF num_nonnulls(p_conversation_id, p_guardian_id) <> 1 OR (p_conversation_id IS NOT NULL AND p_version IS NULL)
     OR (p_guardian_id IS NOT NULL AND cardinality(v_ids) = 0) OR cardinality(v_ids) > 200 THEN
    RAISE EXCEPTION 'an item is a conversation with its version, or a parent with 1 to 200 messages'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_reason IS NULL OR p_reason !~ '[^[:space:][:cntrl:]]' OR char_length(p_reason) > 500 THEN
    RAISE EXCEPTION 'a reason of 1 to 500 characters is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  outcome := 'not_found'; class_session_ids := '{}'; marked_session_ids := '{}';

  -- The item, as the user may see it.
  IF p_conversation_id IS NOT NULL THEN
    SELECT c.guardian_id INTO v_guardian FROM public.absence_conversation c
     WHERE c.tenant_id = v_tenant AND c.id = p_conversation_id;
  ELSE
    SELECT g.id INTO v_guardian FROM public.guardian g
     WHERE g.tenant_id = v_tenant AND g.id = p_guardian_id AND public.app_can_see_family_message(g.id, NULL);
  END IF;
  IF v_guardian IS NULL THEN
    RETURN NEXT; RETURN;
  END IF;
  -- The job's lock (src/features/absence-messages/service.ts, lockParent): one writer per parent.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('absence:' || v_tenant::text || ':' || v_guardian::text, 0));
  IF p_conversation_id IS NOT NULL THEN
    SELECT c.id, c.channel INTO v_conversation, v_channel FROM public.absence_conversation c
     WHERE c.tenant_id = v_tenant AND c.id = p_conversation_id AND c.guardian_id = v_guardian
       AND c.state = 'needs_review' AND c.version = p_version
       FOR UPDATE;
    IF NOT FOUND THEN
      outcome := 'stale'; RETURN NEXT; RETURN;
    END IF;
  END IF;
  PERFORM 1 FROM public.inbound_message i
    WHERE i.tenant_id = v_tenant AND i.id = ANY (v_ids) ORDER BY i.id FOR UPDATE;
  SELECT count(*), coalesce(v_channel, max(i.channel)), max(i.received_at) INTO v_count, v_channel, v_last
    FROM public.inbound_message i
   WHERE i.tenant_id = v_tenant AND i.id = ANY (v_ids) AND i.matched_guardian_id = v_guardian
     AND i.status = 'needs_review' AND i.absence_conversation_id IS NULL;
  IF v_count <> cardinality(v_ids) THEN
    outcome := 'stale'; RETURN NEXT; RETURN;
  END IF;

  -- The child: at one of the user's branches (row security on student) and this parent's.
  SELECT s.branch_id, (now() AT TIME ZONE t.time_zone)::date INTO v_branch, v_today
    FROM public.student s
    JOIN public.student_guardian sg ON sg.tenant_id = s.tenant_id AND sg.student_id = s.id AND sg.guardian_id = v_guardian
    JOIN public.tenant t ON t.id = s.tenant_id
   WHERE s.tenant_id = v_tenant AND s.id = p_student_id;
  IF NOT FOUND THEN
    RETURN NEXT; RETURN;
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 62 THEN
    outcome := 'invalid_range'; RETURN NEXT; RETURN;
  END IF;
  IF p_from < v_today - 31 THEN
    outcome := 'too_old'; RETURN NEXT; RETURN;
  END IF;

  -- The portal's lock (0037): one report per child at a time, whatever the channel.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('app_portal_record_absence:' || v_tenant::text || ':' || p_student_id::text, 0));
  SELECT coalesce(array_agg(x.class_session_id ORDER BY x.starts_at, x.class_session_id), '{}'),
         coalesce(array_agg(x.class_session_id ORDER BY x.starts_at, x.class_session_id) FILTER (WHERE x.attendance_taken), '{}')
    INTO v_sessions, v_marked
    FROM public.app_absence_sessions(p_student_id, p_from, p_to) x;
  SELECT a.id INTO v_report FROM public.absence_report a
   WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND a.branch_id = v_branch AND a.status = 'recorded'
     AND a.class_session_id IS NULL AND a.from_date <= p_from AND a.to_date >= p_to
   ORDER BY a.created_at, a.id LIMIT 1;
  v_outcome := 'already_recorded';
  IF v_report IS NULL THEN
    IF cardinality(v_sessions) = 0 THEN
      outcome := 'no_sessions'; RETURN NEXT; RETURN;
    END IF;
    v_outcome := 'recorded';
    v_report := gen_random_uuid();
    INSERT INTO public.absence_report (id, tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
    VALUES (v_report, v_tenant, v_branch, p_student_id, p_from, p_to, p_reason, v_channel, 'recorded');
  END IF;

  -- Ordinary messages: the parent's open conversation about this child, else a new one.
  IF v_conversation IS NULL THEN
    SELECT c.id INTO v_conversation FROM public.absence_conversation c
     WHERE c.tenant_id = v_tenant AND c.guardian_id = v_guardian AND c.channel = v_channel
       AND c.state IN ('collecting', 'awaiting_reply') AND (c.student_id IS NULL OR c.student_id = p_student_id)
     ORDER BY c.last_message_at DESC, c.id LIMIT 1
       FOR UPDATE;
    IF v_conversation IS NULL THEN
      v_conversation := gen_random_uuid();
      INSERT INTO public.absence_conversation (id, tenant_id, guardian_id, channel, state, last_message_at)
      VALUES (v_conversation, v_tenant, v_guardian, v_channel, 'collecting', v_last);
    END IF;
  END IF;
  UPDATE public.absence_conversation c
     SET state = 'completed', student_id = p_student_id, absence_report_id = v_report, version = c.version + 1
   WHERE c.tenant_id = v_tenant AND c.id = v_conversation;
  UPDATE public.inbound_message i
     SET status = 'processed', absence_conversation_id = v_conversation, version = i.version + 1
   WHERE i.tenant_id = v_tenant AND i.status = 'needs_review' AND i.matched_guardian_id = v_guardian
     AND (i.id = ANY (v_ids) OR i.absence_conversation_id = v_conversation);

  outcome := v_outcome;
  conversation_id := v_conversation;
  guardian_id := v_guardian;
  absence_report_id := v_report;
  branch_id := v_branch;
  class_session_ids := v_sessions;
  marked_session_ids := v_marked;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_absence_review_record(uuid, integer, uuid, uuid[], uuid, date, date, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_absence_review_record(uuid, integer, uuid, uuid[], uuid, date, date, text) TO iem_app;
--> statement-breakpoint

-- ===== 4. The roster flag ======================================================================
-- app_session_absence_flags(session): the students on the roster of the session for whom a parent's absence report
-- still waits for staff. Ids only: never the reason, the dates, the parent or the text. A teacher gets it for the
-- sessions they teach (row security on class_session); owner, branch managers and sales for the families they see; HR,
-- accountants and everyone else nothing.
--   * child known: that student; not known: each of the parent's children on the roster;
--   * dates known: the sessions on those days; not known: from the day of the first message to 7 days after the last;
--   * not when a `recorded` report covers the session (app_session_absences shows that one).
-- Dates are compared as text (ISO order): `extracted` is JSON and a malformed value must not break the roster.
CREATE FUNCTION app_session_absence_flags(p_class_session_id uuid)
  RETURNS TABLE (student_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT DISTINCT ce.student_id
    FROM public.class_session s
    JOIN public.tenant t ON t.id = s.tenant_id
   CROSS JOIN LATERAL (SELECT (s.starts_at AT TIME ZONE t.time_zone)::date AS day) d
    JOIN public.class_enrolment ce
      ON ce.tenant_id = s.tenant_id AND ce.class_id = s.class_id
     AND ce.joined_on <= d.day AND (ce.left_on IS NULL OR ce.left_on >= d.day)
    JOIN public.absence_conversation c
      ON c.tenant_id = s.tenant_id AND c.state = 'needs_review'
     AND (c.student_id = ce.student_id
          OR (c.student_id IS NULL
              AND EXISTS (SELECT 1 FROM public.student_guardian sg
                           WHERE sg.tenant_id = c.tenant_id AND sg.guardian_id = c.guardian_id
                             AND sg.student_id = ce.student_id)))
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id AND s.status <> 'cancelled'
     AND (public.app_can_write_student_records() OR coalesce(public.app_current_role() = 'teacher', false))
     AND CASE WHEN c.extracted->>'fromDate' IS NOT NULL
              THEN to_char(d.day, 'YYYY-MM-DD') BETWEEN c.extracted->>'fromDate'
                                                    AND coalesce(c.extracted->>'toDate', c.extracted->>'fromDate')
              ELSE d.day BETWEEN (c.created_at AT TIME ZONE t.time_zone)::date
                             AND (c.last_message_at AT TIME ZONE t.time_zone)::date + 7 END
     AND NOT public.app_enrolment_paused_on(ce.enrolment_id, d.day)
     AND NOT EXISTS (SELECT 1 FROM public.absence_report ar
                      WHERE ar.tenant_id = s.tenant_id AND ar.student_id = ce.student_id AND ar.status = 'recorded'
                        AND (ar.class_session_id = s.id
                             OR (ar.class_session_id IS NULL AND ar.from_date <= d.day AND ar.to_date >= d.day)))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_session_absence_flags(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_session_absence_flags(uuid) TO iem_app;
--> statement-breakpoint

-- ===== 5. Only the job files the question (#678) ===============================================
CREATE OR REPLACE FUNCTION app_message_type_allowed(p_message_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT coalesce(public.app_current_actor_type() = 'user' AND CASE public.app_current_role()
           WHEN 'owner' THEN p_message_type NOT IN ('zalo_follow_invite', 'absence_follow_up') -- 0187, 0191: the job files it
           WHEN 'branch_manager' THEN p_message_type NOT IN ('zalo_follow_invite', 'absence_follow_up') -- 0187, 0191
           WHEN 'accountant' THEN p_message_type IN ('payment_reminder', 'overdue_reminder')
           WHEN 'sales' THEN p_message_type IN ('absence_confirmation', 'makeup_confirmation', 'makeup_reminder',
                                                'payment_reminder', 'overdue_reminder', 'renewal_reminder',
                                                'consent_request', 'trial_confirmation', 'class_change')
           WHEN 'teacher' THEN p_message_type IN ('absent_notice', 'lesson_report_ready', 'homework_reminder',
                                                  'makeup_confirmation', 'makeup_reminder', 'schedule_change')
           ELSE false
         END, false) $function$;
