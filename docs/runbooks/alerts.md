# Alerts: what to do

Every alert names one step below and carries its link (`runbook` field of the JSON alert, or the
`runbook_url` annotation of an external rule). The in-app alerts (failed messages, queue backlog)
are raised by the worker (issue #183, `docs/decisions/0016-monitoring.md`); the others come from
an external uptime monitor and dashboard rules that wait on hosting (issue #10).

Nothing in an alert or an error report contains a name, phone number, message text or request
body. Alerts carry the center id (a uuid) and numbers. To see which center it is, look the id up
as the platform team; do not paste a center's data into chat.

Where to look first, in any alert:

- Worker and web logs on stdout: one JSON line per event (`"level":"alert"` or `"level":"error"`).
- `GET /api/health/ready` and `GET /api/health/worker` (public, no data).
- `GET /api/metrics` with `Authorization: Bearer $METRICS_TOKEN` (when the token is set).

## error-spike

**Raised by:** an external rule on `iem_http_errors_total` (for example more than 5 in 5 minutes)
or on the rate of `"kind":"error"` log lines or webhook events.

1. Read the newest `kind:"error"` events: `errorClass`, `route`, `tenantId`, `requestId`, stack frames.
2. One route or one center, or everywhere? One center: check that center's recent changes (settings, import). Everywhere: check the last deploy.
3. If it started with a deploy, roll back the deploy through the pipeline (`deploy.md`, `rollback.md` for migrations); do not patch by hand.
4. Otherwise open an issue with the `requestId`, `route` and class. Never copy a request body or personal data into it.

## uptime-failure

**Raised by:** the external monitor (every minute, alert after 2 consecutive failures) on:

| Probe | URL | Healthy |
|---|---|---|
| Staff app | `https://<app host>/api/health/ready` | 200, `{"status":"ok"}` |
| Portal | `https://<center host>/portal/sign-in` (a staff-free center page) | 200 |
| Worker | `https://<app host>/api/health/worker` | 200; 503 when the last heartbeat is older than `WORKER_HEALTH_MAX_AGE_SECONDS` (default 180) |

1. `/api/health` (liveness) fails too: the container is down or not reachable. Check the platform status and restart through the pipeline.
2. `/api/health/ready` returns 503: the database is unreachable. Check the database service and its network rules, then `restore.md` only if data is damaged.
3. Only `/api/health/worker` fails: the worker is down or stuck. Check its logs, restart it. Delivery jobs are not lost (they are rows); the sweeper re-queues them when it is back.
4. Only the portal probe fails: check the center's status (a suspended center answers 503 by design) and its DNS.

## failed-messages

**Raised by:** the worker (`ops.queue_alerts`, every 5 minutes) when one center has MORE than
`ALERT_FAILED_MESSAGES_THRESHOLD` (default 20) messages that ended `failed` within
`ALERT_FAILED_MESSAGES_WINDOW_MINUTES` (default 60). The alert carries `tenantId` and the count.

1. Look at the worker log lines `message.deliver: <id> failed` for the error codes (`send_failed`, `rejected`, `channel_not_configured`, `send_unknown`).
2. `channel_not_configured` after a deploy: `MESSAGE_CHANNEL` is missing or wrong. Fix the setting through the pipeline.
3. `send_failed` for many messages: the provider (Zalo or SMS) is failing. Check the provider's status and credentials; the retries of the worker continue meanwhile.
4. `rejected` for many messages: a template or recipient problem. Tell the center owner to check the message log in the app; they can retry failed messages once by hand.
5. The alert is repeated at most once per `ALERT_COOLDOWN_MINUTES` per center while the count stays above the threshold.

## queue-backlog

**Raised by:** the worker when the oldest due delivery job has waited more than
`ALERT_QUEUE_BACKLOG_MINUTES` (default 15). Platform-wide; no center id.

1. `GET /api/health/worker`: stale or 503 means the worker is not running; restart it (see uptime-failure, step 3).
2. Worker is healthy: check `iem_queue_jobs{state="active"}` and the log for slow deliveries (the provider is slow) or repeated `pg-boss error` lines (database trouble).
3. A large burst (a center sent a campaign): it drains by itself; raise `concurrency` only through the pipeline, and tell the owner.
4. Do not delete jobs by hand. The sweeper re-queues due messages that lost their job; the message row is the record.

## channel-auth-failed

**Raised by:** the worker, key `channel-auth-failed:<tenantId>`, when Zalo refuses one center's login
(message error `channel_auth_failed`, ADR 0020 §4), at a send or at the keep-alive refresh in the
minute sweep. Critical. The center's family messages fail at once, with no retry and no SMS, until it
is connected again. The alert carries the center id only.

1. Look at the worker log lines `message.deliver: <id> failed` and `message.sweep: tenant <id>: Zalo ...` for that center.
2. Only that center fails: its refresh token was refused (the center removed the app, the token lapsed, or a worker died between Zalo's answer and the save, so the single-use token was lost). Ask the center's owner for a new authorisation of the Official Account, then run `pnpm zalo:connect` (see `scripts/zalo-connect.mts`; the refresh token comes through standard input, never as an argument). Then the owner can retry the failed messages once by hand from the message log.
3. Every center fails at once: a platform fault (`ZALO_APP_ID`, `ZALO_APP_SECRET` or `CHANNEL_CREDENTIAL_KEY` wrong, lost or changed; or Zalo is refusing the app). The logins stay `active` by design. Fix the setting through the pipeline; do not reconnect centers. If the key was lost, every center must connect again.
4. Do not copy tokens into tickets, chat or logs.
5. The alert is repeated at most once per `ALERT_COOLDOWN_MINUTES` per center.

## channel-balance

**Raised by:** the worker, key `channel-balance:<tenantId>`, when Zalo says one center has no balance
or has used its daily quota (codes unverified, ADR 0020 §6). The messages fail as `rejected` and fall
back to SMS.

1. Tell the center's owner to top up the Official Account's prepaid account, or wait for the daily quota to reset.
2. Messages that failed meanwhile can be retried once by hand from the message log.

## slow-requests

**Raised by:** an external rule on `iem_http_request_duration_seconds` (for example p95 above 2.5 s
for 10 minutes; the histogram covers the staff API routes) or on the platform's own request metrics
for pages.

1. Which `route` label? Exports and PDFs are slow by nature: compare with their usual numbers.
2. Check the database: CPU, connections, slow query log. A missing index shows as one route getting slower as data grows.
3. Check `iem_queue_stats_up` and the queue: a backlog of jobs can slow the database.
4. If it follows a deploy, roll back through the pipeline. Otherwise open an issue with the route and the numbers.

## Example Prometheus rules (for when a dashboard exists)

```yaml
- alert: ErrorSpike
  expr: sum(increase(iem_http_errors_total[5m])) > 5
  annotations: { runbook_url: "<repo>/docs/runbooks/alerts.md#error-spike" }
- alert: SlowRequests
  expr: histogram_quantile(0.95, sum by (le) (rate(iem_http_request_duration_seconds_bucket[10m]))) > 2.5
  for: 10m
  annotations: { runbook_url: "<repo>/docs/runbooks/alerts.md#slow-requests" }
- alert: QueueBacklog
  expr: iem_queue_oldest_pending_seconds > 900
  annotations: { runbook_url: "<repo>/docs/runbooks/alerts.md#queue-backlog" }
```
