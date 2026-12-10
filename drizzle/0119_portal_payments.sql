-- ===== #132 hand-written migration =============================================================
-- Portal payments page (issue #132, defaults rows 31 and 121, ADR 0006 §2 portal variants,
-- ADR 0012). No table, column or CHECK change: the Drizzle snapshot is 0118's. The portal tuition
-- readers of 0050 (#114) gain what the page needs, and a parent or student can download a receipt:
--
--   1. app_portal_tuition_visible(account, student): the rule the readers apply (own eligible
--      child; a student account only while portal.students_see_payments is on), for the app, so
--      the page, its navigation entry and the receipt route answer 404 by the same rule. A
--      definer wrapper of the internal app_portal_tuition_allowed (which stays internal).
--   2. app_portal_student_tuition: + overdue_vnd, overdue_since, days_overdue (the staff figures
--      of app_tuition_overdue as of the center's today; 0 / NULL when not overdue).
--   3. app_portal_student_payments: + receipt_id (our receipt of a payment; NULL for an imported
--      payment, which shows only the file's receipt number, and for refunds and transfers).
--   4. app_portal_receipt_detail(account, receipt): the row app_receipt_detail returns to staff,
--      for the account's own child only, never for a voided payment, without staff names or the
--      void reason (row 121). The download writes `receipt.downloaded` (existing action, actor
--      anonymous, metadata source "portal" and the account id): no audit CHECK change.
--
-- All three readers are SECURITY DEFINER, STABLE, anonymous actor of a tenant only (42501
-- otherwise, from app_portal_account_student_ids), and read through the owner-role tuition
-- policies of 0050 (`restricted_tuition_owner_select`, `*_portal_read`). The app role gains nothing.

-- ===== 1. The visibility rule for the app =====================================================
-- Anonymous actor of a tenant only (42501 otherwise, from app_portal_account_student_ids). Reads
-- portal_account, portal_account_student and tenant_setting; no tuition row, no personal data.
CREATE FUNCTION app_portal_tuition_visible(p_portal_account_id uuid, p_student_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  RETURN public.app_portal_tuition_allowed(p_portal_account_id, p_student_id);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_tuition_visible(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_tuition_visible(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 2. Tuition per enrolment, with the overdue figures =====================================
-- Return type changes: dropped and created again (same arguments; no other function calls it).
DROP FUNCTION app_portal_student_tuition(uuid, uuid);
--> statement-breakpoint
-- One row per enrolment of the student (every status and branch: the family's history), newest
-- start first: course and branch names, agreed price, released, due, paid, balance, status, the
-- next due instalment (date and open amount) and, for an active enrolment with instalments past
-- due + payments.overdue_grace_days, the overdue amount, the oldest such due date and the days
-- since (the staff figures: app_tuition_overdue_rows as of the center's today).
CREATE FUNCTION app_portal_student_tuition(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (enrolment_id uuid, course_name text, branch_name text, enrolment_status text,
                 start_date date, end_date date, agreed_price_vnd bigint, released_vnd bigint, due_vnd bigint,
                 paid_vnd bigint, balance_vnd bigint, status text, next_due_date date, next_due_vnd bigint,
                 overdue_vnd bigint, overdue_since date, days_overdue integer)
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
         m.paid_vnd, m.balance_vnd, ts.status, nd.due_date, nd.open_vnd,
         coalesce(o.overdue_vnd, 0)::bigint, o.overdue_since, o.days_overdue
    FROM public.enrolment e
    JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
    JOIN public.branch b ON b.tenant_id = e.tenant_id AND b.id = e.branch_id
    JOIN public.app_enrolment_money_rows(v_ids) m ON m.enrolment_id = e.id
    JOIN public.app_tuition_status_rows(v_ids) ts ON ts.enrolment_id = e.id
    LEFT JOIN public.app_enrolment_next_due(v_ids) nd ON nd.enrolment_id = e.id
    LEFT JOIN public.app_tuition_overdue_rows(v_ids, NULL::date) o ON o.enrolment_id = e.id
   WHERE e.tenant_id = v_tenant AND e.student_id = p_student_id
   ORDER BY e.start_date DESC, e.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_tuition(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_tuition(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 3. Money movements, with the receipt to download =======================================
DROP FUNCTION app_portal_student_payments(uuid, uuid);
--> statement-breakpoint
-- Money movements of the student's enrolments, newest first: payments not voided (kind 'payment',
-- with our receipt number and id, or the file's number and no id for an imported payment),
-- approved refunds ('refund'), money carried by a transfer ('transfer_in' / 'transfer_out').
-- occurred_on = local date of paid_at, or of the transfer. As 0050 plus receipt_id.
CREATE FUNCTION app_portal_student_payments(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (entry_id uuid, kind text, enrolment_id uuid, amount_vnd bigint, method text,
                 paid_at timestamptz, occurred_on date, receipt_number text, receipt_id uuid)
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
  SELECT x.id, x.kind, x.enrolment_id, x.amount_vnd, x.method, x.paid_at, x.occurred_on, x.receipt_number,
         x.receipt_id
    FROM (SELECT p.id, 'payment'::text AS kind, p.enrolment_id, p.amount_vnd, p.method, p.paid_at,
                 (p.paid_at AT TIME ZONE v_tz)::date AS occurred_on,
                 coalesce(r.receipt_number, p.external_receipt_number) AS receipt_number,
                 r.id AS receipt_id
            FROM public.payment p
            JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
            LEFT JOIN public.receipt r ON r.tenant_id = p.tenant_id AND r.payment_id = p.id
           WHERE p.tenant_id = v_tenant AND e.student_id = p_student_id AND p.voided_at IS NULL
          UNION ALL
          SELECT f.id, 'refund', f.enrolment_id, f.amount_vnd, f.method, f.paid_at,
                 (f.paid_at AT TIME ZONE v_tz)::date, NULL, NULL::uuid
            FROM public.refund f
            JOIN public.enrolment e ON e.tenant_id = f.tenant_id AND e.id = f.enrolment_id
           WHERE f.tenant_id = v_tenant AND e.student_id = p_student_id AND f.status = 'approved'
             AND f.amount_vnd > 0
          UNION ALL
          SELECT ta.id, 'transfer_' || ta.direction, ta.enrolment_id, ta.amount_vnd, NULL, NULL,
                 (ta.created_at AT TIME ZONE v_tz)::date, NULL, NULL::uuid
            FROM public.transfer_amount ta
            JOIN public.enrolment e ON e.tenant_id = ta.tenant_id AND e.id = ta.enrolment_id
           WHERE ta.tenant_id = v_tenant AND e.student_id = p_student_id AND ta.amount_vnd > 0) x
   ORDER BY x.occurred_on DESC, x.paid_at DESC NULLS LAST, x.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_payments(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_payments(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 4. One receipt for the portal PDF (#132 AC2, ADR 0012) =================================
-- The columns of app_receipt_detail (0039), so the PDF renders the staff layout from one row
-- shape. Zero rows unless the receipt is the tenant's, its payment is not voided (a voided payment
-- is not in the portal's list either), and its student is one of the account's own children the
-- account may see tuition for (app_portal_tuition_allowed). Always NULL here: recorded_by,
-- recorded_by_name, void_reason, voided_by_name (no staff names or reasons, row 121), voided_at.
-- Balance as at issue: the same derivation as app_receipt_detail.
CREATE FUNCTION app_portal_receipt_detail(p_portal_account_id uuid, p_receipt_id uuid)
  RETURNS TABLE (receipt_id uuid, receipt_number text, issued_at timestamptz,
                 tenant_name text, tenant_logo_url text, tenant_primary_color text, time_zone text,
                 branch_id uuid, branch_code text, branch_name text, branch_address text,
                 payment_id uuid, amount_vnd bigint, method text, paid_at timestamptz,
                 recorded_by uuid, recorded_by_name text,
                 enrolment_id uuid, student_id uuid, student_code text, student_name text,
                 course_id uuid, course_name text, course_level text,
                 agreed_price_vnd bigint, paid_total_vnd bigint, balance_vnd bigint,
                 voided_at timestamptz, void_reason text, voided_by_name text)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
  v_student uuid;
BEGIN
  IF p_receipt_id IS NULL THEN
    RETURN;
  END IF;
  SELECT e.student_id INTO v_student
    FROM public.receipt r
    JOIN public.payment p ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
    JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
   WHERE r.tenant_id = v_tenant AND r.id = p_receipt_id AND p.voided_at IS NULL;
  IF v_student IS NULL OR NOT v_student = ANY (v_ids)
     OR NOT public.app_portal_tuition_allowed(p_portal_account_id, v_student) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT r.id, r.receipt_number, r.issued_at,
         t.name, t.logo_url, t.primary_color, t.time_zone,
         b.id, b.code, b.name, b.address,
         p.id, p.amount_vnd, p.method, p.paid_at,
         NULL::uuid, NULL::text,
         e.id, s.id, s.student_code, s.full_name,
         c.id, c.name, c.level,
         pr.agreed_price_vnd, pd.paid, pr.agreed_price_vnd - pd.paid,
         NULL::timestamptz, NULL::text, NULL::text
    FROM public.receipt r
    JOIN public.payment p ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
    JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
    JOIN public.student s ON s.tenant_id = e.tenant_id AND s.id = e.student_id
    JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
    JOIN public.branch b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
    JOIN public.tenant t ON t.id = r.tenant_id
    LEFT JOIN LATERAL (SELECT ep.agreed_price_vnd
                         FROM public.enrolment_price ep
                        WHERE ep.tenant_id = e.tenant_id AND ep.enrolment_id = e.id
                          AND ep.created_at <= p.created_at
                        ORDER BY ep.revision DESC
                        LIMIT 1) pr ON true
    CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.sum(q.amount_vnd), 0)::bigint AS paid
                          FROM public.payment q
                         WHERE q.tenant_id = p.tenant_id AND q.enrolment_id = p.enrolment_id
                           AND q.created_at <= p.created_at
                           AND (q.id = p.id OR q.voided_at IS NULL OR q.voided_at > p.created_at)) pd
   WHERE r.tenant_id = v_tenant AND r.id = p_receipt_id AND p.voided_at IS NULL
     AND e.student_id = v_student;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_receipt_detail(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_receipt_detail(uuid, uuid) TO iem_app;
