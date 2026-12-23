# 0021 – Limits on heavy requests per signed-in user

**Status:** Proposed (architect, issue #575, security review finding S-3). Only the owner can change this to Accepted.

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

## Consequences

- One small write and one settings read more per heavy request; contention only between requests of
  the same user and class.
- A download is a plain link, so a refused one shows the JSON answer, as a 403 does today.
- The portal's receipt PDF is **not** covered: a family has no staff login, and its context is
  `anonymous`. It needs a portal-account key and its own limit (open question in row 417).
- Showing the limits on the Center rules screen later needs labels and help texts (ux-content) and an
  owner decision on who may raise them.
- Rollback drops the table and functions; it refuses while audit entries of the new action exist. Roll
  the app back first.
