# 0019 – Owner alerts: measured by a system-only definer, decided in TypeScript

**Status:** Accepted by the architect on 2026-12-20, under the owner's delegation of technical
decisions (proposed 2026-12-19, issue #161; built as written in PR #508). The business defaults it builds on
(`defaults.md` rows 72 and 388-390: which alerts, thresholds, recipients, rhythm) are open with the
owner; changing them changes settings and the rules file, not this record.

## Context

Spec 07: the owner is alerted when a branch is behind its revenue target, renewals drop, overdue
grows, a class is under its minimum, leavers spike or approvals wait too long. Issue #161: a daily
job evaluates each alert per branch against tenant-setting thresholds; a fired alert appears on the
overview and in the in-app notifications once per condition until it clears; turning an alert off
stops it; branch managers see the alerts of their branches; accountants only if the owner allows.

Constraints from earlier records:

- The figures behind the alerts are restricted or personal: overdue tuition and refunds (tuition
  family), sales credited and targets (commission family), pay periods (pay family), leavers
  (`student_leaving`, student records). The overview reads them as the signed-in user (`0006` §2).
- A scheduled job runs as the `system` actor with every branch and no role (`0006` §4). Under the
  app role it reads commission and renewals but not tuition, pay periods, discount requests or
  leavers. Row security is forced and the owner role has no `BYPASSRLS` (`0003`).
- Notifications are written only by database definers; the app has no INSERT on `notification`
  (#104).
- Settings: one registry and read path, owner-only writes, no restricted figure in a setting
  (`0013`).

## Options

**Who measures**

1. **Run the overview's TypeScript reads inside the job.** Rejected: they authorise a signed-in role
   (`authorize(...)`), and under the system actor the restricted tables read as empty. Making them
   accept the system actor would widen many slices' read paths.
2. **Run the job as an owner of the center** (the "requested by" pattern of `0006` §4). Rejected: no
   one requested it; a center may have several owners or none active; audit and row security would
   show a person acting who did not act.
3. **One SECURITY DEFINER function returning per-branch aggregates, callable only by the system
   actor** (`app_owner_alert_measures`), reading as the owner role through its owner-role policies.
   Most restricted tables already admit the system actor there (tuition twins, commission, promotions,
   renewals; `student_leaving`'s restriction is `TO iem_app`); two gain a twin. Chosen.

**Where thresholds are compared**

1. In SQL (the definer reads the settings). Rejected: the rules are business guesses that will change;
   in SQL each change is a migration and the settings would need SQL readers probed by the settings
   test.
2. **In TypeScript, pure** (`evaluateOwnerAlerts`), with settings from `getTenantSettings`. Chosen:
   the builder owns and unit-tests the rules; the database supplies measures only.

**How "once per condition" holds**

1. Store a hash or last value and compare. Rejected: figures would then sit in a non-restricted table.
2. **One row per condition, open until cleared, with a partial unique key on the open rows**; the
   insert trigger notifies. Chosen: the database enforces "once", reruns and retries are idempotent,
   and the rows are the history.

## Decision

- `owner_alert` (migration `0155`): kind, branch (NULL for the center-level approvals alert), opened,
  last seen and cleared days, clear reason, `accountant_visible`. **No figure.** One open row per
  center, kind and branch (partial unique indexes). Written by the system actor only; read by the
  owner, branch managers of the branch and, when `accountant_visible`, its accountants.
- `owner_alert_notify` (definer, AFTER INSERT) writes one `owner_alert.opened` notification per
  recipient: owners always; branch managers of the branch; accountants of the branch when allowed.
  Clearing notifies nobody.
- `app_owner_alert_measures(p_today, p_class_days_ahead)` (definer, system actor only) returns the
  raw measures per active branch and one center row, counted as the overview counts them. It never
  answers a signed-in user, so no figure reaches a role through it.
- Two owner-role read twins admit the system actor: `discount_request_owner_select` (amended) and
  `payroll_period_owner_select` (new; `payroll_period_select` narrowed to `iem_app`). The app role's
  reads are unchanged: a system job still reads neither table directly.
- Thresholds and on/off are registry settings in a new group `owner_alerts` (Settings → Cảnh báo);
  rules are pure TypeScript; the job (`owner.alerts`, daily 06:30 Vietnam time) opens, refreshes and
  clears rows in one system transaction per center.
- The approvals alert is center-level and owner-only because the approvals inbox is the owner's
  alone (#163); branch managers are not told about it.

## Consequences

- The measures duplicate the overview's counting rules in SQL (renewal outcomes, leavers, sales
  credited and targets, overdue). The builder's DB test compares the measures with the overview's own
  figures for the same month and branch, so a later change to one side fails CI. A change to a
  counting rule of the overview needs a migration replacing `app_owner_alert_measures`.
- A definer that returns restricted aggregates exists; it is safe only because it refuses every actor
  but `system`. Any future caller must keep that check (tested).
- Alerts carry no figures, so the panel and notifications show the live figure only to readers who
  may see it; an accountant allowed to see alerts still sees money only where their role reads it.
- Thresholds are center-wide; per-branch thresholds wait for `branch_setting` (`0013`).
- Rolling back drops the alerts and their notifications (job state only); the next run after a
  re-apply notifies again for conditions that still hold.
