# 0027 – Platform support access to a center

**Status:** Proposed (architect, issue #185). Only the owner can change this to Accepted. The product owner
decided on 2026-12-30: **the center's owner approves each visit before it starts, with no emergency bypass**;
**support sees no personal data**; and approved the demo screens of §12. The other questions of §10 are open
and are built with their restrictive defaults. The order of work is in §13.

## Context

Platform support staff are outsiders to a center, and a center's data includes minors' data. Already
decided: a separate admin login on the reserved `admin` host with its own tables, cookie and second
factor (`0004` §8); one center at a time through `withTenant`, no cross-tenant query path, no
RLS-bypassing role, read-only, time-boxed, written to that center's audit log, no tuition, pay or
commission (`0006` §5). The default of 60 minutes and a required reason is still open (`defaults.md`
row 76).

What the code and schema do today (all migrations up to `0185` applied to an empty PostgreSQL 16):

- `withTenant()` refuses `platform`, and so does the database since migration
  `0185_platform_actor_closed` (PR 2 of §13): `app.actor_type = 'platform'` resolves to no actor on
  every login, and no login can insert an `audit_log` entry with `actor_type = 'platform'`.
- For 17 tables the read policies check tenant or branch only, not the actor: among them `app_user`
  (staff names and emails), `enrolment` and `transfer`. `tenant_setting` refuses only the anonymous
  actor. Reusing `iem_app` for support would therefore be open by default, and each new table would
  have to remember to exclude support.
- Policies apply to `PUBLIC`, table privileges only to `iem_app`. A new database role starts with
  nothing: no table, and of 458 functions only six trigger functions, which cannot be called.
- `audit_log` has no column for the support person's id.
- `admin` is reserved in `host.ts` and in the database, and answers "not found".

## Options

**Where read-only and "what support may see" are enforced**

1. `iem_app` with the `platform` actor, a `READ ONLY` transaction and extra restrictive policies.
   Open by default (see above); the application chooses the transaction mode; every future table is
   a chance to leak.
2. A new role `iem_support` with `SELECT` on chosen tables. Closed by default and cannot write, but
   reads whole rows, and a read can happen without an audit entry.
3. **A new role `iem_support` with no table privilege at all. It may only execute a short list of
   `SECURITY DEFINER` functions, each returning fixed columns, and a read needs an audit entry that
   is already committed.**

**Which screens support uses**

1. The center's own `/staff` screens with a "support" session. Every existing page, action, export
   and file route becomes reachable and must refuse correctly.
2. **Separate support screens on the `admin` host.** Center hosts never accept support at all.

**Second factor:** SMS or email codes (weak; adds a provider) / passkeys (phishing-resistant; a new
dependency and two flows) / **TOTP (RFC 6238, `node:crypto` only)**. TOTP can be phished. That is
accepted only because support sees no personal data (decided, §10); see §5, last paragraph.

## Decision

Option 3, option 2 and TOTP.

### 1. Database roles: who can do what

| Role | Support-related rights |
|---|---|
| `iem_support` (new, `NOBYPASSRLS`, no memberships, own `DATABASE_SUPPORT_URL`) | `EXECUTE` on the functions in §11 only. No table, column, sequence or `pgboss` right |
| `iem_app` | Reads `support_access` of its own center (center owner only); decides, cancels and ends it through three functions. No right on any `platform_admin*` table, no `EXECUTE` on support functions |
| `iem_owner` | Owns the functions. The operator script (§2) runs with it |

- **The actor is pinned to the login role.** `0185` closed `platform` for everybody; `0194` opened it for the
  support login alone. `app_current_actor_type()` then returns `platform` only when
  `session_user = 'iem_support'`, and for that role never anything else. `session_user` does not
  change inside a `SECURITY DEFINER` function, so support cannot pose as an owner, the system or a
  signed-out visitor, and the web app cannot pose as support, whatever settings they set.
- Policies on the admin tables admit `session_user IN ('iem_support', 'iem_owner')` only, so a
  faulty function called by `iem_app` still sees no admin row.
- `iem_support` cannot approve a request and `iem_app` cannot create or open one: approval by the
  center is a control between two database logins, not a check in one code path.

### 2. Admin accounts

- Tables without `tenant_id` (like `signed_out_ip_hit`, `0017`): forced RLS, no grants. Listed in §11.
- **Created, disabled, unlocked and reset only by an operator script** (`pnpm admin:account`, runs
  with `DATABASE_OWNER_URL`, runbook `docs/runbooks/support-access.md`). There is no sign-up, no
  admin-manages-admins screen, no seeded account outside development and test, and no shared account.
- `create` prints a one-time setup link (32 random bytes, only the SHA-256 stored, 30 minutes). On
  that page the person sets a password and registers the second factor; the account becomes active
  only when a first code is correct.
- **Disabled is final:** `reset` refuses a disabled account. Someone who returns gets a new account.
- `disable`, `reset` and a lock (§4) end the person's sessions, setup links, started sign-in and code checks,
  open requests and visits in the same transaction, with the audit entries of §8. Accounts are never deleted, because audit
  entries point at them.
- Center staff cannot use this login: accounts are not `app_user` rows and no function reads both.

### 3. Password and second factor

- Password: 14 to 128 characters, argon2id with the settings of `0004` §3; an unknown email is
  checked against a dummy hash.
- TOTP: 6 digits, 30 seconds, at most one step of clock drift either way. **Each time step is
  accepted once**: `last_totp_step` only increases, in one atomic update.
- The secret is encrypted with AES-256-GCM as in `0020` §3, with its own key `ADMIN_TOTP_KEY` (and
  `_PREVIOUS` during a key change) and the admin id as authenticated data. The database alone is
  not enough to make codes. The key is never given to the worker.
- Email, password and code are sent in **one form**, so there is no half-signed-in state.
- **Every failure gives the same answer**: unknown email, wrong password, wrong or used code, and an
  invited, locked or disabled account, also when the password and code are right. For all accounts that
  cannot sign in, `app_admin_sign_in_begin` returns what it returns for an unknown email (`ok`, no admin
  id, hash or secret); the app then checks a dummy hash and a dummy code, so the work is the same too.
  The real cause goes only to `platform_admin_event`.
- The one other answer is "too many attempts". It depends only on the number of recent attempts for the
  typed email or the IP bucket (§4), counted the same way for unknown emails. It never says "locked".
- A setup link that is unknown, used or expired gives one answer.
- **No self-service recovery:** no recovery codes, no reset email. An operator checks who is asking
  outside the system and runs `reset`, which removes the password, second factor and sessions and
  prints a new setup link. With a handful of accounts this is workable and leaves no second way in.
- Opening a center asks for a fresh code again.
- **Attempt rules, checked in the database.** `begin` creates an attempt and `finish` (or
  `app_support_visit_open`) uses it. An `attempt_id` works once, whatever the result, within 60 seconds,
  and only for its own `kind`. A `sign_in` attempt is bound to the account that `begin` found, a
  `step_up` attempt to the admin session that started it, and only that session can use it. Using it is
  one atomic update. Anything else is refused as a failed attempt.

### 4. Session, lockout, cookie and host

- Session: 32 random bytes, only the hash stored. Ends after 15 minutes idle or 4 hours in total. A
  new sign-in ends the person's earlier session. Checked **inside every database function**, not only
  by the app.
- Limits: 5 failed attempts in 15 minutes per typed email and per IP bucket; code checks at opening are
  counted apart, per account. An attempt counts as failed when it starts, and success clears only that
  attempt, so aborting a request gains nothing and a sign-in by the real person does not show in the count.
- **Lock:** after 10 failures in a row the account is locked until an operator unlocks it; the sign-in screen
  does not show this (§3). Failed sign-ins and failed code checks at opening share this one count.
  - **A successful sign-in sets the count back to 0.** It proves password and code. A right code at opening only
    takes its own count back. The 15-minute counts are never reset by a success.
  - **A lock ends everything at once**, not only new sign-ins: session, setup link, open requests and a
    running visit, with the entries of §8. Ten failures in a row may mean that someone is guessing, and has perhaps
    seen the password; a session that is already open cannot be told apart from theirs. Ending too much costs a new
    request; ending too little leaves a stranger inside a center.
  - The price: someone who knows a support email can end that person's visit by failing on purpose (it takes over
    15 minutes, because of the limits above). That hurts no center, is visible in `platform_admin_event`, and is
    accepted.
- Cookie `__Host-iem_admin_session`: `HttpOnly; Secure; SameSite=Strict; Path=/`, no `Domain`, no
  lifetime (session cookie). It is never sent to a center host, and center cookies never reach `admin`.
- `parseTenantHost` gains `{ kind: "admin" }`, only while the feature is on. On that host only
  `/admin/**` exists (`/` redirects there); on every other host `/admin/**` is "not found".
- **Every admin page and action checks the host itself** (`requireAdmin()`), because a Server Action
  can be posted to any page of any host by its id; the proxy's path rules do not stop that. Actions
  also use `isSameOriginRequest()`: sibling subdomains count as the same site for browsers.
- Answers carry `Cache-Control: no-store` and `noindex`; nothing on this host uses `'use cache'`.

### 5. Request, approval, visit

```
requested -> approved by the center's owner -> opened (the clock starts) -> ended or expired
   |            \-> approval cancelled | withdrawn | lapsed
   \-> declined | withdrawn | lapsed
```

- One row in `support_access` per visit: one support person, one center, a reason category and a
  written reason (10 to 500 characters), 15, 30 or 60 minutes (`CHECK`, 60 at most).
- **The center's owner approves each visit before it starts** (decided). Only an active owner of that
  center can. There is no emergency bypass: no other role, no operator script, no setting.
- **A request lapses 24 hours after it was made** (`request_expires_at`), answered or not. Approval does
  not extend it, so an approved visit that nobody opened cannot be opened later.
- Before the visit is opened, the owner can cancel the approval and support can withdraw the request.
  Both lock the row, as opening does: whichever commits first wins, and the other gets "no longer
  possible". Once opened, the owner uses **End now**.
- **Limits on requests**, so that owners are not flooded: one open request or visit per support person
  and center; at most 3 new requests per person and center, and 6 per center from all support staff, in
  24 hours. Withdrawn, declined and cancelled ones count. The function checks this under a
  transaction lock on the center (question 9).
- Opening needs the approval, a fresh code and an active center, and works once. `expires_at` is
  written then and can never be moved: no extension; a new visit is a new request.
- One open visit per support person, so two centers are never open at once.
- A visit ends at `expires_at`, or earlier: support ends it, **the center's owner ends it**, the
  person signs out or their session ends, or the account is disabled. Functions compare with
  `clock_timestamp()`, so a long transaction does not stretch the time.
- **Time running out writes nothing**, and there is no job for it: no audit entry, no notification and
  `ended_at` stays empty. The state "expired" or "lapsed" is computed from the times. The center already
  has the end time from the `support.opened` entry. A later try to use the visit writes `support.refused`.
  A session that runs out works the same way: access stops, and the center sees the visit as open until
  its end time or until the person signs in again, which ends the old session and visit with an entry.
- To find a center, support types its exact subdomain and gets its name and status. There is no list
  of all centers (question 4).

**Support sees no personal data** (decided). Adding a view with personal data needs a new decision by the
owner, an amendment of this record and a phishing-resistant second factor (passkeys).

### 6. `withTenant` and read-only

`withTenant` accepts a `PlatformContext` (§11), always on the `iem_support` pool in a `READ ONLY`
transaction with a 15-second statement timeout. `withTenantSnapshot*`, `audit()` and `writeAudit()`
refuse it. Showing one screen takes two transactions:

1. `app_support_view_open(...)` checks session, account, visit, center and time, writes the
   `support.viewed` entry to the center's audit log and a `support_view` row, and **commits**.
   It locks the visit row, so it cannot cross an **End now**.
2. `withTenant(platformContext, ...)` calls the read function of that view. The function checks
   everything again and that the `support_view` row matches the view, is under 30 seconds old and
   **was committed by another transaction**.

What the database guarantees, whatever the application does:

- No write path: no table privilege; read functions are `STABLE`, in which PostgreSQL refuses
  `INSERT`, `UPDATE` and `DELETE`; they also refuse to run outside a `READ ONLY` transaction.
  Their shared check, `app_support_read_begin`, is `VOLATILE` (see below); it only reads, and support cannot call it.
  PostgreSQL's own functions are covered below.
- No read without a permanent audit entry. The "another transaction" check
  (`xact IS DISTINCT FROM pg_current_xact_id_if_assigned()`) is required: without it one can open the
  view, switch the same transaction to read-only, read, and roll the audit entry back. This was
  reproduced in a prototype, and the check stops it, also with savepoints.
- No access after the time box, the end of the visit, sign-out or disabling. **All support functions
  refuse any isolation level but `READ COMMITTED`**: a `REPEATABLE READ` snapshot is older than an **End
  now** and would keep reading (reproduced, and stopped by this check). So every read that starts after
  the end is committed is refused, also through a cursor opened before the end: the checks are in a `VOLATILE`
  function and take a new snapshot when the read really starts. What was read before the end stays readable:
  a read already past its checks finishes, and a cursor already fetched from can return the rest of its rows
  until its transaction closes. A page already on the support person's screen cannot be taken back.
- The tenant and branches come from the visit row, not from the caller.

The only writes the functions in §11 make for `iem_support` are:

- in the admin tables: its own session, setup, attempts and events;
- in the center: its requests, visits and views, their audit entries, and **rows in `notification` for the
  center's active owners** (§9). The function chooses recipients, kind and link; the caller passes no text.

No other row of a center is written.

**Built-in functions.** `PUBLIC` may execute many PostgreSQL functions, and `iem_support` with it.

- Large objects (`lo_*`, `loread`, `lowrite`) are a real write path outside our tables. The bootstrap
  script revokes them from `PUBLIC` in this database; the app does not use them. Only a superuser can do
  that: the database owner gets just a warning. So the script checks the result and stops if
  `iem_support` can still execute one, and the catalog test repeats the check.
- **Accepted exceptions**, which reach no stored center data: advisory locks (the app needs them through
  `PUBLIC`), `pg_notify`, `pg_sleep`, `set_config`, `pg_logical_emit_message`, and reading the catalog.
  Someone holding the support login could use them to slow the app down, not to read or change data.
  The role gets a low connection limit, and `NOLOGIN` (Rollback) stops it. Temporary tables are already
  revoked.
- **Other databases on the same server.** All of the above holds for this database only. A login role belongs to
  the whole server, and `PUBLIC` may by default connect to every other database there (also `postgres` and
  `template1`), create temporary tables and write large objects in it. In development that is harmless. **Before
  `iem_support` gets a password anywhere else**, the administrator must limit it to this database: take `CONNECT`
  from `PUBLIC` on every other database (and grant it to the roles that need it), or admit `iem_support` for this
  database only in `pg_hba.conf`. Then check it: a connection to each other database must be refused. A database
  created later is open again, so the check belongs in the runbook (PR 6). Where neither is possible, the role
  gets a server of its own or no password.
- If a hosting provider allows no such revoke, large objects may become an accepted exception only
  through an amendment of this record.

### 7. What support can see

**No personal data** (decided). Three views with figures, codes and states only.

| View | Shows | Never shows |
|---|---|---|
| `overview` | Center name, subdomain, status, time zone; branches (code, name, status); number of classes per status; number of staff logins per role and status; active-student counts per branch and month (row 262) | Any person's name, email or phone; branch address; setting values |
| `delivery` | Family and staff messages of the last 7 days: number per type, status and error code; oldest waiting time | Recipients, text, parameters, masked phones, cost |
| `imports` | Imports of the last 30 days: kind, branch code, status, times, number of rows | File names, headers, mapping, rows, error files, who ran it; imports of payments |

Everything else is out of reach because `iem_support` has no function that returns it:

- **Restricted figures:** tuition, payments, receipts, prices, discounts, promotions, pay, commission,
  targets, message cost.
- **Secrets:** credentials, sessions, one-time codes, all link tokens, channel credentials, storage keys.
- **People and minors:** students, guardians, teachers, leads, attendance and its notes, absence
  reasons, scores, lesson reports, conversations, consent, leave, custom fields.
- **Free text** of any kind, setting values, and the center's audit log.
- **Files:** no storage adapter call, export, download, PDF, search or API on the admin host.

A new view is a migration plus an amendment of this record. Never `SELECT *` or `to_jsonb(row)`.

### 8. Audit

In the **center's** `audit_log`, `actor_type = 'platform'` with the new column `platform_admin_id`,
entity `support_access`:

| Action | When | Data |
|---|---|---|
| `support.requested` | Support asks | `reasonCode`, minutes |
| `support.withdrawn` | Support takes it back, approved or not; or the account is closed (actor as for `support.ended`) | `endReason` |
| `support.approved`, `support.declined` | The owner decides (actor = that user) | – |
| `support.approval_cancelled` | The owner takes the approval back before the visit is opened (actor = that user) | – |
| `support.opened` | The visit starts | `expiresAt` |
| `support.viewed` | **Every** screen load, not merged | `view` |
| `support.refused` | A known visit was used when not open, ended, expired, of a suspended center or for an unknown view | `view` (null if unknown), `refusal` |
| `support.ended` | Ended before its time by support, sign-out, a new sign-in, an operator action or the owner (actor = who ended it; `system` for an operator action; the support account itself for a lock) | `endReason` |

- **Not recorded:** a request lapsing and a visit running out of time (§5). The audit viewer shows the end
  time of the "opened" entry, so the owner can tell.
- The written reason stays in `support_access`; the audit entry has its id only, because free text may
  contain personal data. The form asks not to name people. It is never logged.
- `CHECK`: `platform_admin_id` only with `platform`; required for new rows by the insert policy, which
  also lets only `iem_support` sessions write `platform` entries, and them nothing else (`0194`). `support.*`
  entries, whoever the actor is, can only be written by the functions of §11 (`current_user = 'iem_owner'`), so
  the web app's login cannot forge an approval. Refusals are returned as an outcome,
  not raised, so that their audit entry is not rolled back.
- New audit category `support`: read by the owner only, not by other staff.
- Events without a center (sign-in, failure, lock, account changes, center lookup) go to the
  append-only `platform_admin_event`, with the IP bucket hash. The support person's IP address is not
  put in the center's log.

### 9. What the center sees

- An in-app notification to every active owner for a new request, an opened visit and a visit ended
  before its time (not to the owner who ended it). Nothing when time runs out, a request lapses, or it is
  withdrawn or cancelled. A notification has a kind and a link to the request, never the written reason.
- Settings → support access (owner only): who (a support code such as `HT-01`, question 6), the
  category and written reason, time asked for, state, end time, screens opened; **Approve**, **Decline**,
  **Cancel approval** (approved, not opened) and **End now** (opened).
  In this version the history shows no end time, as in the approved demo.
- The same entries in the audit log viewer. The owner's data export (`0018`) includes
  `support_access` and leaves out `support_view`.

### Refused entry points

- Every center host page, action and route (`/staff`, `/teacher`, `/portal`, `/login`, `/l`, `/api`):
  no center code reads the admin cookie, and `requireStaff()` and `requirePortal()` know no
  `platform` session.
- On the admin host: everything but `/admin/**`, so all of `/api/**`. The health and metrics paths
  bypass the proxy on every host, as today, and return no center data.
- Background work: no `pgboss` right, no job type with a `platform` requester.
- Suspended and closed centers (question 5).

### Feature flag and settings

- `FEATURE_SUPPORT_ACCESS` (default `off`): the center screens and the admin host. Off means "not
  found" on the admin host and for every admin action.
- `ADMIN_HOST` (default `off`): whether this instance serves the `admin` host. Only such an instance
  gets `DATABASE_SUPPORT_URL`, `ADMIN_TOTP_KEY` and `ADMIN_HMAC_KEY`. In production,
  run it as a separate instance of the same image, so the web app that serves centers never holds these
  secrets.
- **`ADMIN_HMAC_KEY`** (at least 32 characters) makes `email_hmac` and `ip_key`:
  `HMAC-SHA256(ADMIN_HMAC_KEY, "iem:admin-email:" + lower(btrim(email)))` and `"iem:admin-ip:" + ipRateLimitBucket(ip)`.
  It is not `AUTH_EMAIL_HMAC_KEY`, so admin rows cannot be matched with sign-ins at centers. Changing it
  only restarts the 15-minute counts; locks stay. As with the other keys, only development and test have
  a built-in value.
- Startup error if `ADMIN_HOST=on` without the feature flag, any of the three secrets, or (staging,
  production) `TRUSTED_PROXY_HOPS` above 0, since the IP limits need the client address.

### 10. Business questions

**Decided by the product owner on 2026-12-30** (`defaults.md` rows 486 and 487):

| # | Question | Decision |
|---|---|---|
| 1 | Must the center approve each visit? | Yes. The center's owner approves each visit before it starts. No emergency bypass, also when the owner cannot sign in |
| 3 | May support see personal data (names, phones, a student's record)? | No personal data |

**Still open.** Each default is the most restrictive workable one; the design allows relaxing it later.

| # | Question | Default until answered | `defaults.md` |
|---|---|---|---|
| – | Read-only, 60 minutes at most, a required reason, logged? | Yes to all four | 76 |
| 2 | How is the center told? | In the app, every owner, at request, opening and early end. Email later | 488 |
| 4 | May support see a list of all centers? | No. They type the exact subdomain | 489 |
| 5 | May support open a suspended or closed center? | No, active centers only | 490 |
| 6 | Does the center see the support person's name? | A support code; the platform can say who it is on request | 491 |
| 7 | Who may have a support account, and who approves creating one? | Named platform employees only; the product owner approves each one; reviewed every 3 months | 492 |
| 8 | How long are requests, views and admin events kept? | As long as the center's audit log; nothing deleted automatically | 493 |
| 9 | How long is a request valid, and how many may be sent? | 24 hours; the limits of §5 | 494 |
| 10 | Which reason categories are there? | The four of §11 | 495 |

### 11. Contract for the builders

**Tables** (architect migration; RLS enabled and forced on all)

| Table | Columns (besides `id`, `created_at`) |
|---|---|
| `platform_admin` | `email` (normalised, unique), `support_code` (unique), `status` (`invited`, `active`, `locked`, `disabled`), `failed_in_a_row`, `disabled_at` |
| `platform_admin_credential` | `platform_admin_id` (PK), `password_hash`, `totp_secret_encrypted`, `last_totp_step`, `updated_at` |
| `platform_admin_setup_token` | `platform_admin_id`, `token_hash` (unique), `expires_at`, `ended_at`; one live per account |
| `platform_admin_session` | `platform_admin_id`, `token_hash` (unique), `last_seen_at`, `idle_expires_at`, `expires_at`, `ended_at` |
| `platform_admin_attempt` | `platform_admin_id` (null when the account is unknown or cannot sign in), `kind` (`sign_in`, `step_up`), `session_id` (`CHECK`: set exactly for `step_up`), `email_hmac` (`sign_in` only), `ip_key`, `expires_at` (60 seconds), `used_at`, `succeeded_at` |
| `platform_admin_event` | `platform_admin_id`, `event` (closed list), `ip_key`, `data`; append-only |
| `support_access` | `tenant_id`, `platform_admin_id`, `support_code` (copy), `reason_code` (closed list below), `reason_text`, `minutes`, `request_expires_at`, `decision`, `decided_by_user_id`, `decided_at`, `opened_session_id`, `opened_at`, `expires_at`, `ended_at`, `end_reason` (closed list below) |
| `support_view` | `tenant_id`, `support_access_id`, `view_code` (closed list), `opened_at` (instead of `created_at`), `xact` (`xid8`) |

**Closed lists** (`CHECK`):

- `reason_code`: `delivery`, `import`, `setup`, `other`. Built as the default of question 10, still open; another
  list needs a small migration. Vietnamese labels: glossary, `supportReason`. The category informs
  the owner only; it never changes what support can see.
- `decision`: `approved`, `declined`.
- `end_reason`: `withdrawn`, `approval_cancelled` (before opening); `support_ended`, `owner_ended`,
  `signed_out`, `session_replaced` (after opening); `account_closed` (either). `ended_at` and `end_reason`
  are set together, and never for a lapsed request or an expired visit.
- `notification.kind` gains `support.requested`, `support.opened`, `support.ended`, and
  `notification.entity_type` gains `support_access`. The insert policy for them admits `iem_owner`'s
  functions only; `iem_app` still cannot insert.

`support_access` and `support_view` are tenant-owned: composite keys on `(tenant_id, id)`, indexes led
by `tenant_id`, a guard trigger that allows only the transitions of §5. `iem_app` gets `SELECT` on
`support_access` without `opened_session_id`, for the owner role of the center only. `audit_log` gains
`platform_admin_id` (FK, no cascade) and the §8 actions.

**Functions for `iem_support`** (`SECURITY DEFINER`, pinned `search_path`; the session hash comes from
`app.admin_session_hash`; `*` = also before sign-in). Every outcome is listed in
`src/features/support-access/types.ts`; `no_session` is one of them wherever a session is needed.

```
app_admin_setup_check(token_hash)*                     -> outcome (ok | invalid), admin_id, email, expires_at
app_admin_setup_complete(token_hash, password_hash, totp_secret, step)*    -> outcome
app_admin_sign_in_begin(email, email_hmac, ip_key)*    -> attempt_id, outcome (ok | too_many_attempts), admin_id, password_hash, totp_secret
app_admin_sign_in_finish(attempt_id, verified, step, token_hash)*          -> outcome (ok | refused)
app_admin_session_touch()                              -> admin_id, support_code, expires_at
app_admin_sign_out()                                                       -> void
app_admin_step_up_begin(ip_key)                        -> attempt_id, outcome, totp_secret
app_support_center_find(subdomain)                     -> tenant_id, name, status
app_support_request_create(tenant_id, reason_code, reason_text, minutes)   -> outcome, id
app_support_request_list()                             -> own requests and visits
app_support_request_withdraw(id)                                           -> outcome
app_support_visit_open(id, attempt_id, verified, step)                     -> outcome, expires_at
app_support_visit_end(id)                                                  -> outcome
app_support_view_open(id, view_code)                                       -> outcome, view_id
app_support_read_overview() | _delivery() | _imports()   STABLE, read-only -> fixed columns
```

**Functions for the operator script** (login `iem_owner` only, granted to nobody): `app_admin_account_create(email,
support_code, setup_token_hash)`, `_reset(id, setup_token_hash)`, `_unlock(id)`, `_disable(id)`. They exist because
one transaction must end the account's requests and visits in each center and write that center's entry.

**Functions for `iem_app`** (the center's owner only, 42501 otherwise):
`app_support_access_decide(id, decision)`, `app_support_access_cancel_approval(id)` (approved and not
opened), `app_support_access_end(id)` (opened). Each returns `ok`, `not_found` or `not_possible`. The state of a row comes from
`app_support_access_state(...)`, so app and database agree on "lapsed" and "expired".

A step is accepted at most two steps from the database's clock: one of drift, one between the two servers.

The read functions need narrow `TO iem_owner` changes for the `platform` actor on
`active_student_count`, `message`, `staff_message` and `import_job` (never payment imports), done in `0194`. The
`iem_app` rules of those tables stay as they are.

**Context type** (`src/db/context.ts`)

```ts
export type PlatformContext = {
  actorType: "platform";
  tenantId: string;
  userId: null;
  role: null;
  branchIds: string[];        // always empty; the database loads them from the visit's center
  platformAdminId: string;
  supportAccessId: string;
  supportViewId: string;
  adminSessionHash: string;   // SHA-256 of the cookie token, never the token; never logged
};
```

**Code layout.** `src/db/support.ts` (the pool and the wrappers of the functions above; importable only
from `src/features/support-access/admin/`, enforced by ESLint), `src/lib/auth/admin/` (cookie, TOTP,
`requireAdmin()`), `src/features/support-access/{admin,center}/`.

| Route | Host | Server actions |
|---|---|---|
| `/admin/sign-in` | admin, public | `adminSignIn({ email, password, code })` |
| `/admin/setup/[token]` | admin, public, `Referrer-Policy: no-referrer` | `completeAdminSetup({ token, password, code })` |
| `/admin` (find a center, own requests) | admin | `adminSignOut()`, `findCenter({ subdomain })`, `requestSupportAccess({ tenantId, reasonCode, reason, minutes })`, `withdrawSupportRequest({ id })`, `openSupportVisit({ id, code })` |
| `/admin/visits/[id]` | admin | `endSupportVisit({ id })` |
| `/admin/visits/[id]/delivery`, `/admin/visits/[id]/imports` | admin | – |
| `/staff/settings/support-access` | center, owner only | `decideSupportAccess({ id, decision })`, `cancelSupportApproval({ id })`, `endSupportAccess({ id })` |

Setup detail: the new TOTP secret is shown as text and an `otpauth://` link; no QR library is added.
Until setup is finished it is kept only in an encrypted form field bound to the setup link and expiring
with it. Actions answer as in `0007`. Pages call `beginPageView()` before opening a view, so a prefetch
writes no entry. Center staff who are not the owner get an audited 403 on the settings page.

### Required tests

1. **Grants (catalog test):** `iem_support` has no privilege on any table, column, sequence or schema
   but `USAGE` on `public`, no role membership, and `EXECUTE` on exactly the listed functions, so a
   later migration cannot widen it unnoticed. `iem_app` has none on the admin tables or functions.
   Revoke the six trigger functions now executable by `PUBLIC`. No large-object function is executable by
   `iem_support` (§6).
2. **Actor pin:** `iem_support` posing as `user`, `system` or `anonymous`, and `iem_app` posing as
   `platform`, are no actor; `iem_app` cannot insert a `platform` audit entry.
3. **Isolation:** a visit to center A reads nothing of B, also with B's tenant id in the settings; a view
   of one visit does not serve another; another admin's visit is refused.
4. **Read-only:** direct writes, a read outside `READ ONLY`, and the same-transaction and savepoint
   attempts of §6 are refused; every support function refuses `REPEATABLE READ` and `SERIALIZABLE`; a
   full visit changes no center table (row counts and `updated_at`) but `support_access`, `support_view`,
   `audit_log` and `notification`.
5. **Life of a visit:** not approved, declined, lapsed (also when approved), approval cancelled, withdrawn
   after approval, cancel and open at the same time, opened twice, expired in the middle of a transaction,
   ended by the owner between two reads of one transaction, signed out, account disabled, center
   suspended. Running out of time writes no entry and no notification. Request limits, also in parallel.
6. **Leak test:** marker values in the seed for names, phones, emails, amounts, notes, file names and
   tokens never appear in any function result or page.
7. **Sign-in:** same answer for every failure (§3), also for a locked account with the right password and
   code; the same count and "too many attempts" for known and unknown emails; limits under parallel
   requests, code used twice, drift limits, setup link reuse, secret not decryptable for another admin id.
   An `attempt_id` used twice, too late, for the other kind or from another session is refused.
8. **Entry points:** extend `src/app/entry-points.test.ts` so every admin page and action calls
   `requireAdmin()`; admin actions posted to a center host and staff actions posted to the admin host
   are refused; each cookie is useless on the other host; flag off means 404.
9. **Center side:** only the owner decides and reads; the other owner of the same center may cancel or end; owners
   of other centers get "not found"; every action of §8 appears in the viewer with its support code.
10. Playwright: the whole flow at 375 px and 1280 px, including **End now** while support has it open.

### Rollback

- **Fast:** flag off. The admin host disappears; `ALTER ROLE iem_support NOLOGIN` (runbook) also closes
  the database door without a deploy.
- **Migrations:** the down scripts drop functions, policies and tables and restore the previous
  policies. As in earlier migrations, they refuse to run while `audit_log` holds `support.*` or
  `platform` entries: a center's audit history is never deleted. Rolling back PR 5 returns
  to `0185`'s state, in which nobody is `platform`.
- The role is created by `scripts/db/bootstrap.sql`, run by a database administrator before the
  migration (`iem_owner` cannot create roles). The migration stops with a clear message if it is missing.

### 12. Demo screens for the owner's approval

**Approved by the product owner on 2026-12-30.** Static design pages with fake data (`DESIGN_ONLY_PAGES`, `/design/185/...`), at 375 px and 1280 px:

1. Admin sign-in, with the general error and the "too many attempts" state (never "locked", §3).
2. First-time setup: password and second factor.
3. Admin home: find a center, my requests and their states.
4. Request form: reason category, written reason, length.
5. Opening an approved visit: fresh code, what will be logged.
6. Center overview during a visit: read-only banner, time left, **End visit**.
7. Message delivery and imports.
8. Visit ended, expired, declined.
9. Center owner: notification and the approve or decline screen (phone first).
10. Center owner: Settings → support access, with **Cancel approval**, an open visit, **End now** and history.
11. Center owner: the audit log with support entries.

### 13. Order of work

| PR | Who | Content | Before the demo is approved? |
|---|---|---|---|
| 1 | architect | This record | Yes |
| 2 | architect | Done: migration `0185_platform_actor_closed`. `platform` is no actor and no login writes a `platform` audit entry; tests that simulated the actor changed with it (needed whatever the answers are) | Yes |
| 3 | ux-content | Demo screens of §12, glossary terms | Yes |
| 4 | platform-engineer | `iem_support` in bootstrap, CI and compose, with the large-object revoke and its check (§6); TOTP and secret encryption as plain tested functions. No route, no use | Yes |
| 5 | architect | Done: migration `0194_support_access`: tables, functions, audit actions, the `platform` actor and entries for `iem_support` only, contract types, tests 1 to 7 and 9 of "Required tests" at database level. Open questions use their defaults | No |
| 6 | platform-engineer | Flag, admin host, support pool in `withTenant`, sign-in, setup, operator script, runbook (with the check of the server's other databases, §6) | No |
| 7 | fullstack-builder | Center side: notification, approval, settings page | No |
| 8 | fullstack-builder | Admin side: request, visit, three views | No |
| 9 | qa | Remaining isolation, leak and Playwright tests; flag on in staging only after they pass | No |

**Notes for PR 6** (the database cannot check these two):

- `email_hmac` is made from `lower(btrim(email))`, the form in which `app_admin_sign_in_begin` looks the account up.
  From the text as typed, each spelling of one email would get its own five attempts.
- `app_admin_sign_in_begin` is **committed before** the password and code are checked, and
  `app_admin_sign_in_finish` runs in a second transaction. In one transaction, an aborted request would roll the
  counted attempt back. The same holds for `app_admin_step_up_begin` and `app_support_visit_open`.

## Consequences

- Support is closed by default: a new table or screen stays invisible to support without anyone
  having to remember it.
- Support can answer "is the center set up, are messages going out, did the import run", not "what is
  wrong with this student's record". For that the center shares its screen or describes the case.
- Because approval is required, support cannot look into a center whose owner is not reachable.
- One more database login, connection pool and secret to run, and a role to create in every environment.
- `scripts/usage.mts` stays the platform's way to read billing counts; support visits do not replace it.
- **Remaining risks:** someone who fully controls the admin instance could make a session for an
  existing admin, because password and code are checked in the app. They would still need the center's
  approval, see only the three views, and leave audit entries. Someone with `iem_owner` or superuser
  access is outside this design; that is limited by hosting access rules.
- When accepted, this replaces the placeholder in `0006` §5 and closes the "Platform support context"
  open item in `architecture.md` §5.

## Log

- 2026-12-30: Proposed by the architect (#185). Role, actor pin and the two-transaction read were tried
  out on a local PostgreSQL 16 with migrations up to `0183`.
- 2026-12-30: PR 2 of §13 done: `0185_platform_actor_closed` closes the `platform` actor for every login.
- 2026-12-30: The product owner decided questions 1 (the center's owner approves each visit, no emergency
  bypass) and 3 (no personal data). The rest stays open and the status stays Proposed. Settled the points
  from the reviews of PR #668 and #670: one answer for every sign-in failure, reads stopping at **End now**,
  notification writes and request limits, `attempt_id` rules, `ADMIN_HMAC_KEY`, built-in functions, lapse
  and cancel of an approved visit, what expiry records, the reason list. The isolation-level check and the
  large-object revoke were tried out on a local PostgreSQL 16.
- 2026-12-30: PR 4 of §13 done: the `iem_support` role in bootstrap, CI and compose with the large-object
  revoke and check, and the unused TOTP and secret encryption functions in `src/lib/auth/admin/`.
- 2026-12-30: The product owner approved the demo screens; the open questions are built with their defaults.
  PR 5 of §13 done: `0194_support_access`. Settled before it: a lock ends running visits, a successful sign-in resets
  the count of failures in a row (§4), and what must be limited on the server before the role gets a password (§6).
- 2026-12-30: After the review of PR #686, `0194` changed before its merge: closing an account also uses up its started
  checks, only the support functions can write `support.*` entries, a cursor opened before **End now** is refused (§6);
  notes for PR 6 (§13).
- 2026-12-30: PR 6 of §13 done: the flag, the admin host, the support pool in `withTenant`, sign-in, setup, sign-out,
  the fresh-code check for PR 8 (`features/support-access/admin/step-up.ts`), the operator script and
  `docs/runbooks/support-access.md`. `/admin` shows only its title and the approval rule until PR 8. A change of
  `ADMIN_TOTP_KEY` does not re-encrypt stored secrets (the support login has no function for it): accounts are reset.
- 2026-12-30: PR 7 of §13 done: the center owner's side behind `FEATURE_SUPPORT_ACCESS` (Settings → support access with
  approve, decline, cancel the approval, **End now** and history; the notifications; support code and screen in the audit
  log viewer). No schema change.
- 2026-12-30: PR 8 of §13 done: the support person's screens on the admin host (find, request, my requests, open, the three
  views, end, and the states after). No schema change. Three routes beyond §11's table: `/admin/request/[subdomain]` (the
  form) and `/admin/requests/[id]` (where a request stands; it opens no screen of the center and writes nothing), and
  `/admin/visits/[id]/open` for the fresh code. The admin host shows times in `Asia/Ho_Chi_Minh`.
