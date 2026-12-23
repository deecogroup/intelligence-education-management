# 0021 – Limits on heavy requests per signed-in user

**Status:** Proposed (architect, issues #575 and #591, security review finding S-3). Only the owner can change this to Accepted.

## Context

Signed-out pages are limited (ADR `0004`, `0010`, `0017`), but a signed-in session could upload and
check import files, request data exports and download report files or receipt PDFs without limit. A
stolen or misused session could exhaust CPU, storage or memory. Hosting is open (ADR `0001`), so no
edge product or shared cache can be assumed. The limits must never stop normal office work, and must
be adjustable per center.

## Options

1. **In-process counter.** Wrong with two app instances, lost on every deploy.
2. **Reuse `signed_out_ip_hit`.** Keyed by client IP across centers and written by the anonymous
   actor only: an office behind one address would share a budget, and a user has no key in it.
3. **Count `audit_log` entries.** Most heavy requests are audited, but not all, not before the work,
   and with a different action each; parallel requests would pass together.
4. **A tenant-owned counter table** per user, request class and window, in the shape of `0017`.

## Decision

Option 4, `drizzle/0170_user_request_limit.sql`:

- `user_request_hit (tenant_id, user_id, request_class, window_start, window_seconds, hits, refused_at)`
  with forced row-level security. The app role reads `tenant_id` only. Rows are written by
  `app_user_request_hit(class, max, window_seconds)`, which takes the center and the user from the
  request context (never a parameter), and deleted by `app_user_request_cleanup()` in the hourly
  `auth.signed_out_cleanup` job.
- Four classes: `import` (upload, check, commit, undo and its preview, error file), `data_export`
  (request, download), `report_download` (report, ledger, commission and payroll files, pay statement
  PDF) and `receipt_download`. Fixed windows and one atomic upsert, as in `0017`: exactly the maximum
  is admitted, however many requests arrive together; a refused request is not counted, so a block
  ends with its window. Across a window boundary up to twice the maximum can pass; accepted.
- `admitUserRequest()` / `limitUserRequest()` (`src/lib/auth/user-request-limit.ts`) count in their
  own short transaction, before the work and after the role check, in every route: a wrong role is always 403 and
  audited, never 429, and is not counted. Where a service checks the role itself (commission, payroll),
  the route runs the same check first and the service keeps its own. The import upload checks "may import at
  all" first; its check of the kind and branch in the form needs the parsed form and so runs after.
- **Answer:** 429 `{ error: { code: "rate_limited" } }` (ADR `0007`) with its existing text; the data
  export action returns the same code as a `Result`.
- **Audit:** `request.rate_limited`, entity = the user's own login, metadata = class, maximum and
  window. **One entry per user, class and window** (the first refusal), so a loop cannot flood the log.
- **Settings:** `limits.window_minutes` and `limits.<class>_max`, tenant settings (defaults row 417)
  in the registry's new `support` group: on no screen, and `saveCenterRules()` refuses them. A stolen
  owner session is the case the limit is for, so it must not be able to lift it. Support changes them
  (`docs/runbooks/user-request-limits.md`).

## Families: receipt PDFs in the portal (issue #591)

A family has no staff login and its context is `anonymous`, so it needs its own key. Options: a second
counter table (the same table, policies and cleanup twice), the client address (`0017`; a shared address
would share a budget), or the same table with a second kind of login. **Chosen: the same table**,
`drizzle/0171_portal_request_limit.sql`:

- `user_request_hit` holds either `user_id` or `portal_account_id`, never both, each with its own unique
  key; the primary key becomes a plain `id`. The staff function, the cleanup and the audit action are
  unchanged.
- `app_portal_request_hit(account, class, max, window_seconds)`: anonymous actor of a center only, class
  `receipt_download` only. The account is a parameter, as in every `app_portal_*` function (ADR `0010`):
  the app passes the one of the session it has just validated, and the foreign key ties it to the center.
- **Per portal account, not per session:** signing in again or on a second phone gives no new budget. A
  parent with two children has one budget; two parents of one child have one each.
- The route counts after the sign-in and the consent step and before the receipt is looked up, so past
  the limit every id gets the same 429, and guessed ids count.
- Same answer and audit entry (actor `anonymous`, entity = the `portal_account`, by id only).
- `limits.portal_receipt_download_max` (defaults row 418), support only, with the shared
  `limits.window_minutes`. The portal may read these two settings (`app_setting_portal_readable()`);
  they are not sensitive.

## Consequences

- One small write and one settings read more per heavy request; contention only between requests of
  the same user and class.
- A download is a plain link, so a refused one shows the JSON answer, as a 403 does today.
- Showing the limits on the Center rules screen later needs labels and help texts (ux-content) and an
  owner decision on who may raise them.
- Rollback drops the table and functions; it refuses while audit entries of the new action exist. Roll
  the app back first. Rolling back `0171` deletes the families' counters only and never refuses.
