# 0016 – Monitoring and alerts that travel between hosts

**Status:** Accepted by the architect on 2026-12-10, under the owner's delegation of technical decisions (drafted by the platform engineer for issue #183).
Hosting is not decided (`0001-hosting.md`), so this covers only what the application does by
itself and what stays open until the owner decides.

## Context

#183 asks that errors, slow requests, failed jobs and downtime reach the team before users call,
without personal data in any report. Portability rule 6 of `0001`: monitoring must not depend on
one provider's tooling. Staging (#10) is blocked on the owner, so no external monitor or
dashboard can be provisioned yet.

## Decision

1. **Error reporter adapter** (`src/lib/observability/error-reporter.ts`), driver chosen by
   `ERROR_REPORTER`: `log` (default; one JSON line on stdout, which every host collects) or
   `webhook` (POST JSON to `ERROR_REPORTER_URL`; a failing webhook falls back to stdout). A Sentry
   or OpenTelemetry driver can be added behind the same interface. Wired to Next.js
   `onRequestError` (`src/instrumentation.ts`) and to every worker job. The event is built from
   an allow-list: error class, database error code (SQLSTATE, found by walking the `cause` chain),
   constraint and table name, stack frames, route pattern, method, request id, tenant id.
   **The error message, the SQL text and the query parameters are never part of an event:** a
   Drizzle error message is `Failed query: <sql> params: <values>` and the values (names, phone
   numbers, message bodies) cannot be reliably scrubbed from free text, so the message is not
   reported at all. Codes, constraint and table names and the class name are only kept when they
   look like identifiers. The worker's `pg-boss error` stdout line follows the same rule (class and
   code). Bodies, cookies, headers, query strings and params are never read.
   The tenant id comes from the Host header lookup, not from user input.
2. **Alert adapter** (`alerts.ts`), driver chosen by `ALERT_CHANNEL`: `log` or `webhook`
   (`ALERT_WEBHOOK_URL`). An alert has a stable key, a runbook step, numbers only, and a link to
   `docs/runbooks/alerts.md#<step>` (`RUNBOOK_BASE_URL` makes it absolute). A per-process
   cooldown (`ALERT_COOLDOWN_MINUTES`) stops repeats.
3. **Queue alerts** run in the worker as a pg-boss cron (`ops.queue_alerts`, every 5 minutes):
   MORE than 20 failed messages for one center in 60 minutes, or the oldest due delivery job
   older than 15 minutes (`ALERT_*` variables). Per-center counts use `withSystemActor`, so
   row-level security applies and nothing is mixed across centers; only the count and the center
   id leave. No schema change: the reads use `message` and the pg-boss tables the app role
   already has (`src/db/ops.ts`).
4. **Health.** `/api/health` (liveness, existing), `/api/health/ready` (database reachable),
   `/api/health/worker` (the worker completes `message.sweep` every minute; healthy while the last
   completion is younger than `WORKER_HEALTH_MAX_AGE_SECONDS`, so no new table). The portal shares
   the web process; its probe is the portal sign-in page of a center host. All public, no data.
5. **Metrics.** `/api/metrics`, Prometheus text format, off unless `METRICS_TOKEN` is set, then
   bearer-protected. Request latency histogram and error counter are per web instance (in memory;
   a scraper scrapes every instance), queue depth is read from the database. **No tenant labels:**
   they would put center ids into every series and every store behind it and grow with the
   number of centers; per-center detail is in alerts and error events, which are access-controlled
   differently. **Labels are route patterns with a bounded series count:** the latency label is a
   route template from a fixed list (`src/lib/observability/routes.ts`, checked against the files
   in `src/app/api` by a test), never the URL, because the path is attacker-controlled and seen
   before authentication; unknown paths are `other`. Method and status class are folded to fixed
   sets, and each metric holds at most 200 series, past which new label sets fold into
   `route="other"`. Latency is recorded for the staff API routes (`handleStaffRoute`); page renders
   are measured by the platform's own request metrics (open, see below).
6. Alerts and reports work with nothing configured (stdout), so a new host needs no code change.

## Left for when hosting is decided (#10)

- External uptime monitor: every minute, alert after two consecutive failures, on the three probes
  in `alerts.md` (AC2). Alert target: the owner.
- Dashboards (AC4): latency, error rate, queue depth, built on `/api/metrics` and the platform's
  request metrics; Prometheus-compatible if the host has none.
- Rules for error spike and slow requests (examples in `alerts.md`).
- Network restriction of `/api/metrics` on top of the token; log collection and retention.
- Whether to add a Sentry or OpenTelemetry driver (needs a decision on where error data may be
  stored: reports contain no personal data by construction, but the legal check on child data
  is still open).
- Edge rate limiting of `/api/health/ready` (it reads the database without authentication).
- Possible partial index `message(tenant_id, updated_at) where status = 'failed'` for the failed-message count, if it ever matters (architect migration).
- Backup-age alert (issue story mentions backups): needs the backup job from #10.

## Consequences

- The scrubber is a safety net, not the main control: the allow-list is. A new field in an error
  event needs the architect's review.
- A dead worker cannot alert on itself; the uptime monitor on `/api/health/worker` covers it.
- Counters reset when an instance restarts; Prometheus `rate()` handles that.
