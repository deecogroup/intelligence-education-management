# 0017 – Per-IP limits on signed-out pages across centers

**Status:** Proposed (architect, issue #361). Only the owner can change this to Accepted.

## Context

Every signed-out endpoint already has limits **per center**: staff sign-in (`login_attempt`,
ADR `0004` §4), portal one-time codes (`one_time_code`, `code_check_failure`, ADR `0010` §2),
portal links (`app_portal_link_redeem`, ADR `0010` §4) and password reset requests
(`password_reset_request`, ADR `0004` §9). All of them are tenant-owned rows under RLS, so a
count can only see one center. One client can therefore multiply its budget by the number of
centers: try passwords or phone numbers on `a.<domain>`, then `b.<domain>`, and so on (#179
review; #361 AC1). Portal code requests also cost money (SMS).

The issue asks for the limit "at the edge/proxy". Hosting is not decided (ADR `0001`), so no
edge product, WAF or shared cache can be assumed, and the portability rule asks for plain
Postgres and environment variables only.

## Options

1. **Edge / WAF rate limiting** of the host (Azure Front Door, a CDN, nginx `limit_req`). Fast and
   outside the app, but provider-specific, unknown until ADR `0001` is decided, and blind to
   which Server Action a POST calls (an action id is an opaque hash on the page's path).
2. **`src/proxy.ts`** (Next.js proxy, runs on every request). Portable, but it cannot tell a
   sign-in POST from any other POST to `/login` without parsing action ids, would add a database
   round trip to every request, and would answer with a generic 429 instead of each page's own
   "too many attempts" answer (the reset page must answer as if the email was sent).
3. **An in-process memory counter.** Portable and cheap, but wrong as soon as two app instances
   run, and lost on every deploy.
4. **A platform-wide counter table in Postgres** keyed by endpoint and a keyed hash of the IP
   bucket, written only by a `SECURITY DEFINER` function, called by each signed-out service
   before its own work.

## Decision

Option 4, `drizzle/0124_signin_hardening.sql`:

- Table `signed_out_ip_hit (endpoint, ip_key, window_start, window_seconds, hits)`, primary key
  `(endpoint, ip_key, window_start)`. **No `tenant_id`**: it counts one client across all
  centers and holds no center data. RLS is enabled and forced like every table; the app role has
  no privilege on it; only the two definers' contexts match its policies.
- `ip_key` is `HMAC-SHA256(AUTH_EMAIL_HMAC_KEY, "iem:signed-out-ip:" + ipRateLimitBucket(ip))`.
  No address is stored, and an unkeyed hash of an IPv4 address could be reversed by trying all
  of them. Rotating the key only restarts the counts.
- `app_signed_out_ip_hit(endpoint, ip_key, max, window_seconds) → boolean`, callable only in the
  anonymous context of a center (the context every signed-out page already has). One atomic
  `INSERT ... ON CONFLICT DO UPDATE SET hits = hits + 1 WHERE hits < max`: parallel requests queue
  on the row, so exactly `max` are admitted per window (tested with 10 and 30 parallel
  connections from two centers). Refused requests are not added, so a block ends with its
  window. Fixed windows aligned to the Unix epoch: a client can get up to twice the limit across
  a window boundary, accepted for a coarse cross-center guard (the per-center limits stay exact
  and sliding).
- `app_signed_out_ip_cleanup()` (system actor without a tenant, as `app_active_tenant_ids`)
  deletes ended windows; run by a worker cron.
- Each signed-out service calls the limiter in its own short transaction **before** its own work
  and answers a refusal with its existing `rate_limited` / `throttled` result. An unknown client
  IP (no trusted proxy, `TRUSTED_PROXY_HOPS`) is not counted, as for the per-center limits.
- Limits are environment variables with defaults in `defaults.md` row 284; `SIGNED_OUT_IP_LIMITS=off`
  turns the whole layer off without a deploy of code.

An edge or WAF limit (option 1) may be added on top once ADR `0001` is decided; it does not
replace this one (it cannot give each page its own answer).

## Consequences

- One more small write per signed-out request (one row per client, endpoint and window; the
  table stays small and is cleaned hourly). Contention only between requests of the same client
  IP and endpoint.
- Tenant RLS is unchanged: no tenant table is read or written by the limiter, and nothing in the
  table says which centers a client visited.
- Many people behind one address (school Wi-Fi, carrier-grade NAT on mobile networks) share one
  budget; the defaults are set well above one center's limits for that reason (open question in
  `defaults.md` row 284).
- Rollback (`drizzle/down/0124_signin_hardening.sql`) drops the table and the functions; the app
  must be rolled back first.
