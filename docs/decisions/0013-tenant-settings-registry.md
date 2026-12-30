# 0013 – Tenant settings: one registry, one read path, owner-only Center rules

**Status:** Accepted by the architect on 2026-12-08, under the owner's delegation of technical decisions.

## Context

"Everything that varies between centers is a tenant setting" (`CLAUDE.md`). `tenant_setting`
(v1, `0005`) holds `<area>.<name>` keys with `jsonb` values, owner-only writes since `0015`.
Before issue #78 every story read its keys on its own: three TypeScript services queried the
table with their own parsers and fallbacks, SQL functions validated ranges in five different
ways (`app_setting_int`, `app_payment_roles_setting`, hand-written checks), defaults were
repeated in both languages, and there was no screen to change a value. Issue #78 asks for one
place where the owner sees and changes every center rule that has a default, read through
`getTenantSettings`.

Constraints:

- SQL rules (attendance window, quiet hours, payment roles, receipt numbers, student codes,
  portal links) read settings **as the caller** (`SECURITY INVOKER` or definers running under
  the caller's context), so every actor of a center must keep reading `tenant_setting`.
  (Narrowed by `0129`, #196: the anonymous actor, i.e. sign-in pages and the portal, reads only
  the family-facing keys in `PORTAL_READABLE_SETTING_KEYS` / `app_setting_portal_readable()`;
  the SQL readers it reaches run inside definers as the owner role, which the policy does not bind.)
- Audit metadata may not hold personal data or free text (`src/lib/audit/sanitize.ts`), and
  entries with restricted figures are hidden from roles that cannot read them (`0034`).
- Edits use integer `version` optimistic locking (`0005`, `0007`).

## Options

1. **Registry in code** (TypeScript object: key, type, default, group, defaults row) with one
   read function and one save command; the database keeps its own checks for the keys SQL reads,
   and a DB test keeps the two in agreement.
2. **Registry in the database** (a `setting_definition` table with types and ranges, a generic
   validating trigger on `tenant_setting`). One source of truth, but types such as receipt
   formats or cross-setting rules become PL/pgSQL, defaults move out of code review, and every
   new setting needs a migration.
3. **Typed columns** on a `tenant_settings` row. Strong typing, but a migration per setting and no
   room for branch-scoped values.

## Decision

Option 1.

### Registry (`src/lib/settings/registry.ts`, pure, client-safe)

`TENANT_SETTINGS` declares every setting: `kind` (`integer` with unit and min/max and
`nullable`, `minute_of_day`, `vnd` with fixed options, `boolean`, `enum`, `role_list`,
`integer_list`, `text` with a named format), `default` (from `defaults.md`), `group` (screen
section: `messages`, `tuition`, `schedule`, `student_care`, `sales`, `portal`), `defaultsRow`,
`scope` (`center` only today), `managerVisible`, `usedBy` (issues that read it; empty =
declared for a later story) and `db` (`app_setting_int`, `sql` or `null`: who validates it in
SQL). `SettingValue<K>` types each value. `parseSettingValue(key, value)` validates one value
and returns it in stored form (role lists in option order, day lists descending);
`SETTING_RULES` / `checkSettingRules` hold cross-setting rules (quiet hours start ≠ end,
escalation ≥ grace days, receipt year token ⇔ yearly reset). Label and help texts are i18n
keys `centerRules.<key>.label` / `.help`, group titles `centerRules.groups.<group>`.

A setting value is a rule (days, times, role names, formats, a rounding unit). **Restricted
figures never go into `tenant_setting`**: pay rates, commission rules, targets and prices live
in their restricted tables (`0006` §2), because `tenant_setting` is readable by every actor.

### Reading (`src/lib/settings/read.ts`)

`getTenantSettings(tx, keys)` / `getTenantSetting(tx, key)`: one query on the transaction's own
center (`app_current_tenant_id()`), defaults applied, typed. A stored value the registry refuses
(only possible by hand) reads as the default; SQL readers raise `22023` on it instead, so it is
still noticed. No other source file reads or writes `tenant_setting` (unit test
`src/lib/settings/registry.test.ts` "single read path"); the old per-feature parsers are
deprecated.

### Screen read and save (`src/lib/settings/service.ts`)

- `listCenterRules(tx, ctx)`: `authorize(read, center_rules)`. Owner: every setting, `editable`.
  Branch manager: settings with `managerVisible`, read-only. Accountant, HR, sales, teacher:
  `ForbiddenError` (403). Each rule: definition, effective value, default, `isDefault`,
  `version` (null when nothing is stored), `updatedAt`, `storedInvalid`, `inUse`.
- `saveCenterRules({ tx, request }, ctx, input)`: `authorize(write, center_rules)` (owner only)
  first. Input `{ changes: [{ key, version, value } | { key, version, useDefault: true }] }`
  (1–40 changes, strict). Each value through `parseSettingValue`, then `SETTING_RULES` over the
  values as they would be stored (only rules touching a saved key). Failure:
  `validation.invalid` with `fields[<setting key>] = settings.*`, nothing written. A
  transaction-scoped advisory lock per center serialises saves; each change's `version` must
  equal the stored row's (null = none), else `conflict.stale` with the stale keys as fields.
  A value equal to the default **deletes** the row (the center follows the default again,
  including a later change of the default after an owner decision); other values insert or
  update with `version + 1` and `updated_by`. Unchanged values write nothing.
- **Audit** `setting.changed` (migration `0047`), one entry per changed setting, entity
  `tenant_setting` / id = key, no branch; metadata `setting`, `oldValue`, `newValue`,
  `wasDefault`, `isDefault`; a text value the sanitiser would drop (spaces, non-ASCII) gives
  `valuesOmitted: true` instead of the values. **Not restricted** (`AUDIT_RESTRICTED_ACTIONS`
  unchanged): values are rules, not prices, pay or commission. A setting that ever carries a
  restricted figure must not be added; it belongs in a restricted table.

### Permissions

New resource `center_rules` in `src/lib/permissions/map.ts`: read owner (all) and branch manager
(branch), write owner only. The database is unchanged: `0015` already allows only the owner
(user actor) or a `system`/`platform` actor to insert, update or delete `tenant_setting`, and
every actor keeps reading it. The branch manager's read-only screen and the hidden screen for
other roles are decided by `can()`; there is nothing secret in a setting (see above).

### Agreement with the database

`tests/db/tenant-settings.test.ts` fails when the two sides drift:
every `app_setting_int('<key>', default, min, max)` call in a live function matches the
registry; every key a SQL function reads (`.key = '<key>'`, `app_payment_roles_setting('<key>'`)
is registered with `db: "sql"` and vice versa; "must be a whole number from X to Y" messages
match the ranges; SQL role defaults match; and the readers are probed with valid and invalid
values (role lists, backdate days, student code prefix, receipt format with reset, every
`app_setting_int` key), each accepting exactly what `parseSettingValue` (and the rules) accept.

Known deliberate difference: `app_message_rules` reads equal quiet-hour start and end as "no
quiet hours"; the registry refuses equal values (issue #78 AC4), so the screen cannot switch
quiet hours off. If the owner wants that, it becomes a boolean setting.

### Branch scope (not built)

`scope: "branch"` is reserved. When a story needs per-branch values (travel time per branch pair,
issue #78 AC5), the architect adds `branch_setting (tenant_id, branch_id, key, value, version,
...)` with the branch-scoped policy (`0006` §1), and `getTenantSettings(tx, keys, { branchId })`
resolves branch value, then center value, then default. Center-scoped keys keep working.

### Adding a setting (checklist)

1. A `defaults.md` row marked "Yes" (analyst).
2. The registry entry (architect review: kind, range, group, `managerVisible`, `db`).
3. Label and help text in `messages/vi.json` under `centerRules` (ux-content).
4. Read it with `getTenantSettings`; if SQL reads it too, use `app_setting_int` or a reader the
   DB test probes, and set `db`. Add the key to `usedBy`.
5. A new error code only for a new cross-setting rule.

## Builder contract (issue #78 screen)

- **Route:** `src/app/staff/settings/rules/page.tsx` (Settings → Center rules, desktop-first,
  works at 375 px). Page: `requireStaff()`, then `withTenant(session.ctx, tx => listCenterRules(tx, ctx))`;
  catch `ForbiddenError` → the standard forbidden page. Add the section
  `"settings/rules": { action: "read", resource: "center_rules" }` to
  `src/lib/permissions/sections.ts`, and show the Settings nav entry when the user can read
  `settings` **or** `center_rules` (branch managers see only Center rules).
- **Server Action:** `saveCenterRulesAction(input)` in `src/app/staff/settings/rules/actions.ts`,
  wrapped in `handleStaffAction` (`src/lib/permissions/entry.ts`, which turns `ForbiddenError`
  into an audited `auth.forbidden`, 403): `requireStaff()` →
  `withTenant(session.ctx, tx => saveCenterRules({ tx, request }, session.ctx, input))` →
  `revalidatePath` on success. The action passes the raw input; the service validates.
  Returns `Result<CenterRulesSaved>`.
- **Form:** one form per group, saving only the settings the user changed, each with the
  `version` it loaded; "Khôi phục mặc định" sends `{ key, version, useDefault: true }`. Field
  errors come back keyed by setting key; show `t(\`errors.${code}\`)` next to the field (the range
  for `settings.out_of_range` comes from the definition's `min`/`max`/`options`).
  `conflict.stale` → reload message. Inputs by kind: `integer` number input with unit (and a "no
  limit" checkbox when `nullable`), `minute_of_day` time input HH:mm (convert to minutes), `vnd`
  select formatted in đồng, `boolean` switch, `enum` select (labels `centerRules.<key>.options.<value>`),
  `role_list` checkboxes (role names from the existing role labels), `integer_list` chips of
  days, `text` input. Show "Mặc định" when `isDefault`, "Chưa áp dụng" when `!inUse`, a warning
  when `storedInvalid`. Branch managers: same screen, disabled inputs, no save buttons.
- **i18n (with ux-content):** `centerRules.groups.<group>`, `centerRules.<key>.label`, `.help`
  (and `.options.<value>` for enums) for every key in `SETTING_KEYS`; add a unit test that each
  exists. Error texts `errors.settings.*` exist (drafts, for ux-content review).
- **Tests:** Playwright: owner changes a value and sees it saved and "default" toggled; an invalid
  quiet-hours pair shows the field error; branch manager sees read-only; sales gets no menu entry
  and 403 on the action. Service behaviour is covered by `tests/db/tenant-settings.test.ts`.
- **Follow-ups for slices (not part of #78):** slice C wires `classes.max_override_roles` into
  `canOverrideMaximum` (`src/features/classes/roster-rules.ts`, today hard-coded to owner and
  branch manager, defaults row 24) and `schedule.travel_buffer_minutes` into clash checks; slice A
  reads `payments.overdue_*` and `money.rounding_*` when overdue and the price calculator ship;
  slice B reads `makeup.*` and `portal.students_see_payments`; integrations read
  `messaging.payment_reminder_days_before`. Each adds its issue to `usedBy`.

## Settings registered by #78

| Key | Kind | Default | Group | Defaults row | Read today by |
|---|---|---|---|---|---|
| `messaging.quiet_hours_start_minute` / `_end_minute` | minute of day | 1260 (21:00) / 420 (07:00) | messages | 2 | `app_message_rules` (0030) |
| `messaging.payment_reminder_days_before` | day list (1–60, ≤ 5) | [14, 7, 3] | messages | 3 | – |
| `messaging.renewal_reminder_days_before` (added by #128, `0139`) | day list (1–60, ≤ 5) | [14, 7, 3] | messages | 3, 342 | `app_renewal_reminder_offsets` |
| `messaging.homework_reminder_minute` (added by #129, `0144`) | minute of day | 1080 (18:00) | messages | 62, 354 | `app_homework_reminders_due` (`app_setting_int`) |
| `messaging.send_unknown_after_minutes` | minutes (5–1440) | 10 | messages | 106 | message sweeper's `app_setting_int` call (#230, `sweep.ts`) |
| `messaging.max_per_recipient` / `recipient_window_hours` | count (1–1000) / hours (1–168) | 20 / 24 | messages | 107 | `app_message_recipient_rate` (0045) |
| `payments.overdue_grace_days` / `payments.overdue_escalate_days` | days (0–60 / 0–90) | 3 / 7 | tuition | 4 | – |
| `money.rounding_unit_vnd` / `money.rounding_mode` | VND option (1, 100, 500, 1000) / nearest, up, down | 1 / nearest | tuition | 33 | – |
| `payments.record_roles`, `void_roles`, `void_own_same_day_roles`, `schedule_roles` | tuition role lists | as `0032`/`0036` | tuition | 45, 46 | payment definers |
| `payments.max_instalments` | count 1–99 | 6 | tuition | 46 | `app_replace_payment_schedule` |
| `payments.backdate_note_days` | days 0–3650 | 30 | tuition | 98 | `app_payment_backdate_note_days` |
| `payments.receipt_number_format` / `_reset` | text / yearly, never | `{branch}-{yyyy}-{seq:5}` / yearly | tuition | 47 | `app_receipt_number` |
| `schedule.travel_buffer_minutes` | minutes 0–240 | 30 | schedule | 12 | – |
| `classes.max_override_roles` | owner, branch manager | both | schedule | 24 | – (hard-coded today) |
| `pay.period_start_day` | day of month 1–28 | 1 | schedule | 13 | – |
| `attendance.opens_minutes_before` / `teacher_edit_days_after` | minutes 0–1440 / days 0–31 | 30 / 1 | student care | 22 | `app_attendance_window` |
| `makeup.credit_for_excused` | boolean | true | student care | 5 | – |
| `makeup.credit_valid_days` / `makeup.max_credits_held` | days 1–730 / count 1–50, nullable | no limit / no limit | student care | 5 | – |
| `students.code_prefix` | text | HV | student care | 19 | `app_next_student_codes` |
| `portal.students_see_payments` | boolean | true | portal | 31 | – |
| `absence.portal_max_days_ahead` | days 0–3650 | 365 | portal | 99 | portal absence service |
| `portal.link_valid_days` | days 1–30 | 7 | portal | 100 | `app_portal_link_create` |

The `sales` group holds slice D's lead settings since issue #75: `leads.placement_test_stage` and `leads.trial_stages` (booleans, default true, defaults row 6) and `leads.assignment_mode` (`round_robin` or `manual`, default `round_robin`, defaults row 7), and since #399 `leads.trial_cancelled_follow_up` (boolean, default true, defaults row 412), all read by TypeScript only (`db: null`). Lead sources (defaults row 58) are rows in `lead_source`, not a setting (`architecture.md` §4).

**Support-only settings (#575, ADR `0021`).** The `support` group (`limits.*`, defaults rows 417 and 418) is in the registry and read with `getTenantSettings`, but on no screen, has no label or help text, and `saveCenterRules` refuses it (`isSupportSetting`). `promotions.early_renewal_sessions_left` (#638, defaults row 337) is no longer one of them: the owner approved its field in the demo, so it is in the `sales` group, on the Center rules screen (owner edits, branch managers read-only), with its own placeholder and error texts (`blankIsUnset`: empty means not set, entered in a text input so unreadable text is refused, not read as empty). A recorded end date on a session course stays its last day: the lessons-left rule still opens early renewal before it, and after it nothing applies. With no lesson left the course stays open only through the day the last lesson was marked (`0180`, #653), also when a later end date is recorded.

## Consequences

- One place to look for a rule's key, default and range; the type checker rejects an unknown key
  in `getTenantSettings`, and CI rejects a SQL reader that disagrees with the registry.
- Settings declared before their story show "not applied yet", so the owner can set them early
  without believing they already act.
- Defaults live in code: changing a default is a reviewed code change and applies to every center
  that has not chosen a value (rows equal to the default are not kept).
- No DB-side validation for settings only TypeScript reads; a hand-edited bad value reads as the
  default there. Acceptable: only the owner (through the service) and support write settings.
- Open owner questions (`defaults.md` rows 2, 5, 13, 33): may quiet hours be switched off; make-up
  credit lifetime and limit (built as "no limit"); payroll period start and payday (built as the
  calendar month); rounding unit and direction (built as whole đồng, nearest).
