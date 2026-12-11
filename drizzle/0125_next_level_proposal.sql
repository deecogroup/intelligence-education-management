-- ===== #146 next-level class proposal ========================================================
-- Issue #146 (slice C; spec 03 "Next level"; release-plan cut line item 3; defaults rows 70,
-- 290-295; architecture.md §4 "Migrated: next-level proposal (#146)"). Journal idx 99 (`when`
-- 1796921000000), tag 0125_next_level_proposal, after 0124_signin_hardening (#361, idx 98;
-- snapshot chained after 0124's). 0124 changes neither the audit action list nor the renewal due
-- reasons, so the lists below extend 0122's and 0063's. Number 0123 belongs to other open work;
-- if it merges later it rechains (journal idx, `when`, snapshot prevId, the audit action lists).
--
-- The proposal itself is computed on read (nothing is stored until a manager confirms it). The
-- confirmed proposal is a #145 planned class (scheduled now when the teacher and room are free,
-- else "schedule later") whose waiting list holds the confirmed students, marked as offered
-- enrolment. This migration adds only what that needs:
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
-- * class.preceding_class_id: the class this one continues as its next level. Composite key
--   (tenant_id, preceding_class_id, branch_id) -> class (same tenant, same branch), ON DELETE NO
--   ACTION; class_preceding_class_check (not itself); unique partial index
--   class_tenant_preceding_class_key (tenant_id, preceding_class_id) WHERE set and the class is not
--   cancelled: one live next-level class per class (also the lookup index for "has a successor").
-- * renewal_due_reason_check gains 'next_level' (a renewal opened early by the confirmation).
-- * audit action class.next_level_confirmed (0122's list plus one). Ids and counts only: not
--   restricted, app_audit_action_category unchanged.
--
-- Hand-written part (below the generated statements):
-- 1. class_preceding_guard (BEFORE UPDATE OF preceding_class_id): set on insert only; never changed
--    afterwards (23514 class_preceding_immutable). The class keeps its table-level UPDATE grant.
-- 2. app_renewal_open_next_level(p_enrolment_ids uuid[], p_next_course_id uuid): SECURITY DEFINER
--    (the app has no INSERT on renewal; app_renewal_sync is the other insert path). Owner or branch
--    manager signed in (42501 renewal_next_level_role). For each given enrolment (1..100, active,
--    not transferred away, at a branch where the caller writes renewals, else 23514
--    renewal_next_level_enrolment; the next course offered at its branch, else 23514
--    renewal_next_course_branch): opens a renewal when the enrolment has none (due today, due
--    reason next_level, next course = p_next_course_id, credited salesperson = the enrolment's;
--    'renewed' at once when the student already enrolled again, as app_renewal_sync step 3), then
--    gives every open renewal of those enrolments without an open or done task a renewal task, as
--    app_renewal_sync step 5. An existing renewal is never changed (its next course, status and
--    task stay). Takes the sync's advisory lock first. Bound by the renewal and task policies in the
--    caller's context; returns ids and the change only (the app writes renewal.created and
--    follow_up_task.created through auditRenewalSync).
--
-- Rollback: drizzle/down/0125_next_level_proposal.sql. Refuses while audit_log holds a
-- class.next_level_confirmed entry or a renewal has due reason next_level (renewals and their
-- tasks are never deleted by a rollback). Drops the function, the guard, the column with its key,
-- index and CHECK, and restores 0063's due reason list and 0122's audit action list verbatim.
-- Deploy the previous app first: the #146 code writes preceding_class_id and calls the function.

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "renewal" DROP CONSTRAINT "renewal_due_reason_check";--> statement-breakpoint
ALTER TABLE "class" ADD COLUMN "preceding_class_id" uuid;--> statement-breakpoint
ALTER TABLE "class" ADD CONSTRAINT "class_preceding_class_fk" FOREIGN KEY ("tenant_id","preceding_class_id","branch_id") REFERENCES "public"."class"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "class_tenant_preceding_class_key" ON "class" USING btree ("tenant_id","preceding_class_id") WHERE "class"."preceding_class_id" is not null and "class"."status" <> 'cancelled';--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed'));--> statement-breakpoint
ALTER TABLE "renewal" ADD CONSTRAINT "renewal_due_reason_check" CHECK ("renewal"."due_reason" in ('days_before_end', 'sessions_left', 'next_level'));--> statement-breakpoint
ALTER TABLE "class" ADD CONSTRAINT "class_preceding_class_check" CHECK ("class"."preceding_class_id" is null or "class"."preceding_class_id" <> "class"."id");
--> statement-breakpoint

-- ===== 1. preceding_class_id never changes ======================================================
CREATE FUNCTION class_preceding_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.preceding_class_id IS DISTINCT FROM OLD.preceding_class_id THEN
    RAISE EXCEPTION 'a class''s preceding class is set when the class is created and never changes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'class_preceding_immutable';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_preceding_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_preceding_guard BEFORE UPDATE OF preceding_class_id ON class
  FOR EACH ROW EXECUTE FUNCTION class_preceding_guard();
--> statement-breakpoint

-- ===== 2. Renewals opened early for students confirmed for a next-level class ===================
CREATE FUNCTION app_renewal_open_next_level(p_enrolment_ids uuid[], p_next_course_id uuid)
  RETURNS TABLE (renewal_id uuid, follow_up_task_id uuid, enrolment_id uuid, branch_id uuid, change text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_today date;
  v_ids uuid[];
BEGIN
  IF v_tenant IS NULL OR NOT (coalesce(public.app_current_actor_type() = 'user', false)
                              AND coalesce(public.app_current_role() IN ('owner', 'branch_manager'), false)) THEN
    RAISE EXCEPTION 'renewals for a next-level class are opened by the owner or a branch manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'renewal_next_level_role';
  END IF;
  SELECT pg_catalog.array_agg(DISTINCT x ORDER BY x) INTO v_ids
    FROM pg_catalog.unnest(p_enrolment_ids) AS u(x) WHERE x IS NOT NULL;
  IF p_next_course_id IS NULL OR v_ids IS NULL OR pg_catalog.cardinality(v_ids) > 100 THEN
    RAISE EXCEPTION 'one to 100 enrolments and a next course are required'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'renewal_next_level_input';
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('renewal_sync:' || v_tenant::text, 0));

  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(v_ids) AS i(id)
              WHERE NOT EXISTS (
                SELECT 1 FROM public.enrolment e
                 WHERE e.tenant_id = v_tenant AND e.id = i.id AND e.status = 'active'
                   AND public.app_can_write_renewal(e.branch_id)
                   AND NOT EXISTS (SELECT 1 FROM public.transfer t
                                    WHERE t.tenant_id = e.tenant_id AND t.from_enrolment_id = e.id))) THEN
    RAISE EXCEPTION 'an enrolment is not an active enrolment at one of your branches'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_next_level_enrolment';
  END IF;
  IF EXISTS (SELECT 1 FROM public.enrolment e
              WHERE e.tenant_id = v_tenant AND e.id = ANY (v_ids)
                AND NOT EXISTS (SELECT 1 FROM public.course_branch cb
                                 WHERE cb.tenant_id = v_tenant AND cb.course_id = p_next_course_id
                                   AND cb.branch_id = e.branch_id)) THEN
    RAISE EXCEPTION 'the next course is offered at the enrolment''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'renewal_next_course_branch';
  END IF;

  -- Renewals for the enrolments that have none (app_renewal_sync step 3's insert and match).
  RETURN QUERY
  WITH created AS (
    INSERT INTO public.renewal (tenant_id, branch_id, enrolment_id, student_id, next_course_id, due_on, due_reason,
                                status, salesperson_user_id, renewed_enrolment_id)
    SELECT v_tenant, d.branch_id, d.id, d.student_id, p_next_course_id, v_today, 'next_level',
           CASE WHEN n.id IS NULL THEN 'due' ELSE 'renewed' END, d.salesperson_user_id, n.id
      FROM public.enrolment d
      LEFT JOIN LATERAL (
        SELECT o.id FROM public.enrolment o
         WHERE o.tenant_id = v_tenant AND o.branch_id = d.branch_id AND o.student_id = d.student_id
           AND o.id <> d.id AND o.status <> 'cancelled' AND o.source = 'manual'
           AND o.course_id = p_next_course_id
           AND (o.start_date, o.created_at, o.id) > (d.start_date, d.created_at, d.id)
           AND NOT public.app_enrolment_is_transfer_target(o.id)
           AND NOT EXISTS (SELECT 1 FROM public.renewal x
                            WHERE x.tenant_id = v_tenant AND x.renewed_enrolment_id = o.id)
         ORDER BY o.start_date, o.created_at, o.id
         LIMIT 1) n ON true
     WHERE d.tenant_id = v_tenant AND d.id = ANY (v_ids)
       AND NOT EXISTS (SELECT 1 FROM public.renewal r WHERE r.tenant_id = v_tenant AND r.enrolment_id = d.id)
    ON CONFLICT DO NOTHING
    RETURNING id, enrolment_id, branch_id, status
  )
  SELECT c.id, NULL::uuid, c.enrolment_id, c.branch_id, CASE WHEN c.status = 'renewed' THEN 'renewed' ELSE 'created' END
    FROM created c;

  -- Tasks for the open renewals of these enrolments without an open or done one (step 5's rule).
  RETURN QUERY
  WITH task AS (
    INSERT INTO public.follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, renewal_id,
                                       assigned_user_id, due_on)
    SELECT v_tenant, r.branch_id, r.enrolment_id, r.student_id, 'renewal', r.id,
           coalesce(CASE WHEN public.app_renewal_assignable(r.salesperson_user_id, r.branch_id)
                         THEN r.salesperson_user_id END,
                    (SELECT u.id FROM public.app_user u
                       JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
                      WHERE u.tenant_id = v_tenant AND u.role = 'branch_manager' AND u.status = 'active'
                        AND ub.branch_id = r.branch_id
                      ORDER BY u.id LIMIT 1)),
           v_today
      FROM public.renewal r
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (v_ids) AND r.status IN ('due', 'reminded')
       AND public.app_can_write_renewal(r.branch_id)
       AND NOT EXISTS (SELECT 1 FROM public.follow_up_task t
                        WHERE t.tenant_id = v_tenant AND t.enrolment_id = r.enrolment_id AND t.kind = 'renewal'
                          AND (t.status = 'open' OR (t.status = 'done' AND t.renewal_id = r.id)))
    ON CONFLICT DO NOTHING
    RETURNING id, renewal_id, enrolment_id, branch_id
  )
  SELECT k.renewal_id, k.id, k.enrolment_id, k.branch_id, 'task' FROM task k;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_renewal_open_next_level(uuid[], uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_renewal_open_next_level(uuid[], uuid) TO iem_app;
