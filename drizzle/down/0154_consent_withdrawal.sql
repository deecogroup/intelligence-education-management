-- Rollback of 0154_consent_withdrawal (#175). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while a consent row carries a staff note, a portal row was written by a student
-- account for itself (no guardian), or audit_log holds a consent.withdrawn entry: consent history
-- and the audit trail are never deleted or rewritten by a rollback, and 0009's eligibility would
-- silently ignore an adult student's own withdrawal (remove those rows by hand, an owner and
-- legal decision, first). Then restores, verbatim: 0009's app_portal_eligible_students, 0020's
-- consent_record_owner_insert and 0153's (merging records) audit action list; drops the two portal definers, the
-- holder helper, the staff-note trigger, the note check and the note column. Deploy the previous
-- app first: the #175 services call app_portal_consent_settings / app_portal_change_consent,
-- write consent_record.note and the consent.withdrawn audit action.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "consent_record" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "consent_record" WHERE "note" IS NOT NULL) THEN
    RAISE EXCEPTION 'consent records with a staff note exist; remove them by hand before rolling back 0154';
  END IF;
  IF EXISTS (SELECT 1 FROM "consent_record" WHERE "source" = 'portal' AND "guardian_id" IS NULL) THEN
    RAISE EXCEPTION 'consent records written by students for themselves exist; remove them by hand before rolling back 0154';
  END IF;
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'consent.withdrawn') THEN
    RAISE EXCEPTION 'audit_log has consent.withdrawn entries; remove them by hand before rolling back 0154';
  END IF;
END $$;
ALTER TABLE "consent_record" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_portal_change_consent(uuid, uuid, text, text, boolean, text);
DROP FUNCTION IF EXISTS app_portal_consent_settings(uuid);
DROP FUNCTION IF EXISTS app_portal_consent_holder(uuid);

-- 0009's eligibility, verbatim.
CREATE OR REPLACE FUNCTION app_portal_eligible_students(p_kind text, p_holder_id uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT s.id
  FROM public.student_guardian sg
  JOIN public.student s ON s.tenant_id = sg.tenant_id AND s.id = sg.student_id
  LEFT JOIN LATERAL (
    SELECT c.decision FROM public.consent_record c
    WHERE c.tenant_id = s.tenant_id AND c.student_id = s.id AND c.scope = 'portal'
    ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1) pc ON true
  WHERE p_kind = 'guardian'
    AND sg.tenant_id = public.app_current_tenant_id() AND sg.guardian_id = p_holder_id
    AND s.status IN ('lead', 'enrolled')
    AND pc.decision IS DISTINCT FROM 'withdrawn'
  UNION ALL
  SELECT s.id
  FROM public.student s
  JOIN public.tenant t ON t.id = s.tenant_id
  LEFT JOIN LATERAL (
    SELECT c.decision, c.guardian_id FROM public.consent_record c
    WHERE c.tenant_id = s.tenant_id AND c.student_id = s.id AND c.scope = 'portal'
    ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1) pc ON true
  WHERE p_kind = 'student'
    AND s.tenant_id = public.app_current_tenant_id() AND s.id = p_holder_id
    AND s.status IN ('lead', 'enrolled')
    AND s.portal_access AND s.phone IS NOT NULL
    AND ((s.date_of_birth IS NOT NULL
          AND s.date_of_birth + interval '18 years' <= (now() AT TIME ZONE t.time_zone))
         OR (pc.decision = 'granted' AND pc.guardian_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM public.student_guardian g2
                         WHERE g2.tenant_id = s.tenant_id AND g2.student_id = s.id
                           AND g2.guardian_id = pc.guardian_id)))
$$;

-- 0020's insert rule for the owner role, verbatim.
ALTER POLICY consent_record_owner_insert ON consent_record
  WITH CHECK (app_can_write_student_records()
              OR (app_current_actor_type() = 'anonymous'
                  AND source = 'portal' AND recorded_by_user_id IS NULL AND guardian_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM portal_account pa
                              WHERE pa.tenant_id = consent_record.tenant_id
                                AND pa.id = consent_record.recorded_by_portal_account_id
                                AND pa.kind = 'guardian' AND pa.status = 'active'
                                AND pa.guardian_id = consent_record.guardian_id)));

DROP TRIGGER IF EXISTS consent_record_staff_note ON consent_record;
DROP FUNCTION IF EXISTS consent_record_staff_note();

ALTER TABLE "consent_record" DROP CONSTRAINT IF EXISTS "consent_record_note_check";
ALTER TABLE "consent_record" DROP COLUMN IF EXISTS "note";

-- 0153's (merging records) audit action list (no consent.withdrawn).
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged'));
