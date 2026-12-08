# 0011 – Message queue, templates, message log and signed portal links

**Status:** Accepted by the architect on 2026-12-08, under the owner's delegation of technical
decisions (issue #74). Business questions it touches stay in `defaults.md` rows 2, 27 and 53.

## Context

Week 3 sends automatic messages to families (#80): absent notices, lesson reports,
reminders, schedule changes, the consent request. They must be queued, held in quiet hours,
skipped without consent, retried, logged with their cost, rendered from Vietnamese templates
(#82) that a center may override, and may carry a link that opens the portal without a
one-time code. #74 asks for the tables before #80 and #82 start, and for two decisions: the
queue technology, and whether `message_send_log` (#42, ADR `0009`) stays.

Constraints: tenant and branch isolation by RLS (`0003`, `0006`); `tenant_id NOT NULL` on every
tenant-owned table (the tenancy suite checks it); the worker runs as the `system` actor
(`withSystemActor`, `0006` §4), which reads no student records; teachers, HR, accountants and
sales must not read the message table yet (#74 roles denied); no staff role may send arbitrary
text to families (#80 roles denied); portability (plain PostgreSQL 15+, no extra service).

## Options

**Queue technology:** pg-boss (PostgreSQL tables, already chosen in `0002`) / a broker
(Redis + BullMQ, a cloud queue) / a hand-written polling loop over `message`.

**Built-in templates:** rows with `tenant_id NULL` in `message_template` / a per-tenant copy
made at provisioning / text in code only / **a platform table `message_template_default`
plus tenant overrides in `message_template`**.

**Enqueue on behalf of staff:** a `SECURITY DEFINER` enqueue function / **a restrictive
INSERT policy for staff roles** / enqueue only through a job, the worker creating the row.

**`message_send_log`:** merge one-time codes into `message` / **keep it for one-time codes
only** / have the queue write one log row per attempt there as well (the plan in `0009` §5).

## Decision

### 1. Queue: pg-boss, with `message` as the source of truth

- pg-boss (as in `0002`) in a worker process, tables in its own schema `pgboss`, installed by
  the migrate step with the owner connection; the worker starts with pg-boss's automatic
  migration off (`0006` §4). The dependency is added by #80, not by this migration.
- A job carries `{ tenantId, messageId }` only (no names, phones or text, `0006` §4). The
  worker opens `withSystemActor(tenantId)`, reads the message and its rules, delivers, and
  writes the outcome to the message row. Retries and backoff (#80 AC5) are pg-boss options;
  the row keeps `attempts`, `last_error_code` and `last_attempt_at`.
- **`message` is the record, pg-boss is the transport.** Status, cost and text live in the
  row, so a lost or archived job never loses the history, and a sweeper can re-enqueue rows
  that are `queued`/`held_quiet_hours` with `send_after <= now()` (index
  `message_tenant_status_send_after_idx`). Enqueueing writes the row in the caller's
  transaction and sends the pg-boss job after commit (or in the same transaction through
  pg-boss's `db` option, #80's choice); a missing job is repaired by the sweeper.

### 2. Tables (migration `drizzle/0030_message_queue.sql`)

| Table | Scope | Readers | Writers |
|---|---|---|---|
| `message_template_default` | platform (no `tenant_id`), RLS forced | every app context **with** a tenant | owner role **without** a tenant context only (the template sync of #82); a stored revision only switches `active` |
| `message_template` | tenant | every actor of the center | owner (`user` actor) only; text never edited (UPDATE on `active` only), no delete |
| `message_setting` | tenant, PK `(tenant_id, message_type)` | every actor | owner only, stamped `updated_by` |
| `message` | branch | owner and branch managers of the branch, `system` | INSERT: staff except HR (queued request only, §3) and `system`, recipient of the branch for both; UPDATE: `system` only; no DELETE |
| `portal_link_token` | tenant (sign-in table) | `anonymous` | INSERT: `system` (no read back); UPDATE (`used_at`, `expires_at`) and DELETE: `anonymous` |

- **Built-in templates are a platform table**, not `tenant_id NULL` rows: a nullable
  `tenant_id` would break the rule the tenancy suite enforces, and a per-tenant copy would make
  every wording fix a data migration across centers. A center overrides a type and channel by
  adding an active `message_template` row; the worker uses the active override, else the
  active built-in. Both tables are versioned the same way: `revision` 1, 2, ...; one active
  revision per type and channel (partial unique index); a new wording is a new row, the old
  one is deactivated, never edited, so `message.template_revision` keeps its meaning: trigger
  `message_template_guard` (both tables, every role including `iem_owner` and the template
  sync) lets an existing revision change only `active`. The #82 sync therefore inserts new
  revisions and switches `active`; it never upserts a different body into a stored revision.
  Zalo ZNS
  template ids are registered per Official Account, so `zalo_template_id` is usually set on
  overrides. Template channels are `zalo` and `sms` (the fake channel renders the SMS text).
- **Message types** are a `CHECK` list (`MESSAGE_TYPES` in `schema.ts`), since they are
  defined by the code that triggers them: absent notice, absence confirmation, lesson report
  ready, homework reminder, payment reminder, overdue reminder, renewal reminder, make-up
  confirmation and reminder, schedule change, consent request. The weekly owner summary goes
  to staff and comes with its own recipient kind (week 5).
- **Message row:** recipient (`recipient_kind` guardian or student, `student_id` always,
  a consent request always to a guardian: `CHECK message_type <> 'consent_request' OR
  recipient_kind = 'guardian'`,
  `guardian_id` for guardians), `message_type`, related record (`related_type`, `related_id`,
  no foreign key; `related_type` is a `CHECK` list, `MESSAGE_RELATED_TYPES`: `student`,
  `enrolment`, `class_session`, `lesson_report`, `exercise`, `absence_report`; the migration
  that adds a new kind of record, e.g. a payment schedule, adds its type), `occasion`
  (`''`, or e.g. `d14`/`d7` for repeated reminders about one record, set by system jobs only),
  `params` (named template parameters, JSON object; empty on every staff request, filled only
  by system jobs), `status`, `send_after`, and the worker's columns:
  `channel` (`fake`/`sms`/`zalo`, the last one tried), `template_id` or `default_template_id`
  with `template_revision`, `rendered_text`, `attempts`, `last_error_code`
  (`MESSAGE_ERRORS`, never provider text; `related_mismatch` when the related record fails the
  worker's check of §3), `last_attempt_at`, `provider_message_id`,
  `cost_vnd` (bigint đồng, `0005`), `sent_at`, plus `requested_by` (the staff user, NULL for
  jobs).
- **Statuses:** `queued`, `waiting_approval`, `held_quiet_hours`, `sending` (set just before
  the channel call, so a crash shows an unknown outcome instead of a silent resend),
  `sent`, `failed`, `skipped_no_consent`, `skipped_disabled` (the type is switched off; kept so
  the owner sees why nothing went out). The last four are final: trigger `message_guard`
  refuses any change to a final row, any change outside the delivery columns, `attempts`
  going down, and replacing a stored provider id or cost (for every role, so also for
  definer functions). `sent` requires `sent_at`, `channel`, `rendered_text` and `cost_vnd`;
  `failed` requires `last_error_code` (CHECKs).
- **Idempotency (#80 AC6):** `UNIQUE NULLS NOT DISTINCT (tenant_id, related_type, related_id,
  message_type, occasion, recipient_kind, student_id, guardian_id)`. Enqueue uses
  `INSERT ... ON CONFLICT DO NOTHING`: attendance saved twice yields one message; a reminder
  14 and 7 days before a due date uses two occasions.
- **Branch of a message:** the branch of the related record (the session's class, the
  enrolment), chosen by the caller and checked by the branch policy. Messages about a student
  without such a record (consent request) use the student's branch. For every actor the
  recipient must belong to that branch: `app_message_recipient_in_branch` (a boolean definer)
  requires the student's home branch to be the message's branch or an enrolment of the student
  there (enrolments are made at the home branch and keep their branch after a transfer, so the
  old branch can still remind about its own enrolment), and a guardian recipient to be linked
  to the student. Later refinement: the enrolment that keeps a student "in" a branch may have
  any status (also finished or cancelled); restricting it to active or recent enrolments is
  left for the queue stories, once it is clear which reminders an old branch still sends.
- **Deletion:** none by the app. Messages go with their tenant, student or guardian
  (`ON DELETE CASCADE`: students and guardians are hard-deleted only when created by mistake,
  e.g. by an import undo, which a message must not block). Retention of old messages is a
  later owner-role decision.

### 3. Enqueue on behalf of staff: a restrictive INSERT policy, not a definer

`message_insert` admits the `system` actor, or a signed-in `owner`, `branch_manager`,
`accountant`, `sales` or `teacher` (not `hr`, which triggers no family message) inserting a row
that is only a request: `requested_by` = themselves, `status = 'queued'`, `attempts = 0`,
`params = '{}'`, `occasion = ''`, and no channel, template, rendered text, error, provider id or
cost (`send_after` may be set, to schedule a message later). The branch policy limits it to the
user's branches, and for every actor (staff and `system`) `app_message_recipient_in_branch`
requires the recipient to belong to the message's branch (§2): a staff member of branch 2 cannot
file a message under branch 2 to a family of branch 1. A guardian recipient further needs a
context that may see family records (owner, branch manager, accountant, sales) or `system`:
teacher contexts see no family links, so a teacher enqueues student recipients only. Staff
cannot read the row back (no `RETURNING`; `ON CONFLICT DO NOTHING` needs no read) nor update or
delete it.

**Who may trigger which type (review of #74).** A message renders data of its related record,
so a staff member may enqueue only the types whose content their role may see (`roles.md`,
ADR `0006` restricted data). `message_insert` calls `app_message_type_allowed(message_type)`
(invoker, reads the request context only), kept equal to `MESSAGE_TYPES_BY_ROLE` in
`schema.ts` (the db tests compare every role and type):

| Role | Types it may enqueue |
|---|---|
| owner, branch manager | every type |
| accountant | `payment_reminder`, `overdue_reminder` |
| sales | `absence_confirmation`, `makeup_confirmation`, `makeup_reminder`, `payment_reminder`, `overdue_reminder`, `renewal_reminder`, `consent_request` |
| teacher | `absent_notice`, `lesson_report_ready`, `homework_reminder`, `makeup_confirmation`, `makeup_reminder`, `schedule_change` |
| HR | none |

Tuition messages (payment, overdue, renewal: amounts and due dates of an enrolment) only for
roles that read tuition; consent requests only for roles that write consent
(`app_can_write_student_records`); absence confirmations only for roles that read absence
reports. The accountant's list is the narrowest reading of "payments, receipts" in `roles.md`;
renewal reminders stay with sales and managers. Widening a role is a migration; the table is an open owner question (defaults row 95). The `system`
actor (jobs) is not limited by this table. And each type names one kind of related record
(`message_type_related_check`, `MESSAGE_RELATED_TYPE_OF`): `payment_reminder`,
`overdue_reminder`, `renewal_reminder` an `enrolment`; `absence_confirmation` an
`absence_report`; `lesson_report_ready` a `lesson_report`; `homework_reminder` an `exercise`;
`absent_notice`, `makeup_confirmation`, `makeup_reminder`, `schedule_change` a
`class_session`; `consent_request` the `student`. So a teacher cannot reach tuition data by
pairing an allowed type with an enrolment either.

**The related record is checked (review of #74).** Without a check, a teacher could insert 50
payment reminders for one student under random `related_id`s, and, worse, a message for
student Y naming student X's enrolment would make the worker render X's data (names, amounts,
dates) to Y's family. So:

- `related_type` is a `CHECK` list (§2) for every actor.
- For a staff request, `message_insert` also calls `app_message_related_belongs(related_type,
  related_id, student_id, branch_id)` (a boolean `SECURITY DEFINER`, pinned `search_path`):
  the record exists in the current tenant, is in the message's branch and belongs to the
  student: `student` is the student themselves; `enrolment` and `absence_report` carry the
  student; for `class_session`, `lesson_report` and `exercise` the student is on the class
  roster (a `class_enrolment` of the class, any dates). The definer runs as `iem_owner` with
  the caller's request context. Policies that apply to every role still hold (tenant and
  branch isolation, `class_session_teacher_select`, `lesson_report_select`,
  `exercise_select`), so a teacher names only their own sessions, lesson reports and
  exercises. Policies written `TO iem_app` do not apply to it; it relies on bypassing exactly
  one, `class_enrolment_not_teacher`, so that the roster check works for a teacher's own
  session (a roster the teacher sees through attendance anyway, defaults row 23). The other
  `iem_app`-only read restriction it touches, `absence_report_select`
  (`app_can_see_student_records()`), is repeated inside the function, so a teacher cannot name
  an absence report; an `enrolment` further requires `app_can_read_tuition(branch)`. `iem_app`
  can also call the function directly: that reveals only whether an id is a record of that
  student in that branch, under the same conditions, which an INSERT attempt reveals too.
- System jobs are not checked at insert: they take the record from their own query, and the
  `system` actor cannot see lesson reports or exercises (their read policies need a staff role),
  so the check would wrongly refuse them.
- **The worker must verify, before rendering any message, that the related record still
  exists, is of `related_type`, is in the message's branch and belongs to the message's student
  (the same rules as above), for every message, staff or system.** Records can change after
  enqueue (a student leaves a class, an absence report is deleted) and system rows were not
  checked. If the check fails it records `failed` with `related_mismatch`, renders and sends
  nothing. The worker reads the record it renders through a narrow read path designed with #80
  (as `app_message_recipient`), not through wider `system` policies.

**No free values from staff (#80 "no staff role can send arbitrary text to families").** A
staff request carries no `params`: the worker, as `system`, derives every template value
(student name, session date, amount due, link) from the related record when it renders. So no
staff context can place a URL or any other text in a message, not even inside a parameter such
as the amount. System jobs (reminders) may fill `params` with values they computed. A staff
request also has `occasion = ''`, so staff get one message per related record, type and
recipient (the idempotency key); repeated reminders with occasions (`d14`, `d7`) come from
system jobs. A legitimate second notice about the same subject needs its own related record
(e.g. the schedule change itself, not the class). #80 adds a per-recipient rate check in the
enqueue helper (e.g. at most N messages per guardian and day) as a second guard against
enqueue loops across different related records.

Why not a `SECURITY DEFINER` enqueue function: it would run as `iem_owner`, which then needs
its own policies on `message` and is bound by none of the app role's restrictions; every
definer widens what `iem_owner` may see (`0010` Consequences). The policy is declarative,
visible in `pg_policies` and tested per role; the one fact it cannot see under the caller's
own policies (a student of another home branch with an enrolment here, a family link) comes
from a definer that returns a boolean only. What it guarantees: staff never store text that
gets sent, never fake a delivery or a cost, act only in their branches under their own name,
and address only families of the message's branch. What it does not: links and branches can
change between enqueue and delivery, so the worker re-checks them through
`app_message_recipient` (§4). Who may trigger which type is the role table above, in the
database; #80's enqueue helper checks the same table to answer with a clear error first.

### 4. Reads the worker needs

- `app_message_rules(p_message_type, p_at DEFAULT now())` (`SECURITY INVOKER`, `STABLE`,
  pinned `search_path`):
  `sending_mode` and `enabled` (row in `message_setting`, else `automatic` and enabled, defaults
  row 53), the quiet hours from tenant settings `messaging.quiet_hours_start_minute` and
  `messaging.quiet_hours_end_minute` (minutes after local midnight via `app_setting_int`, as
  the attendance window in `0015`; defaults 1260 and 420, i.e. 21:00–07:00, defaults row 2;
  equal values mean no quiet hours), the tenant time zone, and `quiet_until`: the end of quiet
  hours when `p_at` falls inside them, else NULL. One call per message. An unknown type raises
  22023. The exemption for replies to a parent's own message (row 2) arrives with inbound
  messages (week 4); until then every queued message is subject to quiet hours.
- `app_message_recipient(p_message_id)` (`SECURITY DEFINER`, pinned `search_path`, `STABLE`,
  `system` actor only, else 42501): `recipient_kind`, `phone` (the guardian's or student's
  phone of record, NULL unless the three checks below hold), `linked` (guardian still linked to
  the student), `in_branch` (the student still belongs to the message's branch),
  `message_recipient` (the student's choice: `parent`, `student` or `both`, default `parent`)
  and `recipient_allowed` (that choice admits this recipient kind; the consent request always
  goes to a guardian, since the parent consents, row 27; a consent request to the student is
  refused by a `CHECK` and, defensively, reported as not allowed), `student_status`, and
  `messages_consent` (latest `messages` consent decision of the student, NULL if none; consent
  request is exempt, row 27, `CONSENT_EXEMPT_MESSAGE_TYPES`). The worker records `not_linked`
  (link gone or student no longer in the branch) or `recipient_not_allowed` and sends nothing.
- `app_message_recipient_in_branch(p_student_id, p_guardian_id, p_branch_id)` (`SECURITY
  DEFINER`, boolean only, pinned `search_path`): the enqueue check of §3. For it, the owner-role read
  policies `guardian_owner_select`, `student_guardian_owner_select` and
  `consent_record_owner_select` (`0009`) also admit the `system` actor. The app role's own
  policies are unchanged: a system job still reads no student record directly (tested).

### 5. Signed portal links

`portal_link_token(portal_account_id, target_path, token_hash, message_id, expires_at,
used_at)`. The token is 32 random bytes in the URL; only `sha256` hex is stored (as
`session.token_hash`), unique per tenant. `target_path` is a relative portal path (CHECK: one
leading `/`, no `//`, no scheme, safe characters only), so a link cannot redirect elsewhere.
It is a sign-in table (`0010`): the worker (`system`) creates links when it renders
`{lien_ket}`, with a plain INSERT (it generates id and token itself and reads nothing back);
the anonymous context looks one up by hash, marks it used and later deletes used or expired
ones (the delete policy admits only rows with `expires_at < now()` or `used_at` set: a live
link is revoked by moving `expires_at` earlier, not deleted); no
staff context and no job reads, changes or deletes a link. A link lives at most 30 days
(CHECK); the story picks the actual, shorter lifetime. Trigger `portal_link_token_guard` keeps a new link
unused and created now, and afterwards allows only `used_at` NULL → `now()` once and
`expires_at` moving earlier (revoke). Lifetime, single use versus a short reuse window (link
previews in chat apps open links once), and the session a link opens (`auth_method =
'portal_link'`, already in `AUTH_METHODS`) are for the portal-link story; the account must
still pass `app_portal_account_student_ids` on every request, as for code sign-in.

### 6. `message_send_log` stays, for one-time codes only

One-time codes never go through the queue (they are sent inside the sign-in request and must
not wait for quiet hours, consent or approval), and their log has a different shape: masked
phone, no recipient ids, owner-only reads, append-only. Queue messages keep their delivery
state in `message` (one row per message; the channel used last, attempts, last error, cost).
So `0009` §5's plan that "the queue writes each delivery attempt here" is withdrawn:
`message_send_log.purpose` stays `portal_sign_in` only. If per-attempt history of queued
messages is needed (e.g. a Zalo failure followed by an SMS success, both charged), it becomes
a `message_attempt` child table of `message`, not rows in the send log.

## Consequences

- #80 can build the worker against fixed tables and two functions; #82 generates the built-in
  rows (a sync script run with the owner connection and no tenant context after `pnpm
  db:migrate`, upserting by `(message_type, channel, revision)`) and the i18n keys from one
  source.
- Staff code calls one enqueue helper that inserts without `RETURNING`; the message id for the
  pg-boss job is generated by the caller (`crypto.randomUUID()`) or the job is keyed by the
  idempotency columns.
- The owner role sees guardians, links and consent in `system` contexts; any new definer must
  check its actor (inventory in `tests/db/portal-sign-in.test.ts`).
- Teacher-triggered messages to parents (the absent notice) cannot be enqueued from a teacher
  context with a guardian recipient. #80 asks the architect for either a definer that enqueues
  one request per linked guardian of a student, or a student-level request the worker fans out.
- Staff cannot resend a message about the same record (`occasion = ''`); a resend from the log
  screen (week 4) comes with its own path.
- Message types, statuses and error codes are `CHECK` lists: adding one is a migration.
- Approval of `waiting_approval` messages (week 4) needs an UPDATE path for owners and branch
  managers (a status-only policy or a definer); retrying a `failed` message from the log
  screen needs `message_guard` relaxed for that transition. Both are later migrations.
- `message_template_default` is the second table without `tenant_id` that the app reads
  (after `tenant`); it has forced RLS like every other table, so the suite's rules still hold.
