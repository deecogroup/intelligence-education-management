# 0009 – Message channel adapter, deployment environment and the message send log

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical
decisions (issue #42). Business questions it raises go to `defaults.md` row 26.

## Context

Portal sign-in (#43) sends one-time codes by SMS or Zalo (`0004` §8, `defaults.md` row 26), but
no provider is chosen and the Zalo OA is not approved. #42 asks for an adapter with a fake
channel, a fake outbox readable on a dev-only page and by Playwright, a send log without the
code, and a startup failure when production is configured with the fake channel.

- `NODE_ENV` cannot tell environments apart: Playwright runs `pnpm start` and staging runs the
  Docker image, both with `NODE_ENV=production`.
- The audit sanitiser drops phone-like keys and values, and a new audit action needs a
  migration anyway; the week 3 message queue needs a delivery log of its own.

## Options

- **Environment:** key off `NODE_ENV` (cannot work, see above) / off `APP_ROOT_DOMAIN` being
  localhost (implicit, breaks on a local staging-like run) / **an explicit `DEPLOY_ENV`**.
- **Send log:** an audit action with masked metadata / **a `message_send_log` table**.
- **Fake outbox:** database table / file / **in-process memory**.

## Decision

### 1. `DEPLOY_ENV`

`DEPLOY_ENV` = `development` | `test` | `staging` | `production` (zod enum in `src/lib/env.ts`).
Default `production` when `NODE_ENV=production` (fail-safe), otherwise `development`.
`playwright.config.ts` sets `test` in the web server env; `docker-compose.yml` sets
`development`. `parseEnv` refuses `development` and `test` unless `APP_ROOT_DOMAIN` is local
(the `FEATURE_IMPORT_WIZARD=demo` rule), so a mis-set variable on a real host cannot open
dev-only pages. New code that needs "is this a real deployment" reads `DEPLOY_ENV`, never
`NODE_ENV`.

### 2. `OTP_CHANNEL`

`OTP_CHANNEL` = `fake` | `sms` | `zalo`, optional.

| `DEPLOY_ENV` | unset | `fake` | `sms` / `zalo` |
|---|---|---|---|
| development, test | `fake` | allowed | startup error "not implemented yet" (until built) |
| staging | codes disabled | allowed (must be set explicitly) | as above |
| production | codes disabled | **startup error** naming the variable | as above |

"Codes disabled" means sending returns `channel_not_configured` and #43 shows a generic
message, so production deploys before a provider exists. Startup = `register()` in
`src/instrumentation.ts` calling `env()` (Node runtime only), so the process exits before
serving; `next build` does not run it.

### 3. Adapter contract (`src/lib/messaging/`, `server-only`)

```ts
type OneTimeCodeRoute = "sms" | "zalo";                     // = ONE_TIME_CODE_CHANNELS
type SendError = "invalid_phone" | "fake_phone_refused" | "channel_not_configured" | "send_failed";
type SendResult = { ok: true } | { ok: false; error: SendError };

interface OneTimeCodeChannel {
  readonly name: MessageChannel;                            // "fake" | "sms" | "zalo"
  readonly route: OneTimeCodeRoute;                         // what one_time_code.channel stores
  send(msg: { tenantId: string; phone: string /* normalised */; centerName: string;
              code: string; locale: "vi" }): Promise<{ ok: true } | { ok: false;
              error: "invalid_phone" | "fake_phone_refused" | "send_failed" }>;
}

/** null when codes are disabled. #43 stores the route in one_time_code.channel. */
function getOneTimeCodeRoute(): OneTimeCodeRoute | null;
function sendOneTimeCode(input: { tenantId: string; centerName: string; phone: string;
  code: string; purpose: "portal_sign_in"; locale: "vi" }): Promise<SendResult>;
```

- `sendOneTimeCode` normalises the phone (`invalid_phone` without a log row: an invalid
  number cannot be masked), returns `channel_not_configured` without a log row when codes are
  disabled, otherwise calls the channel and writes one `message_send_log` row in its own
  `withTenant` with the pre-sign-in context (`anonymousContext(tenantId)`). It must be called **outside**
  any open transaction: no network I/O inside a database transaction. #43 commits the
  `one_time_code` row first, then sends. A failure to write the log row is thrown.
- Real channels call one shared guard, `refuseUnsafeRecipient(phone)`, before any I/O: fake
  range (`isFakePhone`) → `fake_phone_refused`, then not a mobile (`!isVnMobile`) →
  `invalid_phone`. Refusals are logged as `refused`.
- The fake channel accepts any valid phone and does no network I/O. Its `route` is `sms`
  (it stands in for SMS, `defaults.md` row 26), so `one_time_code.channel = 'sms'` and
  `session.auth_method = 'otp_sms'` while the log says `fake`.
- The code never appears in logs, errors, audit data, the send log or exceptions. Provider
  error text is never stored (it may echo the message); only `MESSAGE_SEND_ERRORS` codes.

### 4. Fake outbox

In-process memory (a `globalThis` singleton so dev reloads share it), keyed by tenant, newest
200 messages per process, entries dropped after 1 hour. **Written only when `DEPLOY_ENV` is
development or test**; on staging the fake channel discards the message (the log still says
`sent`), so no code is held where nobody may read it. Page `/dev/outbox` on a center subdomain
lists that center's messages only (`getCurrentSite()`), is dynamic, calls `notFound()` unless
`DEPLOY_ENV` is development or test, and needs no staff session (the proxy lets it through).
Entries carry stable `data-testid`s for Playwright. One process only: tests and local runs use
a single server.

Amended by ADR `0027` §7 (#135, Proposed): `/dev/zalo-inbound` alone also opens on staging, for a signed-in owner.

### 5. Send log: table `message_send_log` (`drizzle/0007_message_send_log.sql`)

`id bigint identity`, `tenant_id`, `channel` (`MESSAGE_CHANNELS`), `purpose`
(`MESSAGE_PURPOSES`), `recipient_masked` (`maskPhone()`, CHECK `^[*]{7}[0-9]{3}$`), `status`
(`sent`/`refused`/`failed`), `error_code` (null if and only if sent), `occurred_at`. Index
`(tenant_id, occurred_at desc)`.

- Append-only: `iem_app` has `SELECT, INSERT`; no UPDATE/DELETE policy. Retention deletes are
  an owner-role operation, as for `audit_log`.
- INSERT only from contexts without a signed-in user (sign-in flow; system jobs until #50
  narrows it to `anonymous`/`system`). SELECT owner only. Writers do not use `RETURNING`.
  Amended 2026-12-07 by `drizzle/0008_job_context_and_schedule_hardening.sql` (#50): INSERT
  by the `anonymous` and `system` actors only; SELECT by an owner `user` actor only.
- Week 3's message queue keeps its queue in its own table and writes each delivery attempt
  here, adding a nullable reference, purposes and channel values in its migration. A Zalo
  recipient that is not a phone needs a new masked form then.
  **Amended 2026-12-08 by ADR `0011` (#74):** withdrawn. The queue keeps each message's
  delivery state in its own `message` row; `message_send_log` stays for one-time codes only.

### 6. Message text

From `messages/vi.json` key `messageTemplates.oneTimeCode.sms`, placeholders `{centerName}` and
`{code}` only, documented in `docs/content/messages/one-time-code.md` (ux-content wording).
Zalo ZNS templates are registered with Zalo and take parameters; the Zalo channel will map
the same two values. Whether SMS text must be unaccented and fit one segment depends on the
provider (a question for `defaults.md` row 26, added with #42).

### 7. Migration numbering while PRs are open

Numbers follow `main` plus open architect-approved PRs: #53 holds `0006`, this one `0007`.
The PR that merges second rebases, regenerates its snapshot from the other's (`pnpm
db:generate` must report no changes) and makes its journal `when` later than the other's:
drizzle's migrator skips a migration whose `when` is older than the last applied one.

## Consequences

- Portal sign-in can be built and tested end to end now; switching to SMS or Zalo is a new
  channel module plus an environment variable.
- Staging cannot complete a portal sign-in with the fake channel (no readable outbox). Use a
  real channel there, or decide otherwise (`defaults.md` row 26).
- One more environment variable that every deployment must set correctly; the fail-safe
  default and the localhost rule limit the damage of forgetting it.
- The outbox is lost on restart and not shared between instances; acceptable for tests only.
