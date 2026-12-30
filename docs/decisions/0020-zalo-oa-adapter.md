# 0020 – Zalo Official Account adapter and provider logins

**Status:** Proposed (architect, 2026-12-22, issue #81). Business questions: `defaults.md` rows 26,
52, 352, 405 and 406.

> **The Zalo facts in §6 and §7 are from memory.** Zalo's documentation could not be opened while
> this was written. Every item marked *unverified* must be checked against `developers.zalo.me`
> before the first live message. Contract tests written before that check test our reading of the
> API, not Zalo's.

## Context

The queue (ADR `0011`) sends through `QueueChannel` objects chosen by `MESSAGE_CHANNEL`; only `fake`
exists. #81 adds the real Zalo channel before the owner has Official Account (OA) access.

- Zalo's access token lives about a day. The refresh token is **single use**: each refresh returns
  a new one and ends the old one. Losing the newest one means the center must authorise again.
- Template ids are registered per OA, and centers send under their own name: one OA per center.
- No network call may run inside a database transaction (ADR `0009` §3).

## Options

**Where the tokens live**

1. Environment variables: the worker cannot write the next refresh token back, so the login dies
   with the first restart after a refresh. Also one OA for every center.
2. A cloud secret store the worker writes to: works, but hosting is not decided (`0001`), and it
   ties the refresh lock to one provider.
3. **A tenant table holding ciphertext, with the key in the environment.**

**Who refreshes when several jobs find the token expired**

1. A row lock during the call: a network call inside a transaction.
2. No coordination: two refreshes with one single-use token can end the login.
3. **A lease on the row**: claimed and released in two short transactions around the call.

## Decision

### 1. Selecting the channel

`MESSAGE_CHANNEL` = `fake` | `zalo`. Unset keeps today's behaviour (fake outside production, none
in production).

| Variable | Meaning |
|---|---|
| `ZALO_APP_ID` | The platform's Zalo app, shared by all centers |
| `ZALO_APP_SECRET` | Its secret (secret store) |
| `CHANNEL_CREDENTIAL_KEY` | 32 random bytes, base64: encrypts the stored tokens (secret store) |
| `CHANNEL_CREDENTIAL_KEY_PREVIOUS` | Optional: the old key during a key change, decrypts only |

With `MESSAGE_CHANNEL=zalo`:

- **None** of the first three set: Zalo is disabled. Outside production the fake channels are used;
  in production there is no channel (`fake` stays refused there, ADR `0009`) and messages fail
  `channel_not_configured`. The worker logs one line saying so.
- **Some** set, or a key of the wrong length: startup error naming the variable, never its value.
- **All** set: the Zalo channel, then SMS (the fake SMS channel outside production; nothing in
  production until a real SMS channel exists).

Only `DEPLOY_ENV=production` sends to families. Anywhere else the adapter always sends in Zalo's
development mode, which reaches only the app's or OA's administrators (*unverified*), and refuses
OA messages to followers, which have no such mode. There is no variable to override this. Staging
stays on `fake` until the owner confirms access and someone sets `MESSAGE_CHANNEL=zalo` there.

### 2. One login per center: `message_channel_credential` (`drizzle/0162_message_channel_credential.sql`)

Key `(tenant_id, channel)`: the OA id, status (`active` / `auth_failed`), both tokens encrypted, the
access token's expiry, when the refresh token was last replaced, and the refresh lease. An OA
belongs to one center (unique), because two centers refreshing one token would lock each other out.

Only the `system` actor of the center reads or writes it: no staff role, not even the owner, sees a
row. It is excluded from the data export as `secret`. A center without a row gets
`channel_not_configured` from the Zalo channel and its messages go by SMS.

### 3. Encryption

AES-256-GCM with `node:crypto`, a random 12-byte IV per value. Stored as
`v1.<key id>.<iv>.<tag>.<ciphertext>`, base64url without padding; the key id is the first 8
base64url characters of the key's SHA-256. The authenticated data is
`<tenant id>:<channel>:<refresh|access>`, so a value copied to another center or column does not
decrypt. A CHECK refuses anything not in this shape, so a plain token cannot be stored by mistake.

To change the key: set the new one, keep the old one as `_PREVIOUS`, and let refreshes re-encrypt.
Remove the old one when no row carries its key id.

### 4. Refreshing

An access token is refreshed when it has less than 5 minutes left, or when Zalo refuses it.

1. Claim, own transaction: set a new `refresh_lease_id` and `refresh_lease_until = now() + 60 s`
   where the row is `active` and no lease is running. No row: another worker is refreshing. Re-read
   for up to 5 seconds, then return `send_failed` (the queue retries).
2. Call Zalo, 10 second timeout, no transaction open.
3. Store both new tokens where `refresh_lease_id` is still ours, and clear the lease.

If Zalo refuses the **refresh token itself**, the row becomes `auth_failed`; only connecting again
makes it `active`. Any other refusal (wrong app id or secret, value that does not decrypt) leaves
the row `active`, because it is a platform fault and must not disconnect every center. Both raise
the alert and fail the message with `channel_auth_failed`. A timeout, a 5xx or an unreadable answer
clears the lease and returns `send_failed`.

A failed write in step 3 (connection reset, failover) is retried twice more, after 250 ms and 1 s,
within the lease; if a try matches no row, the row is re-read, because an earlier try may have
committed with its answer lost. Only when every try fails is the pair lost (logged without a token).

A worker that dies between steps 2 and 3 loses the new token. That cannot be avoided with a
single-use token; the next refresh is refused and the alert says to connect again.

A center that sends nothing for three months would lose its login (*lifetime unverified*). The
minute sweep therefore also refreshes `active` rows whose `refreshed_at` is over 30 days old.

### 5. What a failure does

| Channel result | Queue action |
|---|---|
| `invalid_phone`, `fake_phone_refused`, `rejected`, `template_missing`, `channel_not_configured` | Permanent: SMS once, else `failed` |
| `channel_auth_failed` | `failed` at once: no retry, **no SMS** (AC3; row 406) |
| `send_unknown` | `failed` at once: no retry, no SMS. The request went out and no answer came, so the family may have the message (ADR `0011` §8a) |
| `send_failed` | Retry after 1, 5 and 30 minutes |

`channel_auth_failed` can be retried once by hand from the message log after reconnecting.

### 6. Zalo API as we know it (*all unverified*)

- **Token:** `POST https://oauth.zaloapp.com/v4/oa/access_token`, header `secret_key`, form fields
  `refresh_token`, `app_id`, `grant_type=refresh_token`. Returns `access_token`, `refresh_token`,
  `expires_in` in seconds, as a string (about 25 hours). Refresh token: about 3 months, single use.
- **Template message (ZNS):** `POST https://business.openapi.zalo.me/message/template`, header
  `access_token`, JSON `phone` (`84…`, no plus), `template_id`, `template_data`, `tracking_id`, and
  `mode: "development"` for tests. Success is `error: 0` with `data.msg_id`.
- **Message to a follower:** `POST https://openapi.zalo.me/v3.0/oa/message/cs`, header
  `access_token`, JSON `recipient.user_id` and `message.text`. Allowed only within a window after
  the person last wrote to the OA; outside it Zalo wants a paid template type.
- Errors come back as **HTTP 200** with a non-zero `error`. Read the body, not the status.
- An extra proof header computed from the app secret (`appsecret_proof`) may be required.

| ZNS `error` | Meaning | Result |
|---|---|---|
| `0` | Accepted | `ok` |
| `-124` | Access token invalid | Refresh and send once more; refused again: `channel_auth_failed` |
| `-108` | Phone number invalid | `invalid_phone` |
| `-109`, `-111`, `-112`, `-113`, `-117`, `-131`, `-132` | Template unknown, not approved, not ours, or data does not fit | `rejected` |
| `-114`, `-118`, `-119`, `-139`, `-141` | Person has no Zalo, is inactive, or refuses such messages | `rejected` |
| `-133` | Not allowed at night | `rejected` |
| `-115`, `-144`, `-147` | No balance, or daily quota used up | `rejected`, plus the alert |
| `-101` to `-105`, `-120`, `-125`, `-135`, `-138` | App or OA not set up or not permitted | `channel_auth_failed` |
| `-100`, rate limit, 5xx, connection refused, any other code | Temporary or unknown | `send_failed` |

Unknown codes are retried rather than given up on; the worker logs the number only, never Zalo's text.

### 7. ZNS rules that shape the product (*all unverified*)

- Every text is a template approved by Zalo for one OA; our text only documents it. Changing the
  wording means a new approval and id (row 352).
- `template_data` uses our placeholder names (`ten_hoc_vien`), so register templates with the same
  names. Zalo limits each value's length by type; a link may only be allowed as a button.
- Templates are for customer care and transactions. Renewal offers may count as promotion and be
  refused or priced differently.
- Sending is allowed about 06:00 to 22:00. Our default quiet hours (21:00 to 07:00) are inside that.
- Each OA has a daily quota that grows with quality, and each message is charged to a prepaid
  account. The send answer has no price: it comes from the template's details.
- The product may since have been renamed "ZBS Template Message", with changed addresses.

## Consequences

- Incoming messages are ADR `0028`; the web app then needs `ZALO_APP_ID`, but still neither the app secret nor the key.
- One more secret (`CHANNEL_CREDENTIAL_KEY`) to back up apart from the database. Losing it means
  every center connects again.
- The web app uses the same database role and could reach a row through a system context. It has no
  reason to hold the key, so give the key to the worker and the connect command only.
- Center staff cannot see whether Zalo is connected. A settings page needs a function that returns
  the status only (later story).
- Sending to followers is built but unused until follower linking (#137) stores a Zalo user id.
- AC4's SMS fallback reaches nobody in production until a real SMS channel exists.
