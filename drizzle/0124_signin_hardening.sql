CREATE TABLE "signed_out_ip_hit" (
	"endpoint" text NOT NULL,
	"ip_key" "bytea" NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_seconds" integer NOT NULL,
	"hits" integer NOT NULL,
	CONSTRAINT "signed_out_ip_hit_pkey" PRIMARY KEY("endpoint","ip_key","window_start"),
	CONSTRAINT "signed_out_ip_hit_endpoint_check" CHECK ("signed_out_ip_hit"."endpoint" in ('staff_sign_in', 'portal_code_request', 'portal_code_check', 'portal_link', 'password_reset_request')),
	CONSTRAINT "signed_out_ip_hit_ip_key_check" CHECK (octet_length("signed_out_ip_hit"."ip_key") = 32),
	CONSTRAINT "signed_out_ip_hit_window_seconds_check" CHECK ("signed_out_ip_hit"."window_seconds" between 60 and 86400),
	CONSTRAINT "signed_out_ip_hit_hits_check" CHECK ("signed_out_ip_hit"."hits" between 1 and 100000)
);
--> statement-breakpoint
CREATE INDEX "signed_out_ip_hit_window_start_idx" ON "signed_out_ip_hit" USING btree ("window_start");
--> statement-breakpoint
-- ===== #361 hand-written part ==================================================================
-- Sign-in hardening, follow-ups from the #179 review (issue #361; ADR 0004 §9, ADR 0011 §9,
-- ADR 0017). Generated above from src/db/schema.ts: the platform table signed_out_ip_hit.
-- Hand-written below:
--
--   1. signed_out_ip_hit (#361 AC1, ADR 0017): RLS, no app-role privilege, and two definers,
--      app_signed_out_ip_hit (anonymous actor of a center: count one signed-out request of a
--      client IP across EVERY center, refuse once the window's limit is reached) and
--      app_signed_out_ip_cleanup (system actor without a tenant: expired windows). No tenant_id
--      on purpose: the counter is per client, not per center, and holds no tenant data, no IP
--      (an HMAC of the IP bucket) and nothing personal; tenant RLS is not touched.
--   2. app_password_reset_redeem (#361 AC2): 0114's function plus one step, the login's
--      `password_reset` staff emails still `queued` are cancelled in the same transaction (a
--      queued or retrying email would otherwise mint a new working link after the reset).
--      staff_message_select / staff_message_update gain one clause for exactly that update: the
--      anonymous actor inside a definer (current_user = 'iem_owner'), `password_reset` rows,
--      `queued` -> `cancelled` only. The app role is never current_user 'iem_owner', whatever
--      settings it sets, so it gains nothing.
--   3. app_staff_message_recipient (#361 AC2, the `sending` race): a `password_reset` email is
--      admitted only while no reset link of the login was used at or after the email was
--      requested. An email that was `sending` when the reset was redeemed and then went back to
--      `queued` for a retry (transient error) is failed as recipient_not_allowed instead of
--      minting a new link. The function becomes SECURITY DEFINER for that one read: as the owner
--      role in the system context it reads password_reset_token (password_reset_token_select
--      admits iem_owner + system); every other table it reads has the same policies for the
--      system actor as before. Still system actor of a tenant only (42501 otherwise).
--
-- The reset throttle of app_password_reset_request (0114) is not changed: its advisory locks
-- (per center and email HMAC, per center and IP bucket, ascending) are taken before the counts,
-- and in READ COMMITTED (withTenant's level) each count is a new snapshot taken after the lock,
-- so parallel requests see each other's committed rows. tests/db/signin-hardening.test.ts proves
-- it with ten parallel connections (exactly five counted, #361 AC3).
--
-- No audit action is added (the list stays 0122's).
--
-- Numbering: journal idx 98, `when` 1796919000000, snapshot 0124_snapshot.json chained
-- after 0122_snapshot.json; 0123 is reserved by other open work (its `when` goes between 0122's
-- 1796918000000 and this one) and whichever merges later rechains (idx, `when`, prevId, rollback chain).
--
-- Rollback: drizzle/down/0124_signin_hardening.sql. Drops the two limiter definers and the table
-- (counters only: limits start again from zero), restores 0114's app_password_reset_redeem, 0118's
-- app_staff_message_recipient (invoker) and 0114's / 0112's staff_message policies verbatim.
-- Emails already cancelled stay cancelled (final, and correct: their reset was redeemed). Deploy
-- the previous app first: the #361 code calls app_signed_out_ip_hit.

-- ===== 1. signed_out_ip_hit: RLS, grants ======================================================
-- Every row is written by app_signed_out_ip_hit (anonymous actor of a center, as the owner role)
-- and deleted by app_signed_out_ip_cleanup (system actor without a tenant, as the owner role).
-- The app role holds no privilege at all; policies apply to every role (FORCE), so only those two
-- definers' contexts match.
ALTER TABLE signed_out_ip_hit ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE signed_out_ip_hit FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY signed_out_ip_hit_definers ON signed_out_ip_hit
  USING (coalesce(current_user = 'iem_owner'
                  AND ((app_current_actor_type() = 'anonymous' AND app_current_tenant_id() IS NOT NULL)
                       OR (app_current_actor_type() = 'system' AND app_current_tenant_id() IS NULL)), false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'anonymous'
                       AND app_current_tenant_id() IS NOT NULL, false));
--> statement-breakpoint
CREATE POLICY signed_out_ip_hit_delete ON signed_out_ip_hit AS RESTRICTIVE FOR DELETE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system'
                  AND app_current_tenant_id() IS NULL, false));
--> statement-breakpoint
REVOKE ALL ON signed_out_ip_hit FROM PUBLIC, iem_app;
--> statement-breakpoint

-- ===== app_signed_out_ip_hit(): one signed-out request of a client IP (#361 AC1, ADR 0017) =====
-- Called by the signed-out services (sign-in, portal code request and check, portal link,
-- password reset request) in the anonymous context of the center from the host, in a short
-- transaction of its own BEFORE the endpoint's own work, with the endpoint, signedOutIpKey() of
-- the client's IP bucket (32 bytes) and the limit per window. Fixed windows of p_window_seconds
-- from the Unix epoch (UTC). One atomic upsert: the first request of a window inserts hits = 1;
-- later ones add 1 only while hits < p_max. true = admitted (counted), false = refused (not
-- counted, so hits never pass the limit and the block ends with the window). Parallel requests
-- for one key queue on the row, so exactly p_max are admitted per window, whatever the
-- concurrency. Counts are across every center: the row has no tenant.
-- 42501 outside the anonymous actor of a tenant; 22023 for an unknown endpoint, a key that is not
-- 32 bytes, a limit outside 1..100000 or a window outside 60..86400 seconds.
CREATE FUNCTION app_signed_out_ip_hit(p_endpoint text, p_ip_key bytea, p_max integer, p_window_seconds integer)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_start timestamptz;
  v_n integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR public.app_current_tenant_id() IS NULL THEN
    RAISE EXCEPTION 'signed-out requests are counted by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_endpoint IS NULL
     OR p_endpoint NOT IN ('staff_sign_in', 'portal_code_request', 'portal_code_check', 'portal_link', 'password_reset_request')
     OR p_ip_key IS NULL OR octet_length(p_ip_key) <> 32
     OR p_max IS NULL OR p_max NOT BETWEEN 1 AND 100000
     OR p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'a signed-out request needs a known endpoint, a 32-byte IP key and limits in range'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_start := pg_catalog.to_timestamp(pg_catalog.floor(pg_catalog.date_part('epoch', now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.signed_out_ip_hit AS h (endpoint, ip_key, window_start, window_seconds, hits)
  VALUES (p_endpoint, p_ip_key, v_start, p_window_seconds, 1)
  ON CONFLICT (endpoint, ip_key, window_start)
    DO UPDATE SET hits = h.hits + 1
    WHERE h.hits < p_max;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n = 1;
END
$$;
--> statement-breakpoint

-- ===== app_signed_out_ip_cleanup(): expired windows ===========================================
-- Called by a platform job as the system actor WITHOUT a tenant (as app_active_tenant_ids, 0008):
-- deletes every window that has ended. Returns how many rows went. 42501 in any other context.
CREATE FUNCTION app_signed_out_ip_cleanup()
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'system' OR public.app_current_tenant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'signed-out counters are cleaned by the system actor without a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The plain window_start condition (86400 s is the longest window the table allows) lets the
  -- window_start index prune; the exact per-row condition follows.
  DELETE FROM public.signed_out_ip_hit h
   WHERE h.window_start <= now() - pg_catalog.make_interval(secs => 86400)
     AND h.window_start + pg_catalog.make_interval(secs => h.window_seconds) <= now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_signed_out_ip_hit(text, bytea, integer, integer), app_signed_out_ip_cleanup() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_signed_out_ip_hit(text, bytea, integer, integer), app_signed_out_ip_cleanup() TO iem_app;
--> statement-breakpoint

-- ===== 2. staff_message: the redeem cancels queued reset emails (#361 AC2) ====================
-- 0112's policies plus one clause each: the anonymous actor inside a definer
-- (app_password_reset_redeem) reads `password_reset` rows that are `queued` or `cancelled` (an
-- UPDATE with a WHERE needs SELECT on the old row, and PostgreSQL checks the new row against the
-- SELECT policy too) and moves `queued` ones to `cancelled`, nothing else (staff_message_guard
-- still limits the columns; `cancelled` is final). The rows hold ids and delivery state only.
DROP POLICY staff_message_select ON staff_message;
--> statement-breakpoint
CREATE POLICY staff_message_select ON staff_message AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner')
                  OR (app_current_actor_type() = 'anonymous'
                      AND current_user = 'iem_owner'
                      AND message_type = 'password_reset'
                      AND status IN ('queued', 'cancelled')), false));
--> statement-breakpoint
DROP POLICY staff_message_update ON staff_message;
--> statement-breakpoint
CREATE POLICY staff_message_update ON staff_message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'anonymous'
                      AND current_user = 'iem_owner'
                      AND message_type = 'password_reset'
                      AND status = 'queued'), false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system'
                       OR (app_current_actor_type() = 'anonymous'
                           AND current_user = 'iem_owner'
                           AND message_type = 'password_reset'
                           AND status = 'cancelled'), false));
--> statement-breakpoint

-- ===== app_password_reset_redeem(): 0114's, plus the cancel (#361 AC2) ========================
-- Everything as 0114 (see there); one more step after the credential is set: every staff
-- message `password_reset` of the login still `queued` (not yet sent, or waiting for a retry)
-- becomes `cancelled`, so no further reset email goes out for requests made before the reset.
-- Its pg-boss job finds the row no longer `queued` and does nothing. A message being `sending`
-- at that moment is left to the worker: its link was ended above, and a retry of it is refused
-- by app_staff_message_recipient (3. below). A new request after the reset is not affected.
CREATE OR REPLACE FUNCTION app_password_reset_redeem(p_token_hash text, p_password_hash text)
  RETURNS TABLE (outcome text, user_id uuid, sessions_ended integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  l record;
  v_status text;
  v_sessions integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'password reset links are redeemed by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_password_hash IS NULL OR char_length(p_password_hash) > 512
     OR p_password_hash !~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$' THEN
    RAISE EXCEPTION 'a new password is stored as an argon2id PHC string'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  SELECT t.id, t.user_id, t.end_reason, t.expires_at INTO l
    FROM public.password_reset_token t
   WHERE t.tenant_id = v_tenant AND t.token_hash = p_token_hash
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  -- Locked, so a disable or a second redeem in parallel waits for this one.
  SELECT u.status INTO v_status FROM public.app_user u
   WHERE u.tenant_id = v_tenant AND u.id = l.user_id
     FOR UPDATE;
  IF v_status IS DISTINCT FROM 'active' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF l.end_reason IS NOT NULL OR l.expires_at <= now() THEN
    RETURN QUERY SELECT CASE WHEN l.end_reason IN ('used', 'password_reset') THEN 'used' ELSE 'expired' END,
                        NULL::uuid, 0;
    RETURN;
  END IF;

  UPDATE public.password_reset_token t
     SET used_at = now(), ended_at = now(), end_reason = 'used'
   WHERE t.tenant_id = v_tenant AND t.id = l.id;
  UPDATE public.password_reset_token t
     SET ended_at = now(), end_reason = 'password_reset'
   WHERE t.tenant_id = v_tenant AND t.user_id = l.user_id AND t.ended_at IS NULL;
  INSERT INTO public.user_credential AS c (tenant_id, user_id, password_hash, password_changed_at)
  VALUES (v_tenant, l.user_id, p_password_hash, now())
  ON CONFLICT (tenant_id, user_id)
    DO UPDATE SET password_hash = EXCLUDED.password_hash, password_changed_at = EXCLUDED.password_changed_at;
  -- Lock order: this function locks the token row (above), then updates staff_message. The worker
  -- locks the staff_message row, then mints a token. Opposite orders can deadlock; PostgreSQL
  -- aborts one side (40P01) and either losing is safe (the redeem is retried by the user, the
  -- worker retries the email and then finds it cancelled or the link used). Never use
  -- FOR UPDATE SKIP LOCKED here or in the worker's claim: skipping would send a link that this
  -- redeem is cancelling.
  -- #361 AC2: reset emails of the login not sent yet (or waiting for a retry) go no further.
  UPDATE public.staff_message m
     SET status = 'cancelled'
   WHERE m.tenant_id = v_tenant AND m.user_id = l.user_id
     AND m.message_type = 'password_reset' AND m.status = 'queued';
  DELETE FROM public.session s WHERE s.tenant_id = v_tenant AND s.user_id = l.user_id;
  GET DIAGNOSTICS v_sessions = ROW_COUNT;
  RETURN QUERY SELECT 'reset'::text, l.user_id, v_sessions;
END
$$;
--> statement-breakpoint

-- ===== 3. app_staff_message_recipient(): 0118's, plus "no reset used since" (#361 AC2) ===========
-- 0118's function (the newest-invitation rule kept) with one more rule for `password_reset`: no
-- reset link of the login was used at or after the email was requested (created_at). Covers an
-- email that was `sending` when the reset was redeemed and came back to `queued` for a retry: the
-- worker fails it as recipient_not_allowed instead of minting a new working link. SECURITY
-- DEFINER now, for the read of password_reset_token only (see the header); the system-only check
-- is unchanged. CREATE OR REPLACE keeps 0112's grants (EXECUTE for iem_app only).
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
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
       AND m.status NOT IN ('sent', 'failed', 'cancelled');
END
$$;
