-- Rollback of 0083_commission_kind_tiebreak (#290). Applied by `pnpm db:rollback` as the owner role.
-- No precondition: restores 0055's app_commission_enrolment_kind verbatim, the latest earlier
-- definition (no migration from 0056 to 0082 redefines it): order by start_date, created_at, id;
-- the random id decides between enrolments saved in one transaction again.
-- Commission lines stamped while 0083 was in place keep their kind (lines are never edited).
-- CREATE OR REPLACE keeps the function's grants (EXECUTE revoked from PUBLIC by 0055).
CREATE OR REPLACE FUNCTION app_commission_enrolment_kind(p_enrolment_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM public.enrolment e
             JOIN public.enrolment o ON o.tenant_id = e.tenant_id AND o.student_id = e.student_id AND o.id <> e.id
            WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_enrolment_id
              AND o.status <> 'cancelled'
              AND (o.start_date, o.created_at, o.id) < (e.start_date, e.created_at, e.id)
              AND NOT EXISTS (SELECT 1 FROM public.transfer t
                               WHERE t.tenant_id = e.tenant_id AND t.to_enrolment_id = e.id
                                 AND t.from_enrolment_id = o.id))
         THEN 'renewal' ELSE 'new' END
$$;
