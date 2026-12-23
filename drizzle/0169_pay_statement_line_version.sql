-- ===== #317 =======================================================================================
-- Every insert or delete of pay statement lines raises the statement's version in the database
-- (follow-up of #143; architecture.md section 4 "Migrated: pay statement line version (#317)"). Tag
-- 0169_pay_statement_line_version, after 0167_enrolment_end_date_writes (#570); 0168 is the number
-- of the open #399 branch.
-- No generated part: src/db/schema.ts changes in comments only (snapshot 0169_snapshot.json is the
-- previous one with a new id, chained after it).
--
-- Until now the writers raised the version themselves (addPayAdjustment, removePayAdjustment,
-- app_pay_build_statements). A line added or removed by anything else (iem_app has INSERT and DELETE
-- on pay_statement_line) left the version as it was, so app_pay_approve_statements accepted a version
-- the approver had read with other lines and another total. Lines are never updated (0087).
--
-- One statement-level trigger per event raises pay_statement.version by one for each statement whose
-- lines the SQL statement inserted or deleted, however many lines. A new part with its first lines is
-- therefore at version 2, a rebuild raises it once for the lines removed, once for the lines added and
-- once itself (0093, unchanged: a rebuild that touches no line still raises it). Callers read the
-- version back, they never compute it.
--
-- INVOKER: whoever may insert or delete a line (app_can_write_pay at the branch) may update the
-- statement's version (same rule, 0087). The update runs pay_statement_guard, so a line change on an
-- approved statement is refused here too (pay_statement_locked).
-- A cascade (a discarded draft's lines, tenant offboarding) is not counted, as in
-- pay_statement_line_guard: the statement is going away as well.
--
-- Locks: pay_statement_line_guard takes the statement FOR SHARE for each line, then this update
-- takes it for writing. Writers of lines lock the statement FOR UPDATE first (0093, 0097 and the
-- services do, or created it themselves); two writers that do not may deadlock on the same statement,
-- and PostgreSQL then refuses one of them (40P01): nothing is lost or half written.
--
-- Rollback: drizzle/down/0169_pay_statement_line_version.sql. Never refuses (no data; versions stay).
CREATE FUNCTION pay_statement_line_bump_version() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF pg_catalog.pg_trigger_depth() > 1 THEN
    RETURN NULL;
  END IF;
  UPDATE public.pay_statement s SET version = s.version + 1
    FROM (SELECT DISTINCT c.tenant_id, c.statement_id FROM changed_lines c) x
   WHERE s.tenant_id = x.tenant_id AND s.id = x.statement_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pay_statement_line_bump_version() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER pay_statement_line_insert_version AFTER INSERT ON pay_statement_line
  REFERENCING NEW TABLE AS changed_lines
  FOR EACH STATEMENT EXECUTE FUNCTION pay_statement_line_bump_version();
--> statement-breakpoint
CREATE TRIGGER pay_statement_line_delete_version AFTER DELETE ON pay_statement_line
  REFERENCING OLD TABLE AS changed_lines
  FOR EACH STATEMENT EXECUTE FUNCTION pay_statement_line_bump_version();
