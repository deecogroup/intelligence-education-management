-- Rollback of 0194_support_access (#185, ADR 0027). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while an audit entry of platform support exists: a center's audit history is never deleted. Otherwise no center
-- was ever asked for access, so dropping the tables loses only the support accounts and their sign-in log (create the
-- accounts again). Restores 0185's state, in which nobody is `platform`. Deploy the previous app first.
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE action LIKE 'support.%' OR actor_type = 'platform') THEN
    RAISE EXCEPTION 'audit_log has platform support entries; 0194 cannot be rolled back';
  END IF;
END $$;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

DROP POLICY notification_support_insert ON notification;
DROP POLICY audit_log_platform_insert ON audit_log;
CREATE POLICY audit_log_no_platform_insert ON audit_log AS RESTRICTIVE FOR INSERT
  WITH CHECK (actor_type <> 'platform');

DROP POLICY active_student_count_owner_select ON active_student_count;
ALTER POLICY active_student_count_select ON active_student_count TO PUBLIC;
DROP POLICY staff_message_owner_select ON staff_message;
ALTER POLICY staff_message_select ON staff_message TO PUBLIC;
ALTER POLICY message_owner_select ON message
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() IN ('owner', 'branch_manager'))
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'accountant'
                      AND 'accountant' = ANY ((SELECT app_teaching_margin_roles())::text[])), false));
DROP POLICY restricted_import_kind_owner ON import_job;
ALTER POLICY restricted_import_kind ON import_job TO PUBLIC;

DROP FUNCTION
  app_support_access_state(text, timestamptz, timestamptz, timestamptz, timestamptz, text),
  app_support_require_login(),
  app_support_require_operator(),
  app_support_enter_tenant(uuid),
  app_support_audit(text, uuid, uuid, jsonb),
  app_support_notify(text, uuid),
  app_admin_event(uuid, text, bytea, jsonb),
  app_support_end_for_admin(uuid, text, boolean),
  app_admin_close_access(uuid),
  app_admin_lock_if_due(uuid),
  app_admin_session_use(),
  app_admin_attempt_use(uuid, text, uuid, uuid, boolean, bigint),
  app_admin_issue_setup_token(uuid, text),
  app_admin_account_create(text, text, text),
  app_admin_account_reset(uuid, text),
  app_admin_account_unlock(uuid),
  app_admin_account_disable(uuid),
  app_admin_setup_check(text),
  app_admin_setup_complete(text, text, text, bigint),
  app_admin_sign_in_begin(text, bytea, bytea),
  app_admin_sign_in_finish(uuid, boolean, bigint, text),
  app_admin_session_touch(),
  app_admin_sign_out(),
  app_admin_step_up_begin(bytea),
  app_support_center_find(text),
  app_support_request_create(uuid, text, text, integer),
  app_support_request_list(),
  app_support_own_access(uuid, uuid),
  app_support_request_withdraw(uuid),
  app_support_visit_open(uuid, uuid, boolean, bigint),
  app_support_visit_end(uuid),
  app_support_view_open(uuid, text),
  app_support_read_begin(text),
  app_support_read_overview(),
  app_support_read_delivery(),
  app_support_read_imports(),
  app_support_owner_access(uuid),
  app_support_access_decide(uuid, text),
  app_support_access_cancel_approval(uuid),
  app_support_access_end(uuid);
ALTER TABLE audit_log DROP COLUMN platform_admin_id; -- with its foreign key, index and check
DROP TABLE support_view;
DROP TABLE support_access;
DROP FUNCTION support_access_guard();
DROP TABLE platform_admin_event;
DROP TABLE platform_admin_attempt;
DROP TABLE platform_admin_session;
DROP TABLE platform_admin_setup_token;
DROP TABLE platform_admin_credential;
DROP TABLE platform_admin;

ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.teacher_linked', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed', 'request.rate_limited', 'student_field.created', 'student_field.updated', 'student_field.archived', 'student_field.restored', 'inbound_message.list_viewed', 'inbound_message.reviewed', 'guardian.channel_linked', 'guardian.channel_unlinked', 'guardian.link_code_created', 'absence_review.list_viewed', 'absence_review.viewed', 'absence_review.dismissed', 'message_channel.account_changed'));
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check CHECK (kind in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.closed', 'owner_alert.opened'));
ALTER TABLE notification DROP CONSTRAINT notification_entity_type_check;
ALTER TABLE notification ADD CONSTRAINT notification_entity_type_check CHECK (entity_type in ('leave_request_part', 'class', 'follow_up_task', 'discount_request', 'owner_alert'));

GRANT EXECUTE ON FUNCTION follow_up_task_guard(), guardian_merge_guard(), pause_guard(), pause_stamp(), refund_guard(),
  student_merge_guard() TO PUBLIC;

CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$ SELECT CASE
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
                             'makeup_credit.released',
                             'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', -- 0148
                             'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', -- 0148
                             'referral.recorded', 'referral.guardian_changed', 'referral.removed', -- 0149
                             'referral.rewarded', 'referral.list_viewed') -- 0149
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported',
                             'pay_report.people_viewed') -- 0157
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported',
                             'commission_report.people_viewed') -- 0157
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
           WHEN p_action IN ('discount_request.proposed', 'discount_request.approved',     -- 0151
                             'discount_request.declined', 'discount_request.withdrawn',     -- 0151
                             'discount_request.closed')                                      -- 0158
             THEN 'discount'                                                                 -- 0151
         END $function$;
CREATE OR REPLACE FUNCTION app_can_read_audit_category(p_category text, p_branch_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
AS $function$ SELECT CASE
           WHEN p_category IS NULL THEN true
           WHEN p_category = 'tuition' AND p_branch_id IS NOT NULL
             THEN public.app_can_read_tuition(p_branch_id)
           WHEN p_branch_id IS NOT NULL AND NOT coalesce(public.app_branch_allowed(p_branch_id), false)
             THEN false
           WHEN public.app_current_actor_type() IS DISTINCT FROM 'user' THEN false
           WHEN p_branch_id IS NULL AND coalesce(cardinality(public.app_current_branch_ids()), 0) = 0
             THEN false
           ELSE coalesce(public.app_current_role() = ANY (CASE p_category
                  WHEN 'tuition' THEN ARRAY['owner', 'branch_manager', 'accountant', 'sales']
                  WHEN 'pay' THEN ARRAY['owner', 'branch_manager', 'accountant', 'hr']
                  WHEN 'commission' THEN ARRAY['owner', 'branch_manager', 'accountant']
                  WHEN 'promotion' THEN ARRAY['owner']
                  WHEN 'discount' THEN ARRAY['owner', 'branch_manager', 'accountant'] -- 0151
                END), false)
         END $function$;
CREATE OR REPLACE FUNCTION app_current_actor_type() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN nullif(current_setting('app.actor_type', true), '') = 'user'
                AND public.app_current_user_id() IS NOT NULL AND public.app_current_role() IS NOT NULL
             THEN 'user'
           WHEN nullif(current_setting('app.actor_type', true), '') = 'anonymous'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
                AND cardinality(public.app_current_branch_ids()) = 0
             THEN 'anonymous'
           WHEN nullif(current_setting('app.actor_type', true), '') = 'system'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
             THEN 'system'
         END $$;
