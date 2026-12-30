-- Incoming Zalo messages: who a Zalo user is, and which center an Official Account is (issue #135; ADR 0027).
-- Journal idx 150 (`when` 1799760000000), tag 0185_inbound_zalo, after 0184_reserve_mail_subdomain.
-- inbound_message itself is 0063's, unchanged.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * guardian_channel_link: one row per person who uses the center's Zalo account and is a known
--     parent. The webhook matches an incoming message with it; #137 writes it.
--   * audit actions inbound_message.list_viewed, inbound_message.reviewed, guardian.channel_linked.
-- Hand-written part:
--   * forced RLS and grants on guardian_channel_link: the system actor only (#137 AC5). This does not
--     hide inbound_message.sender_zalo_user_id (0063's policies; also in the owner's export);
--   * guardian_channel_link_merged_target (0159's rule: no row may name a merged parent) and
--     guardian_channel_link_follow_merge: a merge moves the links to the kept parent;
--   * app_tenant_for_channel_account(): the center of an Official Account id, before any tenant context.
-- Rollback: drizzle/down/0185_inbound_zalo.sql (refuses while an audit entry carries a new action).

CREATE TABLE "guardian_channel_link" (
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"external_user_id" text NOT NULL,
	"guardian_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guardian_channel_link_pkey" PRIMARY KEY("tenant_id","channel","external_user_id"),
	CONSTRAINT "guardian_channel_link_channel_check" CHECK ("guardian_channel_link"."channel" in ('zalo')),
	CONSTRAINT "guardian_channel_link_external_user_id_check" CHECK ("guardian_channel_link"."external_user_id" ~ '^[A-Za-z0-9_-]{1,100}$')
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ADD CONSTRAINT "guardian_channel_link_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ADD CONSTRAINT "guardian_channel_link_guardian_fk" FOREIGN KEY ("tenant_id","guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guardian_channel_link_tenant_guardian_idx" ON "guardian_channel_link" USING btree ("tenant_id","guardian_id");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.teacher_linked', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited', 'student_field.created', 'student_field.updated', 'student_field.archived', 'student_field.restored', 'inbound_message.list_viewed', 'inbound_message.reviewed', 'guardian.channel_linked'));
--> statement-breakpoint

-- ===== #135 hand-written part ==================================================================
ALTER TABLE guardian_channel_link ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE guardian_channel_link FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON guardian_channel_link
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- TO iem_app: the merge trigger below runs as iem_owner in a staff context.
CREATE POLICY guardian_channel_link_system ON guardian_channel_link AS RESTRICTIVE TO iem_app
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- No UPDATE: a link to another parent is a new link (delete, then insert).
GRANT SELECT, INSERT, DELETE ON guardian_channel_link TO iem_app;
--> statement-breakpoint
CREATE TRIGGER guardian_channel_link_merged_target AFTER INSERT OR UPDATE OF guardian_id ON guardian_channel_link
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
-- app_merge_parents (0153) marks the merged parent inside the merge; the links follow in the same
-- transaction, so that function needs no new version.
CREATE FUNCTION guardian_channel_link_follow_merge() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.guardian_channel_link l SET guardian_id = NEW.merged_into_id
   WHERE l.tenant_id = NEW.tenant_id AND l.guardian_id = NEW.id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION guardian_channel_link_follow_merge() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guardian_channel_link_follow_merge AFTER UPDATE OF merged_into_id ON guardian
  FOR EACH ROW WHEN (OLD.merged_into_id IS NULL AND NEW.merged_into_id IS NOT NULL)
  EXECUTE FUNCTION guardian_channel_link_follow_merge();
--> statement-breakpoint

-- Zalo calls one address for every center, so the center is found from the Official Account id before
-- a tenant context exists. This policy lets the definer (iem_owner) read logins across centers, only as
-- the system actor with no tenant set; iem_app keeps 0162's policies and still sees nothing there.
CREATE POLICY message_channel_credential_account_lookup ON message_channel_credential FOR SELECT TO iem_owner
  USING (app_current_tenant_id() IS NULL AND coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- The ACTIVE center that connected this account, else NULL (unknown, suspended and closed look the
-- same). Whatever the login's status: a refused token does not stop parents from writing. Called by
-- resolveTenantByChannelAccount() (src/db) only, after the signature was checked. 42501 in any other
-- context. RLS on tenant is forced, so its status is read in that tenant's context, as 0008 does.
CREATE FUNCTION app_tenant_for_channel_account(p_channel text, p_account_id text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_active boolean;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'system' OR public.app_current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'only the system actor without a tenant context may look up an account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.tenant_id INTO v_id FROM public.message_channel_credential c
   WHERE c.channel = p_channel AND c.account_id = p_account_id;
  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('app.tenant_id', v_id::text, true);
  v_active := EXISTS (SELECT 1 FROM public.tenant t WHERE t.id = v_id AND t.status = 'active');
  PERFORM pg_catalog.set_config('app.tenant_id', '', true);
  RETURN CASE WHEN v_active THEN v_id END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_tenant_for_channel_account(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_tenant_for_channel_account(text, text) TO iem_app;
