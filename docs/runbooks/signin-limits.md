# Sign-in limits across centers

Issue #361, ADR `docs/decisions/0017-signed-out-limits-across-centers.md` (Proposed). Defaults: `docs/decisions/defaults.md` row 284.

## What it is

Besides each center's own limits (`AUTH_MAX_FAILURES_PER_IP`, `OTP_*`, `PASSWORD_RESET_MAX_*`), every signed-out endpoint counts requests per client IP (IPv4 address, or IPv6 /64) across all centers in a fixed window. Past the maximum the endpoint answers as it does for its own limit (sign-in and portal: "try later"; password reset: the usual "sent" page, nothing sent). The counters are in the platform table `signed_out_ip_hit`; they hold a keyed digest of the IP bucket, never an address. The worker queue `auth.signed_out_cleanup` deletes ended windows every hour.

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
