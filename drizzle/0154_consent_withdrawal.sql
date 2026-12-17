ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "consent_record" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn'));--> statement-breakpoint
ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_note_check" CHECK ("consent_record"."note" is null or ("consent_record"."source" = 'staff' and btrim("consent_record"."note") <> '' and char_length("consent_record"."note") <= 500));--> statement-breakpoint
-- ===== #175 hand-written part ==================================================================
-- Consent withdrawal (issue #175, slice B; ADR 0010 "Addendum: consent withdrawal (#175)";
-- defaults rows 27, 25, 43 and 365-371; architecture.md §4 "Migrated: consent withdrawal (#175)").
-- Builds on 0004's append-only consent_record, 0009's portal eligibility and 0020's portal consent.
--
-- Generated above from src/db/schema.ts:
--   * consent_record.note (text): why staff recorded a decision for the family; staff rows only,
--     not blank, at most 500 characters (consent_record_note_check). Existing rows have none.
--   * audit action consent.withdrawn (0153's list, merging records, plus one; no restricted category: like
--     consent.recorded, every staff role that reads the student's entries reads it).
--
-- Hand-written below (functions replaced carry "0154" on their new lines; the down script
-- restores the previous bodies verbatim):
--   1. consent_record_staff_note (BEFORE INSERT, every role): a staff row needs a note when it
--      withdraws, or when it grants a scope whose latest decision is a withdrawal made in the
--      portal (staff never reverse a family's own choice without saying why). 23514
--      consent_record_staff_note_required. New rows only: history is never re-checked.
--   2. consent_record_owner_insert (0020 + "0154"): the anonymous actor may also write a portal
--      row of an active STUDENT account for that student itself, with no guardian (an adult
--      student deciding for themselves; the definer checks the age).
--   3. app_portal_eligible_students (0009 + "0154"): an adult student is no longer eligible when
--      their own latest portal decision (a row with no guardian) is a withdrawal. Guardians and
--      minor students keep 0009's rule (latest portal decision of the child, any author).
--   4. app_portal_consent_holder (internal, invoker, no grant): the holder of a usable account.
--   5. app_portal_consent_settings (definer, anonymous only): Portal -> Cài đặt -> Đồng ý.
--   6. app_portal_change_consent (definer, anonymous only): withdraw or grant again one scope
--      (messages or portal) for one child or for oneself; a portal withdrawal needs p_confirmed.
-- Messages need no database change: app_message_recipient (0037) already returns the latest
-- messages decision and the worker skips every non-granted student (skipped_no_consent), also
-- for messages queued or held before the withdrawal. The consent request exemption is narrowed
-- in the app (contract, rules.ts). One-time codes never use the queue (ADR 0011 §6).

-- ===== 1. Staff withdrawals need a note ======================================================
CREATE FUNCTION consent_record_staff_note() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_latest record;
BEGIN
  IF NEW.source IS DISTINCT FROM 'staff' OR NEW.note IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.decision = 'withdrawn' THEN
    RAISE EXCEPTION 'staff withdraw consent for a family only with a note'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_record_staff_note_required';
  END IF;
  -- A grant that reverses the family's own withdrawal in the portal (read under the caller's
  -- row security: a staff writer of student records reads the student's consent rows).
  SELECT c.decision, c.source INTO v_latest
    FROM public.consent_record c
   WHERE c.tenant_id = NEW.tenant_id AND c.student_id = NEW.student_id AND c.scope = NEW.scope
   ORDER BY c.occurred_at DESC, c.id DESC
   LIMIT 1;
  IF FOUND AND v_latest.decision = 'withdrawn' AND v_latest.source = 'portal' THEN
    RAISE EXCEPTION 'staff grant again a consent the family withdrew in the portal only with a note'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_record_staff_note_required';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION consent_record_staff_note() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER consent_record_staff_note BEFORE INSERT ON consent_record
  FOR EACH ROW EXECUTE FUNCTION consent_record_staff_note();
--> statement-breakpoint

-- ===== 2. The owner role may write an adult student's own portal row =========================
-- 0020's rule plus ("0154") a portal row of an active student account for its own student, with
-- no guardian named. consent_record_visible_student (every role) still applies.
ALTER POLICY consent_record_owner_insert ON consent_record
  WITH CHECK (app_can_write_student_records()
              OR (app_current_actor_type() = 'anonymous'
                  AND source = 'portal' AND recorded_by_user_id IS NULL AND guardian_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM portal_account pa
                              WHERE pa.tenant_id = consent_record.tenant_id
                                AND pa.id = consent_record.recorded_by_portal_account_id
                                AND pa.kind = 'guardian' AND pa.status = 'active'
                                AND pa.guardian_id = consent_record.guardian_id))
              OR (app_current_actor_type() = 'anonymous'                                       -- 0154
                  AND source = 'portal' AND recorded_by_user_id IS NULL AND guardian_id IS NULL -- 0154
                  AND EXISTS (SELECT 1 FROM portal_account pa                                   -- 0154
                              WHERE pa.tenant_id = consent_record.tenant_id                     -- 0154
                                AND pa.id = consent_record.recorded_by_portal_account_id        -- 0154
                                AND pa.kind = 'student' AND pa.status = 'active'                -- 0154
                                AND pa.student_id = consent_record.student_id)));               -- 0154
--> statement-breakpoint

-- ===== 3. Eligibility: an adult student's own withdrawal counts ===============================
-- Same function as 0009, except the adult clause: an adult is eligible unless their own latest
-- portal decision (guardian_id IS NULL: written by the student in the portal, or by staff for
-- the student with no parent named) is 'withdrawn'. A parent's decision made while the student
-- was a minor does not lock an adult out (row 25), and an adult's own withdrawal does.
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
  LEFT JOIN LATERAL (                                                                -- 0154
    SELECT c.decision FROM public.consent_record c                                   -- 0154
    WHERE c.tenant_id = s.tenant_id AND c.student_id = s.id AND c.scope = 'portal'   -- 0154
      AND c.guardian_id IS NULL                                                      -- 0154
    ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1) sc ON true                       -- 0154
  WHERE p_kind = 'student'
    AND s.tenant_id = public.app_current_tenant_id() AND s.id = p_holder_id
    AND s.status IN ('lead', 'enrolled')
    AND s.portal_access AND s.phone IS NOT NULL
    AND ((s.date_of_birth IS NOT NULL
          AND s.date_of_birth + interval '18 years' <= (now() AT TIME ZONE t.time_zone)
          AND sc.decision IS DISTINCT FROM 'withdrawn')                                -- 0154
         OR (pc.decision = 'granted' AND pc.guardian_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM public.student_guardian g2
                         WHERE g2.tenant_id = s.tenant_id AND g2.student_id = s.id
                           AND g2.guardian_id = pc.guardian_id)))
$$;
--> statement-breakpoint

-- ===== 4. The holder of a usable account (internal) ==========================================
-- One row for an active account of the current tenant whose holder still has the account's
-- phone on record (the rule of app_portal_account_student_ids); none otherwise (unknown,
-- disabled, stale or detached, another tenant's). SECURITY INVOKER, no grant to iem_app: only
-- the definers below call it (as iem_owner, in the anonymous context).
CREATE FUNCTION app_portal_consent_holder(p_portal_account_id uuid)
  RETURNS TABLE (kind text, guardian_id uuid, student_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT pa.kind, pa.guardian_id, pa.student_id
    FROM public.portal_account pa
   WHERE pa.tenant_id = public.app_current_tenant_id() AND pa.id = p_portal_account_id
     AND pa.status = 'active'
     AND (EXISTS (SELECT 1 FROM public.guardian g
                  WHERE g.tenant_id = pa.tenant_id AND g.id = pa.guardian_id AND g.phone = pa.phone)
          OR EXISTS (SELECT 1 FROM public.student s
                     WHERE s.tenant_id = pa.tenant_id AND s.id = pa.student_id AND s.phone = pa.phone))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_consent_holder(uuid) FROM PUBLIC;
--> statement-breakpoint

-- ===== 5. Read: the settings page (#175 AC1) ==================================================
-- One row per student whose consent the account holder may see on Portal -> Cài đặt -> Đồng ý:
-- * a guardian account: every child linked to the guardian who is a lead or enrolled, including
--   a child whose portal consent was withdrawn (so it can be granted again, AC4); visible = the
--   account sees the child's pages now; can_change = the child is a minor (unknown date of birth
--   counts as a minor, row 25): an adult decides for themselves (row 367);
-- * a student account: the student, while the account sees them; can_change = adult.
-- Per scope the latest decision ('granted' | 'withdrawn' | NULL) and when it was made
-- (occurred_at, UTC). Never who made it, notes or other families. Empty for an unknown,
-- disabled, stale or other tenant's account. 42501 unless the anonymous actor of a tenant.
CREATE FUNCTION app_portal_consent_settings(p_portal_account_id uuid)
  RETURNS TABLE (student_id uuid, full_name text, is_self boolean, is_adult boolean, can_change boolean,
                 visible boolean, messages_decision text, messages_decided_at timestamptz,
                 portal_decision text, portal_decided_at timestamptz,
                 data_use_decision text, data_use_decided_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_kind text;
  v_guardian uuid;
  v_student uuid;
BEGIN
  SELECT h.kind, h.guardian_id, h.student_id INTO v_kind, v_guardian, v_student
    FROM public.app_portal_consent_holder(p_portal_account_id) h;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  RETURN QUERY
    WITH kids AS (
      SELECT st.id, st.full_name, st.tenant_id,
             (st.date_of_birth IS NOT NULL
              AND st.date_of_birth + interval '18 years' <= (now() AT TIME ZONE t.time_zone)) AS adult
        FROM public.student st
        JOIN public.tenant t ON t.id = st.tenant_id
       WHERE st.tenant_id = v_tenant
         AND ((v_kind = 'guardian' AND st.status IN ('lead', 'enrolled')
               AND EXISTS (SELECT 1 FROM public.student_guardian sg
                           WHERE sg.tenant_id = st.tenant_id AND sg.student_id = st.id
                             AND sg.guardian_id = v_guardian))
              OR (v_kind = 'student' AND st.id = v_student AND st.id = ANY (v_ids)))
    )
    SELECT k.id, k.full_name, v_kind = 'student', k.adult,
           CASE v_kind WHEN 'guardian' THEN NOT k.adult ELSE k.adult END,
           k.id = ANY (v_ids),
           m.decision, m.occurred_at, p.decision, p.occurred_at, d.decision, d.occurred_at
      FROM kids k
      LEFT JOIN LATERAL (SELECT c.decision, c.occurred_at FROM public.consent_record c
                          WHERE c.tenant_id = k.tenant_id AND c.student_id = k.id AND c.scope = 'messages'
                          ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1) m ON true
      LEFT JOIN LATERAL (SELECT c.decision, c.occurred_at FROM public.consent_record c
                          WHERE c.tenant_id = k.tenant_id AND c.student_id = k.id AND c.scope = 'portal'
                          ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1) p ON true
      LEFT JOIN LATERAL (SELECT c.decision, c.occurred_at FROM public.consent_record c
                          WHERE c.tenant_id = k.tenant_id AND c.student_id = k.id AND c.scope = 'data_use'
                          ORDER BY c.occurred_at DESC, c.id DESC LIMIT 1) d ON true
     ORDER BY k.full_name, k.id;
END
$$;
--> statement-breakpoint

-- ===== 6. Write: withdraw or grant again (#175 AC2, AC3, AC4) =================================
-- One consent_record for (p_student_id, p_scope, p_decision): source 'portal', guardian_id = the
-- account's guardian (NULL for a student account), recorded_by_portal_account_id = the account,
-- recorded_by_user_id NULL, occurred_at = now(), wording_version = p_wording_version (the
-- label of the #45 wording shown when granting; may be NULL for a withdrawal). Serialised per
-- (student, scope) with a transaction-level advisory lock; when the latest decision already is
-- p_decision nothing is written (changed = false, consent_record_id NULL: a double submit).
-- remaining = how many students the account sees afterwards (0 after withdrawing the portal for
-- the last child: the app ends the session). Errors:
-- * 22023 (invalid_parameter_value): scope other than messages or portal, unknown decision, a
--   NULL student, a wording label over 64 characters; CONSTRAINT consent_confirmation_required:
--   a portal withdrawal without p_confirmed = true (AC2: access ends after confirmation);
-- * P0002 (no_data_found, the app answers 404): not a usable account of this tenant, or a
--   student whose consent the holder may not change: a guardian's child who is not linked, left,
--   another tenant's or an adult; for a student account anyone but itself, a minor, or itself
--   when it no longer sees its own pages (row 367, 369);
-- * 42501: not the anonymous actor of a tenant.
CREATE FUNCTION app_portal_change_consent(p_portal_account_id uuid, p_student_id uuid, p_scope text,
                                          p_decision text, p_confirmed boolean, p_wording_version text)
  RETURNS TABLE (consent_record_id bigint, student_id uuid, scope text, decision text, guardian_id uuid,
                 occurred_at timestamptz, changed boolean, remaining integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_kind text;
  v_guardian uuid;
  v_student uuid;
  v_adult boolean;
  v_latest text;
  v_id bigint;
  v_at timestamptz;
BEGIN
  IF p_student_id IS NULL OR p_scope IS NULL OR p_scope NOT IN ('messages', 'portal')
     OR p_decision IS NULL OR p_decision NOT IN ('granted', 'withdrawn')
     OR char_length(p_wording_version) > 64 THEN
    RAISE EXCEPTION 'one child, scope messages or portal, decision granted or withdrawn'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_scope = 'portal' AND p_decision = 'withdrawn' AND p_confirmed IS NOT TRUE THEN
    RAISE EXCEPTION 'withdrawing portal consent needs the holder''s confirmation'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'consent_confirmation_required';
  END IF;
  SELECT h.kind, h.guardian_id, h.student_id INTO v_kind, v_guardian, v_student
    FROM public.app_portal_consent_holder(p_portal_account_id) h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT (st.date_of_birth IS NOT NULL
          AND st.date_of_birth + interval '18 years' <= (now() AT TIME ZONE t.time_zone))
    INTO v_adult
    FROM public.student st
    JOIN public.tenant t ON t.id = st.tenant_id
   WHERE st.tenant_id = v_tenant AND st.id = p_student_id AND st.status IN ('lead', 'enrolled')
     AND ((v_kind = 'guardian'
           AND EXISTS (SELECT 1 FROM public.student_guardian sg
                       WHERE sg.tenant_id = st.tenant_id AND sg.student_id = st.id
                         AND sg.guardian_id = v_guardian))
          OR (v_kind = 'student' AND st.id = v_student AND st.id = ANY (v_ids)));
  IF NOT FOUND OR (v_kind = 'guardian' AND v_adult) OR (v_kind = 'student' AND NOT v_adult) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'no_data_found';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('app_portal_change_consent:' || v_tenant::text || ':' || p_student_id::text
                                || ':' || p_scope, 0));
  SELECT c.decision INTO v_latest
    FROM public.consent_record c
   WHERE c.tenant_id = v_tenant AND c.student_id = p_student_id AND c.scope = p_scope
   ORDER BY c.occurred_at DESC, c.id DESC
   LIMIT 1;
  IF v_latest IS NOT DISTINCT FROM p_decision THEN
    RETURN QUERY SELECT NULL::bigint, p_student_id, p_scope, p_decision, v_guardian, NULL::timestamptz, false,
                        coalesce(cardinality(public.app_portal_account_student_ids(p_portal_account_id)), 0);
    RETURN;
  END IF;
  INSERT INTO public.consent_record AS c
         (tenant_id, student_id, guardian_id, scope, decision, source, wording_version,
          recorded_by_user_id, recorded_by_portal_account_id, occurred_at)
  VALUES (v_tenant, p_student_id, CASE WHEN v_kind = 'guardian' THEN v_guardian END, p_scope, p_decision,
          'portal', p_wording_version, NULL, p_portal_account_id, now())
  RETURNING c.id, c.occurred_at INTO v_id, v_at;
  RETURN QUERY SELECT v_id, p_student_id, p_scope, p_decision, v_guardian, v_at, true,
                      coalesce(cardinality(public.app_portal_account_student_ids(p_portal_account_id)), 0);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_consent_settings(uuid),
  app_portal_change_consent(uuid, uuid, text, text, boolean, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_consent_settings(uuid),
  app_portal_change_consent(uuid, uuid, text, text, boolean, text) TO iem_app;
