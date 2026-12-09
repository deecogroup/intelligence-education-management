-- ===== #290 hand-written ========================================================================
-- Commission new/renewal tie-break (issue #290, found in the PR #289 review; defaults row 140).
-- Function-only: no table, column or index changes, so the snapshot (meta/0080_snapshot.json) is
-- 0077's with a new id. Journal idx 67 (`when` 1796780000000), after 0077_student_leaving.
-- Rollback: drizzle/down/0080_commission_kind_tiebreak.sql (restores 0055's definition verbatim;
-- no precondition). architecture.md §4 "Migrated: commission new/renewal tie-break".
--
-- The problem: 0055's rule orders a student's enrolments by (start_date, created_at, id). Two
-- enrolments saved in one transaction share created_at (now() is the transaction's start), so the
-- random uuid decided which one was "earlier": the enrolment paid first could be stamped renewal
-- and the other new, depending on the ids.
--
-- The rule now ("earlier" for row 140, total and stable):
--   1. start date;
--   2. then when the enrolment was saved (created_at), as before;
--   3. then when its first payment was recorded (payment.created_at, set by payment_guard; voided
--      and imported payments included, so the order never changes once a payment exists; an
--      enrolment with no payment yet comes after every paid one);
--   4. then id, only for enrolments saved and first paid in the same transactions.
-- Stable for the accrual: a line is stamped when its enrolment has a payment. A same-day sibling
-- with no payment at that moment gets its first payment later (a later created_at), so it ranks
-- after then and afterwards; one already paid ranks as it did. So of two enrolments saved together,
-- the one paid first is new and the other renewal, whichever order the job sees them in.
-- Known limit (as architecture.md §4 for the accrual seq): payment.created_at is the transaction's
-- start, so two payments recorded concurrently can commit in the other order; then both lines may
-- be stamped new. Accepted: payments on two enrolments of one student are recorded by people.
--
-- The same order is used by the students report's "returning" kind (src/features/student-reports/
-- service.ts, row 181), which reads as the signed-in user. The renewal list (0063, row 158) keeps
-- (start_date, created_at, id): it links a later enrolment to one that is finishing, before any
-- payment, so payments do not belong in its order.
--
-- No backfill. commission_line rows are append-only (commission_line_guard, 0055 and 0072) and the kind
-- chose the rule and therefore the amount, so changing the kind of a stamped line alone would
-- leave its amount from the other rule; correcting it means reversing and re-accruing, an owner
-- decision. Only lines whose enrolment shared start_date and created_at with a sibling can differ
-- (architecture.md §4 gives the query that lists them).
CREATE OR REPLACE FUNCTION app_commission_enrolment_kind(p_enrolment_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM public.enrolment e
             JOIN public.enrolment o ON o.tenant_id = e.tenant_id AND o.student_id = e.student_id AND o.id <> e.id
            CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.min(p.created_at), 'infinity'::timestamptz) AS at
                                  FROM public.payment p
                                 WHERE p.tenant_id = e.tenant_id AND p.enrolment_id = e.id) ep
            CROSS JOIN LATERAL (SELECT coalesce(pg_catalog.min(p.created_at), 'infinity'::timestamptz) AS at
                                  FROM public.payment p
                                 WHERE p.tenant_id = o.tenant_id AND p.enrolment_id = o.id) op
            WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_enrolment_id
              AND o.status <> 'cancelled'
              AND (o.start_date, o.created_at, op.at, o.id) < (e.start_date, e.created_at, ep.at, e.id)
              AND NOT EXISTS (SELECT 1 FROM public.transfer t
                               WHERE t.tenant_id = e.tenant_id AND t.to_enrolment_id = e.id
                                 AND t.from_enrolment_id = o.id))
         THEN 'renewal' ELSE 'new' END
$$;
