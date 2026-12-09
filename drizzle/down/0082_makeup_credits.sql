-- Rollback of 0082_makeup_credits (#125). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a make-up credit entry (makeup_credit.*) or a credit is
-- `cancelled` (0063's status check cannot hold it): student-care and audit history is never
-- deleted or rewritten by a rollback (export and remove them by hand, an owner decision, first).
-- makeup_credit_withheld rows do not block: each decision is also a makeup_credit.withheld audit
-- entry (which does block), so on a database without entries they are only the seed's or a
-- test's. Then drops app_makeup_credit_sync_marks, app_makeup_credit_expire_due, the settings
-- readers, app_makeup_credit_expires_at and makeup_credit_withheld (with its rows, policies and
-- trigger);
-- restores verbatim from 0063 app_makeup_credit_transition_ok, makeup_credit_guard,
-- attendance_makeup_credit_guard, the status check and the unique key on (tenant, enrolment,
-- missed session); drops makeup_credit.cancelled_at, its check and the expiry index; and restores
-- 0079's app_audit_action_category and audit action list verbatim. Credits created by 0082's
-- definer stay (they are valid 0063 rows). Deploy the previous app first: saveAttendance calls
-- app_makeup_credit_sync_marks.
-- FORCE RLS applies to the owner too; lifted for the check only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "makeup_credit" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" LIKE 'makeup\_credit.%') THEN
    RAISE EXCEPTION 'audit_log has make-up credit entries; remove them by hand before rolling back 0082';
  END IF;
  IF EXISTS (SELECT 1 FROM "makeup_credit" WHERE "status" = 'cancelled') THEN
    RAISE EXCEPTION 'cancelled make-up credits exist; export and remove them by hand before rolling back 0082';
  END IF;
END $$;
ALTER TABLE "makeup_credit" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION app_makeup_credit_sync_marks(uuid, uuid[]);
DROP FUNCTION app_makeup_credit_expire_due();
DROP FUNCTION app_makeup_credit_expires_at(uuid);
DROP FUNCTION app_makeup_credit_for_excused();
DROP FUNCTION app_makeup_credit_valid_days();
DROP FUNCTION app_makeup_max_credits_held();
DROP TABLE makeup_credit_withheld;

-- 0063's functions, verbatim.
CREATE OR REPLACE FUNCTION app_makeup_credit_transition_ok(p_from text, p_to text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce((p_from, p_to) IN (('available', 'scheduled'), ('available', 'expired'),
                                           ('scheduled', 'used'), ('scheduled', 'available'),
                                           ('scheduled', 'expired'), ('scheduled', 'scheduled'),
                                           ('available', 'available')), false) $$;

CREATE OR REPLACE FUNCTION makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
BEGIN
  IF NEW.expires_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.expires_at IS DISTINCT FROM OLD.expires_at)
     AND EXISTS (SELECT 1 FROM public.class_session s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.missed_class_session_id
                    AND NEW.expires_at < s.starts_at) THEN
    RAISE EXCEPTION 'a make-up credit does not expire before the session it makes up for'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_expires_before_session';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'available' THEN
      RAISE EXCEPTION 'a make-up credit starts available'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_initial_status';
    END IF;
    IF NEW.kind = 'exception' THEN
      IF NOT v_manager THEN
        RAISE EXCEPTION 'the owner or a branch manager grants a make-up credit as an exception'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_exception_role';
      END IF;
      NEW.granted_by := public.app_current_user_id();
    ELSE
      NEW.granted_by := NULL;
    END IF;
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.used_at := NULL;
    NEW.expired_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.missed_class_session_id, NEW.kind,
      NEW.exception_reason, NEW.granted_by, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.missed_class_session_id,
                       OLD.kind, OLD.exception_reason, OLD.granted_by, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a make-up credit keeps its enrolment and missed session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_immutable';
  END IF;
  IF OLD.status IN ('used', 'expired') THEN
    RAISE EXCEPTION 'a used or expired make-up credit does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_final';
  END IF;
  IF NOT public.app_makeup_credit_transition_ok(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'a make-up credit cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_transition';
  END IF;
  IF NEW.status IN ('used', 'expired') AND NOT (v_system OR v_definer OR v_manager) THEN
    RAISE EXCEPTION 'credits are marked used or expired by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (v_definer OR v_manager) THEN
    RAISE EXCEPTION 'the owner or a branch manager changes a credit''s expiry'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;

  IF NEW.status = 'expired' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.expired_at := pg_catalog.now();
  ELSIF NEW.status = 'available' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
  ELSIF NEW.status = 'used' THEN
    NEW.scheduled_class_session_id := OLD.scheduled_class_session_id;
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
    NEW.used_at := pg_catalog.now();
  ELSIF NEW.scheduled_class_session_id IS DISTINCT FROM OLD.scheduled_class_session_id OR OLD.status <> 'scheduled' THEN
    IF NEW.scheduled_class_session_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.class_session s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.scheduled_class_session_id AND s.status = 'cancelled') THEN
      RAISE EXCEPTION 'a make-up is not scheduled into a cancelled session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_session_cancelled';
    END IF;
    NEW.scheduled_at := pg_catalog.now();
    NEW.scheduled_by := public.app_current_user_id();
  ELSE
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
  END IF;
  IF NEW.status <> 'used' THEN
    NEW.used_at := NULL;
  END IF;
  IF NEW.status <> 'expired' THEN
    NEW.expired_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION attendance_makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  -- pg_trigger_depth() > 1 stands in for "a cascade from the tenant's deletion", today the only
  -- way a nested statement deletes attendance (the cascading foreign keys onto attendance are the
  -- tenant's). A future trigger that deletes attendance (itself or through a function it calls)
  -- would also run at depth > 1 and bypass this check: such a change must test for the cascade
  -- explicitly instead.
  IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'makeup_mark:' || OLD.tenant_id::text || ':' || OLD.class_session_id::text || ':' || OLD.student_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.makeup_credit m
              WHERE m.tenant_id = OLD.tenant_id AND m.missed_class_session_id = OLD.class_session_id
                AND m.student_id = OLD.student_id AND m.status IN ('available', 'scheduled', 'used')) THEN
    RAISE EXCEPTION 'this mark has a make-up credit; expire the credit before changing the mark'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_makeup_credit';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

DROP INDEX makeup_credit_tenant_available_expires_idx;
DROP INDEX makeup_credit_tenant_enrolment_session_live_key;
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_tenant_enrolment_session_key" UNIQUE("tenant_id","enrolment_id","missed_class_session_id");
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_cancelled_check";
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_status_check";
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_status_check" CHECK ("makeup_credit"."status" in ('available', 'scheduled', 'used', 'expired'));
ALTER TABLE "makeup_credit" DROP COLUMN "cancelled_at";

-- 0079's category function, verbatim.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'student_report.list_viewed', 'student_report.exported')
             THEN 'tuition'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;

-- 0079's action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted'));
