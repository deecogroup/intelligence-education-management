-- Rollback of 0044_tuition_ledger. Applied by `pnpm db:rollback` as the owner role.
-- Drops the ledger functions and app_enrolment_next_due, restores 0032's app_tuition_status and
-- 0038's app_payment_allocation (same results; they read the tables themselves again), drops the
-- two internal readers, restores 0008's app_current_actor_type (same result, not inlinable),
-- 0039's app_audit_action_category and the 0041 list of audit actions, unchanged by 0042 and 0043 (no data change). Refuses while audit_log holds ledger.exported entries: audit history is never
-- deleted by a rollback, so they must be exported and removed by hand (an owner decision) first.
-- FORCE RLS applies to the owner too; lifted for the check.
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'ledger.exported') THEN
    RAISE EXCEPTION 'audit_log has ledger.exported entries; remove them by hand before rolling back 0044';
  END IF;
END $$;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_tuition_ledger(uuid[], text[], text[], uuid, uuid, date, date, text, uuid, uuid, integer);
DROP FUNCTION IF EXISTS app_tuition_ledger_totals(uuid[], text[], text[], uuid, uuid, date, date);
DROP FUNCTION IF EXISTS app_tuition_ledger_rows(uuid[], text[], text[], uuid, uuid, date, date);
DROP FUNCTION IF EXISTS app_enrolment_next_due(uuid[]);

-- 0032's app_tuition_status, verbatim (grants are kept by CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app_tuition_status(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, agreed_price_vnd bigint, paid_vnd bigint,
                 balance_vnd bigint, status text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT e.id, e.branch_id, pr.agreed_price_vnd, pd.paid, pr.agreed_price_vnd - pd.paid,
         CASE WHEN pr.agreed_price_vnd IS NULL THEN 'no_price'
              WHEN pd.paid >= pr.agreed_price_vnd THEN 'paid'
              WHEN pd.paid > 0 THEN 'partly_paid'
              ELSE 'unpaid' END
    FROM public.enrolment e
    LEFT JOIN LATERAL (SELECT ep.agreed_price_vnd FROM public.enrolment_price ep
                        WHERE ep.tenant_id = e.tenant_id AND ep.enrolment_id = e.id
                        ORDER BY ep.revision DESC LIMIT 1) pr ON true
    CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.sum(p.amount_vnd), 0)::bigint AS paid
                          FROM public.payment p
                         WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id
                           AND p.voided_at IS NULL) pd
   WHERE e.tenant_id = public.app_current_tenant_id()
     AND e.id = ANY (p_enrolment_ids)
     AND public.app_can_read_tuition(e.branch_id)
   ORDER BY e.id;
END
$$;

-- 0038's app_payment_allocation, verbatim.
CREATE OR REPLACE FUNCTION app_payment_allocation(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, payment_schedule_id uuid, sequence smallint, due_date date,
                 amount_vnd bigint, paid_vnd bigint, status text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT a.enrolment_id, a.id, a.sequence, a.due_date, a.amount_vnd, a.paid,
         CASE WHEN a.paid >= a.amount_vnd THEN 'paid'
              WHEN a.paid > 0 THEN 'partly_paid'
              ELSE 'unpaid' END
    FROM (SELECT s.enrolment_id, s.id, s.sequence, s.due_date, s.amount_vnd,
                 public.app_payment_allocated(pd.paid::bigint, coalesce(pg_catalog.sum(s.amount_vnd) OVER (
                                     PARTITION BY s.enrolment_id ORDER BY s.sequence, s.id
                                     ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::bigint,
                                   s.amount_vnd) AS paid
            FROM public.enrolment e
            JOIN public.payment_schedule s
              ON s.tenant_id = e.tenant_id AND s.enrolment_id = e.id AND s.status = 'due'
            CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.sum(p.amount_vnd), 0) AS paid
                                  FROM public.payment p
                                 WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id
                                   AND p.voided_at IS NULL) pd
           WHERE e.tenant_id = public.app_current_tenant_id()
             AND e.id = ANY (p_enrolment_ids)
             AND public.app_can_read_tuition(e.branch_id)) a
   ORDER BY a.enrolment_id, a.sequence;
END
$$;

DROP FUNCTION IF EXISTS app_tuition_status_rows(uuid[]);
DROP FUNCTION IF EXISTS app_payment_allocation_rows(uuid[]);

-- 0008's app_current_actor_type, verbatim.
CREATE OR REPLACE FUNCTION app_current_actor_type() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN s.a = 'user'
                AND public.app_current_user_id() IS NOT NULL AND public.app_current_role() IS NOT NULL
             THEN s.a
           WHEN s.a = 'anonymous'
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
                AND cardinality(public.app_current_branch_ids()) = 0
             THEN s.a
           WHEN s.a IN ('system', 'platform')
                AND public.app_current_user_id() IS NULL AND public.app_current_role() IS NULL
             THEN s.a
         END
        FROM (SELECT nullif(current_setting('app.actor_type', true), '') AS a) s $$;

-- 0039's app_audit_action_category.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded')
             THEN 'tuition'
         END $$;

ALTER TABLE "audit_log" DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded'));
