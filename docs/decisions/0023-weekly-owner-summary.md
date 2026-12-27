# 0023 – Weekly owner summary by email

**Status:** Proposed (architect, 2026-12-27, issue #162). Business defaults: `defaults.md` rows 72 and
430-432. (0022 is taken by the open PR of #177.)

## Context

Every week each owner gets a short email: last week's key figures, open alerts, waiting approvals and a link
to the overview. The owner decided on 2026-12-27: email first, Monday 07:30 by default, day and time are
center settings; Zalo can be chosen once Zalo is live. No student name may appear.

Already there: a table and a worker path for emails to staff logins (`staff_message`, ADR `0011` §9), an
email channel (`EMAIL_DRIVER` = `fake` or `smtp`), alerts stored without figures (`owner_alert`, ADR `0019`),
and one definer that measures overdue tuition for a job (`app_owner_alert_measures`). Missing: a message
type, a once-per-week key, and a way for a job to read the figures. A job runs as the `system` actor, which
reads no payments, leavers, attendance or pay.

## Options

- **Where the message lives:** the family queue `message` (needs a student, a branch and consent; branch
  managers read it) / **`staff_message` with a new type**, as ADR `0011` §9 planned.
- **Once per week:** pg-boss singleton keys (lost when jobs are archived) / a "last sent" setting (races) /
  **a unique key on the message row**.
- **Timing per center:** one pg-boss schedule per center (must follow every settings change) / **one schedule
  every five minutes that asks each center whether it is due**, as the homework reminders do.
- **Who reads the figures:** run as an owner (rejected in ADR `0019`) / **a definer that answers the system
  actor only, with totals only**.
- **When figures are read:** when the message is filed, stored on the row (money in a table that has none
  today) / **when the email is built, nothing stored**.

## Decision

### 1. Settings (registry group `weekly_summary`, center scope, `managerVisible: false`, `db: null`)

| Key | Kind | Default |
|---|---|---|
| `summary.weekly.enabled` | boolean | `true` |
| `summary.weekly.weekday` | enum `monday` … `sunday` | `monday` |
| `summary.weekly.minute` | minute_of_day | `450` (07:30) |
| `summary.weekly.channel` | enum, options `["email"]` only | `email` |

`zalo` is not an option yet, so it can neither be chosen nor saved. Adding it needs a verified adapter (ADR
`0020`), an approved template, a staff member's Zalo address and `zalo` in `STAFF_MESSAGE_CHANNELS` (a
migration). Everything stays behind `FEATURE_WEEKLY_SUMMARY` (default off).

### 2. When it is due

Queue `owner.weekly_summary`, cron `*/5 * * * *`, no job data; scheduled only while the flag is on. Per
active center, in one system transaction: due when the setting is on, today **in the center's time zone** is
the chosen weekday, and the local time is at or after the chosen minute. The week is the last whole Monday to
Sunday before today, whatever the sending day.

A worker that was down catches up later the same day; after midnight that week is skipped. Switching the
summary on, or moving its time earlier, on the sending day sends it within five minutes.

### 3. Once per owner and week

One `staff_message` of type `owner_weekly_summary` per active owner, with `period_start` = the Monday of the
week, inserted with `ON CONFLICT DO NOTHING` on `staff_message_tenant_user_period_key`. Running again, two
workers, or changing the day after it was sent never sends the same week twice. Only the `system` actor can
file one.

### 4. Figures

`app_owner_weekly_summary_measures(week_start)` returns one row of totals over the center's active branches,
and refuses every actor but `system`. The list and its counting rules are in the migration. Overdue tuition,
renewals and approvals are as of the moment of sending. Alerts are read from `owner_alert` directly.

Approvals are counted as the owner's inbox counts them (#163): pay statements once per period **and branch**.
The approvals alert counts a period once, so the two numbers can differ; the email must match the inbox it
sends the owner to. For this, definers may read draft pay statements in a system context
(`restricted_pay_owner_select`); the app role's own reads are unchanged.

### 5. The email

Payload type `OwnerWeeklySummary` (`src/features/weekly-summary/types.ts`): totals, kinds and counts. It has
no field for a name, a branch or an id, so none can be added by mistake in the text alone.

The worker builds it at delivery, in the transaction that sets `sending`, through a renderer registered per
type next to the link minters. The renderer answers `null` when the summary is no longer wanted (switched
off, or a newer week has ended); the row then becomes `cancelled`. Plain text, Vietnamese, from
`messages/vi.json`. The link is the center's `/staff/overview`: no token, the owner signs in, so a forwarded
email opens nothing.

The recipient is checked at send time: an active login that is still an owner.

## Consequences

- **Nothing reaches a real inbox until the email provider is set up** (row 79, ADR `0026`). Until then production records
  `channel_not_configured` and staging uses the fake driver.
- An email leaves our access control once sent: anyone who can read the owner's mailbox sees the totals.
- The counting rules exist in SQL and in the reports. `tests/db/weekly-summary.test.ts` compares them, so a
  change to one side fails CI.
- With `FEATURE_OWNER_ALERTS` or `FEATURE_OWNER_APPROVALS` off, that section is left out.
- Rolling back `0176` deletes the summary rows (delivery facts only).
