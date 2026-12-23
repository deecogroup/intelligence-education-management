# Sign-in limits across centers

Issue #361, ADR `docs/decisions/0017-signed-out-limits-across-centers.md` (Proposed). Defaults: `docs/decisions/defaults.md` row 284.

Heavy requests of signed-in users have their own limits: `user-request-limits.md`.

## What it is

Besides each center's own limits (`AUTH_MAX_FAILURES_PER_IP`, `OTP_*`, `PASSWORD_RESET_MAX_*`), every signed-out endpoint counts requests per client IP (IPv4 address, or IPv6 /64) across all centers in a fixed window. Past the maximum the endpoint answers as it does for its own limit (sign-in and portal: "try later"; password reset: the usual "sent" page, nothing sent). The counters are in the platform table `signed_out_ip_hit`; they hold a keyed digest of the IP bucket, never an address. The worker queue `auth.signed_out_cleanup` deletes windows that started more than 24 hours ago every hour (an ended window is never counted again; the delay only keeps rows a little longer).

## Settings (environment variables only)

| Variable | Default | Meaning |
|---|---|---|
| `SIGNED_OUT_IP_LIMITS` | `on` | `off` turns the layer off; the per-center limits stay |
| `SIGNED_OUT_IP_MAX_STAFF_SIGN_IN` | 60 | Staff sign-in attempts per IP per window |
| `SIGNED_OUT_IP_MAX_PORTAL_CODE_REQUEST` | 30 | Portal one-time code requests |
| `SIGNED_OUT_IP_MAX_PORTAL_CODE_CHECK` | 60 | Portal one-time code checks |
| `SIGNED_OUT_IP_MAX_PORTAL_LINK` | 60 | Portal link redemptions |
| `SIGNED_OUT_IP_MAX_PASSWORD_RESET_REQUEST` | 20 | Password reset requests (looked-up addresses only) |
| `SIGNED_OUT_IP_WINDOW_MINUTES_<ENDPOINT>` | 15 (60 for reset) | Window per endpoint, 1..1440 |

Maximums are 1..100000. The layer needs the client IP (`TRUSTED_PROXY_HOPS`); a request with an unknown IP is not counted.

## Raising a limit for a shared network

A school, a carrier NAT or an office behind one IPv4 address can reach a limit together. Raise the maximum for that endpoint through the secret/config store and redeploy; do not turn the layer off unless the database function is failing. Refusals appear in the audit log with `allCenters: true`.

## Local and CI

The e2e server (`playwright.config.ts`) keeps the layer on with its defaults: each test sends its own `X-Forwarded-For`, so each has its own counter. Set `SIGNED_OUT_IP_LIMITS=off` to run suites that sign in many times from one address.

## Wrong `TRUSTED_PROXY_HOPS` in production: a platform-wide sign-in stop

The client IP is read from `X-Forwarded-For` counting `TRUSTED_PROXY_HOPS` entries from the right. If the value is too low (or the proxy chain changed, for example a new front proxy or CDN was added), every request of every center is seen as coming from the proxy's one address and lands in one bucket. Sign-in then stops for all users of all centers after 60 sign-ins in 15 minutes (successes count too), and the portal code endpoints after 30 to 60 requests.

How to check:

- Several users report "try again later" at once, across different centers, and the audit log shows refusals with `allCenters: true` for many centers.
- Compare the IP the app derives with the real client: send a request with a known `X-Forwarded-For` through the public address and check which address the app logs (or count the rows of `signed_out_ip_hit` per `ip_key` in the current window: one row with a huge count means one bucket).
- Compare `TRUSTED_PROXY_HOPS` with the number of proxies between the internet and the container (Azure Container Apps ingress counts as one).

Emergency switch: set `SIGNED_OUT_IP_LIMITS=off` in the config store and redeploy (or restart the revision). Sign-in works again at once; each center's own limits stay. Fix `TRUSTED_PROXY_HOPS`, then set the variable back to `on`. Record the incident.

## Changing an endpoint's window

Counters are keyed by `(endpoint, ip_key, window_start)`, where `window_start` is the current time rounded down to the window length. After changing `SIGNED_OUT_IP_WINDOW_MINUTES_<ENDPOINT>`, the new window can start at the same instant as an old row (for example 15 and 30 minutes both start on the half hour), and the request then lands on that old row and carries its count over, until the cleanup deletes it. The cleanup (hourly) deletes only rows whose window started more than 24 hours ago (so it can use the `window_start` index; 24 hours is the longest window allowed), so an old row can live that long. The effect is a few refusals earlier than expected for at most one window; it is not worth a manual delete. If it must be cleared, delete that endpoint's rows as the owner role.
