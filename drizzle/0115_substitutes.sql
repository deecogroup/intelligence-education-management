-- ===== #106 substitutes =========================================================================
-- A branch manager assigns a substitute from suggested free teachers (issue #106, slice C; spec 04
-- "Substitutes"; defaults rows 12, 35, 40, 55; architecture.md §4 "Migrated: substitutes (#106)").
-- Journal idx 90 (`when` 1796911000000), tag 0115_substitutes, after 0114_password_reset (#179,
-- idx 89; snapshot chained after 0114's). Whichever migration lands after this one rechains after
-- the newest snapshot on main and, if it changes the audit action list, writes the union.
--
-- What already existed and is reused unchanged: class_session.substitute_teacher_id is the single
-- source of who covers a session (0005; pay, attendance, lesson reports, the timetable and the
-- busy slot all read it); class_session_guard (0015) refuses a substitute who does not teach at
-- the session's branch or is inactive; class_session_substitution_log (0086) records who changed
-- it and when in `substitution`; the class_session, attendance and lesson_report policies give
-- the substitute the session, its roster (app_session_roster), the syllabus lesson and the report
-- form, keep the class teacher's read access, and take the session away from a previous
-- substitute as soon as the column changes (AC2, AC3); app_teacher_timetable (0086) shows the
-- session to anyone at the substitute's own branch only as busy (AC4); app_leave_needs_substitute
-- (0113) drops a covered session from the to-do list.
--
-- Generated part (drizzle-kit, from src/db/schema.ts): the audit action list = 0114's plus
-- substitute.assigned and substitute.removed (not restricted: no figure; app_audit_action_category
-- unchanged); schedule_change kind `substitute` (CHECK schedule_change_kind_check) and its shape
-- (schedule_change_shape_check: the session as it is after, no "before" times or room, the
-- substitute before (previous_teacher_id) and after (teacher_id) differ; NULL = no substitute).
--
-- Hand-written part (below the generated statements):
-- 1. schedule_change_guard (0104) also checks a `substitute` row: the session is scheduled or
--    moved, the row's times and room are the session's, and teacher_id is the session's
--    substitute now. So write class_session first, then the log row (as #101).
-- 2. app_substitute_availability(session, teacher ids): SECURITY DEFINER. The teachers'
--    availability rows (any branch) valid on the session's local date, with a flag "at the
--    session's branch" instead of the branch, for the suggestion list (AC1): a branch-1 manager
--    cannot read a teacher's branch-2 rows under the branch policy. Reads through 0105's
--    teacher_availability_reader marker policy (TO iem_owner).
--
-- Rollback: drizzle/down/0115_substitutes.sql. Refuses while audit_log holds a substitute.* entry
-- or schedule_change holds a `substitute` row (history is never deleted by a rollback); then drops
-- the function, restores 0104's guard and schedule_change CHECKs and 0114's audit action list
-- verbatim. Substitutes already on sessions stay (the column predates this migration). Deploy the
-- previous app first: the #106 service calls the function and writes the rows and entries.

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_kind_check";--> statement-breakpoint
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_shape_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed'));--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_kind_check" CHECK ("schedule_change"."kind" in ('moved', 'cancelled', 'added', 'replacement', 'substitute'));--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_shape_check" CHECK (case "schedule_change"."kind"
            when 'moved' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is not null
            when 'cancelled' then "schedule_change"."previous_starts_at" is not null and "schedule_change"."starts_at" is null and "schedule_change"."room_id" is null
                                  and "schedule_change"."teacher_id" is null and "schedule_change"."reason_code" is not null
            when 'substitute' then "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                                   and "schedule_change"."previous_teacher_id" is distinct from "schedule_change"."teacher_id"
            else "schedule_change"."previous_starts_at" is null and "schedule_change"."starts_at" is not null and "schedule_change"."previous_room_id" is null
                 and "schedule_change"."previous_teacher_id" is null
          end
          and ("schedule_change"."kind" = 'replacement') = ("schedule_change"."replaces_change_id" is not null));
--> statement-breakpoint

-- ===== 1. schedule_change_guard: the `substitute` kind ==========================================
-- As 0104, plus the `substitute` branch (and the session's substitute in the SELECT).
CREATE OR REPLACE FUNCTION schedule_change_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  s record;
  v_ok boolean;
BEGIN
  IF NEW.class_session_id IS NULL THEN
    RAISE EXCEPTION 'a schedule change names its session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  -- Under the caller's row security: a session they cannot see is "not found".
  SELECT cs.status, cs.starts_at, cs.ends_at, cs.room_id, cs.teacher_id, cs.substitute_teacher_id INTO s
    FROM public.class_session cs
   WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.class_session_id
     AND cs.class_id = NEW.class_id AND cs.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the session of this schedule change was not found'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  v_ok := CASE NEW.kind
       WHEN 'moved' THEN
         s.status = 'moved'
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.teacher_id)
         AND (NEW.previous_starts_at, NEW.previous_ends_at, NEW.previous_room_id, NEW.previous_teacher_id)
             IS DISTINCT FROM (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
       WHEN 'cancelled' THEN s.status = 'cancelled'
       WHEN 'substitute' THEN
         s.status IN ('scheduled', 'moved')
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.substitute_teacher_id)
       ELSE
         s.status = 'scheduled'
         AND (NEW.starts_at, NEW.ends_at, NEW.room_id, NEW.teacher_id)
             IS NOT DISTINCT FROM (s.starts_at, s.ends_at, s.room_id, s.teacher_id)
     END;
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'a schedule change must describe its session as it now is'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_session_check';
  END IF;
  IF NEW.kind = 'replacement' AND NOT EXISTS (
       SELECT 1 FROM public.schedule_change c
        WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.replaces_change_id
          AND c.kind = 'cancelled' AND c.class_id = NEW.class_id) THEN
    RAISE EXCEPTION 'a replacement makes up for a cancelled session of the same class'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_replaces_check';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- ===== 2. Availability of substitute candidates (#106 AC1) =====================================
-- SECURITY DEFINER (owner role, pinned search_path), VOLATILE (it sets and restores the marker).
-- * Who: a signed-in user (`user` actor) with role owner or branch_manager who can read the
--   session under their own row security (the definer is bound by FORCE RLS like every owner-role
--   function, so the class_session policies apply) and holds its branch. Anyone else (HR,
--   accountant, sales, teacher, another branch, another tenant, the portal, jobs), or an unknown
--   session: 42501 substitute_availability_role (an unknown id and another branch's look the same).
-- * p_teacher_ids NULL or more than 500: 22023 substitute_availability_teachers.
-- * Rows: every availability row (`available` and `day_off`) of those teachers of the tenant, at
--   any branch, valid on the session's local date (tenant zone), every weekday (the #100 rule
--   availabilityProblem needs "has any available row" as well as the session's weekday). No branch
--   id, only `at_session_branch`; no id, version or timestamps. The suggestion service applies the
--   rule in TypeScript (src/features/clashes/rules.ts), so it is stated once.
-- The marker is set to 'on' for this one query only and the caller's value is put back (0105).
CREATE FUNCTION app_substitute_availability(p_class_session_id uuid, p_teacher_ids uuid[])
  RETURNS TABLE (teacher_id uuid, at_session_branch boolean, weekday smallint, kind text,
                 start_time time, end_time time, valid_from date, valid_to date)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_reader text := pg_catalog.current_setting('app.availability_reader', true);
  v_branch uuid;
  v_day date;
BEGIN
  IF p_teacher_ids IS NULL OR pg_catalog.cardinality(p_teacher_ids) > 500 THEN
    RAISE EXCEPTION 'between 0 and 500 teachers are checked at once'
      USING ERRCODE = '22023', CONSTRAINT = 'substitute_availability_teachers';
  END IF;
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(public.app_current_role() IN ('owner', 'branch_manager'), false) THEN
    RAISE EXCEPTION 'not allowed to look for substitutes'
      USING ERRCODE = '42501', CONSTRAINT = 'substitute_availability_role';
  END IF;
  SELECT s.branch_id, (s.starts_at AT TIME ZONE t.time_zone)::date INTO v_branch, v_day
    FROM public.class_session s
    JOIN public.tenant t ON t.id = s.tenant_id
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.id = p_class_session_id;
  IF v_branch IS NULL OR NOT public.app_branch_allowed(v_branch) THEN
    RAISE EXCEPTION 'not allowed to look for substitutes'
      USING ERRCODE = '42501', CONSTRAINT = 'substitute_availability_role';
  END IF;
  PERFORM pg_catalog.set_config('app.availability_reader', 'on', true);
  RETURN QUERY
  SELECT a.teacher_id, a.branch_id = v_branch, a.weekday, a.kind, a.start_time, a.end_time,
         a.valid_from, a.valid_to
    FROM public.teacher_availability a
   WHERE a.tenant_id = public.app_current_tenant_id()
     AND a.teacher_id = ANY (p_teacher_ids)
     AND a.valid_from <= v_day
     AND (a.valid_to IS NULL OR a.valid_to >= v_day)
   ORDER BY a.teacher_id, a.weekday, a.start_time NULLS FIRST, a.valid_from;
  PERFORM pg_catalog.set_config('app.availability_reader', coalesce(v_reader, ''), true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_substitute_availability(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_substitute_availability(uuid, uuid[]) TO iem_app;
