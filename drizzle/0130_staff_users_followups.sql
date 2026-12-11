ALTER TABLE "password_reset_token" DROP CONSTRAINT "password_reset_token_end_reason_check";--> statement-breakpoint
ALTER TABLE "password_reset_token" ADD CONSTRAINT "password_reset_token_end_reason_check" CHECK ("password_reset_token"."end_reason" is null or "password_reset_token"."end_reason" in ('used', 'replaced', 'password_reset', 'email_changed'));--> statement-breakpoint
-- ===== #370 hand-written part ==================================================================
-- Staff users, follow-ups from the #77 review (issue #370; ADR 0004 §9 and §10). Generated above
-- from src/db/schema.ts: password_reset_token_end_reason_check gains `email_changed`
-- (PASSWORD_RESET_TOKEN_END_REASONS). Hand-written below:
--
--   1. user_branch (#370 AC2): app_user_branch_write_allowed keeps 0118's rule except that the
--      HR / branch-manager exception now needs a teacher login LINKED TO A TEACHER PROFILE (a
--      `teacher` row with app_user_id = the login). That exception exists only for the teacher
--      profile sync (#36, #106, defaults row 85: the teacher service writes the profile's link
--      before the login's user_branch rows, in the same transaction); an unlinked teacher login's
--      branches are the owner's alone (defaults row 59). Owner unchanged; still no UPDATE.
--   2. password_reset_token (#370 AC3): when a login's email changes, its live reset links end
--      at once as `email_changed` (the link went to the old address). In the database, in the
--      trigger that already ends the live invitation link on an email change
--      (app_user_status_effects, 0118; SECURITY DEFINER), so no caller can forget it. The two
--      policies gain one clause each for exactly that update: the owner (`user` actor with role
--      owner, the only one who may change an email: app_user_guard) inside a definer
--      (current_user = 'iem_owner'), ending a link as `email_changed` only (the token guard
--      still allows nothing but ending, once). The app role is never current_user 'iem_owner',
--      whatever settings it sets, so it gains nothing; it still reads tenant_id only.
--   3. app_password_reset_check: an ended link that was not used answers 'expired' whatever its
--      reason (0114 listed `replaced` only, so a new reason would have answered 'valid').
--      app_password_reset_redeem (0124) already answers 'expired' for every such reason.
--   4. app_staff_message_recipient (the delivery race): 0124's function, now VOLATILE and locking
--      the login's row (FOR SHARE) when it reads the address. The worker reads the address,
--      mints the link and commits `sending` in one transaction; without the lock an email change
--      committed between the read and the commit would find no live link to end, and the email
--      would carry a working link to the old address. With it, the email change waits for the
--      delivery transaction and then ends the link it minted (READ COMMITTED: the trigger's UPDATE
--      sees the committed row); or the delivery waits for the email change and reads the new
--      address. Same for invitations (0118 ends their link on an email change too).
--
-- Not changed: a reset email not yet sent when the email changes is delivered later to the NEW
-- address (the recipient read gives the address at delivery time; defaults row 301). No audit
-- action is added: the owner's user.updated entry (fields ["email"]) is written in the same
-- transaction by src/features/users/service.ts, as for the invitation link (the list stays 0122's).
--
-- Lock order (2 and 4): an email change locks the login's row, then the reset token rows; the
-- worker locks its staff_message row, the login's row (share), then the token rows; the redeem
-- (0124) locks the token row, then the login's row. Opposite orders can deadlock; PostgreSQL
-- aborts one side (40P01) and either losing is safe (the owner saves again, the user tries the
-- link again, the worker retries the email).
--
-- Numbering: journal idx 101, `when` 1796926000000, snapshot 0130_snapshot.json chained after
-- 0129_snapshot.json (0129_db_rule_hardening, #196, idx 100, `when` 1796924000000); 0123, 0126,
-- 0127 and 0128 are reserved by other open work and whichever merges later rechains (idx, `when`,
-- prevId, rollback chain). 0129's restrictive anonymous SELECT policy on teacher does not affect
-- this migration: app_user_branch_write_allowed reads teacher only for a `user` actor, and the
-- definers below run as the owner role (policies are TO iem_app) and do not read teacher.
--
-- Rollback: drizzle/down/0130_staff_users_followups.sql (see its header).

-- ===== 1. user_branch: the HR / branch-manager exception needs a linked teacher profile =========
-- CREATE OR REPLACE keeps 0118's grants (EXECUTE for iem_app only) and its two policies.
-- SECURITY INVOKER as before: app_user and teacher are readable tenant-wide by every staff role.
-- teacher_tenant_app_user_key (tenant_id, app_user_id) serves the lookup.
CREATE OR REPLACE FUNCTION app_user_branch_write_allowed(p_user_id uuid, p_branch_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(public.app_current_actor_type() = 'user'
           AND (public.app_current_role() = 'owner'
                OR (public.app_current_role() IN ('hr', 'branch_manager')
                    AND public.app_branch_allowed(p_branch_id)
                    AND EXISTS (SELECT 1 FROM public.app_user u
                                  JOIN public.teacher t ON t.tenant_id = u.tenant_id AND t.app_user_id = u.id
                                 WHERE u.tenant_id = public.app_current_tenant_id()
                                   AND u.id = p_user_id AND u.role = 'teacher'))), false)
$$;
--> statement-breakpoint

-- ===== 2. password_reset_token: the owner's email change ends live links ========================
DROP POLICY password_reset_token_select ON password_reset_token;
--> statement-breakpoint
CREATE POLICY password_reset_token_select ON password_reset_token AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'anonymous'
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'system')
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'user'
                      AND app_current_role() = 'owner'), false));
--> statement-breakpoint
DROP POLICY password_reset_token_update ON password_reset_token;
--> statement-breakpoint
CREATE POLICY password_reset_token_update ON password_reset_token AS RESTRICTIVE FOR UPDATE
  USING (coalesce(current_user = 'iem_owner'
                  AND (app_current_actor_type() IN ('anonymous', 'system')
                       OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner')), false))
  WITH CHECK (coalesce(current_user = 'iem_owner'
                       AND (app_current_actor_type() IN ('anonymous', 'system')
                            OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner'
                                AND end_reason = 'email_changed')), false));
--> statement-breakpoint
-- 0118's trigger function plus the reset links. Everything else as 0118 (see there): sessions end
-- when the status leaves `active`; the live invitation link ends as `revoked` on `disabled` or
-- an email change. The trigger itself (AFTER UPDATE OF status, email) is unchanged.
CREATE OR REPLACE FUNCTION app_user_status_effects() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'active' AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM public.session s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.id;
  END IF;
  IF (NEW.status = 'disabled' AND OLD.status IS DISTINCT FROM 'disabled')
     OR NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.staff_invitation_token t
       SET ended_at = now(), end_reason = 'revoked'
     WHERE t.tenant_id = NEW.tenant_id AND t.user_id = NEW.id AND t.ended_at IS NULL;
  END IF;
  -- #370 AC3: a reset link went to the old address.
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.password_reset_token t
       SET ended_at = now(), end_reason = 'email_changed'
     WHERE t.tenant_id = NEW.tenant_id AND t.user_id = NEW.id AND t.ended_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- ===== 3. app_password_reset_check(): every unused ended link is 'expired' =====================
-- 0114's function; only the last CASE changes. CREATE OR REPLACE keeps 0114's grants.
CREATE OR REPLACE FUNCTION app_password_reset_check(p_token_hash text)
  RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  l record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'password reset links are checked by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;
  SELECT t.end_reason, t.expires_at, u.status INTO l
    FROM public.password_reset_token t
    JOIN public.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.user_id
   WHERE t.tenant_id = v_tenant AND t.token_hash = p_token_hash;
  IF NOT FOUND OR l.status IS DISTINCT FROM 'active' THEN
    RETURN 'invalid';
  END IF;
  RETURN CASE WHEN l.end_reason IN ('used', 'password_reset') THEN 'used'
              WHEN l.end_reason IS NOT NULL OR l.expires_at <= now() THEN 'expired'
              ELSE 'valid' END;
END
$$;
--> statement-breakpoint

-- ===== 4. app_staff_message_recipient(): 0124's, locking the login's row =======================
-- 0124's function (rules unchanged), VOLATILE so it may lock: FOR SHARE OF u holds the login's row
-- until the delivery transaction ends (see the header). CREATE OR REPLACE keeps 0112's grants.
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'
                 AND NOT EXISTS (SELECT 1 FROM public.password_reset_token t
                                  WHERE t.tenant_id = m.tenant_id AND t.user_id = m.user_id
                                    AND t.end_reason = 'used' AND t.used_at >= m.created_at)),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled')
       FOR SHARE OF u;
END
$$;
