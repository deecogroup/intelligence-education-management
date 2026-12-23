CREATE TABLE "user_request_hit" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"request_class" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_seconds" integer NOT NULL,
	"hits" integer NOT NULL,
	"refused_at" timestamp with time zone,
	CONSTRAINT "user_request_hit_pkey" PRIMARY KEY("tenant_id","user_id","request_class","window_start"),
	CONSTRAINT "user_request_hit_request_class_check" CHECK ("user_request_hit"."request_class" in ('import', 'data_export', 'report_download', 'receipt_download')),
	CONSTRAINT "user_request_hit_window_seconds_check" CHECK ("user_request_hit"."window_seconds" between 60 and 86400),
	CONSTRAINT "user_request_hit_hits_check" CHECK ("user_request_hit"."hits" between 1 and 100000)
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_request_hit" ADD CONSTRAINT "user_request_hit_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_request_hit_window_start_idx" ON "user_request_hit" USING btree ("window_start");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited'));
--> statement-breakpoint
-- ===== #575 hand-written part ==================================================================
-- Limits on heavy signed-in requests per user (issue #575, finding S-3; ADR 0021; architecture.md
-- "Migrated: user request limits (#575)"). Above: generated from src/db/schema.ts (the table
-- user_request_hit; the audit action list = 0158's plus request.rate_limited). Below: hand-written.
-- Tag 0170_user_request_limit, journal idx 135, after 0169_pay_statement_line_version (#317).
--
-- The shape of signed_out_ip_hit (0124, ADR 0017), but tenant-owned: tenant_id and user_id come from
-- the request context, never from a parameter, so a user can only count, and only use up, their own
-- requests. The app role reads tenant_id only (the tenancy suite); its two definers are the only paths.
--
-- Rollback: drizzle/down/0170_user_request_limit.sql. Refuses while audit_log holds a
-- request.rate_limited entry; the counters themselves may go (limits start again from zero).

ALTER TABLE user_request_hit ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE user_request_hit FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON user_request_hit
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- The only cross-tenant path: app_user_request_cleanup (system actor WITHOUT a tenant, inside the definer).
CREATE POLICY user_request_hit_cleanup ON user_request_hit
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system'
                  AND app_current_tenant_id() IS NULL, false))
  WITH CHECK (false);
--> statement-breakpoint
-- A signed-in user's own rows (the app role: tenant_id only), or the cleanup.
CREATE POLICY user_request_hit_select ON user_request_hit AS RESTRICTIVE FOR SELECT
  USING (coalesce((app_current_actor_type() = 'user' AND user_id = app_current_user_id())
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'system'
                      AND app_current_tenant_id() IS NULL), false));
--> statement-breakpoint
CREATE POLICY user_request_hit_insert ON user_request_hit AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                       AND user_id = app_current_user_id(), false));
--> statement-breakpoint
CREATE POLICY user_request_hit_update ON user_request_hit AS RESTRICTIVE FOR UPDATE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                  AND user_id = app_current_user_id(), false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                       AND user_id = app_current_user_id(), false));
--> statement-breakpoint
CREATE POLICY user_request_hit_delete ON user_request_hit AS RESTRICTIVE FOR DELETE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system'
                  AND app_current_tenant_id() IS NULL, false));
--> statement-breakpoint
REVOKE ALL ON user_request_hit FROM PUBLIC, iem_app;
--> statement-breakpoint
GRANT SELECT (tenant_id) ON user_request_hit TO iem_app;
--> statement-breakpoint

-- ===== app_user_request_hit(): one heavy request of the signed-in user =========================
-- Called by src/lib/auth/user-request-limit.ts in a short transaction of its own, before the work.
-- Fixed windows of p_window_seconds from the Unix epoch. 'admitted' = counted, go on. Otherwise not
-- counted (the block ends with the window): 'refused_first' for the first refusal of the window (the
-- caller writes one audit entry), 'refused' for the rest. Parallel requests of one user queue on the
-- row, so exactly p_max are admitted and exactly one is refused_first.
-- 42501 outside a signed-in user of a tenant; 22023 for an unknown class, a limit outside 1..100000
-- or a window outside 60..86400 seconds.
CREATE FUNCTION app_user_request_hit(p_class text, p_max integer, p_window_seconds integer)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_start timestamptz;
  v_n integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'heavy requests are counted by a signed-in user of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_class IS NULL OR p_class NOT IN ('import', 'data_export', 'report_download', 'receipt_download')
     OR p_max IS NULL OR p_max NOT BETWEEN 1 AND 100000
     OR p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'a counted request needs a known class and limits in range'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_start := pg_catalog.to_timestamp(pg_catalog.floor(pg_catalog.date_part('epoch', now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.user_request_hit AS h (tenant_id, user_id, request_class, window_start, window_seconds, hits)
  VALUES (v_tenant, v_user, p_class, v_start, p_window_seconds, 1)
  ON CONFLICT (tenant_id, user_id, request_class, window_start)
    DO UPDATE SET hits = h.hits + 1
    WHERE h.hits < p_max;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    RETURN 'admitted';
  END IF;
  UPDATE public.user_request_hit h
     SET refused_at = now()
   WHERE h.tenant_id = v_tenant AND h.user_id = v_user AND h.request_class = p_class
     AND h.window_start = v_start AND h.refused_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN CASE WHEN v_n = 1 THEN 'refused_first' ELSE 'refused' END;
END
$$;
--> statement-breakpoint

-- ===== app_user_request_cleanup(): ended windows of every center ===============================
-- As app_signed_out_ip_cleanup (0124): system actor WITHOUT a tenant only, else 42501. Deletes
-- windows that started over 24 hours ago (the longest window allowed); returns how many.
CREATE FUNCTION app_user_request_cleanup()
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'system' OR public.app_current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'user request counters are cleaned by the system actor without a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM public.user_request_hit h
   WHERE h.window_start <= now() - pg_catalog.make_interval(secs => 86400);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_request_hit(text, integer, integer), app_user_request_cleanup() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_request_hit(text, integer, integer), app_user_request_cleanup() TO iem_app;
