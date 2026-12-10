-- Rollback of 0119_portal_payments (#132). Applied by `pnpm db:rollback` as the owner role.
-- No table, column or audit change to undo (portal receipt downloads are `receipt.downloaded`
-- entries, an action of 0039, and stay). Drops app_portal_receipt_detail, restores 0050's
-- app_portal_student_tuition and app_portal_student_payments verbatim (without the overdue
-- columns and receipt_id) and drops app_portal_tuition_visible.
-- Deploy the previous app first: the #132 code calls these functions and columns.
DROP FUNCTION app_portal_receipt_detail(uuid, uuid);

DROP FUNCTION app_portal_tuition_visible(uuid, uuid);

DROP FUNCTION app_portal_student_tuition(uuid, uuid);
DROP FUNCTION app_portal_student_payments(uuid, uuid);

-- One row per enrolment of the student (every status and branch: the family's history), newest
-- start first: course and branch names, agreed price, released, due, paid, balance, status and the
-- next due instalment (date and open amount).
CREATE FUNCTION app_portal_student_tuition(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (enrolment_id uuid, course_name text, branch_name text, enrolment_status text,
                 start_date date, end_date date, agreed_price_vnd bigint, released_vnd bigint, due_vnd bigint,
                 paid_vnd bigint, balance_vnd bigint, status text, next_due_date date, next_due_vnd bigint)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_ids uuid[];
BEGIN
  IF NOT public.app_portal_tuition_allowed(p_portal_account_id, p_student_id) THEN
    RETURN;
  END IF;
  SELECT coalesce(pg_catalog.array_agg(e.id), '{}'::uuid[]) INTO v_ids
    FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id;
  RETURN QUERY
  SELECT e.id, c.name, b.name, e.status, e.start_date, e.end_date, m.agreed_price_vnd, m.released_vnd, m.due_vnd,
         m.paid_vnd, m.balance_vnd, ts.status, nd.due_date, nd.open_vnd
    FROM public.enrolment e
    JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
    JOIN public.branch b ON b.tenant_id = e.tenant_id AND b.id = e.branch_id
    JOIN public.app_enrolment_money_rows(v_ids) m ON m.enrolment_id = e.id
    JOIN public.app_tuition_status_rows(v_ids) ts ON ts.enrolment_id = e.id
    LEFT JOIN public.app_enrolment_next_due(v_ids) nd ON nd.enrolment_id = e.id
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id
   ORDER BY e.start_date DESC, e.id;
END
$$;
REVOKE ALL ON FUNCTION app_portal_student_tuition(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_portal_student_tuition(uuid, uuid) TO iem_app;

-- Money movements of the student's enrolments, newest first: payments not voided (kind 'payment',
-- with our receipt number, or the file's for an imported payment), approved refunds ('refund'),
-- money carried by a transfer ('transfer_in' / 'transfer_out'). occurred_on = local date of
-- paid_at, or of the transfer.
CREATE FUNCTION app_portal_student_payments(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (entry_id uuid, kind text, enrolment_id uuid, amount_vnd bigint, method text,
                 paid_at timestamptz, occurred_on date, receipt_number text)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tz text;
BEGIN
  IF NOT public.app_portal_tuition_allowed(p_portal_account_id, p_student_id) THEN
    RETURN;
  END IF;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;
  RETURN QUERY
  SELECT x.id, x.kind, x.enrolment_id, x.amount_vnd, x.method, x.paid_at, x.occurred_on, x.receipt_number
    FROM (SELECT p.id, 'payment'::text AS kind, p.enrolment_id, p.amount_vnd, p.method, p.paid_at,
                 (p.paid_at AT TIME ZONE v_tz)::date AS occurred_on,
                 coalesce(r.receipt_number, p.external_receipt_number) AS receipt_number
            FROM public.payment p
            JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
            LEFT JOIN public.receipt r ON r.tenant_id = p.tenant_id AND r.payment_id = p.id
           WHERE p.tenant_id = v_tenant AND e.student_id = p_student_id AND p.voided_at IS NULL
          UNION ALL
          SELECT f.id, 'refund', f.enrolment_id, f.amount_vnd, f.method, f.paid_at,
                 (f.paid_at AT TIME ZONE v_tz)::date, NULL
            FROM public.refund f
            JOIN public.enrolment e ON e.tenant_id = f.tenant_id AND e.id = f.enrolment_id
           WHERE f.tenant_id = v_tenant AND e.student_id = p_student_id AND f.status = 'approved'
             AND f.amount_vnd > 0
          UNION ALL
          SELECT ta.id, 'transfer_' || ta.direction, ta.enrolment_id, ta.amount_vnd, NULL, NULL,
                 (ta.created_at AT TIME ZONE v_tz)::date, NULL
            FROM public.transfer_amount ta
            JOIN public.enrolment e ON e.tenant_id = ta.tenant_id AND e.id = ta.enrolment_id
           WHERE ta.tenant_id = v_tenant AND e.student_id = p_student_id AND ta.amount_vnd > 0) x
   ORDER BY x.occurred_on DESC, x.paid_at DESC NULLS LAST, x.id;
END
$$;
REVOKE ALL ON FUNCTION app_portal_student_payments(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_portal_student_payments(uuid, uuid) TO iem_app;
