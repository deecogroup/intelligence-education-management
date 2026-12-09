-- Rollback of 0057_commission_rule_preview (#151). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a commission_rule.created / .ended / .deleted entry (audit history is
-- never deleted or rewritten; remove them by hand, an owner decision, first). Then restores 0055's
-- app_commission_accrue_job and 0056's audit action list and app_audit_action_category verbatim,
-- and drops the preview, tier, pick and rounding functions and the two unique indexes on
-- commission_rule (rules stay as they are).
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('commission_rule.created', 'commission_rule.ended',
                                                         'commission_rule.deleted')) THEN
    RAISE EXCEPTION 'audit_log has commission_rule entries; remove them by hand before rolling back 0057';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

-- 0055's definition, verbatim (before the functions it would call are dropped).
CREATE OR REPLACE FUNCTION app_commission_accrue_job(p_job_id uuid) RETURNS text
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_job public.commission_accrual_job%ROWTYPE;
  v_payment public.payment%ROWTYPE;
  v_refund public.refund%ROWTYPE;
  v_enrolment public.enrolment%ROWTYPE;
  v_line public.commission_line%ROWTYPE;
  v_tz text;
  v_month date;
  v_kind text;
  v_pct public.commission_rule%ROWTYPE;
  v_fixed public.commission_rule%ROWTYPE;
  v_pct_vnd bigint := 0;
  v_fixed_vnd bigint;
  v_paid numeric;
  v_held_base bigint;
  v_held_amount bigint;
  v_s record;
  v_base bigint;
  v_amount bigint;
  v_outcome text;
  v_pending uuid;
BEGIN
  SELECT * INTO v_job FROM public.commission_accrual_job j
   WHERE j.tenant_id = v_tenant AND j.id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission accrual request not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_job.status = 'done' THEN
    RETURN v_job.outcome;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  IF v_job.event = 'payment_recorded' THEN
    SELECT * INTO v_payment FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = v_job.payment_id;
    SELECT * INTO v_enrolment FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.id = v_payment.enrolment_id;
    IF v_enrolment.salesperson_user_id IS NULL THEN
      v_outcome := 'no_salesperson';
    ELSE
      v_month := pg_catalog.date_trunc('month', v_payment.paid_at AT TIME ZONE v_tz)::date;
      v_kind := public.app_commission_enrolment_kind(v_enrolment.id);
      SELECT * INTO v_pct FROM public.commission_rule r
       WHERE r.tenant_id = v_tenant AND r.branch_id = v_payment.branch_id AND r.kind = 'percent'
         AND r.from_month <= v_month AND (r.to_month IS NULL OR r.to_month >= v_month)
         AND (r.course_id IS NULL OR r.course_id = v_enrolment.course_id)
         AND r.enrolment_kind IN ('any', v_kind)
       ORDER BY (r.course_id IS NOT NULL) DESC, (r.enrolment_kind <> 'any') DESC, r.from_month DESC,
                r.created_at DESC, r.id
       LIMIT 1;
      IF v_pct.id IS NOT NULL THEN
        v_pct_vnd := ((v_payment.amount_vnd::numeric * v_pct.percent_bp) / 10000)::numeric(20, 0);
      END IF;
      SELECT * INTO v_fixed FROM public.commission_rule r
       WHERE r.tenant_id = v_tenant AND r.branch_id = v_payment.branch_id AND r.kind = 'fixed_per_enrolment'
         AND r.from_month <= v_month AND (r.to_month IS NULL OR r.to_month >= v_month)
         AND (r.course_id IS NULL OR r.course_id = v_enrolment.course_id)
         AND r.enrolment_kind IN ('any', v_kind)
       ORDER BY (r.course_id IS NOT NULL) DESC, (r.enrolment_kind <> 'any') DESC, r.from_month DESC,
                r.created_at DESC, r.id
       LIMIT 1;
      IF v_fixed.id IS NOT NULL AND coalesce((SELECT pg_catalog.sum(l.fixed_vnd) FROM public.commission_line l
                                               WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_enrolment.id), 0) <= 0 THEN
        v_fixed_vnd := v_fixed.amount_vnd;
      ELSE
        v_fixed.id := NULL;
        v_fixed_vnd := NULL;
      END IF;
      INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id,
                                          accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind,
                                          percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd)
      VALUES (v_tenant, v_payment.branch_id, v_enrolment.salesperson_user_id, v_enrolment.id, 'payment',
              v_payment.id, v_job.id, (v_payment.paid_at AT TIME ZONE v_tz)::date, v_payment.amount_vnd,
              v_pct_vnd + coalesce(v_fixed_vnd, 0), v_kind, v_pct.id, v_pct.percent_bp, v_fixed.id, v_fixed_vnd)
      ON CONFLICT DO NOTHING;
      v_outcome := 'accrued';
    END IF;

  ELSIF v_job.event = 'payment_voided' THEN
    -- The payment's own request first, if it is somehow still pending (one lock per tenant makes
    -- this rare: only a limit that cut the batch between the two).
    SELECT j.id INTO v_pending FROM public.commission_accrual_job j
     WHERE j.tenant_id = v_tenant AND j.payment_id = v_job.payment_id AND j.event = 'payment_recorded'
       AND j.status = 'pending';
    IF v_pending IS NOT NULL THEN
      PERFORM public.app_commission_accrue_job(v_pending);
    END IF;
    SELECT * INTO v_payment FROM public.payment p WHERE p.tenant_id = v_tenant AND p.id = v_job.payment_id;
    SELECT * INTO v_line FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.payment_id = v_job.payment_id AND l.kind = 'payment';
    IF NOT FOUND THEN
      v_outcome := 'nothing_to_reverse';
    ELSE
      -- What the salesperson still holds on the enrolment (earlier requests' lines, the payment's
      -- own included): a refund may already have taken part of this payment back.
      SELECT coalesce(pg_catalog.sum(l.base_vnd), 0), coalesce(pg_catalog.sum(l.amount_vnd), 0)
        INTO v_held_base, v_held_amount
        FROM public.commission_line l
        JOIN public.commission_accrual_job j ON j.tenant_id = l.tenant_id AND j.id = l.accrual_job_id
       WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_line.enrolment_id
         AND l.sales_user_id = v_line.sales_user_id AND j.seq < v_job.seq;
      INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, payment_id,
                                          accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind,
                                          percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd)
      VALUES (v_tenant, v_line.branch_id, v_line.sales_user_id, v_line.enrolment_id, 'payment_void',
              v_line.payment_id, v_job.id, (coalesce(v_payment.voided_at, pg_catalog.now()) AT TIME ZONE v_tz)::date,
              -LEAST(v_line.base_vnd, GREATEST(v_held_base, 0)), -LEAST(v_line.amount_vnd, GREATEST(v_held_amount, 0)),
              v_line.enrolment_kind, v_line.percent_rule_id, v_line.percent_bp, v_line.fixed_rule_id, -v_line.fixed_vnd)
      ON CONFLICT DO NOTHING;
      v_outcome := 'accrued';
    END IF;

  ELSE -- refund_recorded
    IF public.app_commission_refund_reversal() = 'none' THEN
      v_outcome := 'reversal_off';
    ELSE
      SELECT * INTO v_refund FROM public.refund r WHERE r.tenant_id = v_tenant AND r.id = v_job.refund_id;
      -- The money paid just before the refund, fixed when it was approved (section 10). Only a
      -- request queued before 0055 lacks it; for those, the paid total now plus this refund.
      v_paid := v_job.paid_before_vnd;
      IF v_paid IS NULL THEN
        SELECT m.paid_vnd INTO v_paid FROM public.app_enrolment_money_rows(ARRAY[v_refund.enrolment_id]) m;
        v_paid := coalesce(v_paid, 0) + v_refund.amount_vnd;
      END IF;
      v_outcome := 'nothing_to_reverse';
      IF v_paid > 0 AND v_refund.amount_vnd > 0 THEN
        v_kind := public.app_commission_enrolment_kind(v_refund.enrolment_id);
        FOR v_s IN
          SELECT l.sales_user_id, pg_catalog.sum(l.base_vnd) AS base_vnd, pg_catalog.sum(l.amount_vnd) AS amount_vnd
            FROM public.commission_line l
            JOIN public.commission_accrual_job j ON j.tenant_id = l.tenant_id AND j.id = l.accrual_job_id
           WHERE l.tenant_id = v_tenant AND l.enrolment_id = v_refund.enrolment_id AND j.seq < v_job.seq
           GROUP BY l.sales_user_id
          HAVING pg_catalog.sum(l.base_vnd) > 0
           ORDER BY l.sales_user_id
        LOOP
          v_base := LEAST(v_s.base_vnd, ((v_s.base_vnd::numeric * v_refund.amount_vnd) / v_paid)::numeric(20, 0));
          v_amount := GREATEST(LEAST(v_s.amount_vnd, ((v_s.amount_vnd::numeric * v_refund.amount_vnd) / v_paid)::numeric(20, 0)), 0);
          INSERT INTO public.commission_line (tenant_id, branch_id, sales_user_id, enrolment_id, kind, refund_id,
                                              accrual_job_id, earned_on, base_vnd, amount_vnd, enrolment_kind)
          VALUES (v_tenant, v_refund.branch_id, v_s.sales_user_id, v_refund.enrolment_id, 'refund', v_refund.id,
                  v_job.id, (coalesce(v_refund.paid_at, pg_catalog.now()) AT TIME ZONE v_tz)::date, -v_base, -v_amount,
                  v_kind)
          ON CONFLICT DO NOTHING;
          v_outcome := 'accrued';
        END LOOP;
      END IF;
    END IF;
  END IF;

  UPDATE public.commission_accrual_job j SET status = 'done', outcome = v_outcome
   WHERE j.tenant_id = v_tenant AND j.id = v_job.id;
  RETURN v_outcome;
END
$$;

DROP FUNCTION IF EXISTS app_commission_preview(uuid, date, uuid, text, bigint, boolean, bigint);
DROP FUNCTION IF EXISTS app_commission_tier_bonus(uuid, date, bigint);
DROP FUNCTION IF EXISTS app_commission_rule_pick(uuid, text, uuid, text, date);
DROP FUNCTION IF EXISTS app_commission_percent_vnd(bigint, integer);

DROP INDEX IF EXISTS "commission_rule_scope_month_key";
DROP INDEX IF EXISTS "commission_rule_tier_month_key";

-- 0056's restricted actions and action list, verbatim (0056 is the migration before this one).
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override')
             THEN 'tuition'
         END $$;

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override'));
