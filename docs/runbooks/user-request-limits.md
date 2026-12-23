# Limits on heavy requests per user

Issues #575 and #591 (families), ADR `docs/decisions/0021-user-request-limits.md` (Proposed). Defaults: `docs/decisions/defaults.md` rows 417 and 418.

## What it is

Each signed-in staff user, and each family sign-in in the portal (receipt PDFs only), may make a limited number of heavy requests per class in a fixed window. Past the maximum the app answers 429 `rate_limited` until the window ends, and writes one `request.rate_limited` audit entry for that login, class and window. Counters are in `user_request_hit`; the hourly worker job `auth.signed_out_cleanup` deletes windows that started more than 24 hours ago.

| Setting (per center) | Default | Range | Counts |
|---|---|---|---|
| `limits.window_minutes` | 15 | 1–1440 | Length of the window, for every class |
| `limits.import_max` | 60 | 5–10000 | Import upload, check, save, undo (and its preview), error file |
| `limits.data_export_max` | 20 | 5–10000 | Data export request and download |
| `limits.report_download_max` | 200 | 5–10000 | Report, ledger, commission and payroll files, pay statement PDFs |
| `limits.receipt_download_max` | 300 | 5–10000 | Receipt PDFs (staff) |
| `limits.portal_receipt_download_max` | 60 | 5–10000 | Receipt PDFs in the portal, per portal account (all its phones and children together) |

## When a user reports "try again later"

1. Settings → audit log, filter on the action: who, which class, when, from which address.
2. If the user did not do it, treat the session as stolen: disable the login or reset its password (both end its sessions) and follow `incident.md`.
3. If it was real work, wait for the window to end, or raise the center's limit.

For a family, the entry has no user: it names the portal account by its id (`portal_account`), never the family. If the family did not do it, somebody else may be signed in to their portal: follow `incident.md`.

## Raising a limit for one center

Support only: the settings are on no screen and the app refuses to save them. As the owner role (`DATABASE_OWNER_URL`), with the center's id and the new value:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true), set_config('app.actor_type', 'system', true);
INSERT INTO tenant_setting (tenant_id, key, value)
VALUES ('<tenant id>', 'limits.import_max', '120'::jsonb)
ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, version = tenant_setting.version + 1;
COMMIT;
```

It applies to the next request, also in a running window. A value outside the range is ignored and the default applies. To return to the default, delete the row the same way. Note the change in the support log: it writes no audit entry.

After changing `limits.window_minutes`, a new window can start at the same instant as an old one and carry its count over, for at most one window.

## Local and CI

The generated sample centers store `limits.import_max` = 2000 (`scripts/db/seed-data.mts`), because the Playwright suite runs all its imports as a few users within minutes. The other limits stay at their defaults.
