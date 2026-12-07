# 0008 – Staff credentials in their own table; one account-status column

**Status:** Proposed by the architect on 2026-12-07 (issue #49). Implemented in
`drizzle/0004_schema_v2_records.sql` because sign-in (#5) has not started; the owner may
accept or reject it before #5 merges.

Amends the "Tables" section of `0004` for `app_user`; everything else in `0004` stands.

## Context

`0004` planned `password_hash`, `password_changed_at` and `disabled_at` as columns of
`app_user`. Schema v1 already has `app_user.password_hash` (always NULL so far) and an account
`status` (`invited`, `active`, `disabled`).

- `app_user` is read by almost every staff screen (names, roles, pickers) and is visible to
  every staff role in the center through the plain `tenant_isolation` policy. With the hash on
  that row, any `select *`, join or DTO slip exposes it to all staff; column grants cannot help
  because all staff share the `iem_app` database role (`0006` Options).
- `0006` §2 already settled the pattern for figures that only some contexts may see: a
  separate table whose every row is restricted, guarded by policies.
- `disabled_at` next to `status = 'disabled'` would be two sources of truth for one fact.

## Options

1. Columns on `app_user` as in `0004`, hidden by convention in queries and DTOs.
2. **A 1:1 `user_credential` table with its own restrictive policy.**
3. A generic `credential` table for several methods (password, second factor, passkeys).

## Decision

Option 2.

- `user_credential (tenant_id, user_id, password_hash, password_changed_at, created_at,
  updated_at)`, primary key `(tenant_id, user_id)`, composite foreign key to `app_user` with
  `ON DELETE CASCADE`. A user without a row cannot sign in with a password (invited users,
  accounts that only use other methods later).
- RLS: `tenant_isolation` plus one restrictive policy for every command:
  `app_current_user_id() IS NULL OR user_id = app_current_user_id()`. The sign-in lookup,
  invite acceptance and password reset run before anyone is signed in (`0004`: "policies on
  these tables match on tenant alone"); a signed-in user reaches only their own row (password
  change). No staff role, the owner included, can read or overwrite another user's hash; an
  owner who wants to help a colleague sends a reset or invite link (later story).
- `app_user.password_hash` is dropped (the migration copies any existing hashes first).
  `app_user.status` is the **single account-status column**; there is no `disabled_at`. When
  and by whom an account was disabled is an `audit_log` entry (`user.disabled`), and disabling
  deletes the user's sessions (`0004` §1). `last_login_at` stays on `app_user` (display only).
- Option 3 is not needed in v1; a second factor for platform admins uses separate tables
  (`0004` §8). If staff ever get a second factor, it is a new table, not a widening of this one.

## Consequences

- The sign-in code (#5) reads `app_user` (status, role) and `user_credential` (hash) in the same
  `withTenant` transaction, and updates `password_changed_at` and deletes sessions on a
  password change. Seed users have credentials with a hash of random bytes, so nobody can sign
  in with them until #5 provides a development password.
- Until the `system` actor exists (`0006` §4), background jobs run with no user and could read
  credential rows of their tenant. No job may touch `user_credential`; when `app.actor_type`
  lands, the "no user" clause becomes "anonymous actor only".
- The "no user in context" clause also opens `session`, `one_time_code` and the portal
  account tables to that context (`0002`). **Portal contexts must not reuse the `userId = null`
  shape** after sign-in: a parent or student running with it would reach every credential,
  session and portal account of the center. Portal code waits for `app.actor_type` and the
  portal context (#50, #43; `architecture.md` §5).
- `0004` "Tables" should point here; that edit waits for open PR #23, which also changes `0004`.
