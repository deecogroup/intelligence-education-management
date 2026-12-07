-- Rollback of 0009_portal_sign_in. Applied by `pnpm db:rollback` as the owner role. Drops the
-- portal sign-in functions and the iem_owner policies, gives the narrowed policies back to
-- every role (as in 0004/0005/0008), restores the 0004 portal_account guard, drops the
-- one_time_code guard trigger, and restores the 0003 action CHECK and one_time_code without
-- the hash CHECK. Portal accounts and links created by sign-in stay (they are valid
-- rows under the old policies).
--
-- Refuses while audit_log holds portal.* entries: the old CHECK would reject them, and
-- deleting audit history is not a rollback's call. Export or remove them on purpose first.
-- RLS on audit_log is forced and the owner role has no BYPASSRLS, so the count lifts FORCE
-- inside this transaction (architecture.md §2, Audit log).
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE action LIKE 'portal.%') THEN
    RAISE EXCEPTION 'audit_log has portal.* entries; 0009_portal_sign_in cannot be rolled back without deleting audit history';
  END IF;
END
$$;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION app_portal_sign_in_eligible(text), app_portal_open_account(uuid),
  app_portal_account_student_ids(uuid) FROM iem_app;
DROP FUNCTION app_portal_account_student_ids(uuid);
DROP FUNCTION app_portal_open_account(uuid);
DROP FUNCTION app_portal_sign_in_eligible(text);
DROP FUNCTION app_portal_resolve_phone(text);
DROP FUNCTION app_portal_eligible_students(text, uuid);

DROP POLICY portal_account_student_owner ON portal_account_student;
ALTER POLICY portal_account_student_staff_delete ON portal_account_student TO PUBLIC;
ALTER POLICY restricted_portal_identity ON portal_account_student TO PUBLIC;
ALTER POLICY portal_account_staff_insert ON portal_account TO PUBLIC;

DROP POLICY consent_record_owner_insert ON consent_record;
DROP POLICY consent_record_owner_select ON consent_record;
ALTER POLICY restricted_student_records ON consent_record TO PUBLIC;

DROP POLICY student_guardian_owner_delete ON student_guardian;
DROP POLICY student_guardian_owner_update ON student_guardian;
DROP POLICY student_guardian_owner_insert ON student_guardian;
DROP POLICY student_guardian_owner_select ON student_guardian;
ALTER POLICY restricted_student_records ON student_guardian TO PUBLIC;

DROP POLICY guardian_owner_delete ON guardian;
DROP POLICY guardian_owner_update ON guardian;
DROP POLICY guardian_owner_insert ON guardian;
DROP POLICY guardian_owner_select ON guardian;
ALTER POLICY restricted_student_records ON guardian TO PUBLIC;

DROP POLICY student_portal_sign_in ON student;

-- portal_account_pre_sign_in_guard as in 0004 (before sign-in: last_sign_in_at only).
CREATE OR REPLACE FUNCTION portal_account_pre_sign_in_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF public.app_current_role() IS NULL
     AND (to_jsonb(NEW) - 'last_sign_in_at' - 'updated_at')
         IS DISTINCT FROM (to_jsonb(OLD) - 'last_sign_in_at' - 'updated_at') THEN
    RAISE EXCEPTION 'before sign-in only the last sign-in time of a portal account may change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER one_time_code_guard ON one_time_code;
DROP FUNCTION one_time_code_guard();

ALTER TABLE "one_time_code" DROP CONSTRAINT "one_time_code_code_hash_check";
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created'));
