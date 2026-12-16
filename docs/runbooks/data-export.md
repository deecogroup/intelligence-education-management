# Owner data export (issue #181, ADR 0018)

The owner downloads all of the center's data from Settings → Data export. A background job builds a ZIP
(one CSV per table, the uploaded files, `manifest.json`, `README.txt`), stores it and emails the owner a
plain link to the page. The file can be downloaded for 24 hours, then it is deleted.

## How it runs

| Part | Where |
|---|---|
| Request, list | `src/features/data-export/service.ts`; Server Action `src/app/staff/settings/data-export/actions.ts` |
| Build job `data_export.build` | `src/jobs/data-export.ts` (worker); payload `{ tenantId, exportId, requestedBy }`, ids only; 2 retries with backoff |
| Cleanup job `data_export.cleanup` | same file; hourly (minute 7), every active center, as the `system` actor |
| Download | `GET /api/data-exports/<id>/download` (the signed-in owner only; every download is audited) |
| Which tables and columns | `src/features/data-export/tables.ts` (the architect classifies every new tenant table) |
| ZIP in storage | `tenants/<tenant id>/exports/<export id>` through the storage adapter (`FILE_STORAGE_DIR` volume) |

Environment: `DATA_EXPORT_MAX_BYTES` (default 536870912 = 512 MiB). The ZIP is built in memory, so the worker's
memory limit must stay above the cap plus the largest table page; a larger cap needs the streaming `put` of the
cloud storage adapter (`docs/decisions/0001-hosting.md`).

## States

`queued` -> `running` -> `ready` -> `expired`, or `failed`. One export in progress (`queued` or `running`) per center.

| Symptom | Cause and action |
|---|---|
| "Đang tạo" for a long time | The worker is down or busy. Check `/api/health/worker` and the worker log (`data_export.build: <id> ...`). After 6 hours the cleanup job fails the export (`internal_error`) and the owner can ask again. |
| `failed` / `too_large` | The ZIP went over `DATA_EXPORT_MAX_BYTES`. Raise it only if the worker has the memory, and tell the owner to ask again. |
| `failed` / `requester_not_owner` | The login that asked is no longer an active owner (revoked access applies to queued work). The current owner asks again. |
| `failed` / `internal_error` | An unexpected error after the retries. The worker log has the error class only (never table contents). Fix the cause, then the owner asks again. |
| Owner says the email did not come | The export is still downloadable from the page for 24 hours. Check the staff email delivery (`staff_message` of type `data_export_ready`, the worker log `staff_message.deliver`). |
| `ready` past its expiry | The download answers `data_export.expired` at once; the next hourly cleanup deletes the file and marks it `expired`. |

## What must never be in the file

No password hash, session or link token hash, one-time code or other secret, and nothing of another center. The export
reads as the requesting owner inside one read-only snapshot (so row security applies), and the classification excludes
every secret table; `tests/db/data-export-tables.test.ts` and `tests/db/data-export-job.test.ts` check both. The file holds
personal data of children and parents: it is private storage only, never a public URL, and the download is never cached.
