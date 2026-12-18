# 0010 – Portal sign-in: eligibility, accounts and one-time codes

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical
decisions (issue #43). Business questions it raises go to `defaults.md` rows 25, 26, 27 and 43.
Amended for #79 (signed portal links, §4, migration `0040_portal_links`) under the same
delegation; business default in row 100. Addendum §5 (consent withdrawal, #175, migration
`0154_consent_withdrawal`): **Proposed** by the architect on 2026-12-17; the business defaults it
builds on (rows 365-371) are guesses waiting for the owner and the legal check (row 27, issue
labelled `needs-decision`), so only the owner moves §5 to Accepted.

## Context

Parents and students sign in to the portal with a phone number and a one-time code (`0004` §8,
`defaults.md` rows 25–27). The sign-in runs before anyone is known, in the `anonymous` context
of the center (`anonymousContext(tenantId)`, `0006` §4). That context reaches the sign-in tables
(`one_time_code`, `session`, `portal_account`, `portal_account_student`) but, on purpose, no
student, guardian, link or consent row, and it cannot create portal accounts or links (staff
work, `0004_schema_v2_records`). Deciding who may sign in needs exactly those rows: the
guardian or student with the phone, the students' status, and the latest portal consent.

Requirements from #43 and the register:

- A phone signs in as one holder: a guardian (sees their children) or a student (sees
  themselves). Accounts are created on first sign-in, not by staff ahead of time.
- The answer to "is this phone known here?" must never reach the visitor (no enumeration of
  the center's parents).
- Codes: 6 digits, 5 minutes, 5 guesses, send limits per phone and IP (`0004` §8, row 26);
  only a keyed hash is stored.
- Students who left, withdrawn consent and unlinked guardians must lose access without staff
  disabling anything.

## Options

1. **Widen the anonymous context's policies** to read students, guardians, links and consent.
   Simple, but the sign-in context would read every family of the center; any bug in the
   portal flow becomes a data leak. Rejected.
2. **Staff create accounts in advance**; sign-in only matches `portal_account.phone`. Keeps
   today's policies but adds office work for every family and still needs a live eligibility
   check (a child who left).
3. **`SECURITY DEFINER` functions** that answer only the sign-in questions, with the anonymous
   context's direct access unchanged. Chosen.

## Decision

### 1. Database (migration `0009_portal_sign_in`)

**No new direct access for the app.** The app's anonymous context still reads no `student`,
`guardian`, `student_guardian` or `consent_record` row and cannot insert portal accounts or
links (tested). Staff rules are unchanged for `iem_app`.

**Policies for the function owner.** The definer functions run as `iem_owner`, which has no
`BYPASSRLS` and is bound by forced RLS. So that it can read and write what sign-in needs:

- The student-records restrictions are narrowed `TO iem_app` on `guardian`,
  `student_guardian`, `consent_record` (`restricted_student_records`), `portal_account`
  (`portal_account_staff_insert`) and `portal_account_student` (`restricted_portal_identity`,
  `portal_account_student_staff_delete`); for `iem_app` nothing changes.
- New policies `TO iem_owner`: `student_portal_sign_in` on `student` (permissive, SELECT,
  current tenant and the anonymous actor); on `guardian` and `student_guardian` restrictive
  `_owner_select` (records role or anonymous) and `_owner_insert`/`_owner_update`/
  `_owner_delete` (records role only); `consent_record_owner_select` (records role or
  anonymous) and `consent_record_owner_insert` (records role); `portal_account_student_owner`
  (restrictive, all commands: rows visible to the anonymous actor or to a records role that
  sees the student; new rows must be the account's family and either anonymous or a records
  role that sees the student).
- `portal_account`: `tenant_isolation`, `restricted_portal_identity` (anonymous or staff with
  the holder visible) and `portal_account_staff_delete` apply to the definer as they are, so
  it can insert an account and stamp `last_sign_in_at`. The trigger
  `portal_account_pre_sign_in_guard` (0004: before sign-in an UPDATE changes
  `last_sign_in_at` only) is replaced: when `current_user` is `iem_owner` (inside the definer)
  it also allows `phone` to change, and only to the holder's current phone of record. The app
  role still changes `last_sign_in_at` only.
- `one_time_code` gets the trigger `one_time_code_guard` (every role): a new row has
  `created_at = now()`, `attempts = 0` and no `consumed_at`; an update may only raise
  `attempts`, set `consumed_at` from NULL to `now()`, or bring `expires_at` forward.
- The seed and provisioning (owner role with a staff `user` context) keep the rules they had.

**Eligibility** (`app_portal_eligible_students(kind, holder)`, internal):

- Only students with status `lead` or `enrolled` count (not `left`; `defaults.md` row 43).
- A **guardian** is eligible when linked to at least one such student whose latest `portal`
  consent (by `occurred_at`, then `id`) is not `withdrawn`; no consent row is fine (row 27:
  the parent confirms on first sign-in). The guardian sees exactly those students.
- A **student** is eligible when `portal_access` is on, they have a phone, and they are an
  adult (18th birthday reached in the tenant's time zone; unknown date of birth = minor) or
  their latest `portal` consent is `granted` by a guardian who is still linked to them
  (row 25). The student sees only themselves.

**Resolution of a phone** (`app_portal_resolve_phone(phone)`, internal): a malformed phone is
`not_eligible`. An eligible guardian with the phone wins over a student with the same phone;
otherwise exactly one eligible student with the phone (two or more share it and no guardian:
`not_eligible`). Then the holder's account: `disabled` → `account_disabled`; another holder's
account has the phone → `phone_conflict` (`portal_account.phone` is unique per tenant);
otherwise `eligible`, with the holder's account if it has one, even when that account still
has an older phone (see "Phone changes" below). Since `0010` "another holder's account" means
one whose holder still has the phone on record; an account whose holder no longer has it is
stale and returned as `stale_account_id` with `eligible` ("Phone handed to another holder").

**Functions for the app** (owned by `iem_owner`, `SECURITY DEFINER`, `search_path` pinned to
`pg_catalog, public, pg_temp`, `EXECUTE` revoked from `PUBLIC` and granted to `iem_app`; each
raises `insufficient_privilege` unless the context is the anonymous actor with a tenant). The
two internal helpers are `SECURITY INVOKER` with no grant to `iem_app`.

```sql
app_portal_sign_in_eligible(p_phone text) RETURNS boolean            -- STABLE
app_portal_open_account(p_one_time_code_id uuid)
  RETURNS TABLE (outcome text, portal_account_id uuid, kind text, student_ids uuid[],
                 phone_moved boolean, previous_phone_masked text,
                 detached_account_id uuid)                          -- VOLATILE; last three: 0010
app_portal_account_student_ids(p_portal_account_id uuid) RETURNS uuid[]  -- STABLE
-- internal:
app_portal_eligible_students(p_kind text, p_holder_id uuid) RETURNS SETOF uuid
app_portal_resolve_phone(p_phone text)
  RETURNS TABLE (outcome text, kind text, guardian_id uuid, student_id uuid, portal_account_id uuid,
                 stale_account_id uuid)                             -- stale_account_id: 0010
```

- `app_portal_open_account` needs a `portal_sign_in` row of `one_time_code`, not expired,
  created by an earlier transaction (`created_at < now()`), with at least one guess counted
  (`attempts >= 1`) and `consumed_at` equal to the transaction's `now()` (consumed by the
  calling transaction); otherwise it raises. With `one_time_code_guard` this means the app
  cannot open an account with a row it wrote pre-consumed, nor in the transaction that created
  the code. It is not proof that the code was checked: the HMAC key lives only in the app, so
  an attacker running arbitrary SQL as `iem_app` could still request a code in one transaction
  and consume it in a second. The phone is read from that row, never passed by the caller. It
  resolves the phone again; when eligible it creates the holder's account or reuses it,
  stamps `last_sign_in_at`, and makes `portal_account_student` exactly the currently eligible
  students (adds and removes links), and returns `outcome = 'signed_in'`. Otherwise it writes
  nothing and returns the resolution outcome (`not_eligible`, `account_disabled`,
  `phone_conflict`) with empty `student_ids` and the holder's account id when there is one.
- `app_portal_account_student_ids` is the per-request check: the account's links that are
  still eligible, sorted; empty (never NULL) for an unknown or disabled account and when the
  holder's phone no longer equals the account's phone.

**Phone changes.** When staff change a guardian's or student's phone, the account keeps the
old phone: its sessions end on the next request (`app_portal_account_student_ids` is empty)
and the old phone no longer signs in. When the holder signs in with the new phone,
`app_portal_open_account` moves the account to it (same account id, same links) and deletes
the account's sessions, which were opened with the old phone; it returns `phone_moved = true`
and `previous_phone_masked` (the old phone as `maskPhone()` shows it, `*******` and the last
three digits; NULL when the account was detached) so the app can audit the move (`0010`).
If another holder's account has the new phone and that holder still has it on record (a
guardian and a student sharing a phone), the outcome is `phone_conflict` and nothing changes.

**Phone handed to another holder** (`0010`, issue #64). Staff give phone P to G2 while G1's
account still holds P (G1 now has another phone, or none). Before `0010`, G2 got
`phone_conflict` until G1 signed in again or staff removed G1's account. Now, when G2 signs in
with P, `app_portal_open_account` first **detaches** G1's account (sets its `phone` to NULL;
`portal_account.phone` is nullable since `0010`) and deletes its sessions, then opens G2's
account as usual, returning `detached_account_id`. G1's account keeps its id, status, links
and history; G1 gets it back by signing in with their current phone (the move above, from no
phone). Judged safe because:

- G2 proved P with a code, and P is G2's phone of record, which staff set; the database
  already treats the phone of record as the truth (that is what moves accounts).
- The detached account had no working session anyway: `app_portal_account_student_ids`
  returns nothing while the account's phone differs from its holder's. Deleting its sessions
  also ends any session opened by whoever held P when it was G1's (the wrong-number case).
- Nothing is given to anyone: the detached account is reachable only by its own holder with
  a code to that holder's current phone. A disabled account stays disabled, so detaching
  never undoes a staff decision.
- The account is not moved to G1's new phone (G1 has not proved it), nor deleted (that would
  lose a `disabled` status and the account's history).

`portal_account_pre_sign_in_guard` allows the detach to the definer only (`current_user =
iem_owner`, no staff role) and only when the old phone is no longer the holder's phone of
record; the app role still changes `last_sign_in_at` only. A staff portal-accounts screen
(permissions #6) can list detached accounts as `phone IS NULL`; no extra view is needed.
A disabled account is detached too (its status stays; the phone it held is in the
`portal.account_detached` audit entry, so staff can still find it). Before the detach the
function locks the stale account and the holder's own account in id order, so two holders
whose phones staff swapped cannot deadlock by signing in at the same moment. Still answered
`phone_conflict`, for the staff screen: the account's holder still has P on record (a
guardian and an adult student sharing a phone, or a guardian whose record still has P after
staff gave P to a student).

**Age of majority:** 18, hard-coded in `app_portal_eligible_students` (an assumption recorded
in `defaults.md` rows 25 and 27, still open).

**Failed checks per IP** (`0010`, issue #64): table `code_check_failure` (`id bigint`
identity, `tenant_id`, `ip inet NOT NULL`, `created_at`), one row per failed code check from
a known IP. `ip` holds the bucket of `ipRateLimitBucket()` itself, not the address: CHECK
`code_check_failure_ip_bucket_check` allows IPv4 `/32`, IPv6 `/64` with zero host bits, or an
IPv4-mapped `/128`, so no full IPv6 address is stored. RLS forced, tenant policies for SELECT,
INSERT and DELETE plus the restrictive `code_check_failure_anonymous_only` (as
`login_attempt`); grants `SELECT, INSERT, DELETE` to `iem_app`, no `UPDATE`. Indexes
`(tenant_id, ip, created_at)` (count) and `(tenant_id, created_at)` (cleanup). A new table, not
`login_attempt` with a kind: that table is keyed by an email digest (NOT NULL, 32 bytes) and
a staff reason list, and its counts would then need a kind filter on every staff query; the
portal needs neither the digest nor the reason.

**Other schema changes:** `audit_log_action_check` gains `portal.sign_in`,
`portal.sign_in_failed`, `portal.sign_out` (`0009`), `portal.phone_moved` and
`portal.account_detached` (`0010`); `one_time_code_code_hash_check` requires
`code_hash ~ '^[0-9a-f]{64}$'`. The rollback refuses while `portal.*` audit rows exist.

**Audit code lists** (`src/lib/audit`): `portal_account` is an audit entity type;
`SIGN_IN_METHODS` equals `AUTH_METHODS` (`password`, `otp_sms`, `otp_zalo`, `portal_link`;
`schema.ts` re-exports it); `portal.sign_in` allows `method` and `recipientMasked`
(`^[*]{7}[0-9]{3}$`, from `maskPhone()`); `portal.sign_in_failed` allows `reason`
(`PORTAL_SIGN_IN_FAILURE_REASONS`: the staff reasons plus `not_eligible` and
`phone_conflict`), `method` and `recipientMasked`; `portal.sign_out` allows nothing;
`portal.phone_moved` allows `method`, `previousMasked` and `recipientMasked` (omit
`previousMasked` when `previous_phone_masked` is NULL); `portal.account_detached` allows
`previousMasked` (the phone the detached account lost, i.e. the visitor's phone masked).
`login_attempt` is not used by the portal; its reason CHECK is unchanged.

### 2. Application rules (`src/lib/auth/portal`, builder)

**Keys and limits** (environment variables, validated in `src/lib/env.ts`):

| Variable | Default | Meaning |
|---|---|---|
| `OTP_HMAC_KEY` | none; required when `OTP_CHANNEL` is set | Server secret for code hashes, at least 32 bytes |
| `OTP_MAX_PER_PHONE` | 3 | Codes per phone per window |
| `OTP_MAX_PER_IP` | 10 | Codes per IP bucket per window |
| `OTP_WINDOW_MINUTES` | 15 | Window of the per-phone, per-IP and check limits |
| `OTP_MAX_CHECK_FAILURES_PER_IP` | 20 | Wrong codes per IP bucket per window (`0010`, #64) |
| `OTP_MAX_PER_PHONE_PER_DAY` | 10 | Codes per phone in 24 hours |

`code_hash = hex(HMAC-SHA256(OTP_HMAC_KEY, "otp1|" + tenantId + "|" + phone + "|" + code))`,
the phone normalised (`normalizeVnPhone()`), compared with `crypto.timingSafeEqual`. Codes are
6 digits from `crypto.randomInt`, valid 5 minutes. The IP bucket is the one of staff sign-in
(IPv4 address, IPv6 `/64`), stored as text in `one_time_code.ip`.

**Request a code** (one `withTenant(anonymousContext(tenantId))` transaction):

1. Normalise the phone; a malformed number is a form error (it reveals nothing).
2. `pg_advisory_xact_lock` on the (center, phone) and (center, IP bucket) keys, in ascending
   order, as staff sign-in does.
3. Count `one_time_code` rows for the phone in the window and in 24 hours, and for the IP
   bucket in the window. Over a limit: no row, audit `portal.sign_in_failed` with
   `reason = 'rate_limited'`, answer "try again later".
4. Otherwise **always** insert a `one_time_code` row: `channel` = the route of the channel
   adapter (`0009`), `expires_at = now() + 5 minutes`, `ip` = the IP bucket. If
   `app_portal_sign_in_eligible(phone)` is true, `code_hash` is the HMAC of a new code;
   otherwise it is the hex of 32 random bytes, which no code matches. So unknown numbers count
   against the same limits and look the same.
5. Commit, answer the same "if this number is registered, a code was sent" page in every case,
   and send the code with `sendOneTimeCode()` inside Next.js `after()` only for an eligible
   phone, so response time does not depend on eligibility or on the provider.

**Verify a code** (one anonymous transaction, holding the (center, phone) lock):

1. Take the **newest** `one_time_code` row for the phone (a new request supersedes older
   codes) `FOR UPDATE`. None, consumed or expired: fail with `code_expired`. `attempts >= 5`:
   fail with `rate_limited`.
2. `attempts = attempts + 1`, then compare. Wrong: commit the attempt, audit `invalid_code`.
3. Right: set `consumed_at = now()` on the row and call `app_portal_open_account(row.id)` in
   the same transaction (never inside a nested `tx.transaction()`).
4. `signed_in`: insert a `session` row with `portal_account_id`, `auth_method` `otp_sms` or
   `otp_zalo` from the row's `channel`, a new token; audit `portal.sign_in`; when
   `detached_account_id` is set, audit `portal.account_detached` (entity that account); when
   `phone_moved`, audit `portal.phone_moved` (entity the signed-in account). Any other
   outcome: audit `portal.sign_in_failed` with that outcome as `reason`; the visitor sees "this
   number cannot sign in, please contact the center" (they proved they hold the phone).

**Audit mapping:** actor `anonymous` (portal accounts are not staff), `entity_type =
'portal_account'`, `entity_id` = the account when known, else null; metadata `method` and
`recipientMasked` only (never the phone or the code); IP and user agent as for staff.

| Event | Action | `reason` |
|---|---|---|
| Request over a limit | `portal.sign_in_failed` | `rate_limited` |
| Check with no usable code (none, consumed, expired, 5 guesses used): no audit row, so repeated checks cannot grow the log (review of PR 63); each code yields at most 5 `invalid_code` rows | – | – |
| Wrong code | `portal.sign_in_failed` | `invalid_code` |
| Right code, outcome not `signed_in` | `portal.sign_in_failed` | `not_eligible`, `account_disabled`, `phone_conflict` |
| Signed in | `portal.sign_in` | – |
| Signed in, account moved to this phone (`0010`) | `portal.phone_moved` | – (`previousMasked`, `recipientMasked`) |
| Signed in, another holder's stale account detached (`0010`) | `portal.account_detached` | – (`previousMasked`) |
| Signed out | `portal.sign_out` | – |

**Portal sessions:** same table, token scheme and lifetimes as staff (`0004` §1–2), but their
own cookie, `__Host-iem_portal_session`, so a staff and a portal session on one device do not
replace each other. Each request: look the session up in the anonymous context (must have
`portal_account_id`), then call `app_portal_account_student_ids(account)`; an empty result
ends the session (delete the row) and sends the person to sign-in. Sign-out deletes the row.
Portal pages never use a staff guard, and the anonymous context is never used to read family
data: until the portal request context (`architecture.md` §5) exists, pages after sign-in get
only what these functions return.

**Checks per IP** (`0010`, issue #64; wiring in `src/lib/auth/portal`): the verify step also
takes the (center, IP bucket) lock, counts `code_check_failure` rows with `ip = bucket::inet`
in the window and, at or over the limit, refuses with `rate_limited` before reading the code
row (no row, no guess counted). Each failed check from a known IP inserts one row; refused
checks insert none, so the table grows by at most the limit per bucket and window. Unknown IP
(no trusted proxy): no row and no per-IP limit, as for staff sign-in. Only wrong codes count
(not checks with no usable code, which guess nothing). Limit `OTP_MAX_CHECK_FAILURES_PER_IP`
(default 20, two codes' worth of guesses from each of a few people behind one NAT) within
`OTP_WINDOW_MINUTES`. Known limit: one client behind a shared IPv4 (carrier NAT, the center's
Wi-Fi) can fill the bucket on purpose and block checks for everyone on it for the window, the
same exposure the per-IP send limit already has.

**Retention:** the anonymous cleanup that deletes expired sessions and login attempts
(`deleteExpiredSessionsAndAttempts`) also deletes `one_time_code` rows 24 hours after
`expires_at` (the daily limit needs them that long) and `code_check_failure` rows older than
24 hours (`0010`).

### 3. Portal writes beyond sign-in (amendments)

Portal pages that write family data do it only through definers that check the account's
eligible students (`app_portal_account_student_ids`) and are listed in the definer inventory:
consent (`0020`, `app_portal_record_consent`) and, since `0037` (#97), the absence form
(`app_portal_absence_sessions`, `app_portal_record_absence`). For the absence form the owner
role has anonymous-only insert and read policies on `absence_report` and one insert path on
`message` (the confirmation, ADR `0011` §3b); restrictive owner-role policies keep those
inserts to a `recorded` portal report of an active account linked to a student it is still
eligible for (`app_portal_eligible_students`, the holder still having the account's phone) and
its confirmations (to the reporter, and for a minor's own report to the linked guardians, ADR
`0011` §3b). The anonymous context of the app role still reads and writes neither table.

### 4. Signed portal links (amendment for #79, migration `0040_portal_links`)

A message to a family can carry a link that opens the portal without a code (`{lien_ket}`,
ADR `0011` §5). Requirements (#79): random single-use token stored as a hash, tied to the
recipient's account and a target page, valid 7 days (tenant setting); used or expired links show
the sign-in page with the phone filled in and the target kept; no session for an account that
lost access; another center's link is "not found"; every use audited, tokens never logged;
20 invalid tokens per IP in 15 minutes throttled like code checks; staff can never use a link to
open someone else's portal.

**Options.** (a) Keep 0030's direct table access (the worker inserts, the portal reads and
updates rows) and put the rules in app code; (b) **two definers, one per side, and no direct
access**; (c) signed stateless tokens (HMAC over account, path, expiry): no table, but no single
use and no revocation without a table anyway. Chosen: (b). The rules that make a link safe (which
account, how long, single use, access still valid, the per-IP count) then live in one place that
neither the worker nor a portal page can skip, and `iem_owner` gains no new policy: the 0030
policies (INSERT by `system`, SELECT/UPDATE by `anonymous`) already bind the definers.

**Database.**

- `portal_link_token` grants for `iem_app`: DELETE and SELECT of `tenant_id` and `expires_at` only, for
  the anonymous cleanup and the isolation suites. SELECT of hashes, accounts and paths, INSERT and UPDATE are revoked.
- `app_tenant_subdomain()` (system only): the tenant's subdomain for the portal address
  (#230 item 3; `tenant_domain` stays unreachable for the app, `0002`).
- `app_portal_link_create(message, hash, path)` (system only) chooses the account itself: the
  message recipient's own account, active, holding its holder's current phone, with the
  message's student eligible (the rule of `app_message_render_values.portal_account_id`, tested
  to agree), only for the link types (`PORTAL_LINK_MESSAGE_TYPES`) and a `queued` /
  `held_quiet_hours` message whose related record holds. Lifetime: tenant setting
  `portal.link_valid_days` (whole days, default 7, 1..30; the 30-day CHECK of 0030 stays).
- **A link is bound to the phone it was sent to.** The create definer stores the account's
  phone in `portal_link_token.sent_to_phone` (the recipient's phone of record, where the
  channel sends the text). Redeem opens the account only while it still holds that phone. So a
  move of the account to a new number (`app_portal_open_account`), a detach, or a staff change of
  the holder's phone kills every live link sent to the old number, by whichever path the change
  happens; no move function has to remember to expire links. (Should the account later move back
  to that number, its links work again: they reach the same number they were sent to.) Links
  minted before `0040` had no phone and were deleted by the migration.
- **One live link per message.** Creating a link for a message ends that message's earlier
  unused links (`expires_at = now()`; one minted earlier in the same transaction is marked used,
  since `expires_at` must stay after `created_at`), so a retry never leaves two live links for
  one message; the older one answers `expired`. To do this the create definer reads and updates
  link rows as the system actor: the 0030 SELECT and UPDATE policies admit `system` only when
  `current_user` is the owner role, i.e. inside the definer (the app role has neither privilege).
- `app_portal_link_redeem(hash, ip_bucket, max_failures, window_minutes)` (anonymous only), in
  this order: per-IP throttle (the code checks' advisory lock key and `code_check_failure` rows:
  one budget for wrong codes and unknown links), lookup in the current tenant `FOR UPDATE`
  (unknown or other center's: one failure row, `not_found`), access check, used/expired, use.
  The bucket must be spelt exactly as `ipRateLimitBucket()` spells it (`a.b.c.d/32`,
  `g:g:g:g::/64` with four lowercase groups without leading zeros, `::ffff:a.b.c.d/128`), else
  22023: the lock key is built from the string, and another spelling of the same bucket would
  take another lock than `codeLockKey()`. (`ipRateLimitBucket()` passes an IPv4-mapped address
  through as given, so a mapped address spelt otherwise than `::ffff:a.b.c.d` is refused rather
  than locked under a second key; Node reports mapped addresses in that form.)
- **Target paths** are portal pages only: `/portal` or below, segments that never start with a
  dot, no `//`, safe characters, optional query without `%` (no percent-escapes, so nothing in
  the query decodes into a character the pattern refuses), at most 500 characters
  (`PORTAL_LINK_TARGET_PATH_PATTERN`, the table CHECK and the create definer). The path comes
  from the row the worker wrote, never from the link URL, so the link route cannot be made to
  redirect anywhere else.
- **No working link in staff hands.** Tokens exist only in the text handed to the channel. The
  worker stores the text with the token replaced (`redactPortalLinkTokens`, `/l/***`); CHECK
  `message_no_link_token_check` refuses a stored text or stored `params` containing `/l/` and
  16+ token characters, so the message log (owner, branch managers) and `/dev/outbox` never show
  one.
  No staff, job or platform context can redeem (42501) or read link rows. Staff who receive a
  link on their own phone as a parent are that parent.
- Audit action `portal.link_sign_in` (`method` = `portal_link`, `recipientMasked`).

**Refusals and the pre-filled phone.** Access is checked before used/expired: an account that is
disabled, detached, no longer holding the phone the link was sent to, or without any eligible
student (left, consent withdrawn, unlinked: row 43) gets **no** phone back. On a live link that
refusal consumes the link (answered once as `not_eligible` / `account_disabled`, then `used`), so
a link cannot grow the audit log; the refusal carries the masked number the link was sent to
(for the audit entry), never the account's current one.

For a used or expired link of an account that still has access (and so still holds the number
the link was sent to), the definer returns the target, `phone_masked` (`*******` and the last
three digits of that number) and `phone` (the number itself). **The full number never reaches
the browser** (review of PR 239: any holder of an old link, for up to 37 days, would otherwise
read it): the page shows `phone_masked` and a button "send a code to *******123" that posts the
link token back. The two code steps of the link's sign-in page (request a code, verify it) take
the token instead of a phone: the server action calls `app_portal_link_redeem` again (a used or
expired link stays used or expired; the call writes nothing and counts nothing), takes `phone`
from the row and passes it to `requestPortalCode` / `verifyPortalCode` as if typed, with their
usual per-phone and per-IP limits. When `phone` is NULL (no access) the page is the ordinary
sign-in page with an empty phone field. So a holder of a forwarded old link learns at most the
last three digits of the number it was sent to, and can only have a code sent to that number.
Rows are kept 30 days after expiry for this (`PORTAL_LINK_RETENTION_DAYS`), then the cleanup
deletes them. Used/expired answers are not counted as guesses and not audited (like a check with
no usable code, §2).

**Link previews.** Chat apps (Zalo, SMS clients) fetch links to show previews; a single-use link
redeemed on GET would be spent by the preview. So the link route never redeems on GET: it shows a
page with one button (POST) that redeems. Default taken, row 100.

**Contract for the builder** (`src/lib/auth/portal/link-contract.ts` has the constants, helpers
and row types; the route and service are the builder's):

```ts
// Worker (as system, withSystemActor), when a Zalo text with {lien_ket} is about to be sent
// (after the rules and the quiet-hours decision, just before `sending`; one link per attempt):
const sub = await tx.execute(sql`select app_tenant_subdomain() as s`);        // text | null
const token = generatePortalLinkToken();                                       // never stored, never logged
const [row] = await tx.execute(sql`select portal_account_id, expires_at
  from app_portal_link_create(${messageId}, ${hashPortalLinkToken(token)}, ${targetPath})`);
const link = row && sub ? portalLinkUrl(portalOrigin(sub, env.APP_ROOT_DOMAIN), token)
                        : sub ? `${portalOrigin(sub, env.APP_ROOT_DOMAIN)}${PORTAL_HOME_PATH}` : null;
// channel.send({ text })              -> the real text
// message.rendered_text               -> redactPortalLinkTokens(text)   (CHECK refuses otherwise)

// Portal route GET /l/[token]: no database call; a page with one button that POSTs the token.
// POST (server action), one withTenant(anonymousContext(tenantId)) transaction:
//   malformed token (isWellFormedPortalLinkToken false) -> treat as not_found without a query
const [r] = await tx.execute(sql`select * from app_portal_link_redeem(
  ${hashPortalLinkToken(token)}, ${ipRateLimitBucket(ip)},            // exactly this string, or null
  ${env.OTP_MAX_CHECK_FAILURES_PER_IP}, ${env.OTP_WINDOW_MINUTES})`);   // PortalLinkRedeemRow
```

| `outcome` | App does | Audit |
|---|---|---|
| `signed_in` | insert `session` (`portal_account_id`, `auth_method = 'portal_link'`, portal cookie, lifetimes as code sign-in), redirect to `target_path` (re-check `isPortalLinkTargetPath`, else `/portal`) | `portal.link_sign_in` (`method`, `recipientMasked` = `phone_masked`), entity the account |
| `used`, `expired` | sign-in page: when `phone` is not NULL, show `phone_masked` and a "send code" button that posts the token (the server re-reads `phone` with a second redeem call and requests and verifies the code for it; `phone` is never put in the page, a cookie, a URL or a log); otherwise an empty phone field. `target_path` kept for after sign-in (validated again there) | none |
| `not_eligible`, `account_disabled` | "this number cannot sign in, please contact the center" | `portal.sign_in_failed`, `reason` = outcome, `method = 'portal_link'`, `recipientMasked` = `phone_masked` (the number the link was sent to), entity the account |
| `not_found` | the "link not valid" page with a link to sign-in | none (counted per IP) |
| `rate_limited` | "try again later" | none (as the code check's per-IP refusal) |

Errors: 42501 outside the anonymous actor of a tenant; 22023 for a malformed bucket or limits.
The phone is never written to logs or audit metadata unmasked; the token and its hash are never
logged anywhere (audit metadata drops unknown keys).

### 5. Consent withdrawal (addendum for #175, migration `0154_consent_withdrawal`) – Proposed

**Context.** #45 lets a parent answer the consent screen once; #175 lets a parent (own children)
or an adult student (self) withdraw and grant again the `messages` and `portal` scopes at any
time on Portal → Cài đặt → Đồng ý, lets staff record a withdrawal for a family only with a note,
and shows the state on the student profile. `consent_record` (slice A) stays append-only: every
change is a new dated row, the latest row per (student, scope) is the state (row 371).

**Options considered.** (a) Consent per parent (a `guardian_id` in every lookup): each parent
controls only their own messages and view. Rejected for now: every reader of consent (the message
worker, portal eligibility, the staff profile) reads "latest per child", the legal question is about the
child's data, and the owner has not asked for it; it stays a reversible later migration (row 365).
(b) Consent per child, latest decision wins, whoever made it (chosen; matches 0009, 0020, 0030).
(c) Deleting `portal_account_student` links on a portal withdrawal: rejected, the links are only
re-synced at sign-in, so a parent granting again from the settings page would not see the child
until the next sign-in; eligibility already filters them live.

**Decision (database, 0154).**

- `consent_record.note` (text, staff rows only, not blank, at most 500 characters,
  `consent_record_note_check`). Trigger `consent_record_staff_note` (BEFORE INSERT, every role,
  new rows only): a `staff` row needs a note when it withdraws, or when it grants a scope whose
  latest decision is a withdrawal made in the portal; else 23514 with constraint
  `consent_record_staff_note_required` (row 368).
- `consent_record_owner_insert` (owner role) also admits, for the anonymous actor, a `portal` row
  with no guardian written by an active **student** account for its own student (the definer
  checks the age). The app role's anonymous context still writes no consent row directly.
- `app_portal_eligible_students` (§1 "Eligibility"): an adult student is eligible unless their
  **own** latest portal decision (a row with no guardian) is `withdrawn`. A parent's decision made
  while the child was a minor does not lock out an adult; an adult's own withdrawal also ends their
  parents' view of them, because the guardian rule reads the latest row of any author (rows 365,
  367). Guardians and minor student accounts keep the 0009 rule.
- Definers (owner `iem_owner`, `search_path` pinned, EXECUTE for `iem_app` only, anonymous actor
  of a tenant only, else 42501; listed in the inventory of `tests/db/portal-sign-in.test.ts`):

```
app_portal_consent_settings(p_portal_account_id uuid)
  RETURNS TABLE (student_id uuid, full_name text, is_self boolean, is_adult boolean, can_change boolean,
                 visible boolean, messages_decision text, messages_decided_at timestamptz,
                 portal_decision text, portal_decided_at timestamptz,
                 data_use_decision text, data_use_decided_at timestamptz)      -- STABLE
app_portal_change_consent(p_portal_account_id uuid, p_student_id uuid, p_scope text, p_decision text,
                          p_confirmed boolean, p_wording_version text)
  RETURNS TABLE (consent_record_id bigint, student_id uuid, scope text, decision text, guardian_id uuid,
                 occurred_at timestamptz, changed boolean, remaining integer)  -- VOLATILE
```

  `app_portal_consent_settings`: for a guardian account every linked child who is a lead or
  enrolled, **including** a child whose portal consent was withdrawn (`visible = false`), so it
  can be granted again; `can_change` = the child is under 18 (row 367). For a student account the
  student while it sees its own pages; `can_change` = adult. Decisions and dates only: never who
  decided, a note or another family. Empty for an unknown, disabled, stale or other tenant's
  account. The #45 gate `app_portal_consent_status` is unchanged (a withdrawn child is still not
  "pending" there).
  `app_portal_change_consent`: one row, `source = 'portal'`, `guardian_id` = the account's
  guardian (NULL for a student account), `occurred_at = now()`, serialised per (student, scope)
  by an advisory lock; when the latest decision already equals `p_decision` nothing is written
  (`changed = false`, `consent_record_id` NULL). `remaining` = students the account sees
  afterwards. Errors: 22023 for a scope other than `messages`/`portal` (`data_use` is not
  changeable in the portal, row 366), an unknown decision, a NULL student or a wording label over
  64 characters; 22023 with constraint `consent_confirmation_required` for a portal withdrawal
  without `p_confirmed = true`; P0002 for anything the holder may not change (not their child,
  left, another tenant's, a parent for an adult child, a minor's own account, a stale or disabled
  account).
- Messages: no database change. `app_message_recipient` already returns the latest `messages`
  decision of the student and the worker skips every message without a grant, including those
  queued, held for quiet hours or waiting for approval before the withdrawal (rules run again at
  pickup). One-time codes never use the queue (ADR 0011 §6). The consent-request exemption is
  narrowed in the app (below; ADR 0011 §4 note).
- Audit: new action `consent.withdrawn` (no restricted family, like `consent.recorded`).
- Rollback `drizzle/down/0154_consent_withdrawal.sql` refuses while a staff note, a student's own
  portal row or a `consent.withdrawn` entry exists, then restores 0009's eligibility, 0020's
  insert rule and 0153's (merging records) audit list verbatim.

**Contract for the builder (#175).** Slice B owns the portal side, behind `FEATURE_CONSENT_WITHDRAWAL`
(`src/lib/env.ts`, `off | on`, default `off`, added to `.env.example`; `consentWithdrawalEnabled()`
in `src/features/consent-withdrawal/flag.ts`; off: the settings route and the action answer
`not_found`, the nav entry is hidden). The staff side (note field, audit action, profile) is
**not** behind the flag, because the database rule is live from 0154.

```ts
// src/features/consent-withdrawal/schema.ts
import { PORTAL_CHANGEABLE_CONSENT_SCOPES, CONSENT_DECISIONS, type ConsentScope } from "@/db/schema";
export const changeConsentSchema = z.strictObject({
  studentId: z.uuid(),
  scope: z.enum(PORTAL_CHANGEABLE_CONSENT_SCOPES),           // "messages" | "portal"
  decision: z.enum(CONSENT_DECISIONS),                        // "granted" | "withdrawn"
  confirm: z.boolean().optional(),                            // required true to withdraw "portal"
});
export type ConsentSettingsChild = {
  studentId: string; fullName: string;
  isSelf: boolean; isAdult: boolean; canChange: boolean; visible: boolean;
  scopes: Record<ConsentScope, { decision: "granted" | "withdrawn" | null; decidedAt: string | null /* ISO UTC */ }>;
};

// src/features/consent-withdrawal/service.ts (anonymous context, the session's tenant and account only)
// select * from app_portal_consent_settings($account)
getConsentSettings(tx: Tx, session: { tenantId: string; portalAccountId: string }): Promise<ConsentSettingsChild[]>;
// select * from app_portal_change_consent($account, $student, $scope, $decision, $confirm, wording)
// in a savepoint; wording = PORTAL_CONSENT_WORDING_VERSION when granting, NULL when withdrawing.
// When changed: one audit entry, same transaction, anonymous actor, entity student:
//   withdrawn -> "consent.withdrawn" { scope, source: "portal", guardianId, selfDecided: isStudentAccount,
//                explained: false, accessRemains?: remaining > 0 (portal scope only) }
//   granted   -> "consent.recorded"  { scope, decision: "granted", source: "portal", guardianId }
// Not changed (double submit): no audit entry, ok.
changeConsent(tx: Tx, session: { tenantId: string; portalAccountId: string; kind: "guardian" | "student" },
              raw: unknown, request?: AuditRequest): Promise<Result<{ changed: boolean; remaining: number }>>;

// src/app/portal/(app)/settings/consent/actions.ts
// requirePortal(); flag off -> fail("not_found"); account and tenant from the session, never the input.
// remaining === 0 -> delete the portal session, audit "portal.sign_out" (anonymous), clear the cookie,
// redirect to `${PORTAL_SIGN_IN_PATH}?notice=consent_withdrawn` (as #45 does for a decline).
changeConsentAction(input: unknown): Promise<Result<{ changed: boolean }>>; // redirects instead when signed out
```

Error mapping (portal): P0002 → `not_found` (404; other families, adult children, a minor's own
account); 22023 with constraint `consent_confirmation_required` → new error code
`consent.confirmation_required` (400, the page shows the confirmation step again); other 22023 →
`validation.invalid`; 42501 is a bug (500). New `ErrorCode` entries go in `src/lib/errors.ts`,
their Vietnamese text in `messages/vi.json` from the glossary (`ux-content`).

Staff side (slice A files, same PR):

- `recordConsentSchema.note` already exists (plumbing added with 0154); the form gains a
  "Ghi chú" field shown when the decision is "withdrawn" (and offered for grants). The service
  maps 23514 `consent_record_staff_note_required` to the field error `note:
  students.consent_note_required` (new `ErrorCode`) and checks it before the insert when the
  decision is `withdrawn`; 23514 `consent_record_note_check` → `note: validation.invalid`.
- `recordConsent` audits a withdrawal as `consent.withdrawn` (`source: "staff"`, `guardianId`,
  `selfDecided: false`, `explained: true`), a grant as `consent.recorded` as today. Never the note.
- Profile (AC3): `ProfileConsent` (`src/modules/records/students.ts`) gains `source`
  (`staff | portal | zalo`), `decidedBy` (`"parent" | "student" | "staff"`: portal row with a
  guardian, portal row without one, staff row) and `note` (staff rows only); `ConsentHistoryItem`
  gains `note`. Read under row security as today (student-records roles of the branch: owner,
  branch manager, sales, accountant; teachers and HR read no consent rows, so the section is not
  rendered for them). One query per profile (the existing index
  `consent_record_tenant_student_scope_idx`), no N+1.
- Messages (`src/lib/messaging/queue/rules.ts`, integrations-ai or the builder): the
  consent-request exemption applies only when **no** `messages` decision is recorded
  (`messagesConsent === null`); after a withdrawal the consent request is skipped too
  (`skipped_no_consent`, row 370). Update `queue.test.ts` ("the consent request is exempt" gains a
  `withdrawn` case that skips).

**Tests the builder adds** (the DB suite for 0154 is `tests/db/consent-withdrawal.test.ts`):
service tests as `iem_app` for `getConsentSettings` / `changeConsent` (audit rows and metadata;
no audit on a double submit; sign-out when `remaining = 0`); `recordConsent` with and without a
note (field error, audit action); the profile's consent section for owner, branch manager of the
branch, accountant, and no consent data for teacher and HR; `decideRules` for the consent
request after a withdrawal; Playwright at 375 px and 1280 px: parent withdraws messages, withdraws
the portal with confirmation (signed out when it was the last child), grants again; an adult
student withdraws for themselves; another family's student id answers 404; staff record a
withdrawal with a note and see it on the profile. The tenant-isolation suite must stay green (no
new table; the new definers are covered by the inventory).

**Consequences.** Consent stays one row stream per child; a later move to per-parent consent is a
migration on the readers listed above. Staff can no longer save a withdrawal without a note
(enforced in the database for every caller, including imports and seeds). An adult's own
withdrawal now closes the portal for them, which 0009 ignored.

## Consequences

- The anonymous context stays narrow; the only new reach is three functions with fixed
  answers. A bug in portal code cannot list families.
- `iem_owner` gets policies of its own on five tables. Any future definer function owned by
  `iem_owner` that runs in the anonymous context now **can** read students, guardians, links
  and consent of the tenant; definer functions are listed in a DB test
  (`tests/db/portal-sign-in.test.ts`, inventory) so a new one needs a reviewed change there.
  Side effect: `app_guardian_is_unlinked(id)`, called in the anonymous context, now sees links
  (before it always answered "unlinked" there); it returns a boolean for a known id only.
- Access follows the records: a child who leaves, a withdrawn consent or an unlinked guardian
  takes effect on the next portal request; staff do not have to disable accounts.
- Eligibility rules live in SQL. Changing them (e.g. a tenant setting for leads or a minimum
  student age) is a migration.
- Two concurrent verifies of one phone are serialised by the advisory lock; a staff member
  creating the same account at the same moment makes the verify fail with a unique violation
  (the visitor tries again).

## Log

- 2026-12-07: Accepted (architect, delegated). Migration `0009_portal_sign_in`.
- 2026-12-07: Review of #43, before merge: the code row must come from an earlier transaction
  with a guess counted, enforced with `one_time_code_guard`; an account follows its holder's
  new phone on the next sign-in instead of locking them out (`phone_conflict`); age 18 recorded
  as an assumption in `defaults.md`.
- 2026-12-07: Issue #64 (follow-ups of PR 63), migration `0010_portal_sign_in_hardening`:
  `app_portal_open_account` reports phone moves (audit `portal.phone_moved`); a stale account
  holding a phone given to another holder is detached at that holder's sign-in instead of
  answering `phone_conflict` (audit `portal.account_detached`; `portal_account.phone`
  nullable); `code_check_failure` stores failed code checks per IP bucket for a per-IP limit
  on the verify step.
- 2026-12-08: Issue #97, migration `0037_absence_portal_notice_cancel`: the portal absence form
  (§3); a portal report and its confirmation are written by one definer in the anonymous
  context.
- 2026-12-08: Issues #79 and #230 (item 3), migration `0040_portal_links`: signed portal links
  (§4): mint and redeem definers, no direct link access for the app role, portal-only target
  paths, no tokens in stored message texts or params, audit action `portal.link_sign_in`, the
  tenant's subdomain for the worker. After review of PR 239: links bound to the phone they were
  sent to (`sent_to_phone`), one live link per message, the full phone never shown to a link's
  holder (masked only; server-side pre-fill), the IP bucket accepted only in the exact
  `ipRateLimitBucket()` spelling, no `%` in target paths.
- 2026-12-17: Issue #175, migration `0154_consent_withdrawal` (§5, Proposed): withdrawing and
  granting again per scope in the portal for a parent (own minor children) or an adult student
  (self); an adult's own portal withdrawal counts in eligibility; staff withdrawals need a note;
  audit action `consent.withdrawn`. Defaults rows 365-371 (guesses).
