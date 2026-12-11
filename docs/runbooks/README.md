# Runbooks

Written by the `platform-engineer`:

- `deploy.md` – how a change reaches staging and production
- `restore.md` – restoring the database from backup (tested in week 1 and before go-live, with timings)
- `incident.md` – what to do when the app is down or data looks wrong
- `alerts.md` – what to do for each alert: error spike, uptime failure, failed messages, queue backlog, slow requests
- `rollback.md` – rolling back a migration, and the down scripts that refuse while data exists
- `signin-limits.md` – the per-IP limits on signed-out endpoints across centers: settings and what to do when a shared network hits them
