# Runbooks

Written by the `platform-engineer`:

- `deploy.md` – how a change reaches staging and production
- `restore.md` – restoring the database from backup (tested in week 1 and before go-live, with timings)
- `incident.md` – what to do when the app is down or data looks wrong
- `alerts.md` – what to do for each alert: error spike, uptime failure, failed messages, queue backlog, slow requests
- `rollback.md` – rolling back a migration, and the down scripts that refuse while data exists
- `support-access.md` – platform support: the check of other databases, support accounts, shutting support out, keys
- `data-export.md` – the owner's data export: what the jobs do, the size cap, a stuck or failed export, the storage file
- `signin-limits.md` – the per-IP limits on signed-out endpoints across centers: settings and what to do when a shared network hits them
- `user-request-limits.md` – limits on heavy requests per signed-in user (imports, exports, report files, receipts): settings, a refused user, raising a limit
- `security-review.md` – the security review checklist (OWASP, auth, sessions, CSRF, uploads, SSRF, secrets, minors' data) with status, evidence and findings
- `overview-load-time.md` – load time of the owner overview pages at pilot size: how to generate fake data and measure, results, and the slow read
