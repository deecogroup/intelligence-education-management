-- Rollback of 0035_payment_schedule_edit. Applied by `pnpm db:rollback` as the owner role.
-- Restores 0032's app_record_payment and payment_schedule_guard, the app's INSERT and status
-- UPDATE on payment_schedule, 0034's app_audit_action_category and the 0034 list of audit
-- actions (= 0032's), and drops the three schedule functions. Instalment rows edited in place
-- stay valid 0032 rows (no data change). Refuses while audit_log holds payment_schedule.changed
-- entries: audit history is never deleted by a rollback, so they must be exported and removed
-- by hand (an owner decision) first. FORCE RLS applies to the owner too; lifted for the check.
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'payment_schedule.changed') THEN
    RAISE EXCEPTION 'audit_log has payment_schedule.changed entries; remove them by hand before rolling back 0035';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_replace_payment_schedule(uuid, text, jsonb);
DROP FUNCTION IF EXISTS app_payment_schedule_status(uuid[]);
DROP FUNCTION IF EXISTS app_payment_schedule_stamp(uuid);

-- 0032's app_record_payment, verbatim.
CREATE OR REPLACE FUNCTION app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text,
                                   p_paid_at timestamptz, p_payment_schedule_id uuid,
                                   p_idempotency_key uuid)
  RETURNS TABLE (payment_id uuid, receipt_id uuid, receipt_number text, branch_id uuid, replayed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid := public.app_current_user_id();
  v_role text := public.app_current_role();
  v_existing public.payment%ROWTYPE;
  v_branch uuid;
  v_schedule_status text;
  v_now timestamptz := pg_catalog.now();
  v_payment uuid;
  v_receipt uuid;
  v_number text;
  v_attempt integer;
  v_constraint text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'payments are recorded by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;
  IF p_enrolment_id IS NULL OR p_amount_vnd IS NULL OR p_method IS NULL OR p_paid_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'enrolment, amount, method, paid at and idempotency key are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_amount_vnd NOT BETWEEN 1 AND 999999999999 THEN
    RAISE EXCEPTION 'the amount must be 1 to 999 999 999 999 VND'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_amount_vnd_check';
  END IF;

  SELECT * INTO v_existing FROM public.payment p
   WHERE p.tenant_id = v_tenant AND p.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF (v_existing.enrolment_id, v_existing.amount_vnd, v_existing.method, v_existing.paid_at,
        v_existing.payment_schedule_id, v_existing.recorded_by)
       IS NOT DISTINCT FROM (p_enrolment_id, p_amount_vnd, p_method, p_paid_at, p_payment_schedule_id, v_user) THEN
      RETURN QUERY SELECT v_existing.id, r.id, r.receipt_number, v_existing.branch_id, true
                     FROM public.receipt r
                    WHERE r.tenant_id = v_tenant AND r.payment_id = v_existing.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'this idempotency key was used for another payment'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'payment_idempotency_mismatch';
  END IF;

  SELECT e.branch_id INTO v_branch FROM public.enrolment e
   WHERE e.tenant_id = v_tenant AND e.id = p_enrolment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the enrolment of a payment must exist in the caller''s branches'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_enrolment_fk';
  END IF;
  IF NOT public.app_can_write_tuition(v_branch)
     OR NOT (v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                                           ARRAY['owner', 'branch_manager', 'accountant', 'sales']))) THEN
    RAISE EXCEPTION 'this role may not record payments at this branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_record_role';
  END IF;
  IF p_payment_schedule_id IS NOT NULL THEN
    SELECT s.status INTO v_schedule_status FROM public.payment_schedule s
     WHERE s.tenant_id = v_tenant AND s.id = p_payment_schedule_id AND s.enrolment_id = p_enrolment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the instalment must belong to the payment''s enrolment'
        USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'payment_schedule_fk';
    END IF;
    IF v_schedule_status <> 'due' THEN
      RAISE EXCEPTION 'the instalment was cancelled'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_cancelled';
    END IF;
  END IF;

  INSERT INTO public.payment (tenant_id, branch_id, enrolment_id, payment_schedule_id, amount_vnd,
                              method, paid_at, recorded_by, idempotency_key)
    VALUES (v_tenant, v_branch, p_enrolment_id, p_payment_schedule_id, p_amount_vnd,
            p_method, p_paid_at, v_user, p_idempotency_key)
    RETURNING id INTO v_payment;
  FOR v_attempt IN 1..1000 LOOP
    v_number := public.app_receipt_number(v_branch, v_now);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.receipt r
                           WHERE r.tenant_id = v_tenant AND r.receipt_number = v_number);
    BEGIN
      INSERT INTO public.receipt (tenant_id, branch_id, payment_id, receipt_number, issued_at)
        VALUES (v_tenant, v_branch, v_payment, v_number, v_now)
        RETURNING id INTO v_receipt;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'receipt_tenant_receipt_number_key' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  IF v_receipt IS NULL THEN
    RAISE EXCEPTION 'no free receipt number after 1000 attempts; change the receipt number format'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'receipt_tenant_receipt_number_key';
  END IF;
  INSERT INTO public.commission_accrual_job (tenant_id, branch_id, payment_id, event)
    VALUES (v_tenant, v_branch, v_payment, 'payment_recorded');
  RETURN QUERY SELECT v_payment, v_receipt, v_number, v_branch, false;
END
$$;

-- 0032's payment_schedule_guard, verbatim.
CREATE OR REPLACE FUNCTION payment_schedule_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'due' THEN
      RAISE EXCEPTION 'a new instalment is due'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_status_transition';
    END IF;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.sequence, NEW.due_date,
      NEW.amount_vnd, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.sequence, OLD.due_date,
      OLD.amount_vnd, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'an instalment''s amount, date and sequence never change; cancel it and add a new plan'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'due' AND NEW.status = 'cancelled') THEN
    RAISE EXCEPTION 'an instalment only moves from due to cancelled'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_schedule_status_transition';
  END IF;
  RETURN NEW;
END
$$;

GRANT INSERT ON payment_schedule TO iem_app;
GRANT UPDATE (status, version, updated_at) ON payment_schedule TO iem_app;

-- 0034's app_audit_action_category.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided')
             THEN 'tuition'
         END $$;

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided'));
