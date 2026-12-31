# Platform support access

How to switch on the support host, manage support accounts and shut support out. Design:
`docs/decisions/0027-platform-support-access.md`. The sign-in, the center owner's side (requests, approval, ending a visit) and the
support person's screens (ADR 0027 §13, PRs 6 to 8) are built; the remaining PR 9 (QA's isolation, leak and
Playwright tests) is not. **The flag stays off on every real deployment until QA's tests pass (PR 9).**

## Who may have an account

Named platform employees only; the product owner approves each one, and the list is reviewed every 3 months
(`pnpm admin:account list`). No shared accounts. Before `reset` or `unlock`, check who is asking outside the
system (a call to a number you already have): there is no other way to recover an account.

## Before the support role gets a password on any server

A login belongs to the whole PostgreSQL server, and by default may connect to every database on it. Do all of
this, in order, before `iem_support` can log in anywhere but a development machine:

1. Run `scripts/db/bootstrap.sql` as a superuser for the app's database, **without** `support_password`.
2. For every other database (`select datname from pg_database where datallowconn`), including `postgres` and
   `template1`, either:
   - `REVOKE CONNECT ON DATABASE <name> FROM PUBLIC;` and grant `CONNECT` to the roles that need it, or
   - admit `iem_support` for the app's database only in `pg_hba.conf`.
3. Set the password (run the bootstrap again with `support_password`), then check, with
   `DATABASE_SUPPORT_URL` set: `pnpm admin:account check-databases`. Every line must say `refused`, and the
   command must end with `OK`.

Run step 3 again after adding a database to the server, after a restore into a new server, and at each
3-month review: a new database is open again. Where neither restriction is possible (a managed service may
not allow it), the role gets a server of its own or no password.

The bootstrap script also takes the large-object functions away from `PUBLIC`, for one database at a time:
run it again after restoring into a new database. It needs a superuser; see the note in
`docs/decisions/0001-hosting.md`.

## Settings

| Variable | Where | Notes |
|---|---|---|
| `FEATURE_SUPPORT_ACCESS` | web app and admin instance | `off` (default) or `on` |
| `ADMIN_HOST` | admin instance only | `on` serves `admin.<APP_ROOT_DOMAIN>` |
| `DATABASE_SUPPORT_URL` | admin instance only | login `iem_support`; secret store |
| `ADMIN_TOTP_KEY` | admin instance only, never the worker | `openssl rand -base64 32`; secret store |
| `ADMIN_HMAC_KEY` | admin instance only | at least 32 characters; secret store |
| `TRUSTED_PROXY_HOPS` | admin instance | above 0 on staging and production |

In production run a separate instance of the same image for `admin.<domain>` (same `DATABASE_URL`,
`APP_ROOT_DOMAIN` and other required settings as the web app), and route only that host to it. A bad or
missing setting stops the server at start with the variable's name.

## Accounts

Run from a checkout of the deployed commit (the script is in no image), with `DATABASE_OWNER_URL` and
`APP_ROOT_DOMAIN` of the environment from the secret store. Never paste the output into a ticket or chat
channel that keeps history: the setup link is a credential.

```
pnpm admin:account list
pnpm admin:account create --email person@example.com [--code HT-01]
pnpm admin:account reset --email person@example.com
pnpm admin:account unlock --email person@example.com
pnpm admin:account disable --email person@example.com
```

- `create` and `reset` print a setup link once, valid 30 minutes. The person sets a password (14 to 128
  characters) and adds the key to an authenticator app. `reset` removes password, second factor and sessions.
- `unlock`: an account locks after 10 failed attempts in a row. Find out why before unlocking; if the person
  did not make the attempts, use `reset` (the password may be known to someone).
- `disable` is final. Someone who returns gets a new account (with another email address or an alias).
- `reset`, `disable` and a lock end the person's session, visit and open requests; each center sees that in
  its audit log.

What happened is in `platform_admin_event` (sign-ins, failures with their cause, locks, account changes; no
email, password or code). Read it with the owner connection.

## Shut support out now

1. `ALTER ROLE iem_support NOLOGIN;` (as a superuser) closes the database to every new connection without a
   deploy. Then end the open ones:
   `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'iem_support';`
2. Set `FEATURE_SUPPORT_ACCESS=off` and `ADMIN_HOST=off` and redeploy: the admin host answers "not found".
3. For one person: `pnpm admin:account disable --email ...`.

Undo step 1 with `ALTER ROLE iem_support LOGIN;`, after `check-databases`. Running
`bootstrap.sql` with `support_password` also lets the role log in again.

## Keys

- `ADMIN_HMAC_KEY`: change it at any time. Only the 15-minute attempt counts restart.
- `ADMIN_TOTP_KEY`: put the old value in `ADMIN_TOTP_KEY_PREVIOUS`, set the new one and restart. Stored
  secrets are **not** re-encrypted by themselves: `reset` each account (each person sets up again), then remove
  `_PREVIOUS`. If the key may have leaked, do this at once.
- A log line `a second-factor secret could not be decrypted` means the key does not match the stored secrets.
