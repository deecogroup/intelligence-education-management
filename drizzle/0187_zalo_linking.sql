-- Linking families to the center's Zalo account (issue #137; ADR 0029): schema and contract.
-- Journal idx 152 (`when` 1799920000000), tag 0187_zalo_linking, after 0186_inbound_zalo.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * guardian_link_code: single-use codes, hash only; guardian_channel_link.source, unfollowed_at,
--     follow_event_at;
--   * message type zalo_follow_invite (guardian only) and a CHECK that no stored text holds a code;
--   * audit actions guardian.channel_unlinked, guardian.link_code_created;
--   * an index on recent `messages` grants for app_zalo_invites_due.
-- Hand-written part:
--   * forced RLS on guardian_link_code; the app role reads no code;
--   * triggers: a merge moves links and codes; a new phone number, another Official Account or its
--     removal end them (ADR 0029 section 5);
--   * definers for staff (state, code, its state, unlink), the webhook (use a code, a shared phone) and
--     the invitation job; the new type in app_message_type_allowed, _related_holds and _rules.
-- Rollback: drizzle/down/0187_zalo_linking.sql (refuses while an audit entry, message, template or
-- setting uses a new value).

CREATE TABLE "guardian_link_code" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"guardian_id" uuid NOT NULL,
	"source" text NOT NULL,
	"code_hash" text NOT NULL,
	"created_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_by" text,
	"outcome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guardian_link_code_tenant_hash_key" UNIQUE("tenant_id","code_hash"),
	CONSTRAINT "guardian_link_code_channel_check" CHECK ("guardian_link_code"."channel" in ('zalo')),
	CONSTRAINT "guardian_link_code_source_check" CHECK ("guardian_link_code"."source" in ('staff_code', 'invitation')),
	CONSTRAINT "guardian_link_code_hash_check" CHECK ("guardian_link_code"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "guardian_link_code_created_by_check" CHECK (("guardian_link_code"."source" = 'staff_code') = ("guardian_link_code"."created_by" is not null)),
	CONSTRAINT "guardian_link_code_used_check" CHECK (("guardian_link_code"."used_at" is null) = ("guardian_link_code"."used_by" is null) and ("guardian_link_code"."used_at" is null) = ("guardian_link_code"."outcome" is null) and ("guardian_link_code"."outcome" is null or "guardian_link_code"."outcome" in ('linked', 'already_linked')))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_message_type_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_type_related_check";--> statement-breakpoint
ALTER TABLE "message_setting" DROP CONSTRAINT "message_setting_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template" DROP CONSTRAINT "message_template_message_type_check";--> statement-breakpoint
ALTER TABLE "message_template_default" DROP CONSTRAINT "message_template_default_message_type_check";--> statement-breakpoint
-- Until now only the simulator page and the seed wrote links. The default is for those rows only.
ALTER TABLE "guardian_channel_link" ADD COLUMN "source" text DEFAULT 'simulator' NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ALTER COLUMN "source" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ADD COLUMN "unfollowed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ADD COLUMN "follow_event_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guardian_link_code" ADD CONSTRAINT "guardian_link_code_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardian_link_code" ADD CONSTRAINT "guardian_link_code_guardian_fk" FOREIGN KEY ("tenant_id","guardian_id") REFERENCES "public"."guardian"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardian_link_code" ADD CONSTRAINT "guardian_link_code_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guardian_link_code_tenant_guardian_idx" ON "guardian_link_code" USING btree ("tenant_id","guardian_id");--> statement-breakpoint
CREATE INDEX "guardian_link_code_tenant_created_by_idx" ON "guardian_link_code" USING btree ("tenant_id","created_by") WHERE "guardian_link_code"."created_by" is not null;--> statement-breakpoint
CREATE INDEX "consent_record_tenant_messages_granted_idx" ON "consent_record" USING btree ("tenant_id","occurred_at") WHERE "consent_record"."scope" = 'messages' and "consent_record"."decision" = 'granted';--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.teacher_linked', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited', 'student_field.created', 'student_field.updated', 'student_field.archived', 'student_field.restored', 'inbound_message.list_viewed', 'inbound_message.reviewed', 'guardian.channel_linked', 'guardian.channel_unlinked', 'guardian.link_code_created'));--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ADD CONSTRAINT "guardian_channel_link_source_check" CHECK ("guardian_channel_link"."source" in ('staff_code', 'invitation', 'shared_phone', 'simulator'));--> statement-breakpoint
ALTER TABLE "guardian_channel_link" ADD CONSTRAINT "guardian_channel_link_unfollowed_check" CHECK ("guardian_channel_link"."unfollowed_at" is null or "guardian_channel_link"."follow_event_at" is not null);--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_zalo_follow_invite_check" CHECK ("message"."message_type" <> 'zalo_follow_invite' or "message"."recipient_kind" = 'guardian');--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_no_zalo_link_code_check" CHECK (("message"."rendered_text" is null or "message"."rendered_text" !~ 'LK-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}') and "message"."params"::text !~ 'LK-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}');--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_message_type_check" CHECK ("message"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_type_related_check" CHECK (("message"."message_type" || ':' || "message"."related_type") in ('absent_notice:class_session', 'absence_confirmation:absence_report', 'lesson_report_ready:lesson_report', 'homework_reminder:exercise', 'payment_reminder:enrolment', 'overdue_reminder:enrolment', 'renewal_reminder:enrolment', 'makeup_confirmation:class_session', 'makeup_reminder:class_session', 'schedule_change:schedule_notice', 'consent_request:student', 'trial_confirmation:class_session', 'class_change:class_enrolment', 'zalo_follow_invite:student'));--> statement-breakpoint
ALTER TABLE "message_setting" ADD CONSTRAINT "message_setting_message_type_check" CHECK ("message_setting"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));--> statement-breakpoint
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_message_type_check" CHECK ("message_template"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));--> statement-breakpoint
ALTER TABLE "message_template_default" ADD CONSTRAINT "message_template_default_message_type_check" CHECK ("message_template_default"."message_type" in ('absent_notice', 'absence_confirmation', 'lesson_report_ready', 'homework_reminder', 'payment_reminder', 'overdue_reminder', 'renewal_reminder', 'makeup_confirmation', 'makeup_reminder', 'schedule_change', 'consent_request', 'trial_confirmation', 'class_change', 'zalo_follow_invite'));
--> statement-breakpoint

-- ===== #137 hand-written part ==================================================================
ALTER TABLE guardian_link_code ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE guardian_link_code FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON guardian_link_code
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- TO iem_app: the definers and triggers below run as iem_owner in a staff context.
CREATE POLICY guardian_link_code_system ON guardian_link_code AS RESTRICTIVE TO iem_app
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- Codes are read and written by the definers below only; tenant_id for the isolation suites.
GRANT SELECT (tenant_id) ON guardian_link_code TO iem_app;
--> statement-breakpoint
CREATE TRIGGER guardian_link_code_merged_target AFTER INSERT OR UPDATE OF guardian_id ON guardian_link_code
  FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record();
--> statement-breakpoint
-- Follow and unfollow events (system actor, 0186's policy). The person and the parent stay fixed.
GRANT UPDATE (unfollowed_at, follow_event_at) ON guardian_channel_link TO iem_app;
--> statement-breakpoint

-- ----- What ends or moves a link (ADR 0029 §5) -------------------------------------------------
-- 0186's trigger function plus the codes: a merge moves both to the kept parent.
CREATE OR REPLACE FUNCTION guardian_channel_link_follow_merge() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.guardian_channel_link l SET guardian_id = NEW.merged_into_id
   WHERE l.tenant_id = NEW.tenant_id AND l.guardian_id = NEW.id;
  UPDATE public.guardian_link_code c SET guardian_id = NEW.merged_into_id -- 0187
   WHERE c.tenant_id = NEW.tenant_id AND c.guardian_id = NEW.id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- A new phone number: the old one may have been a stranger's, so what rested on it ends. A code staff
-- gave the parent does not rest on the number. Not inside a merge (both numbers are the person's).
CREATE FUNCTION guardian_phone_ends_channel_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF public.app_record_merge_from('guardian', NEW.id) OR public.app_record_merge_into('guardian', NEW.id) THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.guardian_channel_link l
   WHERE l.tenant_id = NEW.tenant_id AND l.guardian_id = NEW.id AND l.source IN ('shared_phone', 'invitation');
  UPDATE public.guardian_link_code c SET expires_at = pg_catalog.now()
   WHERE c.tenant_id = NEW.tenant_id AND c.guardian_id = NEW.id AND c.source = 'invitation'
     AND c.used_at IS NULL AND c.expires_at > pg_catalog.now();
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION guardian_phone_ends_channel_links() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guardian_phone_ends_channel_links AFTER UPDATE OF phone ON guardian
  FOR EACH ROW WHEN (OLD.phone IS DISTINCT FROM NEW.phone)
  EXECUTE FUNCTION guardian_phone_ends_channel_links();
--> statement-breakpoint
-- Another Official Account, or none: the user ids belong to the old one.
CREATE FUNCTION message_channel_account_ends_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  DELETE FROM public.guardian_channel_link l WHERE l.tenant_id = OLD.tenant_id AND l.channel = OLD.channel;
  DELETE FROM public.guardian_link_code c WHERE c.tenant_id = OLD.tenant_id AND c.channel = OLD.channel;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION message_channel_account_ends_links() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER message_channel_account_changed AFTER UPDATE OF account_id ON message_channel_credential
  FOR EACH ROW WHEN (OLD.account_id IS DISTINCT FROM NEW.account_id)
  EXECUTE FUNCTION message_channel_account_ends_links();
--> statement-breakpoint
CREATE TRIGGER message_channel_account_removed AFTER DELETE ON message_channel_credential
  FOR EACH ROW EXECUTE FUNCTION message_channel_account_ends_links();
--> statement-breakpoint

-- ----- Staff (ADR 0029 §6): role and branch are checked here again ------------------------------
-- One row per parent of the child: linked, unfollowed or none, and since when. No provider id and no
-- number of links. 42501 for HR, teachers and every non-staff context; no row for a child the caller
-- may not see (row security on student binds this definer: the caller's branches).
CREATE FUNCTION app_guardian_zalo_status(p_student_id uuid)
  RETURNS TABLE (guardian_id uuid, state text, since timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_see_student_records() THEN
    RAISE EXCEPTION 'this role may not see whether a parent is linked'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_role';
  END IF;
  RETURN QUERY
    SELECT sg.guardian_id,
           CASE WHEN l.followed_since IS NOT NULL THEN 'linked' WHEN l.unfollowed_at IS NOT NULL THEN 'unfollowed'
                ELSE 'none' END,
           coalesce(l.followed_since, l.unfollowed_at)
      FROM public.student s
      JOIN public.student_guardian sg ON sg.tenant_id = s.tenant_id AND sg.student_id = s.id
      LEFT JOIN LATERAL (
        SELECT min(x.created_at) FILTER (WHERE x.unfollowed_at IS NULL) AS followed_since,
               max(x.unfollowed_at) AS unfollowed_at
          FROM public.guardian_channel_link x
         WHERE x.tenant_id = sg.tenant_id AND x.guardian_id = sg.guardian_id AND x.channel = 'zalo') l ON true
     WHERE s.tenant_id = v_tenant AND s.id = p_student_id
     ORDER BY sg.is_primary DESC, sg.guardian_id;
END
$$;
--> statement-breakpoint
-- Internal: whether the parent also has a child outside the caller's branches. Who holds the link is that
-- parent for every child, so only the owner may then change it (defaults row 83, as for the phone). Runs
-- as iem_owner inside the two functions below: student_guardian shows every link of the center there,
-- student only the caller's branches.
CREATE FUNCTION app_zalo_parent_shared(p_guardian_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT public.app_current_role() IS DISTINCT FROM 'owner' AND EXISTS (
        SELECT 1 FROM public.student_guardian sg
         WHERE sg.tenant_id = public.app_current_tenant_id() AND sg.guardian_id = p_guardian_id
           AND NOT EXISTS (SELECT 1 FROM public.student s
                            WHERE s.tenant_id = sg.tenant_id AND s.id = sg.student_id)) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_zalo_parent_shared(uuid) FROM PUBLIC;
--> statement-breakpoint
-- A code for the QR dialog: 24 hours, ends the parent's earlier unused staff codes. No row when the
-- child or parent is not one the caller may see; 42501 zalo_link_shared_parent when only the owner may.
-- The caller passes the hash; the code is never here.
CREATE FUNCTION app_guardian_link_code_create(p_student_id uuid, p_guardian_id uuid, p_code_hash text)
  RETURNS TABLE (code_id uuid, expires_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_write_student_records() THEN
    RAISE EXCEPTION 'this role may not link a parent'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_role';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.student s
                   JOIN public.student_guardian sg ON sg.tenant_id = s.tenant_id AND sg.student_id = s.id
                  WHERE s.tenant_id = v_tenant AND s.id = p_student_id AND sg.guardian_id = p_guardian_id) THEN
    RETURN;
  END IF;
  IF public.app_zalo_parent_shared(p_guardian_id) THEN
    RAISE EXCEPTION 'this parent also has a child outside the caller''s branches: only the owner may do this'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_shared_parent';
  END IF;
  DELETE FROM public.guardian_link_code c
   WHERE c.tenant_id = v_tenant AND c.guardian_id = p_guardian_id
     AND c.created_at < pg_catalog.now() - interval '30 days';
  UPDATE public.guardian_link_code c SET expires_at = pg_catalog.now()
   WHERE c.tenant_id = v_tenant AND c.guardian_id = p_guardian_id AND c.source = 'staff_code'
     AND c.used_at IS NULL AND c.expires_at > pg_catalog.now();
  RETURN QUERY
    INSERT INTO public.guardian_link_code AS n
           (tenant_id, channel, guardian_id, source, code_hash, created_by, expires_at)
    VALUES (v_tenant, 'zalo', p_guardian_id, 'staff_code', p_code_hash, public.app_current_user_id(),
            pg_catalog.now() + interval '24 hours')
    RETURNING n.id, n.expires_at;
END
$$;
--> statement-breakpoint
-- waiting, linked, already_linked or expired; NULL for a code that is not the caller's own, or gone.
CREATE FUNCTION app_guardian_link_code_state(p_code_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF public.app_current_tenant_id() IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_write_student_records() THEN
    RAISE EXCEPTION 'this role may not link a parent'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_role';
  END IF;
  RETURN (SELECT CASE WHEN c.outcome IS NOT NULL THEN c.outcome
                      WHEN c.expires_at > pg_catalog.now() THEN 'waiting' ELSE 'expired' END
            FROM public.guardian_link_code c
           WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_code_id
             AND c.created_by = public.app_current_user_id());
END
$$;
--> statement-breakpoint
-- Ends every Zalo link of the parent and every unused code, so none brings a link back. The number of
-- links ended, or NULL when the caller may not see the parent; 42501 zalo_link_shared_parent as above.
CREATE FUNCTION app_guardian_zalo_unlink(p_student_id uuid, p_guardian_id uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_n integer;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_write_student_records() THEN
    RAISE EXCEPTION 'this role may not remove a link'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_role';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.student s
                   JOIN public.student_guardian sg ON sg.tenant_id = s.tenant_id AND sg.student_id = s.id
                  WHERE s.tenant_id = v_tenant AND s.id = p_student_id AND sg.guardian_id = p_guardian_id) THEN
    RETURN NULL;
  END IF;
  IF public.app_zalo_parent_shared(p_guardian_id) THEN
    RAISE EXCEPTION 'this parent also has a child outside the caller''s branches: only the owner may do this'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_shared_parent';
  END IF;
  -- Codes first: this waits for a code being used right now, and the DELETE then sees its link.
  UPDATE public.guardian_link_code c SET expires_at = pg_catalog.now()
   WHERE c.tenant_id = v_tenant AND c.guardian_id = p_guardian_id AND c.channel = 'zalo'
     AND c.used_at IS NULL AND c.expires_at > pg_catalog.now();
  DELETE FROM public.guardian_channel_link l
   WHERE l.tenant_id = v_tenant AND l.guardian_id = p_guardian_id AND l.channel = 'zalo';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;
--> statement-breakpoint

-- ----- The webhook, as the system actor (ADR 0029 §2, §3, §5) -----------------------------------
-- Internal: links a Zalo user to a parent. `new`; `same` (linked to this parent before); `other` (linked
-- to another parent: nothing moves). A new link also names the parent on that person's earlier messages:
-- texts keep `needs_review`, waiting contact and link_code rows are done.
CREATE FUNCTION app_zalo_link_make(p_external_user_id text, p_guardian_id uuid, p_source text) RETURNS text
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_guardian uuid;
BEGIN
  INSERT INTO public.guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source)
  VALUES (v_tenant, 'zalo', p_external_user_id, p_guardian_id, p_source)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT l.guardian_id INTO v_guardian FROM public.guardian_channel_link l
     WHERE l.tenant_id = v_tenant AND l.channel = 'zalo' AND l.external_user_id = p_external_user_id;
    IF v_guardian IS DISTINCT FROM p_guardian_id THEN
      RETURN 'other';
    END IF;
    -- Staff have now identified the parent, so the link no longer rests on the phone number.
    UPDATE public.guardian_channel_link l SET source = 'staff_code'
     WHERE p_source = 'staff_code' AND l.tenant_id = v_tenant AND l.channel = 'zalo'
       AND l.external_user_id = p_external_user_id AND l.source IN ('invitation', 'shared_phone');
    RETURN 'same';
  END IF;
  UPDATE public.inbound_message m
     SET matched_guardian_id = p_guardian_id, version = m.version + 1,
         status = CASE WHEN m.status = 'needs_review' AND m.payload ->> 'kind' IN ('contact', 'link_code')
                       THEN 'processed' ELSE m.status END
   WHERE m.tenant_id = v_tenant AND m.channel = 'zalo' AND m.sender_zalo_user_id = p_external_user_id
     AND m.matched_guardian_id IS NULL;
  RETURN 'new';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_zalo_link_make(text, uuid, text) FROM PUBLIC;
--> statement-breakpoint
-- A Zalo user sent a code. Outcomes: linked, already_linked (the user is another parent's; the code is
-- used up), expired, used (by someone else), unknown. The same person sending it again gets the first
-- answer and nothing changes, also after staff removed the link. The row lock lets one person use it.
CREATE FUNCTION app_guardian_link_code_use(p_code_hash text, p_external_user_id text)
  RETURNS TABLE (outcome text, guardian_id uuid, source text, is_new boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  c public.guardian_link_code;
  v_made text;
  v_outcome text;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'link codes are used by the webhook (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  is_new := false;
  SELECT * INTO c FROM public.guardian_link_code x
   WHERE x.tenant_id = v_tenant AND x.channel = 'zalo' AND x.code_hash = p_code_hash FOR UPDATE;
  IF c.id IS NULL THEN
    v_outcome := 'unknown';
  ELSIF c.used_at IS NOT NULL AND c.used_by IS DISTINCT FROM p_external_user_id THEN
    v_outcome := 'used';
  ELSIF c.used_at IS NOT NULL THEN
    v_outcome := c.outcome;
  ELSIF c.expires_at <= pg_catalog.now() THEN
    v_outcome := 'expired';
  ELSE
    v_made := public.app_zalo_link_make(p_external_user_id, c.guardian_id, c.source);
    v_outcome := CASE WHEN v_made = 'other' THEN 'already_linked' ELSE 'linked' END;
    is_new := v_made = 'new';
    UPDATE public.guardian_link_code x
       SET used_at = pg_catalog.now(), used_by = p_external_user_id, outcome = v_outcome
     WHERE x.tenant_id = v_tenant AND x.id = c.id;
  END IF;
  outcome := v_outcome;
  IF v_outcome = 'linked' THEN
    guardian_id := c.guardian_id;
    source := c.source;
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
-- A Zalo user shared a phone number. Links only when exactly one parent has it, the user is not another
-- parent's, and p_proven says Zalo vouches for the number. Outcomes: linked, no_match, ambiguous
-- (impossible while guardian_tenant_phone_key exists), already_linked, unproven.
CREATE FUNCTION app_zalo_link_shared_phone(p_external_user_id text, p_phone text, p_proven boolean)
  RETURNS TABLE (outcome text, guardian_id uuid, is_new boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_ids uuid[];
  v_linked uuid;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'shared phone numbers are matched by the webhook (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  is_new := false;
  SELECT pg_catalog.array_agg(g.id) INTO v_ids FROM public.guardian g
   WHERE g.tenant_id = v_tenant AND g.phone = p_phone AND g.merged_into_id IS NULL;
  SELECT l.guardian_id INTO v_linked FROM public.guardian_channel_link l
   WHERE l.tenant_id = v_tenant AND l.channel = 'zalo' AND l.external_user_id = p_external_user_id;
  IF v_ids IS NULL THEN
    outcome := 'no_match';
  ELSIF pg_catalog.cardinality(v_ids) > 1 THEN
    outcome := 'ambiguous';
  ELSIF v_linked IS NOT NULL THEN
    outcome := CASE WHEN v_linked = v_ids[1] THEN 'linked' ELSE 'already_linked' END;
  ELSIF p_proven IS NOT TRUE THEN
    outcome := 'unproven';
  ELSE
    is_new := public.app_zalo_link_make(p_external_user_id, v_ids[1], 'shared_phone') = 'new';
    -- The insert waited for a change of this parent that was under way: the number may be gone now.
    IF NOT EXISTS (SELECT 1 FROM public.guardian g
                    WHERE g.tenant_id = v_tenant AND g.id = v_ids[1] AND g.phone = p_phone) THEN
      RAISE EXCEPTION 'the parent changed meanwhile; try again' USING ERRCODE = 'serialization_failure';
    END IF;
    SELECT l.guardian_id INTO v_linked FROM public.guardian_channel_link l
     WHERE l.tenant_id = v_tenant AND l.channel = 'zalo' AND l.external_user_id = p_external_user_id;
    outcome := CASE WHEN v_linked = v_ids[1] THEN 'linked' ELSE 'already_linked' END;
  END IF;
  IF outcome = 'linked' THEN
    guardian_id := v_ids[1];
  END IF;
  RETURN NEXT;
END
$$;
--> statement-breakpoint

-- ----- The invitation (ADR 0029 §7) --------------------------------------------------------------
-- Parents to invite: a child's latest `messages` decision is a grant of the last 2 days, that child's
-- messages go to the parents, and the parent is not linked and never had the message for any child. One
-- row per parent, about the child whose consent is newest. Nothing while the type is switched off.
CREATE FUNCTION app_zalo_invites_due()
  RETURNS TABLE (branch_id uuid, student_id uuid, guardian_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'invitations are listed by the invitation job (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.message_setting ms
              WHERE ms.tenant_id = v_tenant AND ms.message_type = 'zalo_follow_invite' AND NOT ms.enabled) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT DISTINCT ON (g.id) s.branch_id, s.id, g.id
    FROM public.consent_record c
    JOIN public.student s ON s.tenant_id = c.tenant_id AND s.id = c.student_id
     AND s.status IN ('lead', 'enrolled') AND s.message_recipient IN ('parent', 'both')
    JOIN public.student_guardian sg ON sg.tenant_id = s.tenant_id AND sg.student_id = s.id
    JOIN public.guardian g ON g.tenant_id = sg.tenant_id AND g.id = sg.guardian_id
     AND g.phone IS NOT NULL AND g.merged_into_id IS NULL
   WHERE c.tenant_id = v_tenant AND c.scope = 'messages' AND c.decision = 'granted'
     AND c.occurred_at > pg_catalog.now() - interval '2 days'
     AND NOT EXISTS (SELECT 1 FROM public.consent_record n
                      WHERE n.tenant_id = c.tenant_id AND n.student_id = c.student_id AND n.scope = 'messages'
                        AND (n.occurred_at, n.id) > (c.occurred_at, c.id))
     AND NOT EXISTS (SELECT 1 FROM public.guardian_channel_link l
                      WHERE l.tenant_id = g.tenant_id AND l.guardian_id = g.id AND l.channel = 'zalo')
     AND NOT EXISTS (SELECT 1 FROM public.message m
                      WHERE m.tenant_id = g.tenant_id AND m.guardian_id = g.id
                        AND m.message_type = 'zalo_follow_invite')
   ORDER BY g.id, c.occurred_at DESC, s.id;
END
$$;
--> statement-breakpoint
-- The code of one invitation, made in the transaction that sets `sending` (like a portal link): 7 days,
-- ends the parent's earlier invitation codes. NULL when the message is not a waiting invitation or the
-- parent has been linked meanwhile. `p_phone` is the number the worker sends to: 40001 when it is not the
-- parent's any more, so that the worker starts again and no live code goes to an old number.
CREATE FUNCTION app_zalo_invite_code_create(p_message_id uuid, p_phone text, p_code_hash text) RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_guardian uuid;
  v_expires timestamptz := pg_catalog.now() + interval '7 days';
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'invitation codes are created by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT m.guardian_id INTO v_guardian FROM public.message m
   WHERE m.tenant_id = v_tenant AND m.id = p_message_id AND m.message_type = 'zalo_follow_invite'
     AND m.status IN ('queued', 'held_quiet_hours');
  IF v_guardian IS NULL OR EXISTS (SELECT 1 FROM public.guardian_channel_link l
                                    WHERE l.tenant_id = v_tenant AND l.guardian_id = v_guardian
                                      AND l.channel = 'zalo') THEN
    RETURN NULL;
  END IF;
  UPDATE public.guardian_link_code c SET expires_at = pg_catalog.now()
   WHERE c.tenant_id = v_tenant AND c.guardian_id = v_guardian AND c.source = 'invitation'
     AND c.used_at IS NULL AND c.expires_at > pg_catalog.now();
  INSERT INTO public.guardian_link_code (tenant_id, channel, guardian_id, source, code_hash, expires_at)
  VALUES (v_tenant, 'zalo', v_guardian, 'invitation', p_code_hash, v_expires);
  -- After the insert, which waited for a change of this parent that was under way. A later change waits
  -- for us and ends the code (guardian_phone_ends_channel_links).
  IF NOT EXISTS (SELECT 1 FROM public.guardian g
                  WHERE g.tenant_id = v_tenant AND g.id = v_guardian AND g.phone = p_phone) THEN
    RAISE EXCEPTION 'the parent changed meanwhile; try again' USING ERRCODE = 'serialization_failure';
  END IF;
  RETURN v_expires;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_guardian_zalo_status(uuid), app_guardian_link_code_create(uuid, uuid, text),
  app_guardian_link_code_state(uuid), app_guardian_zalo_unlink(uuid, uuid), app_guardian_link_code_use(text, text),
  app_zalo_link_shared_phone(text, text, boolean), app_zalo_invites_due(), app_zalo_invite_code_create(uuid, text, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_guardian_zalo_status(uuid), app_guardian_link_code_create(uuid, uuid, text),
  app_guardian_link_code_state(uuid), app_guardian_zalo_unlink(uuid, uuid), app_guardian_link_code_use(text, text),
  app_zalo_link_shared_phone(text, text, boolean), app_zalo_invites_due(), app_zalo_invite_code_create(uuid, text, text)
  TO iem_app;
--> statement-breakpoint

-- ----- The message type zalo_follow_invite in 0135's functions ("0187") --------------------------
CREATE OR REPLACE FUNCTION public.app_message_type_allowed(p_message_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ SELECT coalesce(public.app_current_actor_type() = 'user' AND CASE public.app_current_role()
           WHEN 'owner' THEN p_message_type <> 'zalo_follow_invite' -- 0187: the job files it
           WHEN 'branch_manager' THEN p_message_type <> 'zalo_follow_invite' -- 0187
           WHEN 'accountant' THEN p_message_type IN ('payment_reminder', 'overdue_reminder')
           WHEN 'sales' THEN p_message_type IN ('absence_confirmation', 'makeup_confirmation', 'makeup_reminder',
                                                'payment_reminder', 'overdue_reminder', 'renewal_reminder',
                                                'consent_request', 'trial_confirmation', 'class_change')
           WHEN 'teacher' THEN p_message_type IN ('absent_notice', 'lesson_report_ready', 'homework_reminder',
                                                  'makeup_confirmation', 'makeup_reminder', 'schedule_change')
           ELSE false
         END, false) $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_message_related_holds(p_message_type text, p_related_type text, p_related_id uuid, p_student_id uuid, p_branch_id uuid)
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_message_rules(p_message_type text, p_at timestamp with time zone DEFAULT now())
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
