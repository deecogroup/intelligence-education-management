-- Owner exports all of the center's data (issue #181, platform; defaults row 77, open: owner only,
-- a ZIP of CSV files plus uploaded files; ADR 0018; architecture.md §4 "Migrated: data export").
--
-- Numbering: 0152 at journal idx 118 (`when` 1797040000000), after 0151_manual_discounts (#147,
-- idx 117; 0150 is not used). Snapshot 0152_snapshot.json chained after 0151_snapshot.json.
-- ROLLBACK_0151 runs ROLLBACK_0152 first (tests/db/rollback-0151.ts, rollback-0152.ts); every older
-- chain reaches it through 0151.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * data_export: one row per export the owner asked for (bookkeeping only; the ZIP is in the
--     storage adapter under tenants/<tenant>/exports/<id>, data_export_storage_key_check). Status
--     queued -> running -> ready -> expired, or failed; at most one queued or running per center
--     (data_export_tenant_in_progress_key); expires_at = finished_at + 24 hours
--     (data_export_expires_check, DATA_EXPORT_TTL_HOURS). No token column: the download needs the
--     signed-in owner (ADR 0018), so nothing secret is stored.
--   * staff_message_message_type_check gains data_export_ready (the email with the link).
--   * The audit action list = 0151's plus data_export.requested,
--     data_export.completed, data_export.failed, data_export.downloaded. None is restricted (counts
--     and sizes only), so app_audit_action_category is not replaced.
--
-- Hand-written part (below the generated statements):
--   1. data_export RLS (template of ADR 0006 §1, the staff_message pattern of 0112): tenant
--      isolation; read by the owner and the `system` actor; inserted by an owner for themselves,
--      queued, nothing else set; updated by the `system` actor only (the export and cleanup jobs);
--      never deleted by the app. Grants: SELECT, INSERT, UPDATE on the job columns.
--   2. data_export_guard (every role): the status transitions and which columns each may change;
--      `ready` and `failed` stamp finished_at = now(), so the 24 hours cannot be moved.
--   3. data_export_touch_updated_at.
--   4. app_staff_message_recipient = 0130's plus data_export_ready: allowed only while the login is
--      an active owner and its export is still ready and not expired.
--
-- Functions this migration replaces (whoever lands a later migration that also replaces one of
-- them must carry the "0152" lines into its body, and its down script restores these bodies):
--   app_staff_message_recipient(uuid)  (0130's body + "0152")
-- Rollback: drizzle/down/0152_data_export.sql (refuses while an export is queued, running or
-- ready, a data_export_ready email exists or audit_log holds a data_export.* entry).

CREATE TABLE "data_export" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"storage_key" text,
	"byte_size" bigint,
	"table_count" integer,
	"file_count" integer,
	"error_code" text,
	"staff_message_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_export_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "data_export_status_check" CHECK ("data_export"."status" in ('queued', 'running', 'ready', 'failed', 'expired')),
	CONSTRAINT "data_export_error_code_check" CHECK (("data_export"."status" = 'failed') = ("data_export"."error_code" is not null) and ("data_export"."error_code" is null or "data_export"."error_code" in ('requester_not_owner', 'too_large', 'internal_error'))),
	CONSTRAINT "data_export_storage_key_check" CHECK (("data_export"."status" = 'ready') = ("data_export"."storage_key" is not null) and ("data_export"."storage_key" is null or "data_export"."storage_key" = 'tenants/' || "data_export"."tenant_id"::text || '/exports/' || "data_export"."id"::text)),
	CONSTRAINT "data_export_ready_check" CHECK ("data_export"."status" not in ('ready', 'expired') or ("data_export"."byte_size" is not null and "data_export"."table_count" is not null and "data_export"."file_count" is not null and "data_export"."expires_at" is not null)),
	CONSTRAINT "data_export_counts_check" CHECK (("data_export"."byte_size" is null or "data_export"."byte_size" >= 0) and ("data_export"."table_count" is null or "data_export"."table_count" >= 0) and ("data_export"."file_count" is null or "data_export"."file_count" >= 0)),
	CONSTRAINT "data_export_started_check" CHECK ("data_export"."status" = 'queued' or "data_export"."status" = 'failed' or "data_export"."started_at" is not null),
	CONSTRAINT "data_export_finished_check" CHECK (("data_export"."status" in ('queued', 'running')) = ("data_export"."finished_at" is null) and ("data_export"."started_at" is null or "data_export"."finished_at" is null or "data_export"."finished_at" >= "data_export"."started_at")),
	CONSTRAINT "data_export_expires_check" CHECK ("data_export"."expires_at" is null or "data_export"."expires_at" = "data_export"."finished_at" + interval '24 hours')
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "staff_message" DROP CONSTRAINT "staff_message_message_type_check";--> statement-breakpoint
ALTER TABLE "data_export" ADD CONSTRAINT "data_export_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_export" ADD CONSTRAINT "data_export_requested_by_fk" FOREIGN KEY ("tenant_id","requested_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_export" ADD CONSTRAINT "data_export_staff_message_fk" FOREIGN KEY ("tenant_id","staff_message_id") REFERENCES "public"."staff_message"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_export_tenant_created_idx" ON "data_export" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "data_export_tenant_requested_by_idx" ON "data_export" USING btree ("tenant_id","requested_by");--> statement-breakpoint
CREATE UNIQUE INDEX "data_export_tenant_in_progress_key" ON "data_export" USING btree ("tenant_id") WHERE "data_export"."status" in ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "data_export_tenant_staff_message_key" ON "data_export" USING btree ("tenant_id","staff_message_id") WHERE "data_export"."staff_message_id" is not null;--> statement-breakpoint
CREATE INDEX "data_export_tenant_ready_expires_idx" ON "data_export" USING btree ("tenant_id","expires_at") WHERE "data_export"."status" = 'ready';--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded'));--> statement-breakpoint
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_message_type_check" CHECK ("staff_message"."message_type" in ('staff_invitation', 'password_reset', 'data_export_ready'));

--> statement-breakpoint

-- ===== #181 hand-written part ==================================================================
-- ===== 1. data_export: RLS and grants ==========================================================
ALTER TABLE data_export ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE data_export FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON data_export
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- The owner (Settings → Data export, the download) and the jobs. Every other role, the anonymous
-- actor and the portal read nothing.
CREATE POLICY data_export_select ON data_export AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner'), false));
--> statement-breakpoint
-- Only an owner asks, for themselves, and only a fresh request: the job columns are the system's.
CREATE POLICY data_export_insert ON data_export AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(
    app_current_actor_type() = 'user'
    AND app_current_role() = 'owner'
    AND requested_by = app_current_user_id()
    AND status = 'queued'
    AND storage_key IS NULL
    AND byte_size IS NULL
    AND table_count IS NULL
    AND file_count IS NULL
    AND error_code IS NULL
    AND staff_message_id IS NULL
    AND started_at IS NULL
    AND finished_at IS NULL
    AND expires_at IS NULL,
    false));
--> statement-breakpoint
CREATE POLICY data_export_update ON data_export AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY data_export_no_delete ON data_export AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON data_export TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, storage_key, byte_size, table_count, file_count, error_code, staff_message_id, started_at,
              finished_at, expires_at, updated_at)
  ON data_export TO iem_app;
--> statement-breakpoint

-- ===== 2. data_export_guard (every role) =======================================================
-- Transitions and the columns each may change (anything else, including tenant_id, requested_by
-- and created_at, never changes):
--   queued  -> running  status, started_at (the job starts)
--   running -> running  status, started_at (a retry after a crash starts again)
--   running -> ready    status, storage_key, byte_size, table_count, file_count, staff_message_id,
--                       finished_at (= now()), expires_at (CHECK: finished_at + 24 hours)
--   queued  -> failed   status, error_code, finished_at (= now())  (requester no longer an owner;
--   running -> failed   the same                                    a run stuck past the cleanup limit)
--   ready   -> expired  status, storage_key (-> NULL): the cleanup job deleted the file
-- `failed` and `expired` are final.
CREATE FUNCTION data_export_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_free text[];
BEGIN
  IF OLD.status = 'queued' AND NEW.status = 'running'
     OR OLD.status = 'running' AND NEW.status = 'running' THEN
    v_free := ARRAY['status', 'started_at', 'updated_at'];
  ELSIF OLD.status = 'running' AND NEW.status = 'ready' THEN
    IF NEW.finished_at IS DISTINCT FROM now() THEN
      RAISE EXCEPTION 'data export % becomes ready with finished_at = now()', OLD.id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'data_export_transition';
    END IF;
    v_free := ARRAY['status', 'storage_key', 'byte_size', 'table_count', 'file_count', 'staff_message_id',
                    'finished_at', 'expires_at', 'updated_at'];
  ELSIF OLD.status IN ('queued', 'running') AND NEW.status = 'failed' THEN
    IF NEW.finished_at IS DISTINCT FROM now() THEN
      RAISE EXCEPTION 'data export % fails with finished_at = now()', OLD.id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'data_export_transition';
    END IF;
    v_free := ARRAY['status', 'error_code', 'finished_at', 'updated_at'];
  ELSIF OLD.status = 'ready' AND NEW.status = 'expired' THEN
    v_free := ARRAY['status', 'storage_key', 'updated_at'];
  ELSE
    RAISE EXCEPTION 'data export % cannot go from % to %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'data_export_transition';
  END IF;
  IF (to_jsonb(NEW) - v_free) IS DISTINCT FROM (to_jsonb(OLD) - v_free) THEN
    RAISE EXCEPTION 'data export %: only % may change from % to %', OLD.id, v_free, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'data_export_transition';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION data_export_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER data_export_guard BEFORE UPDATE ON data_export
  FOR EACH ROW EXECUTE FUNCTION data_export_guard();
--> statement-breakpoint

-- ===== 3. updated_at ===========================================================================
CREATE TRIGGER data_export_touch_updated_at BEFORE UPDATE ON data_export
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 4. app_staff_message_recipient(): 0130's, plus data_export_ready ========================
-- Same signature, owner, definer, search_path and grant (CREATE OR REPLACE keeps them). The
-- data_export_ready email goes only to a login that is still an active owner, and only while its
-- export is ready and not expired (a retry after the 24 hours is not sent: recipient_not_allowed).
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'
                 AND NOT EXISTS (SELECT 1 FROM public.password_reset_token t
                                  WHERE t.tenant_id = m.tenant_id AND t.user_id = m.user_id
                                    AND t.end_reason = 'used' AND t.used_at >= m.created_at))
             -- 0152 (#181): the data export link, to an active owner while the export can be downloaded.
             OR (m.message_type = 'data_export_ready' AND u.status = 'active' AND u.role = 'owner'
                 AND EXISTS (SELECT 1 FROM public.data_export e
                              WHERE e.tenant_id = m.tenant_id AND e.staff_message_id = m.id
                                AND e.status = 'ready' AND e.expires_at > now())),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled')
       FOR SHARE OF u;
END
$$;
