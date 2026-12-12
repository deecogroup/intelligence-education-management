ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD COLUMN "escalated_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "follow_up_task_tenant_escalation_idx" ON "follow_up_task" USING btree ("tenant_id","overdue_since") WHERE "follow_up_task"."kind" = 'overdue' and "follow_up_task"."status" = 'open' and "follow_up_task"."escalated_at" is null;--> statement-breakpoint
CREATE INDEX "payment_schedule_tenant_due_date_idx" ON "payment_schedule" USING btree ("tenant_id","due_date") WHERE "payment_schedule"."status" = 'due';--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed'));--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_escalated_check" CHECK ("follow_up_task"."escalated_at" is null or "follow_up_task"."kind" = 'overdue');--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class', 'follow_up_task'));
--> statement-breakpoint
-- ===== #119 hand-written part ==================================================================
-- Payment reminders before instalment due dates, one overdue reminder per overdue episode, and
-- escalation of long overdue cases to the branch manager (issue #119, slice A; spec 02
-- "Instalments" and "Overdue"; defaults rows 2, 3, 4, 53 and 330-333; ADR 0011 §3g;
-- architecture.md §4 "Migrated: payment reminders and overdue escalation (#119)"). Generated above
-- from src/db/schema.ts: follow_up_task.escalated_at with follow_up_task_escalated_check and the
-- partial index follow_up_task_tenant_escalation_idx (the escalation scan); the partial index
-- payment_schedule_tenant_due_date_idx (the reminder scan); notification kind
-- tuition.overdue_escalated and entity type follow_up_task (0122's lists plus one each); audit
-- actions follow_up_task.escalated (tuition) and message_setting.changed (the owner's on/off of a
-- message type, AC6; not restricted) (0132's list plus two). Hand-written below:
--
--   1. follow_up_task_guard: 0063's, plus escalated_at (NULL on insert; set once, stamped, by the
--      escalation definer under the system actor; never changed afterwards).
--   2. app_audit_action_category: 0132's, plus follow_up_task.escalated (tuition).
--   3. app_payment_reminder_offsets(): SQL reader of messaging.payment_reminder_days_before.
--   4. app_message_tuition_values(type, enrolment, occasion, today): amount, due date and "no
--      longer due" of a tuition reminder (internal).
--   5. app_tuition_reminders_due(as_of): the reminders the daily job files (system actor only).
--   6. app_follow_up_overdue_escalate(as_of): reassign + notify, once per task (system actor only).
--   7. app_message_render_values: 0135's, plus the student name, course, amount and due date of
--      the two tuition reminders, `cancelled` when no longer due (AC4), and their portal account.
--   8. app_portal_link_create: 0040's, plus the two tuition reminders (links open the portal's
--      payments page, PORTAL_LINK_TARGET_PATHS).
-- No new table, no backfill: existing open overdue tasks are not escalated yet (escalated_at
-- NULL), so the first run escalates every one already past the escalation day (one notification
-- each), and sends overdue reminders only for episodes that became overdue in the last three
-- days (defaults row 332): debts imported at go-live, or already old when a task opens, get none.
--
-- Numbering: 0136 at journal idx 105 (`when` 1796932000000), after 0135_class_change_message
-- (#378, idx 104, `when` 1796930000000); snapshot 0136_snapshot.json chained after
-- 0135_snapshot.json. The number 0134 is unused (this migration was 0134 before 0135 landed on
-- main first). ROLLBACK_0135 runs ROLLBACK_0136 first (tests/db/rollback-0135.ts).
--
-- Functions this migration replaces (whoever lands a later migration that also replaces one of
-- them must carry the "0136" changes into its body, and its down script restores these bodies):
--   follow_up_task_guard()                         (0063's body + "0136")
--   app_audit_action_category(text)                (0132's body + "0136")
--   app_message_render_values(uuid)                (0135's body + "0136"; same signature as 0135,
--                                                    incl. previous_class_name; replaced in place)
--   app_portal_link_create(uuid, text, text)       (0040's body + "0136")
-- It does NOT replace app_message_related_holds, app_message_obsolete, app_message_related_belongs,
-- app_message_rules, app_message_type_allowed or the message CHECKs (0135's stay current; 0135
-- only added class_change branches to them, so payment_reminder and overdue_reminder behave as
-- under 0133): the tuition reminders' "no longer due" rule is app_message_tuition_values, read
-- inside app_message_render_values.
-- Audit action list: 0133 and 0135 add none, so the list above is 0132's (= main's) plus the two
-- #119 actions. 0135 does not touch follow_up_task, the notification lists or
-- app_portal_link_create.
-- Rollback: drizzle/down/0136_payment_reminders.sql.

-- ===== 1. follow_up_task_guard ================================================================
-- 0063's guard, plus (marked "0136"): escalated_at is NULL on insert; it changes only from NULL
-- to set, on an overdue task, inside a definer (owner role) under the system actor, i.e. in
-- app_follow_up_overdue_escalate, and is stamped now() here (23514 follow_up_task_escalation
-- otherwise). Staff may still reassign an escalated task; it is not escalated again.
CREATE OR REPLACE FUNCTION follow_up_task_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner'; -- 0063
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind = 'overdue' AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue tasks are opened by the overdue job only'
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
      NEW.renewal_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.renewal_id, OLD.created_by, OLD.created_at) THEN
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
$$;
--> statement-breakpoint

-- ===== 2. Audit categories ====================================================================
-- 0132's function plus follow_up_task.escalated (tuition family, like the other task actions).
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated',
                             'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled',
                             'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used',
                             'makeup_credit.released')
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported')
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;
--> statement-breakpoint

-- ===== 3. Reminder days (tenant setting messaging.payment_reminder_days_before) ================
-- The days before a due date on which a payment reminder goes (defaults row 3): a JSON array of
-- 0 to 5 distinct whole numbers from 1 to 60 (the registry's rule; an empty list = no payment
-- reminders); no row or JSON null = [14, 7, 3]. Anything else raises 22023. Returned largest
-- first. Internal reader (no EXECUTE for the app), called by app_tuition_reminders_due.
CREATE FUNCTION app_payment_reminder_offsets() RETURNS integer[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_value jsonb;
  v_out integer[];
BEGIN
  IF v_tenant IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = v_tenant AND s.key = 'messaging.payment_reminder_days_before';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN ARRAY[14, 7, 3];
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'array' OR pg_catalog.jsonb_array_length(v_value) > 5
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_value) x
                 WHERE pg_catalog.jsonb_typeof(x) <> 'number'
                    OR (x #>> '{}')::numeric <> trunc((x #>> '{}')::numeric)
                    OR (x #>> '{}')::numeric NOT BETWEEN 1 AND 60) THEN
    RAISE EXCEPTION 'tenant setting messaging.payment_reminder_days_before must be up to 5 different days from 1 to 60'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(pg_catalog.array_agg(d ORDER BY d DESC), '{}'::integer[]) INTO v_out
    FROM (SELECT ((x #>> '{}')::numeric)::integer AS d FROM pg_catalog.jsonb_array_elements(v_value) x) y;
  IF pg_catalog.cardinality(v_out) <> (SELECT pg_catalog.count(DISTINCT d) FROM pg_catalog.unnest(v_out) d) THEN
    RAISE EXCEPTION 'tenant setting messaging.payment_reminder_days_before must be up to 5 different days from 1 to 60'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN v_out;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_payment_reminder_offsets() FROM PUBLIC;
--> statement-breakpoint

-- ===== 4. What a tuition reminder says, and whether it is still due ============================
-- For a payment_reminder or overdue_reminder about enrolment p_enrolment_id with occasion
-- p_occasion, on the tenant day p_today (ADR 0011 §3g):
-- * payment_reminder, occasion `d<days>_<yyyymmdd>` (filed by the reminder job): the instalments
--   of the enrolment due on that date; amount = what is still open on them (amount - paid -
--   released, the allocation rule app_payment_allocation_rows), due date = that date. Obsolete
--   (the worker cancels it, ADR 0011 §3c) when nothing is open on that date any more (paid,
--   moved, removed, released), on and after the due date (nothing goes on the due date, defaults
--   row 330), or when the enrolment is not active.
-- * payment_reminder, occasion '' (a staff request): the next unpaid instalment
--   (app_enrolment_next_due); obsolete when nothing is unpaid.
-- * overdue_reminder, occasion `od_<yyyymmdd>` (the job; the date names the overdue episode,
--   follow_up_task.overdue_since) or '' (staff): what is overdue now (app_tuition_overdue_rows as
--   of p_today: the open amount of the overdue instalments and the oldest such due date);
--   obsolete when nothing is overdue any more, and for the job's `od_` reminder also when staff
--   marked that episode's task done (defaults row 332).
-- * Any other occasion: no values (the worker records value_missing), not obsolete.
-- Invoker; internal (no EXECUTE for the app): called by app_message_render_values (owner role
-- under the system actor), which reads tuition through app_tuition_definer_read().
CREATE FUNCTION app_message_tuition_values(p_message_type text, p_enrolment_id uuid, p_occasion text,
                                           p_today date)
  RETURNS TABLE (amount_due_vnd bigint, payment_due_date date, obsolete boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_status text;
  v_due date;
BEGIN
  obsolete := false;
  SELECT e.status INTO v_status FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF v_status IS DISTINCT FROM 'active' THEN
    obsolete := true;
    RETURN NEXT;
    RETURN;
  END IF;
  IF p_message_type = 'payment_reminder' AND p_occasion = '' THEN
    SELECT n.open_vnd, n.due_date INTO amount_due_vnd, payment_due_date
      FROM public.app_enrolment_next_due(ARRAY[p_enrolment_id]) n;
    obsolete := payment_due_date IS NULL;
  ELSIF p_message_type = 'payment_reminder' AND p_occasion ~ '^d[0-9]{1,2}_[0-9]{8}$' THEN
    BEGIN
      v_due := pg_catalog.to_date(pg_catalog.split_part(p_occasion, '_', 2), 'YYYYMMDD');
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
      v_due := NULL;
    END;
    IF v_due IS NOT NULL THEN
      SELECT pg_catalog.sum(a.amount_vnd - a.paid_vnd - a.released_vnd)::bigint INTO amount_due_vnd
        FROM public.app_payment_allocation_rows(ARRAY[p_enrolment_id]) a
       WHERE a.status <> 'paid' AND a.due_date = v_due;
      IF amount_due_vnd IS NULL OR amount_due_vnd <= 0 OR p_today >= v_due THEN
        amount_due_vnd := NULL;
        obsolete := true;
      ELSE
        payment_due_date := v_due;
      END IF;
    END IF;
  ELSIF p_message_type = 'overdue_reminder' AND (p_occasion = '' OR p_occasion ~ '^od_[0-9]{8}$') THEN
    IF p_occasion <> '' THEN
      BEGIN
        v_due := pg_catalog.to_date(pg_catalog.substr(p_occasion, 4), 'YYYYMMDD'); -- the episode
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        v_due := NULL;
      END;
    END IF;
    SELECT o.overdue_vnd, o.overdue_since INTO amount_due_vnd, payment_due_date
      FROM public.app_tuition_overdue_rows(ARRAY[p_enrolment_id], p_today) o;
    obsolete := payment_due_date IS NULL
                -- The job's reminder names its episode: staff marked that task done (row 332).
                OR EXISTS (SELECT 1 FROM public.follow_up_task t
                            WHERE t.tenant_id = v_tenant AND t.enrolment_id = p_enrolment_id AND t.kind = 'overdue'
                              AND t.status = 'done' AND t.overdue_since = v_due);
    IF obsolete THEN
      amount_due_vnd := NULL;
      payment_due_date := NULL;
    END IF;
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_message_tuition_values(text, uuid, text, date) FROM PUBLIC;
--> statement-breakpoint

-- ===== 5. The reminder job's list (#119 AC1, AC2, AC6) =========================================
-- app_tuition_reminders_due(p_as_of): the tuition reminders to file today, as student requests
-- (ADR 0011 §3a: the worker fans them out to the family as the student chose). System actor
-- only (42501 tuition_reminders_role); p_as_of = a tenant calendar day, NULL = today there. The
-- job files each row with enqueueMessage (type, branch, student, related = the enrolment,
-- occasion), INSERT ... ON CONFLICT DO NOTHING, so a second run files nothing new. Rows whose
-- request already exists are left out. Nothing for a type the center switched off
-- (message_setting.enabled, defaults row 53; AC6). Ordered by branch, enrolment, occasion.
-- * payment_reminder (AC1, defaults rows 3 and 330): for each active enrolment and due date with
--   something still open (the allocation rule), due 1 to max(days) days after p_as_of: one
--   reminder for the latest reminder day reached, i.e. the smallest configured day d with
--   d >= (due date - p_as_of); occasion `d<d>_<yyyymmdd>`. So with [14, 7, 3] a due date gets
--   up to three reminders, one per day reached, and an instalment added late (or a missed job
--   run) gets only the latest one. Nothing on or after the due date (the overdue rules take over).
-- * overdue_reminder (AC2, defaults rows 4 and 332): one per overdue episode: an open overdue
--   follow-up task (#118) whose enrolment is still overdue as of p_as_of, that was opened on
--   p_as_of or the two days before, AND whose episode became overdue in that time
--   (overdue_since >= app_tuition_overdue_before(p_as_of - 3), i.e. its oldest unpaid instalment
--   was first overdue on p_as_of - 2 or later). A missed run still sends it; a center that
--   switches reminders on, this migration's first run, or a tenant's go-live after the Excel
--   import (the first sync opens tasks for every old debt that day) messages no old debt; occasion
--   `od_<overdue_since>`, the episode's key (the task's unique key), so a task closed and opened
--   again for the same instalment (a payment voided) sends nothing new.
-- Reads tuition and tasks through the owner-role policies (system actor); returns no amount.
CREATE FUNCTION app_tuition_reminders_due(p_as_of date)
  RETURNS TABLE (message_type text, enrolment_id uuid, branch_id uuid, student_id uuid, occasion text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
  v_as_of date;
  v_days integer[];
  v_max integer;
  v_ids uuid[];
  v_first_overdue date;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'tuition reminders are listed by the reminder job (system actor) only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'tuition_reminders_role';
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  v_as_of := coalesce(p_as_of, (pg_catalog.now() AT TIME ZONE v_tz)::date);

  -- Payment reminders.
  v_days := public.app_payment_reminder_offsets();
  v_max := v_days[1];
  IF v_max IS NOT NULL AND (SELECT coalesce(ms.enabled, true) FROM (SELECT 1) one
                              LEFT JOIN public.message_setting ms
                                ON ms.tenant_id = v_tenant AND ms.message_type = 'payment_reminder') THEN
    SELECT pg_catalog.array_agg(DISTINCT s.enrolment_id) INTO v_ids
      FROM public.payment_schedule s
      JOIN public.enrolment e ON e.tenant_id = s.tenant_id AND e.id = s.enrolment_id AND e.status = 'active'
     WHERE s.tenant_id = v_tenant AND s.status = 'due'
       AND s.due_date BETWEEN v_as_of + 1 AND v_as_of + v_max;
    IF v_ids IS NOT NULL THEN
      RETURN QUERY
      WITH open_dates AS (
        SELECT a.enrolment_id, a.due_date
          FROM public.app_payment_allocation_rows(v_ids) a
         WHERE a.status <> 'paid' AND a.due_date BETWEEN v_as_of + 1 AND v_as_of + v_max
         GROUP BY a.enrolment_id, a.due_date
        HAVING pg_catalog.sum(a.amount_vnd - a.paid_vnd - a.released_vnd) > 0
      ), due AS (
        SELECT o.enrolment_id, o.due_date,
               (SELECT pg_catalog.min(d) FROM pg_catalog.unnest(v_days) d WHERE d >= o.due_date - v_as_of) AS d
          FROM open_dates o
      )
      SELECT 'payment_reminder'::text, e.id, e.branch_id, e.student_id,
             'd' || due.d::text || '_' || pg_catalog.to_char(due.due_date, 'YYYYMMDD')
        FROM due
        JOIN public.enrolment e ON e.tenant_id = v_tenant AND e.id = due.enrolment_id
       WHERE NOT EXISTS (SELECT 1 FROM public.message x
                          WHERE x.tenant_id = v_tenant AND x.related_type = 'enrolment' AND x.related_id = e.id
                            AND x.message_type = 'payment_reminder'
                            AND x.occasion = 'd' || due.d::text || '_' || pg_catalog.to_char(due.due_date, 'YYYYMMDD')
                            AND x.recipient_kind = 'student' AND x.student_id = e.student_id AND x.guardian_id IS NULL)
       ORDER BY e.branch_id, e.id, 5;
    END IF;
  END IF;

  -- Overdue reminders: one per episode, for episodes that BECAME overdue in the last three days
  -- (an instalment due on v_first_overdue is overdue for the first time on v_as_of - 2) and whose
  -- task was opened in that time.
  v_first_overdue := public.app_tuition_overdue_before(v_as_of - 3);
  IF (SELECT coalesce(ms.enabled, true) FROM (SELECT 1) one
        LEFT JOIN public.message_setting ms ON ms.tenant_id = v_tenant AND ms.message_type = 'overdue_reminder') THEN
    RETURN QUERY
    SELECT 'overdue_reminder'::text, t.enrolment_id, t.branch_id, t.student_id,
           'od_' || pg_catalog.to_char(t.overdue_since, 'YYYYMMDD')
      FROM public.follow_up_task t
      JOIN public.enrolment_overdue_state st
        ON st.tenant_id = t.tenant_id AND st.enrolment_id = t.enrolment_id AND st.enrolment_status = 'active'
       AND st.oldest_unpaid_due_date < public.app_tuition_overdue_before(v_as_of)
     WHERE t.tenant_id = v_tenant AND t.kind = 'overdue' AND t.status = 'open'
       AND (t.created_at AT TIME ZONE v_tz)::date BETWEEN v_as_of - 2 AND v_as_of
       AND t.overdue_since >= v_first_overdue
       AND NOT EXISTS (SELECT 1 FROM public.message x
                        WHERE x.tenant_id = v_tenant AND x.related_type = 'enrolment' AND x.related_id = t.enrolment_id
                          AND x.message_type = 'overdue_reminder'
                          AND x.occasion = 'od_' || pg_catalog.to_char(t.overdue_since, 'YYYYMMDD')
                          AND x.recipient_kind = 'student' AND x.student_id = t.student_id AND x.guardian_id IS NULL)
     ORDER BY t.branch_id, t.enrolment_id;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_tuition_reminders_due(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tuition_reminders_due(date) TO iem_app;
--> statement-breakpoint

-- ===== 6. Escalation to the branch manager (#119 AC3) ==========================================
-- app_follow_up_overdue_escalate(p_as_of): run by the daily overdue job right after
-- app_follow_up_overdue_sync, in the same transaction (system actor only, 42501
-- follow_up_escalate_role; p_as_of NULL = today in the tenant time zone). Every OPEN overdue task
-- not escalated yet whose overdue_since is at least payments.overdue_escalate_days before p_as_of
-- (defaults row 4: 7 days after the due date) is escalated once:
-- * reassigned to the first active branch manager of its branch (by id, the rule of
--   app_follow_up_overdue_apply), else the first active owner (by id) (defaults row 331), with
--   version + 1 (a task page loaded before the job gets conflict.stale on its next save);
-- * escalated_at stamped (follow_up_task_guard: once, by this definer only);
-- * one in-app notification for that user (kind tuition.overdue_escalated, entity the task; ids only).
-- A task with nobody to escalate to stays as it is (tried again tomorrow). Rows locked by a staff
-- edit are skipped (FOR UPDATE SKIP LOCKED; tomorrow's run takes them). A done or closed task is
-- never escalated. Returns one row per escalated task (task, enrolment, branch, previous and new
-- assignee, overdue_since), never an amount, for the job's audit entries
-- (follow_up_task.escalated).
CREATE FUNCTION app_follow_up_overdue_escalate(p_as_of date)
  RETURNS TABLE (follow_up_task_id uuid, enrolment_id uuid, branch_id uuid, previous_user_id uuid,
                 assigned_user_id uuid, overdue_since date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_as_of date;
  v_days integer;
  v_target uuid;
  r record;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'overdue tasks are escalated by the overdue job (system actor) only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_escalate_role';
  END IF;
  SELECT coalesce(p_as_of, (pg_catalog.now() AT TIME ZONE t.time_zone)::date) INTO v_as_of
    FROM public.tenant t WHERE t.id = v_tenant;
  v_days := public.app_setting_int('payments.overdue_escalate_days', 7, 0, 90);
  FOR r IN
    SELECT t.id, t.enrolment_id, t.branch_id, t.assigned_user_id, t.overdue_since
      FROM public.follow_up_task t
     WHERE t.tenant_id = v_tenant AND t.kind = 'overdue' AND t.status = 'open' AND t.escalated_at IS NULL
       AND t.overdue_since <= v_as_of - v_days
     ORDER BY t.overdue_since, t.id
       FOR UPDATE SKIP LOCKED
  LOOP
    SELECT coalesce(
             (SELECT u.id FROM public.app_user u
                JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
               WHERE u.tenant_id = v_tenant AND u.role = 'branch_manager' AND u.status = 'active'
                 AND ub.branch_id = r.branch_id
               ORDER BY u.id LIMIT 1),
             (SELECT u.id FROM public.app_user u
               WHERE u.tenant_id = v_tenant AND u.role = 'owner' AND u.status = 'active'
               ORDER BY u.id LIMIT 1))
      INTO v_target;
    CONTINUE WHEN v_target IS NULL;
    UPDATE public.follow_up_task t
       SET assigned_user_id = v_target, escalated_at = pg_catalog.now(), version = t.version + 1
     WHERE t.tenant_id = v_tenant AND t.id = r.id;
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    VALUES (v_tenant, v_target, 'tuition.overdue_escalated', 'follow_up_task', r.id);
    follow_up_task_id := r.id;
    enrolment_id := r.enrolment_id;
    branch_id := r.branch_id;
    previous_user_id := r.assigned_user_id;
    assigned_user_id := v_target;
    overdue_since := r.overdue_since;
    RETURN NEXT;
  END LOOP;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_follow_up_overdue_escalate(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_follow_up_overdue_escalate(date) TO iem_app;
--> statement-breakpoint

-- ===== 7. What the worker renders =============================================================
-- 0135's app_message_render_values (same signature, replaced in place; 0133's schedule_notice
-- branch and 0135's class_change branch and previous_class_name column kept verbatim), plus
-- (marked "0136"):
-- the message's occasion is read; the student name is returned for every type (until now not
-- for the two tuition reminders, whose values were not settled); for payment_reminder and
-- overdue_reminder: the course name, amount_due_vnd and payment_due_date from
-- app_message_tuition_values, and `cancelled` also when that says the reminder is no longer due
-- (AC4: a payment recorded before the worker picks the reminder up cancels it; ADR 0011 §3c);
-- portal_account_id for the two types (their Zalo text carries {lien_ket}).
CREATE OR REPLACE FUNCTION app_message_render_values(p_message_id uuid)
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
  v_today date; -- 0136
  v_obsolete boolean; -- 0136
  v_class uuid;
  v_session uuid;
  v_room uuid;
  v_previous_class uuid;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'message values are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.message_type, x.recipient_kind, x.branch_id, x.student_id, x.guardian_id, x.related_type, x.related_id,
         x.occasion -- 0136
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

  SELECT t.name, (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO center_name, v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  -- 0136: the tuition reminders name the student too.
  SELECT s.full_name INTO student_name FROM public.student s WHERE s.tenant_id = v_tenant AND s.id = m.student_id;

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
  ELSIF m.message_type IN ('payment_reminder', 'overdue_reminder') THEN
    -- 0136 (#119): the course, and the amount and due date the occasion names (or, for a staff
    -- request, the next unpaid instalment / what is overdue now); no longer due -> cancelled.
    SELECT c.name INTO course_name
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
    SELECT tv.amount_due_vnd, tv.payment_due_date, tv.obsolete INTO amount_due_vnd, payment_due_date, v_obsolete
      FROM public.app_message_tuition_values(m.message_type, m.related_id, m.occasion, v_today) tv;
    cancelled := cancelled OR coalesce(v_obsolete, false);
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
                        'consent_request', 'class_change', 'payment_reminder', 'overdue_reminder') THEN -- 0136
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

-- ===== 8. Portal links for the tuition reminders ==============================================
-- 0040's app_portal_link_create (same signature, replaced in place), plus payment_reminder and
-- overdue_reminder in the list of types that get a signed link (PORTAL_LINK_MESSAGE_TYPES).
CREATE OR REPLACE FUNCTION app_portal_link_create(p_message_id uuid, p_token_hash text, p_target_path text)
  RETURNS TABLE (portal_account_id uuid, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  m record;
  v_account uuid;
  v_phone text;
  v_expires timestamptz;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'portal links are created by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_target_path IS NULL OR char_length(p_target_path) > 500
     OR p_target_path !~ '^/portal(/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*/?([?][A-Za-z0-9._~=&-]*)?$' THEN
    RAISE EXCEPTION 'a link needs the sha256 hex of its token and a portal path'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT x.message_type, x.recipient_kind, x.branch_id, x.student_id, x.guardian_id, x.related_type, x.related_id
    INTO m
    FROM public.message x
   WHERE x.tenant_id = v_tenant AND x.id = p_message_id
     AND x.status IN ('queued', 'held_quiet_hours')
     AND x.message_type IN ('lesson_report_ready', 'homework_reminder', 'makeup_confirmation', 'schedule_change',
                            'consent_request', 'payment_reminder', 'overdue_reminder'); -- 0136
  IF NOT FOUND OR NOT public.app_message_related_holds(m.message_type, m.related_type, m.related_id, m.student_id,
                                                        m.branch_id) THEN
    RETURN;
  END IF;
  -- Same rule as app_message_render_values.portal_account_id (tests/db/portal-links.test.ts
  -- checks that the two agree).
  SELECT pa.id, pa.phone INTO v_account, v_phone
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
  IF v_account IS NULL THEN
    RETURN;
  END IF;
  v_expires := now() + pg_catalog.make_interval(days => public.app_setting_int('portal.link_valid_days', 7, 1, 30));
  UPDATE public.portal_link_token t
     SET expires_at = CASE WHEN t.created_at < now() THEN now() ELSE t.expires_at END,
         used_at = CASE WHEN t.created_at < now() THEN t.used_at ELSE now() END
   WHERE t.tenant_id = v_tenant AND t.message_id = p_message_id
     AND t.used_at IS NULL AND t.expires_at > now();
  INSERT INTO public.portal_link_token (tenant_id, portal_account_id, target_path, token_hash, message_id,
                                        sent_to_phone, expires_at)
  VALUES (v_tenant, v_account, p_target_path, p_token_hash, p_message_id, v_phone, v_expires);
  RETURN QUERY SELECT v_account, v_expires;
END
$$;
