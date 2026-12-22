-- Provider login of a center's message channel (issue #81, slice E; ADR 0020; defaults row 52, open).
-- Journal idx 128 (`when` 1797840000000), tag 0162_message_channel_credential, after
-- 0161_analyze_import_tables (#534, idx 127; snapshot chained after 0161's).
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
--   * message_channel_credential: one row per center and provider (Zalo: the center's Official
--     Account). Zalo's refresh token is single use, so the worker must store the next one at every
--     refresh; an environment variable cannot hold it. Tokens are AES-256-GCM ciphertext made by
--     the app (the key is only in the environment); the tokens check refuses anything else.
--     refresh_lease_id / refresh_lease_until: one worker refreshes at a time, without a
--     transaction open during the network call.
--   * message error code channel_auth_failed (message_last_error_code_check, message_retry_check):
--     may be retried once by hand after the center is connected again. message_guard is NOT
--     changed: the late outcome of a send_unknown row still takes the four codes of 0045.
-- Hand-written part: forced RLS, system actor only, grants, touch trigger.
-- Rollback: drizzle/down/0162_message_channel_credential.sql (refuses while a center is connected or
-- a message carries the new code).

CREATE TABLE "message_channel_credential" (
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"account_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"refresh_token_encrypted" text NOT NULL,
	"access_token_encrypted" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_lease_id" uuid,
	"refresh_lease_until" timestamp with time zone,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_channel_credential_pkey" PRIMARY KEY("tenant_id","channel"),
	CONSTRAINT "message_channel_credential_account_key" UNIQUE("channel","account_id"),
	CONSTRAINT "message_channel_credential_channel_check" CHECK ("message_channel_credential"."channel" in ('zalo')),
	CONSTRAINT "message_channel_credential_status_check" CHECK ("message_channel_credential"."status" in ('active', 'auth_failed')),
	CONSTRAINT "message_channel_credential_account_id_check" CHECK ("message_channel_credential"."account_id" ~ '^[A-Za-z0-9_-]{1,64}$'),
	CONSTRAINT "message_channel_credential_tokens_check" CHECK ("message_channel_credential"."refresh_token_encrypted" ~ '^v1[.][A-Za-z0-9_-]{8}[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$' and ("message_channel_credential"."access_token_encrypted" is null or "message_channel_credential"."access_token_encrypted" ~ '^v1[.][A-Za-z0-9_-]{8}[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$')),
	CONSTRAINT "message_channel_credential_access_check" CHECK (("message_channel_credential"."access_token_encrypted" is null) = ("message_channel_credential"."access_token_expires_at" is null)),
	CONSTRAINT "message_channel_credential_lease_check" CHECK (("message_channel_credential"."refresh_lease_id" is null) = ("message_channel_credential"."refresh_lease_until" is null))
);
--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_last_error_code_check";--> statement-breakpoint
ALTER TABLE "message" DROP CONSTRAINT "message_retry_check";--> statement-breakpoint
ALTER TABLE "message_channel_credential" ADD CONSTRAINT "message_channel_credential_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_last_error_code_check" CHECK ("message"."last_error_code" is null or "message"."last_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch', 'value_missing', 'internal_error', 'send_unknown', 'rate_limited', 'channel_auth_failed'));--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_retry_check" CHECK (("message"."retried_at" is null) = ("message"."retried_by" is null) and ("message"."retried_at" is null) = ("message"."retry_error_code" is null) and ("message"."retry_error_code" is null or "message"."retry_error_code" in ('invalid_phone', 'fake_phone_refused', 'send_failed', 'rejected', 'channel_not_configured', 'no_address', 'not_linked', 'recipient_not_allowed', 'template_missing', 'related_mismatch', 'value_missing', 'internal_error', 'rate_limited', 'channel_auth_failed')));
--> statement-breakpoint

-- ===== #81 hand-written part ===================================================================
ALTER TABLE message_channel_credential ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE message_channel_credential FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON message_channel_credential
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- The worker and the connect command only. No staff role (the owner included), portal or
-- signed-out context reads or writes a row, not even its status.
CREATE POLICY message_channel_credential_system_select ON message_channel_credential AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY message_channel_credential_system_insert ON message_channel_credential AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY message_channel_credential_system_update ON message_channel_credential AS RESTRICTIVE FOR UPDATE
  USING (coalesce(app_current_actor_type() = 'system', false))
  WITH CHECK (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
CREATE POLICY message_channel_credential_system_delete ON message_channel_credential AS RESTRICTIVE FOR DELETE
  USING (coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- DELETE: disconnecting a center removes its tokens.
GRANT SELECT, INSERT, DELETE ON message_channel_credential TO iem_app;
--> statement-breakpoint
GRANT UPDATE (account_id, status, refresh_token_encrypted, access_token_encrypted, access_token_expires_at,
              refresh_lease_id, refresh_lease_until, refreshed_at, updated_at)
  ON message_channel_credential TO iem_app;
--> statement-breakpoint
CREATE TRIGGER message_channel_credential_touch_updated_at BEFORE UPDATE ON message_channel_credential
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
