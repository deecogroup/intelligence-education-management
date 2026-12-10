CREATE TABLE "staff_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"message_type" text NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"send_after" timestamp with time zone DEFAULT now() NOT NULL,
	"channel" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"last_attempt_at" timestamp with time zone,
	"provider_message_id" text,
	"cost_vnd" bigint,
	"sent_at" timestamp with time zone,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_message_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "staff_message_message_type_check" CHECK ("staff_message"."message_type" in ('staff_invitation', 'password_reset')),
	CONSTRAINT "staff_message_status_check" CHECK ("staff_message"."status" in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
	CONSTRAINT "staff_message_channel_check" CHECK ("staff_message"."channel" is null or "staff_message"."channel" in ('fake', 'email')),
	CONSTRAINT "staff_message_attempts_check" CHECK ("staff_message"."attempts" between 0 and 20),
	CONSTRAINT "staff_message_last_error_code_check" CHECK ("staff_message"."last_error_code" is null or "staff_message"."last_error_code" in ('invalid_address', 'fake_address_refused', 'rejected', 'send_failed', 'channel_not_configured', 'recipient_not_allowed', 'internal_error', 'send_unknown')),
	CONSTRAINT "staff_message_provider_message_id_check" CHECK ("staff_message"."provider_message_id" is null or (btrim("staff_message"."provider_message_id") <> '' and char_length("staff_message"."provider_message_id") <= 200)),
	CONSTRAINT "staff_message_cost_vnd_check" CHECK ("staff_message"."cost_vnd" is null or "staff_message"."cost_vnd" >= 0),
	CONSTRAINT "staff_message_sent_check" CHECK (("staff_message"."status" = 'sent') = ("staff_message"."sent_at" is not null) and ("staff_message"."status" <> 'sent' or ("staff_message"."channel" is not null and "staff_message"."cost_vnd" is not null and "staff_message"."attempts" >= 1))),
	CONSTRAINT "staff_message_failed_check" CHECK ("staff_message"."status" <> 'failed' or "staff_message"."last_error_code" is not null),
	CONSTRAINT "staff_message_sending_check" CHECK ("staff_message"."status" <> 'sending' or "staff_message"."last_attempt_at" is not null),
	CONSTRAINT "staff_message_cancelled_check" CHECK ("staff_message"."status" <> 'cancelled' or ("staff_message"."provider_message_id" is null and "staff_message"."cost_vnd" is null))
);
--> statement-breakpoint
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_requested_by_fk" FOREIGN KEY ("tenant_id","requested_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_message_tenant_user_created_idx" ON "staff_message" USING btree ("tenant_id","user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "staff_message_tenant_status_send_after_idx" ON "staff_message" USING btree ("tenant_id","status","send_after") WHERE "staff_message"."status" in ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "staff_message_tenant_requested_by_idx" ON "staff_message" USING btree ("tenant_id","requested_by") WHERE "staff_message"."requested_by" is not null;--> statement-breakpoint
-- ===== #178 hand-written part ==================================================================
-- Staff messages (issue #178, ADR 0011 §9): emails to a staff login, i.e. the set-password link of
-- an invitation (#77) and the password reset link (#179); the weekly owner summary (#162) adds its
-- type in its own migration. A table of their own, not a recipient kind of `message`: a staff
-- email has no student, guardian, branch, related record, consent, quiet hours, fan-out or
-- template revision, and `message` is read by branch managers (a staff email of the owner is not
-- theirs to read).
--
-- Personal data: the row holds ids only. No address (the worker reads app_user.email at send time
-- through app_staff_message_recipient below), no text and no link: a link carries a single-use
-- token, minted by the worker in the transaction that sets `sending` and kept only as a hash in
-- the consumer's own token table (#77, #179), which references this row.
--
-- Access (policies without TO apply to every role, so also to SECURITY DEFINER functions running
-- as iem_owner; a consumer that needs another insert path, e.g. #179's anonymous reset request,
-- adds it in its own migration):
--   read:   the `system` actor (the worker) and the owner;
--   insert: the `system` actor (any type), or the owner filing an invitation request (queued, no
--           delivery facts, requested_by = themselves);
--   update: the `system` actor only (the worker), delivery columns only (grant + guard);
--   delete: nobody (rows go with their tenant or their login).
--
-- Rollback: drizzle/down/0112_staff_message.sql. It refuses while a staff message is queued or
-- sending (an email not yet delivered would be lost silently), then drops the function and the
-- table with its rows (delivery facts of staff emails, ids only). Deploy the previous app first:
-- the #178 worker writes staff_message.

-- ===== staff_message: RLS and grants ===========================================================
ALTER TABLE staff_message ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE staff_message FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON staff_message
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY staff_message_select ON staff_message AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system'
                  OR (app_current_actor_type() = 'user' AND app_current_role() = 'owner'), false));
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
        AND sent_at IS NULL),
    false));
--> statement-breakpoint
CREATE POLICY staff_message_update ON staff_message AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY staff_message_no_delete ON staff_message AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON staff_message TO iem_app;
--> statement-breakpoint
GRANT UPDATE (status, send_after, channel, attempts, last_error_code, last_attempt_at, provider_message_id, cost_vnd,
              sent_at)
  ON staff_message TO iem_app;
--> statement-breakpoint

-- ===== staff_message_guard (every role) ========================================================
-- Only delivery columns change; attempts never go down; a stored provider id or cost is never
-- replaced. `sent`, `failed` and `cancelled` are final, except the late outcome of a
-- `failed` / `send_unknown` row (ADR 0011 §8a, same rule as message_guard): `sent`, or `failed`
-- with a channel error code, with attempt, channel and send time unchanged.
CREATE FUNCTION staff_message_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.status IN ('sent', 'failed', 'cancelled') THEN
    IF NOT (OLD.status = 'failed' AND OLD.last_error_code = 'send_unknown'
            AND (NEW.status = 'sent'
                 OR (NEW.status = 'failed'
                     AND NEW.last_error_code IN ('invalid_address', 'fake_address_refused', 'rejected', 'send_failed')))
            AND (to_jsonb(NEW) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')
                = (to_jsonb(OLD) - 'status' - 'last_error_code' - 'provider_message_id' - 'cost_vnd' - 'sent_at'
                   - 'updated_at')) THEN
      RAISE EXCEPTION 'staff message % is final (%) and cannot change', OLD.id, OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'send_after' - 'channel' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'send_after' - 'channel' - 'attempts' - 'last_error_code' - 'last_attempt_at'
        - 'provider_message_id' - 'cost_vnd' - 'sent_at' - 'updated_at')
     OR NEW.attempts < OLD.attempts
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.cost_vnd IS NOT NULL AND NEW.cost_vnd IS DISTINCT FROM OLD.cost_vnd) THEN
    RAISE EXCEPTION 'a staff message may only change its delivery state'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_message_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER staff_message_guard BEFORE UPDATE ON staff_message
  FOR EACH ROW EXECUTE FUNCTION staff_message_guard();
--> statement-breakpoint
CREATE TRIGGER staff_message_touch_updated_at BEFORE UPDATE ON staff_message
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== app_staff_message_recipient: the address, read at send time =============================
-- The worker (system actor of the tenant only, else 42501) reads the recipient of a non-final
-- staff message: its type, the login's address and status, whether that status admits the type
-- (STAFF_MESSAGE_RECIPIENT_STATUS: an invitation while `invited`, a password reset while
-- `active`) and the center's name for the text. No row for an unknown id, another tenant's or a
-- final message. SECURITY INVOKER: every actor of the tenant already reads app_user and tenant
-- (tenant_isolation only), and the system actor reads staff_message, so a definer would add no
-- right; the function only keeps the address out of the row and the rule in one place.
CREATE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql
  STABLE
  SECURITY INVOKER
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
           (m.message_type = 'staff_invitation' AND u.status = 'invited')
             OR (m.message_type = 'password_reset' AND u.status = 'active'),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled');
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_message_recipient(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_message_recipient(uuid) TO iem_app;
