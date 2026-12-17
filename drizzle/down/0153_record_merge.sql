-- Rollback of 0153_record_merge (#171). Applied by `pnpm db:rollback` as the owner role. Refuses
-- once a merge has been made (a merged student or parent, a record_merge row, or a student.merged /
-- guardian.merged audit entry): the rows moved by a merge cannot be told apart from the kept record's
-- own, so a rollback could not undo it, and 0152's status and phone rules cannot hold a merged record.
-- Undoing merges, if ever needed, is a hand operation decided by the owner. Then drops the merge
-- functions, the conflict readers, the merged-record guards and the marker, restores every replaced
-- guard body and changed policy verbatim (main's at 0152), puts the composite foreign keys back to
-- NOT DEFERRABLE, drops record_merge and the merged columns, and restores 0152's audit action list,
-- the student status list and the parent phone rules. Deploy the previous app first.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "student" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "guardian" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "record_merge" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('student.merged', 'guardian.merged')) THEN
    RAISE EXCEPTION 'audit_log has #171 student.merged / guardian.merged entries; remove them by hand before rolling back 0153';
  END IF;
  IF EXISTS (SELECT 1 FROM "record_merge")
     OR EXISTS (SELECT 1 FROM "student" WHERE "status" = 'merged' OR "merged_into_id" IS NOT NULL)
     OR EXISTS (SELECT 1 FROM "guardian" WHERE "merged_into_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'records have been merged (#171); a merge cannot be rolled back, so 0153 cannot be either';
  END IF;
END $$;
ALTER TABLE "record_merge" FORCE ROW LEVEL SECURITY;
ALTER TABLE "guardian" FORCE ROW LEVEL SECURITY;
ALTER TABLE "student" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_merge_parents(uuid, uuid, integer, integer, jsonb);
DROP FUNCTION app_merge_students(uuid, uuid, integer, integer, jsonb);
DROP FUNCTION app_guardian_merge_conflicts(uuid, uuid);
DROP FUNCTION app_student_merge_conflicts(uuid, uuid);
DROP FUNCTION app_merge_rows_elsewhere(text, uuid);
DROP TRIGGER student_guardian_merged_target ON student_guardian;
DROP TRIGGER enrolment_merged_target ON enrolment;
DROP FUNCTION app_refuse_merged_record();

-- Policies as they were at 0152, verbatim.
DROP POLICY consent_record_merge_update ON consent_record;
ALTER POLICY consent_record_visible_student ON consent_record
  USING ((EXISTS ( SELECT 1
   FROM student s
  WHERE ((s.tenant_id = consent_record.tenant_id) AND (s.id = consent_record.student_id)))))
  WITH CHECK (((EXISTS ( SELECT 1
   FROM student s
  WHERE ((s.tenant_id = consent_record.tenant_id) AND (s.id = consent_record.student_id)))) AND ((guardian_id IS NULL) OR (EXISTS ( SELECT 1
   FROM student_guardian sg
  WHERE ((sg.tenant_id = consent_record.tenant_id) AND (sg.student_id = consent_record.student_id) AND (sg.guardian_id = consent_record.guardian_id)))))));
ALTER POLICY message_update ON message
  USING ((COALESCE((app_current_actor_type() = 'system'::text), false) OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = 'failed'::text) AND (retried_at IS NULL) AND (last_error_code <> 'send_unknown'::text)), false) OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = 'waiting_approval'::text)), false)))
  WITH CHECK ((COALESCE((app_current_actor_type() = 'system'::text), false) OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = 'queued'::text) AND (retried_by = app_current_user_id())), false) OR COALESCE(((app_current_actor_type() = 'user'::text) AND (app_current_role() = ANY (ARRAY['owner'::text, 'branch_manager'::text])) AND (status = ANY (ARRAY['queued'::text, 'cancelled'::text])) AND (approval_decided_by = app_current_user_id())), false)));
ALTER POLICY makeup_credit_withheld_update ON makeup_credit_withheld
  USING ((COALESCE((app_current_actor_type() = 'system'::text), false) AND (CURRENT_USER = 'iem_owner'::name)))
  WITH CHECK ((COALESCE((app_current_actor_type() = 'system'::text), false) AND (CURRENT_USER = 'iem_owner'::name)));
ALTER POLICY lead_no_delete ON lead USING (false);
ALTER POLICY append_only_update ON lead_stage_event USING (false) WITH CHECK (false);
ALTER POLICY lead_stage_event_read_owner ON lead_stage_event
  USING (((app_can_see_student_records() OR app_trial_done_writer()) AND (EXISTS ( SELECT 1
   FROM lead l
  WHERE ((l.tenant_id = lead_stage_event.tenant_id) AND (l.student_id = lead_stage_event.student_id))))));

-- Guard bodies as they were at 0152, verbatim.
-- enrolment_student_branch_guard: main's body before 0153 (0004), verbatim.
CREATE OR REPLACE FUNCTION public.enrolment_student_branch_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.student s
    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.branch_id = NEW.branch_id
  ) THEN
    RAISE EXCEPTION 'an enrolment must be at the student''s branch'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$function$;
-- absence_report_guard: main's body before 0153 (0022), verbatim.
CREATE OR REPLACE FUNCTION public.absence_report_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_day date;
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.student_id IS DISTINCT FROM OLD.student_id
      OR NEW.branch_id IS DISTINCT FROM OLD.branch_id)
     AND NOT EXISTS (SELECT 1 FROM public.student st
                     WHERE st.tenant_id = NEW.tenant_id AND st.id = NEW.student_id
                       AND st.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the student is not at this branch'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.class_session_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.class_session_id IS DISTINCT FROM OLD.class_session_id
          OR NEW.from_date IS DISTINCT FROM OLD.from_date OR NEW.to_date IS DISTINCT FROM OLD.to_date) THEN
    SELECT (s.starts_at AT TIME ZONE t.time_zone)::date INTO v_day
      FROM public.class_session s JOIN public.tenant t ON t.id = s.tenant_id
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the session of this absence report was not found'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.from_date <> v_day OR NEW.to_date <> v_day THEN
      RAISE EXCEPTION 'a report for one session covers exactly that session''s date'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END
$function$;
-- attendance_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.attendance_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date;
  v_status text;
  v_enrolment uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := public.app_current_user_id();
    NEW.recorded_at := now();
    NEW.updated_by := public.app_current_user_id();
    SELECT (s.starts_at AT TIME ZONE t.time_zone)::date, s.status INTO v_day, v_status
      FROM public.class_session s JOIN public.tenant t ON t.id = s.tenant_id
      WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.class_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the session of this attendance was not found'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_status = 'cancelled' THEN
      RAISE EXCEPTION 'attendance cannot be taken for a cancelled session'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT ce.enrolment_id INTO v_enrolment
      FROM public.class_enrolment ce
      WHERE ce.tenant_id = NEW.tenant_id AND ce.id = NEW.class_enrolment_id
        AND ce.joined_on <= v_day AND (ce.left_on IS NULL OR ce.left_on >= v_day);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the student is not on the roster of this session'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('pause:' || NEW.tenant_id::text || ':' || v_enrolment::text, 0));
    IF EXISTS (SELECT 1 FROM public.pause p
                WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = v_enrolment
                  AND p.status = 'active' AND v_day BETWEEN p.starts_on AND p.ends_on) THEN
      RAISE EXCEPTION 'the student''s enrolment is paused on the day of this session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_enrolment_paused';
    END IF;
  ELSE
    NEW.recorded_by := OLD.recorded_by;
    NEW.recorded_at := OLD.recorded_at;
    NEW.updated_by := public.app_current_user_id();
  END IF;
  RETURN NEW;
END
$function$;

-- follow_up_task_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.follow_up_task_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner'; -- 0063
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind IN ('overdue', 'referral') -- 0149: 'referral'
     AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue and referral tasks are opened by their jobs only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_kind';
  END IF;
  IF NEW.assigned_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT (CASE WHEN NEW.kind = 'renewal' THEN public.app_renewal_assignable(NEW.assigned_user_id, NEW.branch_id) -- 0063
                   ELSE public.app_follow_up_assignable(NEW.assigned_user_id, NEW.branch_id) END) THEN
    RAISE EXCEPTION 'a task is assigned to an active tuition role of its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_assignee';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- 0063: a renewal task follows up an open renewal.
    IF NEW.kind = 'renewal' AND NOT EXISTS (SELECT 1 FROM public.renewal r
                                             WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.renewal_id
                                               AND r.status IN ('due', 'reminded')) THEN
      RAISE EXCEPTION 'a renewal task follows up an open renewal'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_renewal_closed';
    END IF;
    NEW.status := 'open';
    NEW.outcome := NULL;
    NEW.outcome_at := NULL;
    NEW.outcome_by := NULL;
    NEW.done_at := NULL;
    NEW.done_by := NULL;
    NEW.closed_at := NULL;
    NEW.escalated_at := NULL; -- 0136
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.renewal_id, NEW.referral_id, NEW.created_by, NEW.created_at) -- 0149: referral_id
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.renewal_id, OLD.referral_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a follow-up task keeps its enrolment and kind'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_immutable';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'a done or closed task does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_final';
  END IF;
  IF NEW.kind = 'overdue' AND NEW.status = 'done'
     AND NEW.overdue_since > (SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date
                                FROM public.tenant t WHERE t.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'an overdue task is not done before its instalment is overdue'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_not_yet_overdue';
  END IF;
  IF v_role = 'sales' AND NOT v_definer
     AND (NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
          OR NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.status = 'closed') THEN
    RAISE EXCEPTION 'sales record the outcome and mark their own task done only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  IF NEW.status = 'closed' AND NOT (v_system OR v_definer OR coalesce(v_role IN ('owner', 'branch_manager', 'accountant'), false)) THEN
    RAISE EXCEPTION 'tasks are closed by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  -- 0136: escalated_at is set once, by the escalation definer under the system actor (stamped
  -- here), and never changes afterwards.
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    IF NOT (OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL AND NEW.kind = 'overdue'
            AND v_definer AND v_system) THEN
      RAISE EXCEPTION 'an overdue task is escalated once, by the overdue job'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_escalation';
    END IF;
    NEW.escalated_at := pg_catalog.now();
  END IF;
  IF NEW.outcome IS DISTINCT FROM OLD.outcome THEN
    NEW.outcome_at := pg_catalog.now();
    NEW.outcome_by := public.app_current_user_id();
  ELSE
    NEW.outcome_at := OLD.outcome_at;
    NEW.outcome_by := OLD.outcome_by;
  END IF;
  NEW.done_at := CASE WHEN NEW.status = 'done' THEN pg_catalog.now() END;
  NEW.done_by := CASE WHEN NEW.status = 'done' THEN public.app_current_user_id() END;
  NEW.closed_at := CASE WHEN NEW.status = 'closed' THEN pg_catalog.now() END;
  RETURN NEW;
END
$function$;

-- makeup_credit_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.makeup_credit_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
    NEW.scheduled_room_booking_id := NULL;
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
  IF OLD.status IN ('expired', 'cancelled')
     OR (OLD.status = 'used' AND NOT (NEW.status = 'available' AND v_system AND v_definer)) THEN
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
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    IF NEW.status = 'expired' THEN
      NEW.expired_at := pg_catalog.now();
    ELSE
      NEW.cancelled_at := pg_catalog.now();
    END IF;
  ELSIF NEW.status = 'available' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_room_booking_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
  ELSIF NEW.status = 'used' THEN
    NEW.scheduled_class_session_id := OLD.scheduled_class_session_id;
    NEW.scheduled_room_booking_id := OLD.scheduled_room_booking_id;
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
    NEW.used_at := pg_catalog.now();
  ELSIF NEW.scheduled_class_session_id IS DISTINCT FROM OLD.scheduled_class_session_id
        OR NEW.scheduled_room_booking_id IS DISTINCT FROM OLD.scheduled_room_booking_id OR OLD.status <> 'scheduled' THEN
    -- 0140 (#450): a credit of an enrolment that is no longer active (ended by a refund or transfer)
    -- is not booked into a separate make-up (defaults row 334, the app's makeup.enrolment_ended).
    -- Read under the caller's row security: an enrolment the caller cannot see is refused too.
    IF NEW.scheduled_room_booking_id IS NOT NULL -- 0140
       AND NOT EXISTS (SELECT 1 FROM public.enrolment e -- 0140
                        WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status = 'active') THEN -- 0140
      RAISE EXCEPTION 'a make-up credit of an ended enrolment is not booked into a separate make-up' -- 0140
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_enrolment_ended'; -- 0140
    END IF; -- 0140
    IF NEW.scheduled_room_booking_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.room_booking b
                        WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.scheduled_room_booking_id
                          AND b.status = 'booked' AND b.purpose = 'makeup' AND b.teacher_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a separate make-up is a booked room booking for a make-up, with a teacher'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_booking';
    END IF;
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
$function$;

-- renewal_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.renewal_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
  v_old_open boolean;
  v_new_open boolean;
  v_ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT v_definer THEN
      RAISE EXCEPTION 'renewals are created by app_renewal_sync only'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_insert';
    END IF;
    NEW.reminders_sent := 0;
    NEW.last_reminded_at := NULL;
    NEW.last_contact_at := NULL;
    NEW.last_contact_by := NULL;
    NEW.last_contact_note := NULL;
    NEW.lost_reason := NULL;
    NEW.lost_note := NULL;
    NEW.lost_at := NULL;
    NEW.lost_by := NULL;
    NEW.unlinked_enrolment_id := NULL;
    IF NEW.status = 'renewed' THEN
      NEW.renewed_at := pg_catalog.now();
    ELSIF NEW.status = 'closed' THEN
      NEW.renewed_enrolment_id := NULL;
      NEW.renewed_at := NULL;
      NEW.closed_at := pg_catalog.now();
    ELSE
      NEW.status := 'due';
      NEW.renewed_enrolment_id := NULL;
      NEW.renewed_at := NULL;
      NEW.closed_at := NULL;
    END IF;
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.due_on, NEW.due_reason, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.due_on,
                       OLD.due_reason, OLD.created_at) THEN
    RAISE EXCEPTION 'a renewal keeps its enrolment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_immutable';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a closed renewal does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_final';
  END IF;
  NEW.unlinked_enrolment_id := OLD.unlinked_enrolment_id;
  IF NEW.next_course_id IS NOT NULL AND NEW.next_course_id IS DISTINCT FROM OLD.next_course_id
     AND NOT EXISTS (SELECT 1 FROM public.course_branch cb
                      WHERE cb.tenant_id = NEW.tenant_id AND cb.course_id = NEW.next_course_id
                        AND cb.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the next course is offered at the renewal''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_next_course_branch';
  END IF;

  IF NEW.reminders_sent IS DISTINCT FROM OLD.reminders_sent OR NEW.last_reminded_at IS DISTINCT FROM OLD.last_reminded_at THEN
    IF NOT (v_system OR v_definer) THEN
      RAISE EXCEPTION 'reminders are counted by the reminder job'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_reminder_role';
    END IF;
    IF NEW.reminders_sent < OLD.reminders_sent THEN
      RAISE EXCEPTION 'the reminder count only grows'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_reminders_sent';
    END IF;
    NEW.last_reminded_at := CASE WHEN NEW.reminders_sent > OLD.reminders_sent THEN pg_catalog.now() ELSE OLD.last_reminded_at END;
  END IF;

  v_old_open := OLD.status IN ('due', 'reminded');
  IF NEW.status IN ('due', 'reminded') THEN
    NEW.status := CASE WHEN NEW.reminders_sent > 0 THEN 'reminded' ELSE 'due' END;
  END IF;
  v_new_open := NEW.status IN ('due', 'reminded');

  IF v_old_open AND v_new_open THEN
    IF NEW.renewed_enrolment_id IS NOT NULL OR NEW.lost_reason IS NOT NULL OR NEW.lost_note IS NOT NULL THEN
      RAISE EXCEPTION 'set the status to renewed or lost with these fields'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_transition';
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF v_old_open AND NEW.status = 'renewed' THEN
      SELECT e.status <> 'cancelled'
             AND NOT public.app_enrolment_is_transfer_target(e.id)
             AND (e.start_date, e.created_at, e.id) > (o.start_date, o.created_at, o.id)
        INTO v_ok
        FROM public.enrolment e
        JOIN public.enrolment o ON o.tenant_id = NEW.tenant_id AND o.id = NEW.enrolment_id
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.renewed_enrolment_id
         AND e.student_id = NEW.student_id AND e.branch_id = NEW.branch_id;
      IF NOT coalesce(v_ok, false) THEN
        RAISE EXCEPTION 'the renewing enrolment is a later, not cancelled enrolment of the student at the branch, not a transfer'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_renewed_enrolment';
      END IF;
      NEW.renewed_at := pg_catalog.now();
    ELSIF v_old_open AND NEW.status = 'lost' THEN
      IF NOT (v_definer OR coalesce(v_role IN ('owner', 'branch_manager', 'sales'), false)) THEN
        RAISE EXCEPTION 'staff mark a renewal lost'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_lost_role';
      END IF;
      IF NEW.lost_reason IS NULL THEN
        RAISE EXCEPTION 'a lost renewal needs a leaving reason'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_lost_reason';
      END IF;
      NEW.lost_at := pg_catalog.now();
      NEW.lost_by := public.app_current_user_id();
    ELSIF v_old_open AND NEW.status = 'closed' THEN
      IF NOT (v_system OR v_definer) THEN
        RAISE EXCEPTION 'renewals are closed by the renewal sync'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_close_role';
      END IF;
      NEW.closed_at := pg_catalog.now();
    ELSIF OLD.status IN ('lost', 'renewed') AND v_new_open THEN
      IF NOT (v_manager OR v_definer) THEN
        RAISE EXCEPTION 'the owner or a branch manager reopens a renewal'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_reopen_role';
      END IF;
      NEW.renewed_enrolment_id := NULL;
      NEW.renewed_at := NULL;
      NEW.lost_reason := NULL;
      NEW.lost_note := NULL;
      NEW.lost_at := NULL;
      NEW.lost_by := NULL;
      IF OLD.status = 'renewed' AND NOT v_definer THEN
        NEW.unlinked_enrolment_id := OLD.renewed_enrolment_id;
      END IF;
    ELSE
      RAISE EXCEPTION 'renewal status % cannot become %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_transition';
    END IF;
  ELSE
    -- Same status (renewed, lost): which enrolment renewed it does not change; reopen first.
    IF NEW.renewed_enrolment_id IS DISTINCT FROM OLD.renewed_enrolment_id THEN
      RAISE EXCEPTION 'reopen the renewal before linking another enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_transition';
    END IF;
    NEW.renewed_at := OLD.renewed_at;
    NEW.lost_at := OLD.lost_at;
    NEW.lost_by := OLD.lost_by;
  END IF;
  IF NEW.status <> 'closed' THEN
    NEW.closed_at := NULL;
  END IF;

  IF NEW.salesperson_user_id IS DISTINCT FROM OLD.salesperson_user_id THEN
    IF NOT (v_manager OR v_definer) THEN
      RAISE EXCEPTION 'the owner or a branch manager changes the credited salesperson'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_salesperson_role';
    END IF;
    IF NEW.salesperson_user_id IS NOT NULL AND NOT public.app_renewal_assignable(NEW.salesperson_user_id, NEW.branch_id) THEN
      RAISE EXCEPTION 'the credited salesperson is an active owner, branch manager or salesperson of the branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_salesperson';
    END IF;
  END IF;
  IF NEW.last_contact_at IS DISTINCT FROM OLD.last_contact_at OR NEW.last_contact_note IS DISTINCT FROM OLD.last_contact_note THEN
    IF NEW.last_contact_at > pg_catalog.now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'the last contact is not in the future'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_last_contact_future';
    END IF;
    NEW.last_contact_by := public.app_current_user_id();
  ELSE
    NEW.last_contact_by := OLD.last_contact_by;
  END IF;
  RETURN NEW;
END
$function$;

-- lead_stamp: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.lead_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.stage_changed_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.student_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a lead''s student, creator and creation time never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'lead_immutable';
  END IF;
  RETURN NEW;
END
$function$;

-- waiting_list_entry_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.waiting_list_entry_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.student s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id) THEN
      RAISE EXCEPTION 'the student is not one of your students'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'waiting_list_entry_student_hidden';
    END IF;
    NEW.status := 'waiting';
    NEW.status_changed_at := NULL;
    NEW.offered_at := NULL; -- 0122
    NEW.offered_by := NULL; -- 0122
    NEW.added_by := public.app_current_user_id();
    -- 0122: the clock, not the transaction start, so the queue (added_at, id) keeps the insertion
    -- order inside a batch (the order of the VALUES list) and inside one transaction.
    NEW.added_at := pg_catalog.clock_timestamp();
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
    -- 0122: placed and withdrawn are final (adding the student again makes a new entry).
    IF OLD.status <> 'waiting' THEN
      RAISE EXCEPTION 'only a waiting entry can be placed or withdrawn'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_status_change';
    END IF;
    NEW.status_changed_at := pg_catalog.now();
  ELSE
    NEW.status_changed_at := OLD.status_changed_at;
  END IF;
  -- 0122: the offer of enrolment, stamped here.
  IF NEW.offered_at IS DISTINCT FROM OLD.offered_at THEN
    IF OLD.status <> 'waiting' OR NEW.status <> 'waiting' THEN
      RAISE EXCEPTION 'only a waiting entry can be offered enrolment or have the offer cleared'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_offer_not_waiting';
    END IF;
    IF NEW.offered_at IS NULL THEN
      NEW.offered_by := NULL;
    ELSIF OLD.offered_at IS NULL THEN
      NEW.offered_at := pg_catalog.now();
      NEW.offered_by := public.app_current_user_id();
    ELSE
      NEW.offered_at := OLD.offered_at;
      NEW.offered_by := OLD.offered_by;
    END IF;
  ELSE
    NEW.offered_by := OLD.offered_by;
  END IF;
  RETURN NEW;
END
$function$;

-- message_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.message_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- 0096 (#131 AC4): the owner or a branch manager retries a failed message, once. Not
  -- send_unknown: that message may already have reached the family (defaults row 106).
  IF OLD.status = 'failed' AND NEW.status = 'queued' THEN
    IF NOT (coalesce(app_current_actor_type() = 'user', false)
            AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
            AND OLD.retried_at IS NULL
            AND OLD.last_error_code IS DISTINCT FROM 'send_unknown'
            AND NEW.retried_at IS NOT DISTINCT FROM now()
            AND NEW.retried_by IS NOT DISTINCT FROM app_current_user_id()
            AND NEW.retry_error_code IS NOT DISTINCT FROM OLD.last_error_code
            AND NEW.last_error_code IS NULL
            AND NEW.send_after IS NOT DISTINCT FROM now()
            AND (to_jsonb(NEW) - 'status' - 'send_after' - 'last_error_code' - 'retried_at' - 'retried_by'
                   - 'retry_error_code' - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'send_after' - 'last_error_code' - 'retried_at' - 'retried_by'
                   - 'retry_error_code' - 'updated_at')) THEN
      RAISE EXCEPTION 'message % can be retried only once, by the owner or a branch manager, after it failed', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- 0143 (#130 AC4): a message waiting for approval leaves that status only by a decision of the
  -- owner or a branch manager (of its branch: tenant_branch_isolation), for every role: approved
  -- (back to `queued`, not before its own send_after) or discarded (`cancelled`), decided by the
  -- caller now, nothing else changed. The worker never moves such a row on.
  IF OLD.status = 'waiting_approval' AND NEW.status IS DISTINCT FROM 'waiting_approval' THEN
    IF NOT (coalesce(app_current_actor_type() = 'user', false)
            AND coalesce(app_current_role() IN ('owner', 'branch_manager'), false)
            AND OLD.approval_decision IS NULL
            AND NEW.approval_decided_by IS NOT DISTINCT FROM app_current_user_id()
            AND NEW.approval_decided_at IS NOT DISTINCT FROM now()
            AND ((NEW.status = 'queued' AND NEW.approval_decision = 'approved'
                  AND NEW.send_after IS NOT DISTINCT FROM greatest(OLD.send_after, now()))
                 OR (NEW.status = 'cancelled' AND NEW.approval_decision = 'discarded'
                     AND NEW.send_after IS NOT DISTINCT FROM OLD.send_after))
            AND (to_jsonb(NEW) - 'status' - 'send_after' - 'approval_decision' - 'approval_decided_by'
                   - 'approval_decided_at' - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'send_after' - 'approval_decision' - 'approval_decided_by'
                   - 'approval_decided_at' - 'updated_at')) THEN
      RAISE EXCEPTION 'message % leaves waiting for approval only when the owner or a branch manager approves or discards it', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('sent', 'failed', 'skipped_no_consent', 'skipped_disabled', 'forwarded', 'cancelled') THEN
    IF NOT (OLD.status = 'failed' AND OLD.last_error_code = 'send_unknown'
            AND (NEW.status = 'sent'
                 OR (NEW.status = 'failed'
                     AND NEW.last_error_code IN ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected')))
            AND (to_jsonb(NEW) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')) THEN
      RAISE EXCEPTION 'message % is final (%) and cannot change', OLD.id, OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'recipient_phone_masked' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'template_id' - 'default_template_id'
        - 'template_revision' - 'rendered_text' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'recipient_phone_masked' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- referral_guard: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.referral_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'recorded';
    NEW.reward_kind := NULL;
    NEW.reward_value_vnd := NULL;
    NEW.reward_note := NULL;
    NEW.reward_voucher_id := NULL; -- 0149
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
    -- 0149: before the referred student's first payment (the one that rewards it, defaults row 10).
    -- The writers (owner, branch manager, sales of the branch) read the branch's payments.
    IF EXISTS (SELECT 1 FROM public.payment p
                 JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
                WHERE p.tenant_id = NEW.tenant_id AND e.student_id = NEW.student_id
                  AND p.voided_at IS NULL) THEN
      RAISE EXCEPTION 'a referral is recorded before the referred student''s first payment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_student_paid';
    END IF;
  ELSE
    IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.student_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a referral''s student and branch never change'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_immutable';
    END IF;
    IF OLD.status = 'rewarded' THEN
      IF (NEW.status, NEW.referring_guardian_id, NEW.reward_kind, NEW.reward_value_vnd, NEW.reward_note,
          NEW.reward_voucher_id) -- 0149
         IS DISTINCT FROM (OLD.status, OLD.referring_guardian_id, OLD.reward_kind, OLD.reward_value_vnd, OLD.reward_note,
                           OLD.reward_voucher_id) THEN -- 0149
        RAISE EXCEPTION 'a rewarded referral is final'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_rewarded_final';
      END IF;
      NEW.rewarded_at := OLD.rewarded_at;
      NEW.rewarded_by := OLD.rewarded_by;
      RETURN NEW;
    END IF;
    IF NEW.status = 'rewarded' THEN
      -- 0149: only the reward job (app_referral_reward_pending: the owner role, system actor).
      IF current_user IS DISTINCT FROM 'iem_owner'
         OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
        RAISE EXCEPTION 'a referral is rewarded by the reward job only'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'referral_reward_by_job';
      END IF;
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
$function$;

-- app_student_leaving_track: main's body before 0153, verbatim.
CREATE OR REPLACE FUNCTION public.app_student_leaving_track()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_was_left boolean := TG_OP = 'UPDATE' AND OLD.status = 'left';
  v_commit_xact xid8;
  v_writer text := pg_catalog.current_setting('app.student_leaving_writer', true);
BEGIN
  -- The writer policies' gate (section 1), on around each UPDATE only and put back right after.
  -- Not a SET clause: a role without superuser cannot attach an unregistered setting to a function.
  -- A failing UPDATE aborts its (sub)transaction, which undoes the set_config too.
  IF NEW.status = 'left' AND NOT v_was_left THEN
    -- Saved as left by an Excel import: the day they left is unknown (defaults row 44).
    IF TG_OP = 'INSERT' AND NEW.import_job_id IS NOT NULL THEN
      RETURN NULL;
    END IF;
    -- An enrolment import's undo restoring the status its commit changed.
    SELECT j.committed_xact INTO v_commit_xact
      FROM public.import_job j
      JOIN public.import_row r ON r.tenant_id = j.tenant_id AND r.import_job_id = j.id
     WHERE j.tenant_id = NEW.tenant_id
       AND j.undone_xact = pg_catalog.pg_current_xact_id()
       AND r.student_id = NEW.id
     LIMIT 1;
    IF FOUND THEN
      PERFORM pg_catalog.set_config('app.student_leaving_writer', 'on', true);
      UPDATE public.student_leaving l
         SET returned_at = NULL, returned_xact = NULL, leaving_reason = NEW.leaving_reason
       WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.id AND l.returned_xact = v_commit_xact;
      PERFORM pg_catalog.set_config('app.student_leaving_writer', coalesce(v_writer, ''), true);
      RETURN NULL;
    END IF;
    -- clock_timestamp(), not now(): two leavings in one transaction (leave, come back, leave
    -- again) get their real times, and the close in between (GREATEST below) stays after its
    -- left_at. Ties are still possible (clock resolution): readers order by left_at, then seq.
    INSERT INTO public.student_leaving (tenant_id, branch_id, student_id, leaving_reason, left_at)
    VALUES (NEW.tenant_id, NEW.branch_id, NEW.id, NEW.leaving_reason, pg_catalog.clock_timestamp());
  ELSIF NEW.status = 'left' THEN
    PERFORM pg_catalog.set_config('app.student_leaving_writer', 'on', true);
    UPDATE public.student_leaving l
       SET leaving_reason = NEW.leaving_reason
     WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.id AND l.returned_at IS NULL
       AND l.leaving_reason IS DISTINCT FROM NEW.leaving_reason;
    PERFORM pg_catalog.set_config('app.student_leaving_writer', coalesce(v_writer, ''), true);
  ELSIF v_was_left THEN
    PERFORM pg_catalog.set_config('app.student_leaving_writer', 'on', true);
    UPDATE public.student_leaving l
       SET returned_at = GREATEST(pg_catalog.clock_timestamp(), l.left_at), returned_xact = pg_catalog.pg_current_xact_id()
     WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.id AND l.returned_at IS NULL;
    PERFORM pg_catalog.set_config('app.student_leaving_writer', coalesce(v_writer, ''), true);
  END IF;
  RETURN NULL;
END
$function$;

-- Foreign keys back to NOT DEFERRABLE.
ALTER TABLE assessment ALTER CONSTRAINT assessment_placement_test_fk NOT DEFERRABLE;
ALTER TABLE placement_test ALTER CONSTRAINT placement_test_lead_fk NOT DEFERRABLE;
ALTER TABLE referral ALTER CONSTRAINT referral_lead_fk NOT DEFERRABLE;
ALTER TABLE lead_stage_event ALTER CONSTRAINT lead_stage_event_lead_fk NOT DEFERRABLE;
ALTER TABLE renewal ALTER CONSTRAINT renewal_unlinked_enrolment_fk NOT DEFERRABLE;
ALTER TABLE renewal ALTER CONSTRAINT renewal_renewed_enrolment_fk NOT DEFERRABLE;
ALTER TABLE renewal ALTER CONSTRAINT renewal_enrolment_fk NOT DEFERRABLE;
ALTER TABLE makeup_credit_withheld ALTER CONSTRAINT makeup_credit_withheld_enrolment_fk NOT DEFERRABLE;
ALTER TABLE makeup_credit ALTER CONSTRAINT makeup_credit_enrolment_fk NOT DEFERRABLE;
ALTER TABLE follow_up_task ALTER CONSTRAINT follow_up_task_enrolment_fk NOT DEFERRABLE;
ALTER TABLE attendance ALTER CONSTRAINT attendance_class_enrolment_fk NOT DEFERRABLE;
ALTER TABLE class_enrolment ALTER CONSTRAINT class_enrolment_makeup_credit_fk NOT DEFERRABLE;
ALTER TABLE class_enrolment ALTER CONSTRAINT class_enrolment_enrolment_fk NOT DEFERRABLE;

DROP TRIGGER guardian_merge_guard ON guardian;
DROP FUNCTION guardian_merge_guard();
DROP TRIGGER student_merge_guard ON student;
DROP FUNCTION student_merge_guard();
DROP FUNCTION app_record_merge_moves(jsonb, jsonb, text, text);
DROP FUNCTION app_record_merge_into(text, uuid);
DROP FUNCTION app_record_merge_from(text, uuid);
DROP TABLE "record_merge";

ALTER TABLE "student" DROP CONSTRAINT "student_merged_check";
ALTER TABLE "student" DROP CONSTRAINT "student_merged_into_fk";
DROP INDEX "student_tenant_merged_into_idx";
ALTER TABLE "student" DROP COLUMN "merged_at";
ALTER TABLE "student" DROP COLUMN "merged_into_id";
ALTER TABLE "student" DROP CONSTRAINT "student_status_check";
ALTER TABLE "student" ADD CONSTRAINT "student_status_check" CHECK ("student"."status" in ('lead', 'enrolled', 'left'));
ALTER TABLE "guardian" DROP CONSTRAINT "guardian_merged_check";
ALTER TABLE "guardian" DROP CONSTRAINT "guardian_merged_into_fk";
DROP INDEX "guardian_tenant_merged_into_idx";
ALTER TABLE "guardian" DROP COLUMN "merged_at";
ALTER TABLE "guardian" DROP COLUMN "merged_into_id";
ALTER TABLE "guardian" DROP CONSTRAINT "guardian_phone_check";
ALTER TABLE "guardian" ALTER COLUMN "phone" SET NOT NULL;
ALTER TABLE "guardian" ADD CONSTRAINT "guardian_phone_check" CHECK ("guardian"."phone" ~ '^0[0-9]{9}$');

-- 0152's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded'));
