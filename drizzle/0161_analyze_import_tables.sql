-- Planner statistics after a large import (issue #534, slice A; docs/runbooks/overview-load-time.md).
-- Journal idx 127 (`when` 1797760000000), tag 0161_analyze_import_tables, after
-- 0160_earned_months_sessions_once (#501, idx 126; snapshot chained after 0160's).
--
-- app_analyze_import_tables(): ANALYZE of the tables an import commit writes. The app role cannot
-- do it itself: ANALYZE needs the table's owner (PostgreSQL 16 has no MAINTAIN privilege), and a
-- refusal is only a WARNING ("permission denied to analyze, skipping it"), never an error. So this
-- function is SECURITY DEFINER, owned by the owner role. It takes no argument (fixed table list, no
-- dynamic SQL), reads and returns no row, and only an office role that may import can run it.
-- SKIP_LOCKED: a table that autovacuum or another import is working on is skipped, not waited for.
-- Call it in its own transaction after the import has committed: the locks it takes (they block
-- vacuum, analyze and DDL, not reads or writes) are kept until the transaction ends.
--
-- Function only: no table, column, index or policy changes.
-- Rollback: drizzle/down/0161_analyze_import_tables.sql drops it (reversible, no data involved; the
-- app logs the missing function and the import is not affected).
CREATE FUNCTION app_analyze_import_tables() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF public.app_current_tenant_id() IS NULL
     OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_see_student_records() THEN
    RAISE EXCEPTION 'import statistics are refreshed by a role that imports only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'analyze_import_tables_role';
  END IF;
  ANALYZE (SKIP_LOCKED) public.student, public.guardian, public.student_guardian,
    public.enrolment, public.enrolment_price, public.payment, public.payment_schedule,
    public.lead, public.syllabus_lesson, public.import_row;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_analyze_import_tables() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_analyze_import_tables() TO iem_app;
