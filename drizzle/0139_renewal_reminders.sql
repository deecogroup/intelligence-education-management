ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
CREATE INDEX "renewal_tenant_open_idx" ON "renewal" USING btree ("tenant_id","enrolment_id") WHERE "renewal"."status" in ('due', 'reminded');--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed'));
--> statement-breakpoint
-- ===== #128 hand-written part ==================================================================
-- Renewal reminders to families with the next course, its price and the current offer (issue
-- #128, slice B; spec 01 "Renewals and payment reminders"; defaults rows 2, 3, 61, 95, 96, 138,
-- 295, 337-341 and 342-347; ADR 0011 §3h; architecture.md §4 "Migrated: renewal reminders
-- (#128)"). Generated above from src/db/schema.ts: the partial index renewal_tenant_open_idx (the
-- job's scan of open renewals) and the audit action renewal.reminder_previewed (tuition; 0136's
-- list, which 0137 and 0138 left unchanged, plus one). Hand-written below:
--
--   1. Owner-role read twins so definers running as the system actor (the reminder job and the
--      message worker) can read list prices and promotions: course_fee's restricted_tuition_select
--      becomes TO iem_app (unchanged) plus restricted_tuition_owner_select TO iem_owner (same OR
--      the system actor; not the anonymous portal); promotion's and promotion_branch's
--      restricted_promotion_select likewise get restricted_promotion_owner_select. The app role's
--      own policies are unchanged: a system context still reads no fee or promotion directly.
--      promotion_course follows promotion (its policy is an EXISTS on promotion).
--   2. app_audit_action_category: 0136's, plus renewal.reminder_previewed (tuition).
--   3. app_renewal_reminder_offsets(): SQL reader of messaging.renewal_reminder_days_before.
--   4. app_renewal_reminder_ends_on(enrolments): the current course's last day a reminder counts
--      back from, known or estimated (internal).
--   5. app_renewal_reminder_obsolete(enrolment, today): the "no longer due" rule (AC2; internal).
--   6. app_renewal_reminders_due(as_of): the reminders the daily job files (system actor only).
--   7. app_renewal_offer_inputs(enrolment, as_of): what computeQuote needs to price the renewal's
--      next course (the worker, and the staff preview of AC3).
--   8. message_renewal_reminder_sent: counts sent reminders on the renewal (reminders_sent,
--      last_reminded_at), so "reminded" on the renewal list means a reminder really went out.
--   9. app_message_render_values: 0137's, plus `cancelled` for renewal reminders (5) and their
--      portal account.
--  10. app_portal_link_create: 0136's, plus renewal_reminder.
--
-- No new table, column or message type: renewal_reminder already names an `enrolment` (0030), and
-- what tells the job's reminders apart is the occasion `d<days>` (one per reminder day and
-- enrolment; one renewal per enrolment). Prices are not stored in the message (params stay '{}'):
-- the worker prices the reminder when it picks it up, with the TypeScript price rules
-- (computeQuote, autoSelection) on app_renewal_offer_inputs, so a fee or promotion change, a
-- renewal, a payment or the end of an early-renewal window between filing and sending is
-- reflected, and no pricing rule is written twice. No backfill: at go-live, renewals already past
-- a reminder day get no catch-up message beyond the two-day window below (defaults row 343).
--
-- Numbering: 0139 at journal idx 108 (`when` 1796938000000), after 0138_sibling_early_renewal
-- (#112, idx 107); snapshot 0139_snapshot.json chained after 0138_snapshot.json. 0140 is claimed by
-- other work. ROLLBACK_0138 runs ROLLBACK_0139 first (tests/db/rollback-0138.ts).
--
-- Functions this migration replaces (whoever lands a later migration that also replaces one of
-- them must carry the "0139" lines into its body, and its down script restores these bodies):
--   app_audit_action_category(text)          (0136's body + "0139")
--   app_message_render_values(uuid)          (0137's body + "0139"; same signature)
--   app_portal_link_create(uuid, text, text) (0136's body + "0139")
-- It calls, without replacing, app_promotion_conditions_core (0138), app_enrolment_sessions_left
-- (0132) and app_promotion_state (0079). 0137 and 0138 do not touch app_audit_action_category or
-- app_portal_link_create; 0138 does not touch app_message_render_values.
-- Rollback: drizzle/down/0139_renewal_reminders.sql.

-- ===== 1. Owner-role read twins for list prices and promotions =================================
DROP POLICY restricted_tuition_select ON course_fee;
--> statement-breakpoint
CREATE POLICY restricted_tuition_select ON course_fee AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_tuition(branch_id));
--> statement-breakpoint
CREATE POLICY restricted_tuition_owner_select ON course_fee AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_tuition(branch_id) OR app_current_actor_type() = 'system');
--> statement-breakpoint
DROP POLICY restricted_promotion_select ON promotion;
--> statement-breakpoint
CREATE POLICY restricted_promotion_select ON promotion AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_promotion(id, status) OR app_xact_wrote(last_write_xact));
--> statement-breakpoint
CREATE POLICY restricted_promotion_owner_select ON promotion AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_promotion(id, status) OR app_xact_wrote(last_write_xact)
         OR app_current_actor_type() = 'system');
--> statement-breakpoint
DROP POLICY restricted_promotion_select ON promotion_branch;
--> statement-breakpoint
CREATE POLICY restricted_promotion_select ON promotion_branch AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_current_actor_type() = 'user'
         AND app_current_role() IN ('owner', 'branch_manager', 'accountant', 'sales'));
--> statement-breakpoint
CREATE POLICY restricted_promotion_owner_select ON promotion_branch AS RESTRICTIVE FOR SELECT TO iem_owner
  USING ((app_current_actor_type() = 'user'
          AND app_current_role() IN ('owner', 'branch_manager', 'accountant', 'sales'))
         OR app_current_actor_type() = 'system');
--> statement-breakpoint

-- ===== 2. Audit categories =====================================================================
-- 0136's function plus renewal.reminder_previewed (tuition, like the other renewal actions).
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
                             'renewal.reminder_previewed', -- 0139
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

-- ===== 3. Reminder days (tenant setting messaging.renewal_reminder_days_before) ================
-- The days before the current course's last day on which a renewal reminder goes (defaults rows
-- 3 and 342): a JSON array of 0 to 5 distinct whole numbers from 1 to 60 (the registry's rule; an
-- empty list = no automatic renewal reminders); no row or JSON null = [14, 7, 3]. Anything else
-- raises 22023. Returned largest first. Internal reader (no EXECUTE for the app), called by
-- app_renewal_reminders_due.
CREATE FUNCTION app_renewal_reminder_offsets() RETURNS integer[]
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
   WHERE s.tenant_id = v_tenant AND s.key = 'messaging.renewal_reminder_days_before';
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RETURN ARRAY[14, 7, 3];
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'array' OR pg_catalog.jsonb_array_length(v_value) > 5
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_value) x
                 WHERE pg_catalog.jsonb_typeof(x) <> 'number'
                    OR (x #>> '{}')::numeric <> trunc((x #>> '{}')::numeric)
                    OR (x #>> '{}')::numeric NOT BETWEEN 1 AND 60) THEN
    RAISE EXCEPTION 'tenant setting messaging.renewal_reminder_days_before must be up to 5 different days from 1 to 60'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(pg_catalog.array_agg(d ORDER BY d DESC), '{}'::integer[]) INTO v_out
    FROM (SELECT ((x #>> '{}')::numeric)::integer AS d FROM pg_catalog.jsonb_array_elements(v_value) x) y;
  IF pg_catalog.cardinality(v_out) <> (SELECT pg_catalog.count(DISTINCT d) FROM pg_catalog.unnest(v_out) d) THEN
    RAISE EXCEPTION 'tenant setting messaging.renewal_reminder_days_before must be up to 5 different days from 1 to 60'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN v_out;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_reminder_offsets() FROM PUBLIC;
--> statement-breakpoint

-- ===== 4. The last day a reminder counts back from =============================================
-- For each enrolment (current tenant): its last day by the renewal sync's rule (0063 step 3,
-- RENEWAL_END_DATE_SQL: the enrolment's end date, else for a course sold by months its start plus
-- the months minus one day), `estimated` false. A course sold by sessions without an end date
-- (defaults row 343) is estimated: the tenant-local day of the sessions_left-th session still to
-- be marked in the student's regular places of this enrolment (sessions not cancelled, inside
-- the place's joined_on .. left_on, without an attendance mark of the student; so a session the
-- teacher has not marked yet counts as still to come), `estimated` true; NULL when no session is
-- left or fewer sessions are planned than are left. sessions_left is app_enrolment_sessions_left's
-- (NULL for month courses). Internal invoker (no EXECUTE for the app): called inside the #128
-- definers, where app_enrolment_sessions_left admits the system actor.
CREATE FUNCTION app_renewal_reminder_ends_on(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, ends_on date, estimated boolean, sessions_left integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
BEGIN
  IF v_tenant IS NULL OR p_enrolment_ids IS NULL OR pg_catalog.cardinality(p_enrolment_ids) = 0 THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
  WITH en AS (
    SELECT e.id, e.student_id,
           coalesce(e.end_date, CASE WHEN co.billing_unit = 'months'
                                     THEN (e.start_date + pg_catalog.make_interval(months => co.month_count::integer))::date - 1
                                END) AS known_end
      FROM public.enrolment e
      JOIN public.course co ON co.tenant_id = e.tenant_id AND co.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = ANY (p_enrolment_ids)
  ), sl AS (
    SELECT l.enrolment_id AS id, l.sessions_left AS n FROM public.app_enrolment_sessions_left(p_enrolment_ids) l
  )
  SELECT en.id, coalesce(en.known_end, est.d), en.known_end IS NULL AND est.d IS NOT NULL, sl.n
    FROM en
    LEFT JOIN sl ON sl.id = en.id
    LEFT JOIN LATERAL (
      SELECT q.d
        FROM (SELECT (cs.starts_at AT TIME ZONE v_tz)::date AS d,
                     pg_catalog.row_number() OVER (ORDER BY cs.starts_at, cs.id) AS rn
                FROM public.class_enrolment ce
                JOIN public.class_session cs ON cs.tenant_id = ce.tenant_id AND cs.class_id = ce.class_id
               WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = en.id AND ce.tag = 'regular'
                 AND cs.status <> 'cancelled'
                 AND (cs.starts_at AT TIME ZONE v_tz)::date >= ce.joined_on
                 AND (ce.left_on IS NULL OR (cs.starts_at AT TIME ZONE v_tz)::date <= ce.left_on)
                 AND NOT EXISTS (SELECT 1 FROM public.attendance a
                                  WHERE a.tenant_id = v_tenant AND a.class_session_id = cs.id
                                    AND a.student_id = en.student_id)) q
       WHERE q.rn = sl.n
    ) est ON en.known_end IS NULL AND sl.n > 0;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_reminder_ends_on(uuid[]) FROM PUBLIC;
--> statement-breakpoint

-- ===== 5. When a renewal reminder is no longer due (#128 AC2) ==================================
-- True when the enrolment has no open renewal (renewed, lost, closed, or none at all, e.g. a staff
-- request about an enrolment that never reached its rule), when the enrolment is cancelled or
-- paused on p_today (defaults row 138: nobody offers a renewal to a paused student), or when a
-- payment that is not voided was recorded for a new enrolment: another enrolment of the student
-- at the renewal's branch, not cancelled, later than the renewal's own one (the renewal_guard
-- order: start date, creation, id) and created since the renewal opened (defaults row 345). A
-- new enrolment that renews the renewal marks it renewed at once (enrolment_renewal_match), so
-- the payment rule matters for a different course the family signed up and paid for before staff
-- linked it. A finished enrolment does not stop reminders (row 341: one sent after the last day
-- shows the normal price). Invoker; internal (no EXECUTE for the app): called by
-- app_message_render_values and app_renewal_reminders_due, which read payments through the
-- owner-role policies (system actor).
CREATE FUNCTION app_renewal_reminder_obsolete(p_enrolment_id uuid, p_today date) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT NOT EXISTS (
           SELECT 1
             FROM public.renewal r
             JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id
            WHERE r.tenant_id = public.app_current_tenant_id() AND r.enrolment_id = p_enrolment_id
              AND r.status IN ('due', 'reminded')
              AND e.status <> 'cancelled'
              AND NOT EXISTS (SELECT 1 FROM public.pause p
                               WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id AND p.status = 'active'
                                 AND p_today BETWEEN p.starts_on AND p.ends_on)
              AND NOT EXISTS (SELECT 1
                                FROM public.enrolment n
                                JOIN public.payment pm ON pm.tenant_id = n.tenant_id AND pm.enrolment_id = n.id
                                                      AND pm.voided_at IS NULL
                               WHERE n.tenant_id = r.tenant_id AND n.student_id = r.student_id
                                 AND n.branch_id = r.branch_id AND n.id <> r.enrolment_id
                                 AND n.status <> 'cancelled' AND n.created_at >= r.created_at
                                 AND (n.start_date, n.created_at, n.id) > (e.start_date, e.created_at, e.id))) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_reminder_obsolete(uuid, date) FROM PUBLIC;
--> statement-breakpoint

-- ===== 6. The reminder job's list (#128 AC1, AC4) ===============================================
-- app_renewal_reminders_due(p_as_of): the renewal reminders to file today, as student requests
-- (ADR 0011 §3a: the worker fans them out to the family as the student chose; consent, quiet
-- hours and the sending mode apply there, AC4). System actor only (42501
-- renewal_reminders_role); p_as_of = a tenant calendar day, NULL = today there. The job files each
-- row with enqueueMessage (type renewal_reminder, branch, student, related = the enrolment,
-- occasion), INSERT ... ON CONFLICT DO NOTHING, no params. Nothing when the reminder days are an
-- empty list or the type is switched off (message_setting.enabled, row 53). Ordered by branch,
-- enrolment. A renewal is listed when (defaults rows 3, 295, 342-345):
--   * it is open (due or reminded), its enrolment is active, not paused today and not obsolete
--     (5), and it was due on or before p_as_of;
--   * a renewal opened early by a next-level confirmation (due_reason 'next_level') only once the
--     course's own renewal rule at the branch is reached: days_before_end before the last day, or
--     sessions left at or below sessions_left_threshold (row 295); no rule = no reminder;
--   * its last day (4) is after p_as_of and a reminder day d of the setting fell due in the last
--     three days: last day - d between p_as_of - 2 and p_as_of. The smallest such d is listed
--     (occasion `d<d>`), i.e. the latest reminder day reached; a reminder day more than two days
--     old is never sent late, so go-live, a center switching reminders on, a renewal opened late
--     or a rule changed do not message every family at once (row 343), while a job run missed for
--     up to two days still sends;
--   * no reminder of the job for this enrolment with that day or a later one (a smaller d)
--     exists: an estimated last day that moves later never repeats or reverses reminders;
--   * the course it offers (the renewal's next course, else the current enrolment's course, row
--     344) is active, offered at the renewal's branch and has a list price there: a reminder
--     without a price is not filed (staff follow up through the renewal task).
-- Reads renewals, enrolments, fees and payments through the owner-role policies (system actor);
-- returns ids and the occasion only, never an amount.
CREATE FUNCTION app_renewal_reminders_due(p_as_of date)
  RETURNS TABLE (renewal_id uuid, enrolment_id uuid, branch_id uuid, student_id uuid, occasion text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
  v_as_of date;
  v_days integer[];
  v_ids uuid[];
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'renewal reminders are listed by the reminder job (system actor) only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_reminders_role';
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  v_as_of := coalesce(p_as_of, (pg_catalog.now() AT TIME ZONE v_tz)::date);
  v_days := public.app_renewal_reminder_offsets();
  IF coalesce(pg_catalog.cardinality(v_days), 0) = 0
     OR NOT (SELECT coalesce(ms.enabled, true) FROM (SELECT 1) one
               LEFT JOIN public.message_setting ms
                 ON ms.tenant_id = v_tenant AND ms.message_type = 'renewal_reminder') THEN
    RETURN;
  END IF;
  SELECT pg_catalog.array_agg(r.enrolment_id) INTO v_ids
    FROM public.renewal r
    JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id AND e.status = 'active'
   WHERE r.tenant_id = v_tenant AND r.status IN ('due', 'reminded') AND r.due_on <= v_as_of;
  IF v_ids IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH ends AS (
    SELECT x.enrolment_id AS id, x.ends_on, x.sessions_left FROM public.app_renewal_reminder_ends_on(v_ids) x
  ), cand AS (
    SELECT r.id AS rid, r.enrolment_id AS eid, r.branch_id AS bid, r.student_id AS sid, r.due_reason,
           e.course_id, coalesce(r.next_course_id, e.course_id) AS offer, en.ends_on, en.sessions_left,
           (SELECT pg_catalog.min(d) FROM pg_catalog.unnest(v_days) d
             WHERE en.ends_on - d BETWEEN v_as_of - 2 AND v_as_of) AS d
      FROM public.renewal r
      JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id
      JOIN ends en ON en.id = r.enrolment_id
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (v_ids) AND r.status IN ('due', 'reminded')
       AND en.ends_on > v_as_of
  )
  SELECT c.rid, c.eid, c.bid, c.sid, 'd' || c.d::text
    FROM cand c
   WHERE c.d IS NOT NULL
     AND (c.due_reason <> 'next_level'
          OR EXISTS (SELECT 1 FROM public.renewal_rule rr
                      WHERE rr.tenant_id = v_tenant AND rr.course_id = c.course_id AND rr.branch_id = c.bid
                        AND ((rr.days_before_end IS NOT NULL AND c.ends_on - rr.days_before_end <= v_as_of)
                             OR (rr.sessions_left_threshold IS NOT NULL
                                 AND c.sessions_left <= rr.sessions_left_threshold))))
     AND NOT public.app_renewal_reminder_obsolete(c.eid, v_as_of)
     AND EXISTS (SELECT 1
                   FROM public.course co
                   JOIN public.course_branch cb ON cb.tenant_id = co.tenant_id AND cb.course_id = co.id
                                               AND cb.branch_id = c.bid
                   JOIN public.course_fee f ON f.tenant_id = co.tenant_id AND f.course_id = co.id
                                           AND f.branch_id = c.bid
                  WHERE co.tenant_id = v_tenant AND co.id = c.offer AND co.status = 'active')
     AND NOT EXISTS (SELECT 1 FROM public.message x
                      WHERE x.tenant_id = v_tenant AND x.related_type = 'enrolment' AND x.related_id = c.eid
                        AND x.message_type = 'renewal_reminder' AND x.occasion ~ '^d[0-9]{1,2}$'
                        AND pg_catalog.substr(x.occasion, 2)::integer <= c.d)
   ORDER BY c.bid, c.eid;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_reminders_due(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_reminders_due(date) TO iem_app;
--> statement-breakpoint

-- ===== 7. The inputs of the renewal price (#128 AC1, AC3) ======================================
-- app_renewal_offer_inputs(p_enrolment_id, p_as_of): everything the TypeScript price rules
-- (src/features/pricing/quote.ts: autoSelection, computeQuote) need to price the renewal of this
-- enrolment on p_as_of (a tenant calendar day; NULL = today), so the worker's message and the
-- staff preview compute the very same price as the enrol form, without a second pricing rule in
-- SQL. One row, or none when the enrolment has no renewal the caller can see. Columns:
--   renewal_id, renewal_status, branch_id (the renewal's), student_id, enrolment_id, as_of;
--   current_course_id, ends_on / ends_on_estimated / sessions_left (4);
--   offer_course_id (the renewal's next course, else the current course; row 344),
--   offer_course_name, list_price_vnd (course_fee at the renewal's branch; NULL when the course is
--   not active, not offered at the branch or has no fee: then nothing can be priced);
--   sibling_enrolment_id, sibling_student_id, condition_enrolment_id, condition_ends_on: what
--   app_promotion_conditions_core (0138) finds for the student at the renewal's branch on as_of
--   (ids and a date only; never the sibling's name, row 340);
--   promotions: a JSON array of the promotions applicable on as_of at the branch for the offer
--   course (app_promotions_applicable's rule, as of p_as_of), each {promotion_id, name, kind,
--   discount_type, percent_bp, amount_vnd, combinable, valid_from, valid_to, usage_limit,
--   times_used, renewal_window_days}, ordered like app_promotions_applicable; '[]' when none or
--   when list_price_vnd is NULL.
-- Who: the system actor (the worker), or a signed-in owner, branch manager or salesperson (the
-- AC3 preview) for a renewal of their branches (row security); anyone else 42501
-- renewal_offer_role (HR, teachers, the accountant, the portal). A renewal of another branch or
-- center: no row. Returns list prices and promotion values, so it is on the reviewed allowlist of
-- tests/db/tuition-definers.test.ts: the price of the renewal's own course, for that family's
-- reminder or for staff who may quote it (quotePrice's roles).
CREATE FUNCTION app_renewal_offer_inputs(p_enrolment_id uuid, p_as_of date DEFAULT NULL)
  RETURNS TABLE (renewal_id uuid, renewal_status text, branch_id uuid, student_id uuid, enrolment_id uuid,
                 as_of date, current_course_id uuid, ends_on date, ends_on_estimated boolean,
                 sessions_left integer, offer_course_id uuid, offer_course_name text, list_price_vnd bigint,
                 sibling_enrolment_id uuid, sibling_student_id uuid, condition_enrolment_id uuid,
                 condition_ends_on date, promotions jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_r record;
BEGIN
  IF v_tenant IS NULL
     OR NOT (public.app_current_actor_type() IS NOT DISTINCT FROM 'system'
             OR (public.app_current_actor_type() IS NOT DISTINCT FROM 'user'
                 AND coalesce(public.app_current_role() IN ('owner', 'branch_manager', 'sales'), false))) THEN
    RAISE EXCEPTION 'only the owner, branch managers, sales and the system read a renewal offer'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_offer_role';
  END IF;
  -- Under the caller's policies (renewal_select and the branch policy bind this owner-role
  -- function too): staff see only renewals of their branches.
  SELECT r.id, r.status, r.branch_id, r.student_id, r.enrolment_id, r.next_course_id, e.course_id
    INTO v_r
    FROM public.renewal r
    JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id
   WHERE r.tenant_id = v_tenant AND r.enrolment_id = p_enrolment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  renewal_id := v_r.id;
  renewal_status := v_r.status;
  branch_id := v_r.branch_id;
  student_id := v_r.student_id;
  enrolment_id := v_r.enrolment_id;
  as_of := coalesce(p_as_of, public.app_tenant_today());
  current_course_id := v_r.course_id;
  SELECT x.ends_on, x.estimated, x.sessions_left INTO ends_on, ends_on_estimated, sessions_left
    FROM public.app_renewal_reminder_ends_on(ARRAY[p_enrolment_id]) x;
  offer_course_id := coalesce(v_r.next_course_id, v_r.course_id);
  SELECT co.name, CASE WHEN co.status = 'active' AND cb.course_id IS NOT NULL THEN f.fee_vnd END
    INTO offer_course_name, list_price_vnd
    FROM public.course co
    LEFT JOIN public.course_branch cb ON cb.tenant_id = co.tenant_id AND cb.course_id = co.id
                                     AND cb.branch_id = v_r.branch_id
    LEFT JOIN public.course_fee f ON f.tenant_id = co.tenant_id AND f.course_id = co.id
                                 AND f.branch_id = v_r.branch_id
   WHERE co.tenant_id = v_tenant AND co.id = offer_course_id;
  SELECT c.sibling_enrolment_id, c.sibling_student_id, c.current_enrolment_id, c.current_ends_on
    INTO sibling_enrolment_id, sibling_student_id, condition_enrolment_id, condition_ends_on
    FROM public.app_promotion_conditions_core(v_r.student_id, v_r.branch_id, NULL, as_of) c;
  promotions := '[]'::jsonb;
  IF list_price_vnd IS NOT NULL THEN
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'promotion_id', p.id, 'name', p.name, 'kind', p.kind, 'discount_type', p.discount_type,
             'percent_bp', p.percent_bp, 'amount_vnd', p.amount_vnd, 'combinable', p.combinable,
             'valid_from', p.valid_from, 'valid_to', p.valid_to, 'usage_limit', p.usage_limit,
             'times_used', p.times_used, 'renewal_window_days', p.renewal_window_days)
             ORDER BY p.valid_to NULLS LAST, p.name, p.id), '[]'::jsonb)
      INTO promotions
      FROM public.promotion p
     WHERE p.tenant_id = v_tenant AND p.status = 'active'
       AND public.app_promotion_state(p.status, p.valid_from, p.valid_to, p.usage_limit, p.times_used, as_of) = 'active'
       AND EXISTS (SELECT 1 FROM public.promotion_branch pb
                    WHERE pb.tenant_id = p.tenant_id AND pb.promotion_id = p.id AND pb.branch_id = v_r.branch_id)
       AND (p.all_courses
            OR EXISTS (SELECT 1 FROM public.promotion_course pc
                        WHERE pc.tenant_id = p.tenant_id AND pc.promotion_id = p.id
                          AND pc.course_id = offer_course_id));
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_offer_inputs(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_offer_inputs(uuid, date) TO iem_app;
--> statement-breakpoint

-- ===== 8. Counting the reminders that went out ==================================================
-- renewal.reminders_sent (0063: only grows, changed only by the system or a definer; due vs
-- reminded is derived from it) = the number of distinct occasions of renewal_reminder messages
-- about the enrolment that reached `sent` (a job reminder per reminder day, a staff request
-- once), counted when a message becomes `sent` (the worker, system actor, iem_app: it reads
-- message and may update reminders_sent, 0063's grant and renewal_update policy). Open renewals
-- only (renewed, lost and closed keep their count). Never blocks the delivery: any error is a
-- WARNING and the message stays sent (the count catches up with the next sent reminder).
CREATE FUNCTION message_renewal_reminder_sent() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_count integer;
BEGIN
  BEGIN
    SELECT pg_catalog.count(DISTINCT x.occasion)::integer INTO v_count
      FROM public.message x
     WHERE x.tenant_id = NEW.tenant_id AND x.related_type = 'enrolment' AND x.related_id = NEW.related_id
       AND x.message_type = 'renewal_reminder' AND x.status = 'sent';
    UPDATE public.renewal r
       SET reminders_sent = LEAST(v_count, 100)
     WHERE r.tenant_id = NEW.tenant_id AND r.enrolment_id = NEW.related_id
       AND r.status IN ('due', 'reminded') AND r.reminders_sent < LEAST(v_count, 100);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'renewal reminder count not updated (%)', SQLSTATE;
  END;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION message_renewal_reminder_sent() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER message_renewal_reminder_sent AFTER UPDATE OF status ON message
  FOR EACH ROW
  WHEN (NEW.status = 'sent' AND OLD.status IS DISTINCT FROM 'sent'
        AND NEW.message_type = 'renewal_reminder' AND NEW.related_type = 'enrolment')
  EXECUTE FUNCTION message_renewal_reminder_sent();
--> statement-breakpoint

-- ===== 9. What a renewal reminder says, and whether it is still due ============================
-- 0137's app_message_render_values, verbatim but for the lines marked "0139": a renewal reminder
-- is cancelled at pickup when app_renewal_reminder_obsolete says so (AC2), and gets the
-- recipient's portal account for {lien_ket}. The price, next course and offer dates are not read
-- here: the worker computes them from app_renewal_offer_inputs (7).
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
    -- 0137 (#422): sessions left as everywhere else (0132's sessions-used rule, read through
    -- app_enrolment_sessions_left: the system actor inside this definer is one of its callers).
    SELECT c.name INTO course_name
      FROM public.enrolment e JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant AND e.id = m.related_id;
    SELECT l.sessions_left INTO sessions_left
      FROM public.app_enrolment_sessions_left(ARRAY[m.related_id]) l;
    -- 0139 (#128 AC2): no longer due once the renewal is renewed, lost or closed, the enrolment
    -- is cancelled or paused today, or a payment was recorded for a new enrolment of the student
    -- at the branch (app_renewal_reminder_obsolete); the worker then cancels it at pickup.
    cancelled := cancelled OR public.app_renewal_reminder_obsolete(m.related_id, v_today);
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
                        'consent_request', 'class_change', 'payment_reminder', 'overdue_reminder', -- 0136
                        'renewal_reminder') THEN -- 0139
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

-- ===== 10. Portal links of renewal reminders ====================================================
-- 0136's app_portal_link_create, verbatim but for the line marked "0139": renewal reminders get a
-- link too (the app adds renewal_reminder to PORTAL_LINK_MESSAGE_TYPES with its target page).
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
                            'consent_request', 'payment_reminder', 'overdue_reminder', -- 0136
                            'renewal_reminder'); -- 0139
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
