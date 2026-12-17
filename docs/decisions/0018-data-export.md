# 0018 – Owner data export

**Status:** Accepted by the architect on 2026-12-16, under the owner's delegation of technical
decisions. The business default it builds on (defaults row 77: the owner only; a ZIP of CSV files
plus uploaded files) is still open with the owner; changing it changes §1 and §2 only.

## Context

Issue #181: the owner downloads all of the center's data at any time, so they are never locked
in. A background job builds a ZIP with one CSV per table (the center's rows only) and the uploaded
files, and emails a download link valid for 24 hours. The export must contain no other center's
data and no password hashes, tokens, session ids, one-time codes or other secrets; request and
download are audited; every role but the owner gets 403.

Constraints from earlier records: every read runs inside a tenant context (`0003`); jobs requested
by a user run with that user's **current** role and branches (`0006` §4); job payloads carry ids
only (`0006` §4); storage is behind an adapter with tenant-prefixed keys and no public URL
(`src/lib/storage`); staff emails go through `staff_message` and the staff email worker (`0011`
§9, #178). The schema has about 105 tenant tables, and the owner's own row security lets the
owner read a few things that must never leave the system (their own `user_credential` row, their
sessions).

## Options

**How the job reads the data**

1. A new SECURITY DEFINER "dump" function or a special database role that reads everything of a
   tenant. Rejected: a new path around row security, and the owner role is bound by forced RLS
   anyway (`0003`).
2. **The requesting owner's context**, in one read-only snapshot transaction. The export can
   never contain more than the owner may read, revoked access applies (the job re-checks the
   login), and no new privilege exists.

**Which tables and columns**

1. Everything the owner can read (`SELECT *` over every granted table). Rejected: leaks
   `user_credential.password_hash` and `session.token_hash`, and silently exports any secret
   column added later.
2. A hand-written allowlist of columns per table. Rejected: about 1,500 columns to keep in step;
   forgotten new columns would silently drop out of the export.
3. **A classification of every tenant table** (`export` or `exclude` with a reason), with a
   per-table `omit` list for columns, and a DB test that fails when a new tenant table is not
   classified or an exported table gains a secret-looking or `bytea` column. New tables must be
   decided on; new ordinary columns flow into the export automatically.

**How the download is authorised**

1. A bearer token in the emailed link (no sign-in). Rejected: anyone who sees or forwards the email
   gets every child's personal data; a token in a URL also lands in browser history and proxies.
2. **The signed-in owner**, plus the export's status and expiry. The email carries a plain link to
   the Settings page; nothing secret is stored or sent.

**Where the ZIP lives and how big it can get**

1. Stream straight to the browser on request. Rejected: the issue wants a background job and an
   email, and a long request ties up a web worker.
2. **Build it in the worker and store it through the storage adapter** under
   `tenants/<tenant>/exports/<export id>`, deleted by a cleanup job after 24 hours. The adapter
   takes whole byte arrays today, so the ZIP is assembled in memory (fflate, already a
   dependency) with a size cap; a streaming `put` comes with the cloud storage adapter when
   hosting is decided (`0001`).

## Decision

### 1. Who and what

- Only the owner requests, lists and downloads exports (permission resource `data_export`, read
  and write: owner, all branches; everyone else none: 403 and `permission.denied`). The database
  says the same (§2).
- One ZIP holds: `manifest.json`, a short `README.txt` (Vietnamese, from `messages/vi.json`), one
  CSV per exported table (`tables/<table>.csv`) and the uploaded files
  (`files/<table>/<row id>/<column>`). Scheduled exports and import elsewhere are out of scope.

### 2. Data model (`drizzle/0152_data_export.sql`)

- Table `data_export` (bookkeeping only; the file is in storage): `requested_by`, `status`
  (`queued` → `running` → `ready` → `expired`, or `failed`), `storage_key`, `byte_size`,
  `table_count`, `file_count`, `error_code`, `staff_message_id`, `started_at`, `finished_at`,
  `expires_at` (= `finished_at` + 24 hours, CHECK). At most one export in progress per center
  (partial unique index). No token column.
- Row security: read by the owner and the `system` actor; inserted by an owner for themselves,
  `queued` with nothing else set; updated by the `system` actor only (the jobs), along the
  transitions of trigger `data_export_guard`, which stamps `finished_at = now()` so the 24 hours
  cannot be moved; never deleted.
- Staff message type `data_export_ready`; `app_staff_message_recipient` allows it only to an
  active owner while the export is ready and not expired.
- Audit actions `data_export.requested`, `.completed`, `.failed`, `.downloaded` (entity
  `data_export`, no branch, counts and sizes only, not restricted).

### 3. Table classification (`src/features/data-export/tables.ts`)

- Every tenant table (a `tenant_id` column, plus `tenant`) is listed, in name order, as `export`
  (optional `omit` columns, optional `files` columns holding storage keys) or `exclude` with a
  reason: `secret` (credentials, sessions, one-time codes, reset, invitation and portal link
  tokens), `security_log` (sign-in attempts, code check failures, reset requests, one-time code
  delivery log), `platform` (`tenant_domain`), `internal` (counters, pointers, job bookkeeping,
  in-app notices, staff email delivery, `data_export` itself), `derived` (projections and stored
  states kept by triggers or jobs from exported tables).
- `tests/db/data-export-tables.test.ts` fails when a tenant table is missing from the list or a
  listed one no longer exists; when an exported column matches `SECRET_COLUMN_PATTERN` or is
  `bytea` without being omitted; when the app role cannot read a column the export selects; and
  when, in the owner's context, an exported table cannot be read with the export's columns or
  returns another center's row. The architect classifies each new tenant table in the migration
  PR that creates it.
- Vouchers and gifts (#148, migrations 0055 and 0148): `voucher`, `enrolment_gift` and
  `enrolment_discount` (with its `voucher_id` since 0148) are exported in full, the voucher
  `code` included. A code is a discount the center hands to customers on purpose, not a
  credential: it is applied by staff at enrolment (never self-service), bound to a branch, an
  expiry date and a usage limit, and the owner already sees every code on the voucher screen.
  Leaving it out would make the export useless for moving live vouchers to another system, which
  is what the export is for. The audit log keeps codes out of its metadata for a different
  reason (entries live for years and are read by more roles); the export is owner-only, lives 24
  hours and is the owner's own copy. `SECRET_COLUMN_PATTERN` keeps `code` off its list on purpose.
- Referral rewards (#149, migrations 0055 and 0149): 0149 adds no tenant table, only foreign-key
  columns to tables already exported in full: `referral.reward_voucher_id` (the single-use reward
  voucher) and `follow_up_task.referral_id` (the reward task). Referrals hold no code or token of
  their own; the reward voucher's `code` is exported with `voucher` for the reasons above (it is an
  ordinary voucher the center gives the referring family). Reward amounts are tuition-restricted
  for other roles, but the export is owner-only and the owner reads them anyway.
- Manual discounts (#147, migrations 0055 and 0151): 0151 adds no tenant table. It adds two
  columns to `enrolment_discount` (exported in full): `discount_request_id` (the approved request
  a manual line comes from) and `origin_revision` (the price revision a copied line was copied
  from), and new notification kinds (`notification` stays `internal`). `discount_request` (already
  exported in full since it was created) keeps its `reason` and decision note: free text about a
  family, which the audit log leaves out of its metadata because entries live for years and are
  read by more roles; the export is owner-only, lives 24 hours, and the owner already reads every
  request on the Approvals screen. Without the reason the approved discounts could not be
  explained in another system.

### 4. The job

- Queue `data_export.build`, payload `{ tenantId, exportId, requestedBy }` (ids only). Retries:
  2, with backoff; the job is safe to repeat (it starts again from `running`).
- Steps: system actor marks `running` → loads the requester's current login; if it is not an
  active owner, fails with `requester_not_owner` → reads every exported table in
  `withTenantSnapshot(ownerContext)` (one `REPEATABLE READ`, `READ ONLY` transaction, so the
  CSVs agree with each other), page by page in primary-key order → copies the `files` objects
  from storage → stores the ZIP → in one system-actor transaction: `ready` + the
  `data_export_ready` staff message + `data_export.completed`.
- CSV: UTF-8 with a byte order mark, RFC 4180, comma, CRLF, header = column names; NULL is an
  empty field; `timestamptz` as ISO 8601 UTC; `date` as `YYYY-MM-DD`; money as whole đồng
  integers; `jsonb` and arrays as JSON text. A text cell starting with `=`, `+`, `-`, `@`, tab or
  carriage return gets a leading `'` (spreadsheet formula injection: parents and staff type some
  of these values); the README says so.
- Size: the ZIP is capped by `DATA_EXPORT_MAX_BYTES` (environment, default 512 MiB); over the
  cap the export fails with `too_large`. The pilot center is far below it.
- Queue `data_export.cleanup` (hourly cron, fan-out over active centers as `system`): deletes
  the files of `ready` exports past `expires_at` and marks them `expired`; fails exports stuck in
  `queued` or `running` for more than 6 hours (`internal_error`), so the one-in-progress rule
  cannot block a center for ever.

### 5. Download

- `GET /api/data-exports/[exportId]/download`: signed-in staff, `authorize("data_export",
  "read")`, the row must be `ready` and not expired; writes `data_export.downloaded` in the same
  transaction that reads the row, then streams the object with `Content-Disposition: attachment`
  and `Cache-Control: no-store`. Unknown or another center's id: 404 `not_found`; expired or
  not ready: 409 (`data_export.expired`, `data_export.not_ready`).

## Consequences

- No new privilege, role or definer reads tenant data in bulk; the export is bounded by the
  owner's row security and by the classification.
- Every new tenant table needs a classification line (one more item in the migration checklist,
  `architecture.md` §3). New ordinary columns of exported tables appear in the export without
  any change; a secret-looking new column fails CI until it is omitted.
- The email link alone is useless without the owner's sign-in, so a forwarded email leaks
  nothing; the cost is that the owner must sign in to download.
- The ZIP is built in memory: fine for the pilot, revisited with the cloud storage adapter
  (streaming `put`), which is also when a larger cap becomes possible.
- A long snapshot transaction holds back vacuum while the job runs; acceptable for one export at
  a time per center.
