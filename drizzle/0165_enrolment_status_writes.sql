-- ===== #429 =======================================================================================
-- enrolment.status is changed by database functions only (follow-up of #417; defaults row 320;
-- architecture.md section 4 "Migrated: enrolment status writes (#429)"). Journal idx 131 (`when`
-- 1798080000000), tag 0165_enrolment_status_writes, after 0164_cancel_closure_link (#369, idx 130).
-- No generated part: src/db/schema.ts does not change (snapshot 0165_snapshot.json is 0164's with a
-- new id, chained after it).
--
--   1. app_enrolment_end_manual: ends an enrolment by hand, or corrects how an ended one ended
--      (finished <-> cancelled). The write is the UPDATE the app role could run itself until now, with
--      the same rights: the owner, a branch manager, an accountant or sales, at their own branches
--      (0004's tenant_branch_isolation and restricted_student_records_update have no TO clause and row
--      security is FORCED, so they also bind this function's owner; the WHERE clause repeats them).
--      Anyone or anything else updates nothing and gets NULL.
--      The triggers on status fire as before: enrolment_roster_closed (0129: at commit, 23514
--      `enrolment_roster_open` while a class place is open) and enrolment_discount_request_close (0158).
--      It closes no class place and releases no make-up: that is app_enrolment_end's (0050, 0137;
--      refunds and transfers), which stays internal.
--      Not audited here, as other definers: the calling service writes the entry in the same
--      transaction. No screen ends an enrolment by hand yet, so there is no audit action for it either.
--   2. REVOKE UPDATE (status): 0004 granted UPDATE per column, so one column can be taken back. The app
--      keeps start_date, end_date, version and updated_at. Status on INSERT is unchanged (imports save
--      finished enrolments). Setting an ended enrolment back to `active` is no longer possible for the
--      app; no code did it.
--
-- Rollback: drizzle/down/0165_enrolment_status_writes.sql. Never refuses (no data).

-- p_end_date NULL leaves the end date as it is. p_expected_version NULL skips the version check.
-- Returns the new version, or NULL when nothing was updated: not found, not the caller's to write, or
-- another version.
CREATE FUNCTION app_enrolment_end_manual(p_enrolment_id uuid, p_status text, p_end_date date DEFAULT NULL,
                                         p_expected_version integer DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_version integer;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('finished', 'cancelled') THEN
    RAISE EXCEPTION 'an enrolment is ended as finished or cancelled'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'enrolment_end_status';
  END IF;
  UPDATE public.enrolment e
     SET status = p_status, end_date = coalesce(p_end_date, e.end_date), version = e.version + 1
   WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_enrolment_id
     AND public.app_branch_allowed(e.branch_id) AND public.app_can_see_student_records()
     AND (p_expected_version IS NULL OR e.version = p_expected_version)
  RETURNING e.version INTO v_version;
  RETURN v_version;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_end_manual(uuid, text, date, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_end_manual(uuid, text, date, integer) TO iem_app;
--> statement-breakpoint
REVOKE UPDATE (status) ON enrolment FROM iem_app;
