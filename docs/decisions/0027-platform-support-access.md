# 0027 – Platform support access to a center

**Status:** Proposed (architect, issue #185). Only the owner can change this to Accepted. Nothing
is built until the open questions in §10 are answered and the demo screens in §12 are approved,
except the parts listed in §13.

## Context

Platform support staff are outsiders to a center, and a center's data includes minors' data. Already
decided: a separate admin login on the reserved `admin` host with its own tables, cookie and second
factor (`0004` §8); one center at a time through `withTenant`, no cross-tenant query path, no
RLS-bypassing role, read-only, time-boxed, written to that center's audit log, no tuition, pay or
commission (`0006` §5); 60 minutes and a required reason (`defaults.md` row 76, still open).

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
accepted only because the first version shows no personal data; see §5, last paragraph.

## Decision

Option 3, option 2 and TOTP.

### 1. Database roles: who can do what

| Role | Support-related rights |
|---|---|
| `iem_support` (new, `NOBYPASSRLS`, no memberships, own `DATABASE_SUPPORT_URL`) | `EXECUTE` on the functions in §11 only. No table, column, sequence or `pgboss` right |
| `iem_app` | Reads `support_access` of its own center (center owner only); decides and ends it through two functions. No right on any `platform_admin*` table, no `EXECUTE` on support functions |
| `iem_owner` | Owns the functions. The operator script (§2) runs with it |

- **The actor is pinned to the login role.** Since `0185` nobody is `platform`; PR 5 opens it for the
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
- `disable` ends the person's sessions, setup links and visits in the same statement. Accounts are
  never deleted, because audit entries point at them.
- Center staff cannot use this login: accounts are not `app_user` rows and no function reads both.

### 3. Password and second factor

- Password: 14 to 128 characters, argon2id with the settings of `0004` §3; an unknown email is
  checked against a dummy hash.
- TOTP: 6 digits, 30 seconds, at most one step of clock drift either way. **Each time step is
  accepted once**: `last_totp_step` only increases, in one atomic update.
- The secret is encrypted with AES-256-GCM as in `0020` §3, with its own key `ADMIN_TOTP_KEY` (and
  `_PREVIOUS` during a key change) and the admin id as authenticated data. The database alone is
  not enough to make codes. The key is never given to the worker.
- Email, password and code are sent in **one form**, so there is no half-signed-in state. Every
  failure gives the same answer.
- **No self-service recovery:** no recovery codes, no reset email. An operator checks who is asking
  outside the system and runs `reset`, which removes the password, second factor and sessions and
  prints a new setup link. With a handful of accounts this is workable and leaves no second way in.
- Opening a center asks for a fresh code again.

### 4. Session, lockout, cookie and host

- Session: 32 random bytes, only the hash stored. Ends after 15 minutes idle or 4 hours in total. A
  new sign-in ends the person's earlier session. Checked **inside every database function**, not only
  by the app.
- Limits: 5 failed attempts in 15 minutes per account and per IP bucket. After 10 failures in a row
  the account is locked until an operator unlocks it. An attempt counts as failed when it starts and
  is cleared only by success, so aborting a request gains nothing. Someone could lock support out on
  purpose; that hurts no center and is accepted.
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
          \-> declined | withdrawn | lapsed after 24 hours
```

- One row in `support_access` per visit: one support person, one center, a reason category and a
  written reason (10 to 500 characters), 15, 30 or 60 minutes (`CHECK`, 60 at most).
- Approval is the recommended default (question 1, §10). Only an active owner of that center can
  give it. Without an answer the request lapses 24 hours after it was made.
- Opening needs the approval, a fresh code and an active center, and works once. `expires_at` is
  written then and can never be moved: no extension; a new visit is a new request.
- One open visit per support person, so two centers are never open at once.
- A visit ends at `expires_at`, or earlier: support ends it, **the center's owner ends it**, the
  person signs out or their session ends, or the account is disabled. Functions compare with
  `clock_timestamp()`, so a long transaction does not stretch the time; no job is needed for expiry.
- To find a center, support types its exact subdomain and gets its name and status. There is no list
  of all centers (question 4).

**Before any view with personal data is added** (question 3), this record must be amended and the
second factor must become phishing-resistant (passkeys).

### 6. `withTenant` and read-only

`withTenant` accepts a `PlatformContext` (§11), always on the `iem_support` pool in a `READ ONLY`
transaction with a 15-second statement timeout. `withTenantSnapshot*`, `audit()` and `writeAudit()`
refuse it. Showing one screen takes two transactions:

1. `app_support_view_open(...)` checks session, account, visit, center and time, writes the
   `support.viewed` entry to the center's audit log and a `support_view` row, and **commits**.
2. `withTenant(platformContext, ...)` calls the read function of that view. The function checks
   everything again and that the `support_view` row matches the view, is under 30 seconds old and
   **was committed by another transaction**.

What the database guarantees, whatever the application does:

- No write path: no table privilege; read functions are `STABLE`, in which PostgreSQL refuses
  `INSERT`, `UPDATE` and `DELETE`; they also refuse to run outside a `READ ONLY` transaction.
- No read without a permanent audit entry. The "another transaction" check
  (`xact IS DISTINCT FROM pg_current_xact_id_if_assigned()`) is required: without it one can open the
  view, switch the same transaction to read-only, read, and roll the audit entry back. This was
  reproduced in a prototype, and the check stops it, also with savepoints.
- No access after the time box, the end of the visit, sign-out or disabling.
- The tenant and branches come from the visit row, not from the caller.

The only writes `iem_support` can cause are the ones the volatile functions in §11 make: its own
session, attempts, requests, visits, views and audit entries. None touches center data.

### 7. What support can see in the first version

Three views with **no personal data**: figures, codes and states only.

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
| `support.requested`, `support.withdrawn` | Support asks or takes it back | `reasonCode`, minutes |
| `support.approved`, `support.declined` | The owner decides (actor = that user) | – |
| `support.opened` | The visit starts | `expiresAt` |
| `support.viewed` | **Every** screen load, not merged | view code |
| `support.refused` | A known visit was used when ended, expired or for an unknown view | view code, `reasonCode` |
| `support.ended` | Ended by support, sign-out, disabling or the owner (actor = who ended it) | `reasonCode` |

- The written reason stays in `support_access`; the audit entry has its id only, because free text may
  contain personal data. The form asks not to name people. It is never logged.
- `CHECK`: `platform_admin_id` only with `platform`; required for new rows by the insert policy, which
  also lets only `iem_support` sessions write `platform` entries (PR 5 replaces `0185`'s policy, which
  refuses them from everyone). Refusals are returned as an outcome,
  not raised, so that their audit entry is not rolled back.
- New audit category `support`: read by the owner only, not by other staff.
- Events without a center (sign-in, failure, lock, account changes, center lookup) go to the
  append-only `platform_admin_event`, with the IP bucket hash. The support person's IP address is not
  put in the center's log.

### 9. What the center sees

- An in-app notification to every active owner for a new request, an opened visit and an ended one.
- Settings → support access (owner only): who (a support code such as `HT-01`, question 6), the
  written reason, time asked for, state, screens opened; **Approve**, **Decline** and **End now**.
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
  gets `DATABASE_SUPPORT_URL` and `ADMIN_TOTP_KEY`. In production, run it as a separate instance of the
  same image, so the web app that serves centers never holds these secrets.
- Startup error if `ADMIN_HOST=on` without the feature flag, either secret, or (staging, production)
  `TRUSTED_PROXY_HOPS` above 0, since the IP limits need the client address.

### 10. Open business questions

Not answered by row 76, row 262 or the specs. Each default is the most restrictive one; the design
allows relaxing it later. The analyst adds them to `defaults.md`.

| # | Question | Recommended default |
|---|---|---|
| 1 | Must the center approve each visit, or is telling them enough? | The center's owner approves every visit. No emergency way round it, also when the owner cannot sign in |
| 2 | How is the center told? | In the app, every owner, at request, opening and end. Email later |
| 3 | May support ever see personal data (names, phones, a student's record)? | No. Figures and states only; widening needs a new decision |
| 4 | May support see a list of all centers? | No. They type the exact subdomain |
| 5 | May support open a suspended or closed center? | No, active centers only |
| 6 | Does the center see the support person's name? | A support code; the platform can say who it is on request |
| 7 | Who may have a support account, and who approves creating one? | Named platform employees only; the product owner approves each one; reviewed every 3 months |
| 8 | How long are requests, views and admin events kept? | As long as the center's audit log; nothing deleted automatically |

Row 76 itself (read-only, 60 minutes, reason, logged) is still marked open and needs confirming.

### 11. Contract for the builders

**Tables** (architect migration; RLS enabled and forced on all)

| Table | Columns (besides `id`, `created_at`) |
|---|---|
| `platform_admin` | `email` (normalised, unique), `support_code` (unique), `status` (`invited`, `active`, `locked`, `disabled`), `failed_in_a_row`, `disabled_at` |
| `platform_admin_credential` | `platform_admin_id` (PK), `password_hash`, `totp_secret_encrypted`, `last_totp_step`, `updated_at` |
| `platform_admin_setup_token` | `platform_admin_id`, `token_hash` (unique), `expires_at`, `ended_at`; one live per account |
| `platform_admin_session` | `platform_admin_id`, `token_hash` (unique), `last_seen_at`, `idle_expires_at`, `expires_at`, `ended_at` |
| `platform_admin_attempt` | `platform_admin_id` (null when unknown), `email_hmac`, `ip_key`, `kind` (`sign_in`, `step_up`), `succeeded_at` |
| `platform_admin_event` | `platform_admin_id`, `event` (closed list), `ip_key`, `data`; append-only |
| `support_access` | `tenant_id`, `platform_admin_id`, `support_code` (copy), `reason_code` (closed list), `reason_text`, `minutes`, `request_expires_at`, `decision`, `decided_by_user_id`, `decided_at`, `opened_session_id`, `opened_at`, `expires_at`, `ended_at`, `end_reason` |
| `support_view` | `tenant_id`, `support_access_id`, `view_code` (closed list), `opened_at`, `xact` (`xid8`) |

`support_access` and `support_view` are tenant-owned: composite keys on `(tenant_id, id)`, indexes led
by `tenant_id`, a guard trigger that allows only the transitions of §5. `iem_app` gets `SELECT` on
`support_access` without `opened_session_id`, for the owner role of the center only. `audit_log` gains
`platform_admin_id` (FK, no cascade) and the §8 actions.

**Functions for `iem_support`** (`SECURITY DEFINER`, pinned `search_path`; the session hash comes from
`app.admin_session_hash`; `*` = also before sign-in)

```
app_admin_setup_check(token_hash)*                                         -> outcome
app_admin_setup_complete(token_hash, password_hash, totp_secret, step)*    -> outcome
app_admin_sign_in_begin(email, email_hmac, ip_key)*    -> attempt_id, outcome, admin_id, password_hash, totp_secret
app_admin_sign_in_finish(attempt_id, verified, step, token_hash)*          -> outcome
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

**Functions for `iem_app`** (the center's owner only, 42501 otherwise):
`app_support_access_decide(id, decision)`, `app_support_access_end(id)`.

The read functions need narrow `TO iem_owner` changes for the `platform` actor on
`active_student_count`, `message`, `staff_message` and `import_job` (never payment imports). The
`iem_app` policies of those tables stay as they are.

**Context type** (`src/db/context.ts`)

```ts
export type PlatformContext = {
  actorType: "platform";
  tenantId: string;
  userId: null;
  role: null;
  branchIds: [];              // the database loads them from the visit's center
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
| `/staff/settings/support-access` | center, owner only | `decideSupportAccess({ id, decision })`, `endSupportAccess({ id })` |

Setup detail: the new TOTP secret is shown as text and an `otpauth://` link; no QR library is added.
Until setup is finished it is kept only in an encrypted form field bound to the setup link and expiring
with it. Actions answer as in `0007`. Pages call `beginPageView()` before opening a view, so a prefetch
writes no entry. Center staff who are not the owner get an audited 403 on the settings page.

### Required tests

1. **Grants (catalog test):** `iem_support` has no privilege on any table, column, sequence or schema
   but `USAGE` on `public`, no role membership, and `EXECUTE` on exactly the listed functions, so a
   later migration cannot widen it unnoticed. `iem_app` has none on the admin tables or functions.
   Revoke the six trigger functions now executable by `PUBLIC`.
2. **Actor pin:** `iem_support` posing as `user`, `system` or `anonymous`, and `iem_app` posing as
   `platform`, are no actor; `iem_app` cannot insert a `platform` audit entry.
3. **Isolation:** a visit to center A reads nothing of B, also with B's tenant id in the settings; a view
   of one visit does not serve another; another admin's visit is refused.
4. **Read-only:** direct writes, a read outside `READ ONLY`, and the same-transaction and savepoint
   attempts of §6 are refused; a full visit changes no center table (row counts and `updated_at`).
5. **Life of a visit:** not approved, declined, lapsed, opened twice, expired in the middle of a
   transaction, ended by the owner, signed out, account disabled, center suspended.
6. **Leak test:** marker values in the seed for names, phones, emails, amounts, notes, file names and
   tokens never appear in any function result or page.
7. **Sign-in:** same answer for every failure, limits under parallel requests, lock, code used twice,
   drift limits, setup link reuse, secret not decryptable for another admin id.
8. **Entry points:** extend `src/app/entry-points.test.ts` so every admin page and action calls
   `requireAdmin()`; admin actions posted to a center host and staff actions posted to the admin host
   are refused; each cookie is useless on the other host; flag off means 404.
9. **Center side:** only the owner decides and reads; the other owner of the same center may end; owners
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

Static design pages with fake data (`DESIGN_ONLY_PAGES`, `/design/185/...`), at 375 px and 1280 px:

1. Admin sign-in, with the general error and the "locked" state.
2. First-time setup: password and second factor.
3. Admin home: find a center, my requests and their states.
4. Request form: reason category, written reason, length.
5. Opening an approved visit: fresh code, what will be logged.
6. Center overview during a visit: read-only banner, time left, **End visit**.
7. Message delivery and imports.
8. Visit ended, expired, declined.
9. Center owner: notification and the approve or decline screen (phone first).
10. Center owner: Settings → support access, with an open visit, **End now** and history.
11. Center owner: the audit log with support entries.

### 13. Order of work

| PR | Who | Content | Before the demo is approved? |
|---|---|---|---|
| 1 | architect | This record | Yes |
| 2 | architect | Done: migration `0185_platform_actor_closed`. `platform` is no actor and no login writes a `platform` audit entry; tests that simulated the actor changed with it (needed whatever the answers are) | Yes |
| 3 | ux-content | Demo screens of §12, glossary terms | Yes |
| 4 | platform-engineer | `iem_support` in bootstrap, CI and compose; TOTP and secret encryption as plain tested functions. No route, no use | Yes |
| 5 | architect | Migration: tables, functions, audit actions, and the `platform` actor and entries for `iem_support` only (needs questions 1 to 6) | No |
| 6 | platform-engineer | Admin host, sign-in, setup, operator script, runbook | No |
| 7 | fullstack-builder | Center side: notification, approval, settings page | No |
| 8 | fullstack-builder | Admin side: request, visit, three views | No |
| 9 | qa | Remaining isolation, leak and Playwright tests; flag on in staging only after they pass | No |

## Consequences

- Support is closed by default: a new table or screen stays invisible to support without anyone
  having to remember it.
- Support can answer "is the center set up, are messages going out, did the import run", not "what is
  wrong with this student's record". For that the center shares its screen or describes the case.
- With approval required, support cannot look into a center whose owner is not reachable.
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
