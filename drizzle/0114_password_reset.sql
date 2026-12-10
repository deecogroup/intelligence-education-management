CREATE TABLE "password_reset_request" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "password_reset_request_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid NOT NULL,
	"email_hmac" "bytea" NOT NULL,
	"ip_bucket" "inet",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_request_email_hmac_check" CHECK (octet_length("password_reset_request"."email_hmac") = 32),
	CONSTRAINT "password_reset_request_ip_bucket_check" CHECK ("password_reset_request"."ip_bucket" is null or case family("password_reset_request"."ip_bucket") when 4 then masklen("password_reset_request"."ip_bucket") = 32 else (masklen("password_reset_request"."ip_bucket") = 64 and "password_reset_request"."ip_bucket" = network("password_reset_request"."ip_bucket")) or (masklen("password_reset_request"."ip_bucket") = 128 and "password_reset_request"."ip_bucket" <<= '::ffff:0:0/96'::inet) end)
);
--> statement-breakpoint
CREATE TABLE "password_reset_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"staff_message_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_token_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "password_reset_token_token_hash_check" CHECK ("password_reset_token"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "password_reset_token_expires_check" CHECK ("password_reset_token"."expires_at" > "password_reset_token"."created_at" and "password_reset_token"."expires_at" <= "password_reset_token"."created_at" + interval '1 day'),
	CONSTRAINT "password_reset_token_end_reason_check" CHECK ("password_reset_token"."end_reason" is null or "password_reset_token"."end_reason" in ('used', 'replaced', 'password_reset')),
	CONSTRAINT "password_reset_token_ended_check" CHECK (("password_reset_token"."ended_at" is null) = ("password_reset_token"."end_reason" is null) and ("password_reset_token"."used_at" is null) = ("password_reset_token"."end_reason" is distinct from 'used') and ("password_reset_token"."used_at" is null or "password_reset_token"."used_at" = "password_reset_token"."ended_at"))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "password_reset_request" ADD CONSTRAINT "password_reset_request_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_token" ADD CONSTRAINT "password_reset_token_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_token" ADD CONSTRAINT "password_reset_token_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_token" ADD CONSTRAINT "password_reset_token_staff_message_fk" FOREIGN KEY ("tenant_id","staff_message_id") REFERENCES "public"."staff_message"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "password_reset_request_tenant_email_created_idx" ON "password_reset_request" USING btree ("tenant_id","email_hmac","created_at");--> statement-breakpoint
CREATE INDEX "password_reset_request_tenant_ip_created_idx" ON "password_reset_request" USING btree ("tenant_id","ip_bucket","created_at");--> statement-breakpoint
CREATE INDEX "password_reset_request_tenant_created_idx" ON "password_reset_request" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "password_reset_token_one_live_per_user_key" ON "password_reset_token" USING btree ("tenant_id","user_id") WHERE "password_reset_token"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "password_reset_token_tenant_user_idx" ON "password_reset_token" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "password_reset_token_tenant_message_idx" ON "password_reset_token" USING btree ("tenant_id","staff_message_id");--> statement-breakpoint
CREATE INDEX "password_reset_token_tenant_expires_idx" ON "password_reset_token" USING btree ("tenant_id","expires_at");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'auth.password_reset_requested', 'auth.password_reset'));
--> statement-breakpoint
-- ===== #179 hand-written part ==================================================================
-- Staff password reset by email (issue #179, ADR 0004 §9, ADR 0011 §9). Generated above from
-- src/db/schema.ts: the tables password_reset_token and password_reset_request, and the audit
-- actions auth.password_reset_requested and auth.password_reset (AUDIT_ACTIONS). Hand-written
-- below: RLS and grants, a guard on token rows, the anonymous insert path of staff_message for
-- `password_reset`, and five SECURITY DEFINER functions (pinned search_path, EXECUTE for iem_app
-- only), which are the ONLY way the app reaches the two tables:
--
--   app_password_reset_request  anonymous  sign-in page "Quên mật khẩu": throttle, look up, enqueue
--   app_password_reset_mint     system     the staff email worker's link minter (ADR 0011 §9)
--   app_password_reset_check    anonymous  the reset page: is this link still good?
--   app_password_reset_redeem   anonymous  set the new password, end the link and every session
--   app_password_reset_cleanup  anonymous  housekeeping: rows older than 30 days
--
-- Why a definer, not a system context, for the signed-out request (ADR 0004 §9): a `system`
-- context reads every branch of the center and inserts any staff message type, far more than a
-- signed-out page needs. The definer instead holds the anonymous actor and may insert exactly one
-- shape of staff_message (a queued `password_reset` with no requester and no delivery facts),
-- and only as the owner role (current_user = 'iem_owner', i.e. inside a definer: the app role
-- never matches, whatever settings it sets), after its own throttle and an active-login lookup.
--
-- Personal data: no plain email is stored (request rows keep the email's HMAC and the IP bucket,
-- as login_attempt / code_check_failure); token rows keep sha256(token) only; neither table
-- records whether an email exists (request rows have no user id).
--
-- Numbering: 0113 is held by another branch; gaps are allowed (journal idx 88 follows 0112's
-- idx 87). Whichever merges second re-chains its journal entry, snapshot and audit action list.
--
-- Rollback: drizzle/down/0114_password_reset.sql. It refuses while audit_log holds an entry of
-- the two new actions (audit history is never deleted or rewritten by a rollback), then drops the
-- functions, the guard and both tables (live reset links stop working; ask again after the
-- deploy), and restores 0112's staff_message_insert policy and audit action list verbatim. Deploy
-- the previous app first: the #179 code calls these functions.

-- ===== password_reset_token: RLS, grants, guard ================================================
-- Every write is a definer's (current_user = 'iem_owner'). The app role holds SELECT on tenant_id
-- only, for the anonymous actor (the isolation suites count every sign-in table in that context,
-- as portal_link_token since 0040); no other column, so it never reads a hash, a login or a time.
ALTER TABLE password_reset_token ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE password_reset_token FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON password_reset_token
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY password_reset_token_select ON password_reset_token AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'anonymous'
                  OR (current_user = 'iem_owner' AND app_current_actor_type() = 'system'), false));
--> statement-breakpoint
-- Minted by the worker only (app_password_reset_mint).
CREATE POLICY password_reset_token_insert ON password_reset_token AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- Ended by a newer mint (system) or by a redeem (anonymous); password_reset_token_guard limits how.
CREATE POLICY password_reset_token_update ON password_reset_token AS RESTRICTIVE FOR UPDATE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() IN ('anonymous', 'system'), false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() IN ('anonymous', 'system'), false));
--> statement-breakpoint
-- The 30-day cleanup (app_password_reset_cleanup).
CREATE POLICY password_reset_token_delete ON password_reset_token AS RESTRICTIVE FOR DELETE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'anonymous', false));
--> statement-breakpoint
GRANT SELECT (tenant_id) ON password_reset_token TO iem_app;
--> statement-breakpoint
-- A link only ends: ended_at / end_reason (and used_at with `used`) go from NULL to set, once;
-- nothing else ever changes. Every role (the definers run as the owner role).
CREATE FUNCTION password_reset_token_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL
     OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - 'ended_at' - 'end_reason' - 'used_at')
        IS DISTINCT FROM (to_jsonb(OLD) - 'ended_at' - 'end_reason' - 'used_at') THEN
    RAISE EXCEPTION 'a password reset link may only end, once'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION password_reset_token_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER password_reset_token_guard BEFORE UPDATE ON password_reset_token
  FOR EACH ROW EXECUTE FUNCTION password_reset_token_guard();
--> statement-breakpoint

-- ===== password_reset_request: RLS, grants =====================================================
-- Inserted, counted and deleted by the anonymous definers only; never updated. The app role reads
-- tenant_id only, as the anonymous actor (isolation suites), like password_reset_token.
ALTER TABLE password_reset_request ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE password_reset_request FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON password_reset_request
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY password_reset_request_select ON password_reset_request AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'anonymous', false));
--> statement-breakpoint
CREATE POLICY password_reset_request_insert ON password_reset_request AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'anonymous', false));
--> statement-breakpoint
CREATE POLICY password_reset_request_delete ON password_reset_request AS RESTRICTIVE FOR DELETE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'anonymous', false));
--> statement-breakpoint
CREATE POLICY password_reset_request_no_update ON password_reset_request AS RESTRICTIVE FOR UPDATE
  USING (false);
--> statement-breakpoint
GRANT SELECT (tenant_id) ON password_reset_request TO iem_app;
--> statement-breakpoint

-- ===== staff_message: the anonymous reset request (ADR 0011 §9 "#179's migration adds...") ======
-- 0112's policy plus one clause: the anonymous actor inside a definer (app_password_reset_request)
-- files a queued password_reset with no requester and no delivery facts. The app role, whatever
-- settings it sets, is never current_user 'iem_owner', so it cannot use this clause directly.
DROP POLICY staff_message_insert ON staff_message;
--> statement-breakpoint
CREATE POLICY staff_message_insert ON staff_message AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(
    app_current_actor_type() = 'system'
    OR (app_current_actor_type() = 'user'
        AND app_current_role() = 'owner'
        AND message_type = 'staff_invitation'
        AND requested_by = app_current_user_id()
        AND status = 'queued'
        AND attempts = 0
        AND channel IS NULL
        AND last_error_code IS NULL
        AND last_attempt_at IS NULL
        AND provider_message_id IS NULL
        AND cost_vnd IS NULL
        AND sent_at IS NULL)
    OR (app_current_actor_type() = 'anonymous'
        AND current_user = 'iem_owner'
        AND message_type = 'password_reset'
        AND requested_by IS NULL
        AND status = 'queued'
        AND attempts = 0
        AND channel IS NULL
        AND last_error_code IS NULL
        AND last_attempt_at IS NULL
        AND provider_message_id IS NULL
        AND cost_vnd IS NULL
        AND sent_at IS NULL),
    false));
--> statement-breakpoint

-- ===== app_password_reset_request(): "Quên mật khẩu" on the sign-in page (#179 AC1, AC3) =========
-- Called in the anonymous context of the center from the host, with the email as typed, its
-- emailHmac() (src/lib/auth/email.ts, AUTH_EMAIL_HMAC_KEY: 32 bytes), the client's IP bucket
-- (exactly ipRateLimitBucket(); NULL when the IP is unknown) and the limits (5 per email and per
-- IP bucket in 60 minutes by default). In one transaction:
-- 1. Advisory locks on this (center, email HMAC) and (center, IP bucket), smaller key first, so
--    parallel requests see each other's rows.
-- 2. Requests recorded in the window for the email HMAC, and for the IP bucket. At or over a
--    limit: 'throttled', nothing looked up or written (a throttled request is not counted, so the
--    block ends one window after the last counted request).
-- 3. Otherwise a request row (HMAC, bucket, now) is written, whether or not the email exists, so
--    the throttle behaves the same for every email (#179 AC1: no existence leak).
-- 4. The login with this email (trimmed, lower case) in this center: none -> 'unknown_account';
--    not `active` (invited or disabled) -> 'not_active' with its id; active -> a staff_message
--    `password_reset` is filed (queued, due now) and 'queued' is returned with the login and the
--    message id. The caller then sends its delivery job in the same transaction
--    (StaffJobSender.sendStaffDeliver) and writes auth.password_reset_requested.
-- The outcome and ids are for the server only: the page answers the same way for all four.
-- Portal accounts are not app_user rows, so parents and students can never match (#179 roles).
-- 42501 outside the anonymous actor of a tenant; 22023 for a malformed HMAC or bucket, or limits
-- out of range (1..1000 requests, 1..1440 minutes).
CREATE FUNCTION app_password_reset_request(p_email text, p_email_hmac bytea, p_ip_bucket text,
                                           p_max_per_email integer, p_max_per_ip integer,
                                           p_window_minutes integer)
  RETURNS TABLE (outcome text, user_id uuid, staff_message_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_ip inet;
  v_keys bigint[];
  v_key bigint;
  v_by_email integer;
  v_by_ip integer := 0;
  v_since timestamptz;
  v_email text;
  v_user uuid;
  v_status text;
  v_message uuid;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'password reset requests are made by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_email_hmac IS NULL OR octet_length(p_email_hmac) <> 32
     OR p_max_per_email IS NULL OR p_max_per_email NOT BETWEEN 1 AND 1000
     OR p_max_per_ip IS NULL OR p_max_per_ip NOT BETWEEN 1 AND 1000
     OR p_window_minutes IS NULL OR p_window_minutes NOT BETWEEN 1 AND 1440 THEN
    RAISE EXCEPTION 'a reset request needs a 32-byte email HMAC and limits in range'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_ip_bucket IS NOT NULL THEN
    BEGIN
      v_ip := p_ip_bucket::inet;
    EXCEPTION WHEN invalid_text_representation THEN
      v_ip := NULL;
    END;
    -- Spelt exactly as ipRateLimitBucket() spells it (same rule as app_portal_link_redeem, 0040).
    IF v_ip IS NULL OR p_ip_bucket IS DISTINCT FROM (
         CASE WHEN family(v_ip) = 4 AND masklen(v_ip) = 32 THEN host(v_ip) || '/32'
              WHEN family(v_ip) = 6 AND masklen(v_ip) = 128 AND v_ip <<= '::ffff:0:0/96'::inet
                THEN host(v_ip) || '/128'
              WHEN family(v_ip) = 6 AND masklen(v_ip) = 64 AND v_ip = network(v_ip)
                   AND p_ip_bucket ~ '^((0|[1-9a-f][0-9a-f]{0,3}):){4}:/64$' THEN p_ip_bucket END) THEN
      RAISE EXCEPTION 'an IP bucket is spelt as ipRateLimitBucket() does: a.b.c.d/32, g:g:g:g::/64 or ::ffff:a.b.c.d/128'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  -- 1. Locks, ascending (no deadlock between two requests taking both).
  v_keys := ARRAY[('x' || pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                'iem:pwreset:' || v_tenant::text || ':email:' || pg_catalog.encode(p_email_hmac, 'hex'), 'UTF8')),
                'hex'), 1, 16))::bit(64)::bigint];
  IF v_ip IS NOT NULL THEN
    v_keys := v_keys || ('x' || pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                'iem:pwreset:' || v_tenant::text || ':ip:' || p_ip_bucket, 'UTF8')), 'hex'), 1, 16))::bit(64)::bigint;
  END IF;
  FOR v_key IN SELECT k FROM unnest(v_keys) k ORDER BY k LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(v_key);
  END LOOP;

  -- 2. Counts in the window.
  v_since := now() - pg_catalog.make_interval(mins => p_window_minutes);
  SELECT count(*) INTO v_by_email FROM public.password_reset_request r
   WHERE r.tenant_id = v_tenant AND r.email_hmac = p_email_hmac AND r.created_at > v_since;
  IF v_ip IS NOT NULL THEN
    SELECT count(*) INTO v_by_ip FROM public.password_reset_request r
     WHERE r.tenant_id = v_tenant AND r.ip_bucket = v_ip AND r.created_at > v_since;
  END IF;
  IF v_by_email >= p_max_per_email OR (v_ip IS NOT NULL AND v_by_ip >= p_max_per_ip) THEN
    RETURN QUERY SELECT 'throttled'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  -- 3. Counted, whatever the email.
  INSERT INTO public.password_reset_request (tenant_id, email_hmac, ip_bucket) VALUES (v_tenant, p_email_hmac, v_ip);

  -- 4. The login.
  v_email := lower(btrim(coalesce(p_email, '')));
  IF v_email <> '' AND char_length(v_email) <= 254 THEN
    SELECT u.id, u.status INTO v_user, v_status
      FROM public.app_user u
     WHERE u.tenant_id = v_tenant AND u.email = v_email;
  END IF;
  IF v_user IS NULL THEN
    RETURN QUERY SELECT 'unknown_account'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  IF v_status IS DISTINCT FROM 'active' THEN
    RETURN QUERY SELECT 'not_active'::text, v_user, NULL::uuid;
    RETURN;
  END IF;
  -- No RETURNING: the anonymous actor reads no staff_message row (staff_message_select).
  v_message := gen_random_uuid();
  INSERT INTO public.staff_message (id, tenant_id, message_type, user_id)
  VALUES (v_message, v_tenant, 'password_reset', v_user);
  RETURN QUERY SELECT 'queued'::text, v_user, v_message;
END
$$;
--> statement-breakpoint

-- ===== app_password_reset_mint(): the worker mints the link (#179 AC1, ADR 0011 §9) =============
-- The `password_reset` link minter calls it inside the delivery transaction (system actor, the
-- staff message row locked by the worker, still `queued`), with sha256(token) as hex; the token
-- (32 random bytes, base64url) never reaches the database. The message must be a
-- `password_reset` of this center, still `queued`, to a login that is still `active`; otherwise
-- P0002 (the worker records it as an unexpected error). One live link per login: every earlier
-- link of the login that has not ended ends now as `replaced` (a retry of the same message, or
-- an earlier request's email, stops working; the newest email's link is the one that works).
-- The link expires PASSWORD_RESET_TTL_MINUTES (60) after now; returns that expiry.
-- 42501 outside the system actor of a tenant; 22023 for a malformed hash.
CREATE FUNCTION app_password_reset_mint(p_staff_message_id uuid, p_token_hash text)
  RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid;
  v_expires timestamptz := now() + interval '60 minutes';
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'password reset links are minted by the staff email worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a link needs the sha256 hex of its token'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT m.user_id INTO v_user
    FROM public.staff_message m
    JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
   WHERE m.tenant_id = v_tenant AND m.id = p_staff_message_id
     AND m.message_type = 'password_reset' AND m.status = 'queued' AND u.status = 'active';
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'no queued password reset to an active login with this id'
      USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE public.password_reset_token t
     SET ended_at = now(), end_reason = 'replaced'
   WHERE t.tenant_id = v_tenant AND t.user_id = v_user AND t.ended_at IS NULL;
  INSERT INTO public.password_reset_token (tenant_id, user_id, staff_message_id, token_hash, expires_at)
  VALUES (v_tenant, v_user, p_staff_message_id, p_token_hash, v_expires);
  RETURN v_expires;
END
$$;
--> statement-breakpoint

-- ===== app_password_reset_check(): may this link still set a password? =========================
-- The reset page calls it before showing the form (anonymous context of the center from the
-- host, sha256(token) as hex). Writes nothing. 'valid'; 'invalid' (unknown or malformed hash,
-- another center's link, or the login is no longer active); 'used' (this or another link of the
-- login set the password); 'expired' (past its 60 minutes, or replaced by a newer link).
-- 42501 outside the anonymous actor of a tenant.
CREATE FUNCTION app_password_reset_check(p_token_hash text)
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
              WHEN l.end_reason = 'replaced' OR l.expires_at <= now() THEN 'expired'
              ELSE 'valid' END;
END
$$;
--> statement-breakpoint

-- ===== app_password_reset_redeem(): set the new password (#179 AC1, AC2) ========================
-- Called by the reset form's action in the anonymous context of the center from the host, with
-- sha256(token) as hex and the new password's argon2id PHC string (hashPassword(); the password
-- itself never reaches the database). The link row is locked; the answer is that of
-- app_password_reset_check ('invalid', 'used', 'expired'), with nothing written, unless the link
-- is good. Then, in the caller's transaction:
--   * the link ends as `used` (used_at = ended_at = now()): single use;
--   * any other live link of the login ends as `password_reset` (none can exist while the one-
--     live-link index holds; kept so the rule does not depend on it);
--   * user_credential gets the hash, password_changed_at = now() (a login without a row gets one);
--   * every session of the login is deleted (portal sessions are not staff sessions);
-- and 'reset' is returned with the login and the number of sessions ended. The caller writes
-- auth.password_reset in the same transaction (actor = the user) and does not sign the user in
-- (they sign in with the new password).
-- 42501 outside the anonymous actor of a tenant; 22023 when the hash is not an argon2id PHC string.
CREATE FUNCTION app_password_reset_redeem(p_token_hash text, p_password_hash text)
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
  DELETE FROM public.session s WHERE s.tenant_id = v_tenant AND s.user_id = l.user_id;
  GET DIAGNOSTICS v_sessions = ROW_COUNT;
  RETURN QUERY SELECT 'reset'::text, l.user_id, v_sessions;
END
$$;
--> statement-breakpoint

-- ===== app_password_reset_cleanup(): housekeeping ===============================================
-- Called by the per-center housekeeping (deleteExpiredSessionsAndAttempts, anonymous actor):
-- request rows older than 30 days (as login_attempt) and links that ended or expired more than
-- 30 days ago. Returns how many of each went. 42501 outside the anonymous actor of a tenant.
CREATE FUNCTION app_password_reset_cleanup()
  RETURNS TABLE (requests integer, tokens integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_requests integer;
  v_tokens integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'password reset housekeeping runs as the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM public.password_reset_request r
   WHERE r.tenant_id = v_tenant AND r.created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_requests = ROW_COUNT;
  DELETE FROM public.password_reset_token t
   WHERE t.tenant_id = v_tenant AND coalesce(t.ended_at, t.expires_at) < now() - interval '30 days';
  GET DIAGNOSTICS v_tokens = ROW_COUNT;
  RETURN QUERY SELECT v_requests, v_tokens;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_password_reset_request(text, bytea, text, integer, integer, integer),
  app_password_reset_mint(uuid, text), app_password_reset_check(text), app_password_reset_redeem(text, text),
  app_password_reset_cleanup() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_password_reset_request(text, bytea, text, integer, integer, integer),
  app_password_reset_mint(uuid, text), app_password_reset_check(text), app_password_reset_redeem(text, text),
  app_password_reset_cleanup() TO iem_app;
