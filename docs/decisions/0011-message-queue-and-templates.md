# 0011 – Message queue, templates, message log and signed portal links

**Status:** Accepted by the architect on 2026-12-08, under the owner's delegation of technical
decisions (issue #74). Business questions it touches stay in `defaults.md` rows 2, 27 and 53.
Amended for #80 (migration `0033_message_render`): the worker's render read path (§3, §4),
fan-out of student requests to guardians (§3a, status `forwarded`) and the worker's database
role (§7). The amendment follows the same delegation; its business defaults are rows 29 and 51.
Implemented by #80 (§8): retries are scheduled by the worker, not by pg-boss (§1 amended).
Amended for #97 and #98 (migration `0037_absence_portal_notice_cancel`, same delegation): the
portal's confirmation path and replies to the reporter (§3b), and the final status `cancelled`
for a message that is no longer due (§3c); business defaults in row 97.
Amended for #79 and #230 item 3 (migration `0040_portal_links`, same delegation): links are
created and used only through definers, and the worker reads the portal address (§5, §8; design
and contract in ADR `0010` §4).
Amended for #94 (migration `0043_lesson_report_message`, same delegation): lesson report
messages are filed by the save as student requests (no new enqueue path), the worker's read
returns the session whose portal lesson page a link opens, and a student who left the center is
no longer due (§3d).
Amended for #230 items 1, 2 and 4 (migration `0045_message_queue_followups`, same delegation):
rows stuck in `sending` become `failed` / `send_unknown` and are never re-sent, unexpected worker
errors are `internal_error`, the per-recipient rate check of §3 runs in the worker, and two
`message.*` audit actions record the outcomes a person should look at (§8a); business defaults
in rows 106 and 107.
Amended for #131 (migration `0096_message_log`, same delegation): the message log, and a failed
message retried once by hand by the owner or a branch manager, as a guarded `failed` -> `queued`
transition of the same row (§3e); business defaults in rows 235-238.
Amended for #178 (migration `0112_staff_message`, same delegation): emails to staff logins
(invitation, password reset; later the weekly owner summary) get their own table `staff_message`
instead of a staff recipient kind on `message` (§9; replaces the "own recipient kind" plan of §2).
Amended for #139 (migration `0133_schedule_notices`, same delegation): schedule change messages are
about a `schedule_notice` (the changes one staff member made within a window), filed by a system
job, and say what changed since the family was last told, computed at pickup (§3f); business
defaults in rows 60 and 269-274.
Amended for #119 (migration `0136_payment_reminders`, same delegation): the two tuition reminders
get their values, their "no longer due" rule and portal links, filed by a daily job with
occasions that name the due date or the overdue episode (§3g); business defaults in rows 330-333.
Amended for #128 (migration `0139_renewal_reminders`, same delegation): renewal reminders are filed
by a daily job with occasions `d<days>`, priced by the worker at pickup from a definer's inputs with
the TypeScript price rules, cancelled when no longer due, and counted on the renewal when sent
(§3h); business defaults in rows 342-347.
Amended for #130 (migration `0143_message_templates_approval`, same delegation): each message keeps
the sending mode and switch of its type as they were when it was filed, and a message waiting for
approval is approved or discarded by the owner or a branch manager of its branch (§3i); the
template editor writes revisions through 0030's policies; business defaults in rows 348-353.
Extended for #162 (migration `0183_owner_weekly_summary`, ADR `0023`, Proposed): the staff message type
`owner_weekly_summary` with its week, `period_start` (§9).
Extended for #81 (migration `0162_message_channel_credential`, ADR `0020`, Proposed): the real Zalo
channel, each center's encrypted provider login and the error code `channel_auth_failed`.
Extended for #136 (migration `0188_absence_conversations`, ADR `0030`, Proposed): the type `absence_follow_up`
(related type `absence_conversation`, occasions `q1`, `q2`), and answers to a parent's Zalo message: sent to the parent
who wrote, exempt from quiet hours for 60 minutes, questions never by SMS.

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
  writes the outcome to the message row. Retries and backoff (#80 AC5) are scheduled by the
  worker (§8), not pg-boss retry options; the row keeps `attempts`, `last_error_code` and
  `last_attempt_at`.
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
  to staff and comes with its own recipient kind (week 5). **Superseded by §9 (`0112`):** staff
  emails, the summary included, use the table `staff_message`, not a recipient kind here.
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
  the owner sees why nothing went out), since `0033` `forwarded` (a student request handed
  on to the guardians, §3a) and since `0037` `cancelled` (no longer due when the worker picked
  it up, §3c). The last six are final: trigger `message_guard`
  refuses any change to a final row, any change outside the delivery columns, `attempts`
  going down, and replacing a stored provider id or cost (for every role, so also for
  definer functions). `sent` requires `sent_at`, `channel`, `rendered_text` and `cost_vnd`;
  `failed` requires `last_error_code`; `forwarded` requires a student recipient and nothing
  rendered, sent, charged, attempted or failed; `cancelled` requires no provider id and no cost
  (`message_cancelled_check`; a retried row keeps its earlier attempt's text and error) (CHECKs). Error code `value_missing` (`0033`): a
  value the template needs is not available from §4's render read; nothing is sent.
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
  nothing. The worker reads the record it renders through a narrow read path,
  `app_message_render_values` (§4, `0033`), not through wider `system` policies of the app
  role: one definer returns `related_ok` (this check) and only the values the message's type
  needs.

**No free values from staff (#80 "no staff role can send arbitrary text to families").** A
staff request carries no `params`: the worker, as `system`, derives every template value
(student name, session date, amount due, link) from the related record when it renders. So no
staff context can place a URL or any other text in a message, not even inside a parameter such
as the amount. System jobs (reminders) may fill `params` with values they computed. A staff
request also has `occasion = ''` (one exception: a `trial_confirmation` names its booking, the trial
place's id as 32 hex digits, which `message_insert` checks against the place, `0174`, #313; a trial
booked again after a cancel so gets a new confirmation), so staff get one message per related record, type and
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

### 3a. Student requests fan out to guardians (amendment for #80)

A teacher context sees no family links, so a teacher enqueues student recipients only (§3), yet
the absent notice is for the parent (defaults row 51). Options were an enqueue definer that
inserts one guardian row per linked guardian, or the worker fanning out a student request. The
first was rejected for the reasons above (a definer writing `message` as `iem_owner`, bound by
none of the app role's restrictions). **Decision: the worker fans out.**

- A **student-kind message is a request to the student's family, as the student chose**
  (`student.message_recipient`), whoever enqueued it. The worker, as `system`, in one
  transaction: checks `related_ok` (§4; on false: `failed` / `related_mismatch`, no fan-out);
  calls `app_message_family_guardians(message_id)` (§4) and inserts one guardian row per id
  with `INSERT ... ON CONFLICT DO NOTHING`, copying branch, type, related record, occasion,
  params, `send_after` and `requested_by` (the staff member whose request it was); then, when
  ids were returned and the student is not a recipient themselves (`message_recipient =
  'parent'`), sets the request to `forwarded`. With `both` the request goes on to the student
  as well; with `student` no guardian is returned. With no guardian returned and the student
  not a recipient, the request fails as before (`recipient_not_allowed` or `not_linked`, from
  `app_message_recipient`). Jobs for the new rows are sent after commit; the sweeper repairs a
  lost one.
- Fan-out comes **before** the rules (enabled, approval, consent, quiet hours): each guardian
  row then gets its own outcome. The idempotency key keeps one row per guardian, so a retried
  job, a second fan-out or a guardian row a staff member enqueued directly adds nothing.
- These system inserts pass `message_insert` (system branch: the recipient check requires the
  guardian to be linked and the student in the branch) and `message_type_related_check` (same
  type and related record as the request). No new column: the request and its guardian rows
  share every idempotency column except the recipient, which is how the log screen (week 4)
  shows "forwarded to".
- `forwarded` is final (`message_guard`) and honest: nothing was rendered, sent or charged for
  the request itself (`message_forwarded_check`).

### 3b. The portal's confirmation, a reply to the reporter (amendment for #97)

A parent (or a student with portal access) reports an absence in the portal, and gets one
confirmation (#97 AC3). The portal runs in the anonymous context, which has no branch and no
staff role, so neither the staff path of §3 nor the app role can insert it.

**Options:** the app enqueues the confirmation after commit with `withSystemActor` / **the portal
definer inserts the message row in the same transaction as the report** / a trigger on
`absence_report`.

**Decision: the definer inserts it** (`app_portal_record_absence`, `0037`). Report and
confirmation commit together or not at all, nothing outside the portal request has to remember
to enqueue it, and the app needs no system context in a portal request. The message is a queued
request like a staff one (no params, occasion, requester or delivery columns), so the worker
still derives every value (§3, §4). The jobs are sent by the app after commit with the returned
`message_ids` (or picked up by the sweeper within a minute; §1).

- The owner role (definers) gets one insert path for the anonymous actor: `message_insert`
  becomes `TO iem_app` (unchanged), `message_owner_insert` (restrictive, `TO iem_owner`) is the
  same rule OR the anonymous actor inserting exactly a queued `absence_confirmation` of a
  `portal` absence report whose account is active and linked to the student, addressed to that
  account's holder (a guardian account: the guardian, still linked; a student account: the
  student, recipient kind `student`) or, for a minor's own report, to a guardian linked to the
  student (below), and `message_portal_insert` (permissive, anonymous actor
  of the current tenant, listed in `BRANCHLESS_PERMISSIVE_POLICIES`). The definer inserts
  without `RETURNING` or `ON CONFLICT`, so the anonymous actor still reads no message.
- **A reply goes to the person who asked.** `student.message_recipient` (parent, student or
  both) is about the notices the center starts. The confirmation of a portal report answers its
  reporter, so `app_message_recipient` allows it for that recipient whatever the choice, and
  `app_message_family_guardians` does not fan out a student-kind reply (a student's own report is
  confirmed to the student). Both use the invoker helper `app_message_portal_reply` (no grant to
  the app role). Consent, quiet hours, the type's switch and approval mode still apply. A
  confirmation requested by staff (sales, after a phone call) follows the choice as before.
  The reply rule holds only while the reporting account is `active`: once it is disabled, a
  confirmation not yet sent follows the recipient choice like any other message.
- **A minor's own report also reaches the parents** (default taken, row 97; the owner question
  stays open). A report filed from a student account excuses the absence and, by §3c, cancels
  the absent notice the parents would otherwise get. Telling only the minor would let a child
  hide an absence from the family, so when the student is a minor on the report's tenant-local
  day (no date of birth, or under 18: the adult rule of `app_portal_eligible_students`, `0009`)
  the definer also writes one confirmation per guardian linked to the student (`student_guardian`,
  primary first), in the same transaction, **whatever `message_recipient`**, including
  `student`: it is about an excused absence of a minor, which the parents are responsible for,
  not a notice the center chose to send. Linked guardians are exactly the parents the normal
  fan-out would message for `parent`/`both`; we chose all of them over only the primary one
  (either parent can have filled in the absent notice's place). Consent, quiet hours and the
  switch still apply. `app_message_portal_reply` admits exactly these rows (a guardian still
  linked, the student a minor on the report's day, the account a student account of that
  student), so `message_owner_insert` admits no other guardian, and an adult's own report stays
  with the adult. Reversible: dropping the third branch of the helper and the loop in the
  definer.
- **Too late in the portal: started or marked sessions.** The definer refuses a report covering a
  session the teacher has marked (`session_marked`) or that has already started
  (`session_started`, `starts_at <= now()`): today's class that is running or over cannot be
  excused after the fact from the portal (it would also cancel the absent notice of a class the
  child skipped); the form says to contact the center, where staff record it (#96). A
  repeated submit of a report already `recorded` is answered `already_recorded` before these
  checks (and before `in_past`), so a retry after the session began or after midnight shows the
  same success.
- **Race with the teacher's attendance save.** The definer takes a per-student advisory lock
  against other portal submits only; the teacher's attendance save takes no such lock. Under
  READ COMMITTED a mark being committed while the definer runs is not seen, so a report and a
  mark can both stand (the teacher's mark is kept; the report shows as excused pre-fill, and a
  `recorded` report covering the session cancels the pending absent notice, §3c). The started
  check confines this to marks taken before the session's start time, which is rare; staff can
  correct either record. Accepted rather than locking the attendance path from the portal.

### 3c. Messages that are no longer due: `cancelled` (amendment for #98)

An absent notice must not go out when the teacher corrects absent to present, late or excused,
or when an absence report arrives late, before it is sent (#98 AC2, AC3).

**Options:** a trigger on `attendance` and `absence_report` that cancels pending notices / **the
worker checks, when it picks a message up, whether it is still due** / both.

**Decision: the worker re-check only.** It is needed anyway (any writer, any path, also a
change made while the message waits for quiet hours or approval) and it judges the state at send
time, so a mark changed to present and back to absent before the pickup still sends the notice.
A trigger would have to update `message` as `iem_owner` from teacher, staff and anonymous
contexts (new owner-role update and read policies on `message` for every context) only to show
the cancellation earlier; and it would freeze a cancellation that a later correction undoes
(the idempotency key then blocks a new notice).

- `app_message_render_values` returns `cancelled` (`0037`; the function is re-created, the
  worker selects columns by name): when `related_ok`, `app_message_obsolete(type, related type,
  related id, student)` (invoker helper, no grant to the app role). For `absent_notice` it is
  true when the student's attendance on the session is not `absent` (present, late, excused, or
  no mark) or a `recorded` absence report covers the session (its one session, or a range
  containing the session's local date: the rule of `app_session_absences`; a `needs_review`
  report does not count). False for every other type until one needs it.
- **The worker checks `cancelled` right after `related_ok`, before the fan-out and the rules**,
  and on true sets the row `cancelled` (as `system`, `message_update`) and sends nothing. A
  student request is cancelled before it fans out; guardian rows already created are checked
  one by one when their own jobs run. Rows already `sending` are not touched (the channel call
  may be under way); a correction in that window is too late.
- The status stays `queued` or `held_quiet_hours` until the pickup (at the latest when quiet
  hours end), then becomes `cancelled`. Once cancelled, a later absent mark of the same session
  does not send a new notice (one notice per session and student, §2 idempotency; row 97).

### 3d. Lesson report messages (amendment for #94)

One `lesson_report_ready` per student on the roster after each lesson, linking to that lesson in
the portal (#94 AC1, AC2, AC5).

**Enqueue: no new path.** The lesson report save (the session's teacher, or an owner or branch
manager correcting it) calls `enqueueMessage` in its own transaction, once per student of
`app_session_roster(session)` (the roster on the session's local day: absent students included,
students whose roster entry ended before the day or began after it excluded; trial places left out
since #313, defaults row 420), as a student
request (§3a) with related record the report. The existing `message_insert` admits it for every
role that may save a report: the teacher's type table has `lesson_report_ready`;
`app_message_related_belongs` accepts the teacher's own report (the owner-role read of
`lesson_report` keeps the teacher-of-the-session rule) and a student with a place in the class;
every place carries an enrolment of the class's branch, so `app_message_recipient_in_branch`
holds. A definer fan-out was not needed, so the reasons of §3 against one stand.

**Idempotency: per report and student, which is per session and student.** `lesson_report` is
unique per session (`lesson_report_tenant_session_key`) and the app has no delete path, so the
idempotency key (§2) makes every later save or correction a no-op. Only an owner or branch
manager deleting the report through SQL and writing a new one would file a second message; a
message still pending for the deleted report fails `related_mismatch`. Relating the message to
the session instead would make this structural, but would change `message_type_related_check`
and stored rows for a case the app does not offer; not done.

**Re-check at send time (`0043`).** `related_ok` (`app_message_related_holds`, `0033`) already
requires the report to exist, in the message's branch, with the student on the class roster on
the session's day: otherwise `failed` / `related_mismatch`. `app_message_obsolete` gains one
rule: a `lesson_report_ready` whose student's status is `left` is `cancelled` (§3c), before the
fan-out. A roster entry closed later than the session does not stop the message (the child was
in that lesson).

**The lesson page.** The worker reads no lesson report, so `app_message_render_values` returns a
last column `class_session_id` (`0043`; the function is re-created, columns are selected by
name): the report's session for `lesson_report_ready`, the exercise's session for
`homework_reminder`, only when `related_ok`; NULL otherwise. The worker links to
`/portal/learning/<class_session_id>?child=<message.student_id>` (the page of
`app_portal_student_lesson`, `0031`; `child` selects the child for a parent with several), a
path `portal_link_token_target_path_check` accepts; without a session id it keeps
`PORTAL_LINK_TARGET_PATHS`. The page itself re-checks the account, the child and the roster on
every request.

### 3f. Schedule change messages: notices, computed at pickup (amendment for #139)

Families must hear once about a burst of schedule changes (a planner moves three sessions, a
closure cancels and replaces twenty), never about a change that was undone before sending, and
never twice about the same session (#139 AC1-AC3; spec 03; defaults row 60).

**Options:** (a) each session-change service enqueues one message per change and student, with
`send_after` delayed by the window; (b) the services enqueue into a per-staff "open batch" they find
or create; (c) **a system job reads the append-only change log, gathers each staff member's changes
of a branch into a notice once the window has closed, and files one message per student about the
notice; what the message says is computed when the worker picks it up.**

**Decision: (c).** Every writer of the log (#101 move, cancel, add; #106 substitute; #102 closure
re-plan and restore) already writes it in the same transaction as the session, so no writer can
forget the message and none changes; no staff role files the type (it needs no staff enqueue path,
and `app_message_related_belongs` has no `schedule_notice` case). Computing the content at pickup
reuses §3c: an undo, a later notice that carries this one, a student who left or was paused, a
session past or beyond the horizon all make the message `cancelled`. (a) sends one message per
change and cannot see undos; (b) needs a staff-side writer of a shared row in every service and
still cannot cancel. The cost: a message is computed from the log and the message table at pickup
(one definer, `app_schedule_notice_student_items`), and "told" means "a message about that notice
reached the family" (`sending` or `sent`), not "this session was in the text": a session left out of
a told notice (beyond the horizon then) is later described from the state after that notice
(defaults row 272).

- `schedule_notice` (+ `schedule_notice_change`, the link of each change to its notice) is written
  only by `app_schedule_notice_collect` (definer, `system` actor with every branch); the job then
  files student-kind `schedule_change` requests through `enqueueMessage` (fan-out §3a, rules,
  consent, quiet hours, rate as for every type: AC5).
- The window runs from the staff member's first ungathered change (fixed, not sliding), at most
  `messaging.schedule_change_window_minutes` (default 10) before the message can go; changes older
  than a day are never gathered (the job or the flag was off).
- Render values gain `change_kind`, `change_count`, `room_name` (the first item); every item is read
  through `app_schedule_notice_message_items`. Contract: `architecture.md` §4 "Migrated: schedule
  change messages (#139)".
- **Known limit: an earlier message that fails.** "Told" counts only a message that reached
  `sending` or `sent` (above). If a family's message about an earlier notice ends `failed` or
  `cancelled` after a later notice has already formed (the window closed in between), the sessions
  of the earlier notice are not treated as told, and they are not carried into the later message
  either: the later message describes only its own changes, so the family may never hear about the
  earlier ones except through the portal timetable. Rare (it needs a failure and a second burst
  inside the retry period); accepted for the pilot. The message log shows the failed message and
  staff can retry it by hand (§3e), which is the remedy. Follow-up #399 item 2.
- **Class saves (#399 item 7, `0168`).** The same mechanism carries a change of the whole class
  (room, teacher, weekly timetable, start date): one log row without a session, gathered only when
  staff ticked "tell the families", into its own notice per person and class
  (`schedule_notice.class_id`). Rejected: one log row per coming session (dozens of rows for one save, a
  wrong "N other sessions" count, and nothing to point at when a new timetable deletes the
  sessions). Same message type, so consent, quiet hours and approval are unchanged. Contract:
  `architecture.md` §4 "Migrated: session guests and class change notices".

### 3e. The message log and the retry by hand (amendment for #131)

The owner and branch managers read the log (`message_select`, unchanged since `0030`): every
message with its status, reason, cost and text. Two choices were needed.

**Retry of a failed message (#131 AC4).** *Options:* (a) a new message row that points to the
failed one (`retry_of_id`, unique) / **(b) the same row goes back from `failed` to `queued`
once** / (c) a `SECURITY DEFINER` retry function.

*Decision: (b).* (a) would need the idempotency key (§2) to include the new column, a staff
insert path that copies a system job's `params` and `occasion` (staff rows have neither, §3,
so a retried reminder would render without its values), and a second row per message in the log
and its totals. (c) would run as `iem_owner`, bound by none of the app role's restrictions (§3).
With (b) the row stays the one record of the message (related record, portal links, cost), and
"once" is a column:

- New columns (`0096`): `retried_at`, `retried_by` (FK to `app_user`), `retry_error_code` (the
  code the row had; `MESSAGE_RETRYABLE_ERRORS` = every code but `send_unknown`), set together
  (`message_retry_check`) and never changed afterwards.
- `message_update` (restrictive) admits the system actor as before, or a signed-in owner or
  branch manager when the old row is `failed`, never retried and not `send_unknown`, and the new
  row is `queued` with `retried_by` = the caller. The branch policy limits a branch manager to
  their branches. No other staff UPDATE exists.
- `message_guard` admits exactly this transition: `status` `failed` -> `queued`, `send_after` =
  `retried_at` = `now()`, `retried_by` = `app_current_user_id()`, `retry_error_code` = the old
  `last_error_code`, `last_error_code` cleared, every other column unchanged (text, channel,
  template, attempts, cost and provider id stay until the worker's next call). The system actor
  cannot make it, and nobody can change the retry columns otherwise.
- The worker needs no new path: the row is `queued` and due, so the job sent in the same
  transaction (`sendDeliver`, singleton key = message id) or the sweeper picks it up and runs
  every check again (related record, cancelled, fan-out, switch, approval, consent, quiet hours,
  rate check). `last_error_code` is NULL, so the retry starts again on the first channel (Zalo)
  instead of continuing on the SMS fallback. `attempts` continues; when the automatic retries
  were used up (`MAX_DELIVERY_ATTEMPTS`), a transient failure of the retry is final at once.
- Not for `send_unknown`: the family may already have the message (defaults row 106 keeps the
  question; a later resend of those is a migration, on this same transition). Not for skipped,
  cancelled or forwarded rows (AC4 names failed messages; defaults row 237).
- Audited `message.retried` (actor the staff user, entity the message, metadata `errorCode`
  only), in the same transaction.

**Recipient phone.** The row has no phone (the worker reads the phone of record at send time,
§4). The log shows `recipient_phone_masked` (`*******123`, `maskPhone()`, the pattern of
`message_send_log`), which the worker sets with `sending` for each call: the number used, masked,
not today's number (defaults row 236). A delivery column (system only).

**Opening a message** (#131 AC3) writes `message.viewed` (metadata `source`: `log` or
`student_profile`); its text names a minor. Neither action carries a recipient, phone, text or
message type (§8a point 4), so neither is restricted. The list does not return the text.

**Rollback** (`drizzle/down/0096_message_log.sql`): refuses while a message was retried or the
audit log holds either action; drops `recipient_phone_masked` with its values (display only).

### 3g. Tuition reminders (amendment for #119, migration `0136_payment_reminders`)

Numbered 0136 (journal idx 105, after `0135_class_change_message`, #378); 0134 is unused.

`payment_reminder` and `overdue_reminder` stay about the `enrolment` (no new related type, so the
CHECKs, the role table of §3 and `app_message_related_holds` are unchanged). What tells their
messages apart is the **occasion**, written only by the job:

- `d<days>_<yyyymmdd>`: a payment reminder `days` before the instalments due on that date, e.g.
  `d7_20270115`. The due date, not the instalment id, is the subject: an occasion holds at most 32
  `[a-z0-9_]` characters (no uuid), the message speaks of a date and an amount, and two instalments
  due the same day are one reminder. Moving an instalment to another date gives the new date its
  own reminders; the old date's pending ones become no longer due.
- `od_<yyyymmdd>`: the overdue reminder of an episode, the date being `follow_up_task.overdue_since`
  (#118's episode key). One per episode by the idempotency key of §2, whatever reopens the task.
- `''` (a staff request, §3): the next unpaid instalment, or what is overdue now.

**Filing.** A daily job (`tuition.reminders`, after the overdue sync) calls
`app_tuition_reminders_due(NULL)` (system actor only) and files each row with `enqueueMessage`
as a student request (§3a fan-out: the family as the student chose), no params. Filing on the day,
not weeks ahead, keeps the queue free of rows that a schedule change would make wrong. Types
switched off (`message_setting.enabled`, row 53) are not listed.

**Values and cancellation.** `app_message_render_values` (0135's signature, with
`previous_class_name`; 0135's body plus the #119 lines) now returns the student,
the course, and `amount_due_vnd` / `payment_due_date` from the invoker helper
`app_message_tuition_values(type, enrolment, occasion, today)`, which also says when the reminder
is no longer due; `cancelled` is then true and the worker cancels it at pickup (§3c). So "a payment
cancels the pending reminders of that instalment" (#119 AC4) is the §3c re-check, not a trigger on
`payment`: a payment, a void, a schedule edit, a refund or a transfer are all covered, at the
state when the message would go. A row already `sending` is not touched. Payment reminder: no
longer due when nothing is open on the occasion's date, the date has passed, or the enrolment is
not active. Overdue reminder: when nothing is overdue any more.

**Links.** Both Zalo texts carry `{lien_ket}` to `/portal/payments`; `app_portal_link_create` and
`render_values.portal_account_id` include the two types (`PORTAL_LINK_MESSAGE_TYPES`).

**Escalation** is not a message: `app_follow_up_overdue_escalate` (run by the overdue job) reassigns
the task and writes an in-app `notification` (kind `tuition.overdue_escalated`). Contract and
rules: architecture.md §4 "Migrated: payment reminders and overdue escalation (#119)".

### 3h. Renewal reminders (amendment for #128, migration `0139_renewal_reminders`)

`renewal_reminder` stays about the `enrolment` (one renewal per enrolment), so the CHECKs, the role
table of §3 and `app_message_related_holds` are unchanged. The job's occasion is `d<days>` (e.g.
`d7`): one reminder per reminder day and enrolment, with no date in it, because the last day of a
course sold by sessions is an estimate that moves (a date in the occasion would repeat a reminder
when it moves). A staff request keeps `''`.

**Filing.** A daily job (`renewal.reminders`, after `renewal.sync`) calls
`app_renewal_reminders_due(NULL)` (system actor only) and files each row with `enqueueMessage` as a
student request, no params. Listed: open renewals whose reminder day (days before the last day,
setting `messaging.renewal_reminder_days_before`) fell due today or in the two days before, the
latest such day only, never one already passed by a later day; a reminder day older than that is
not sent late (go-live, a center switching on). Types switched off are not listed.

**Price at pickup, not at filing.** The amount, next course and early-renewal dates are not stored
in `params`: the worker computes them when it picks the message up, from
`app_renewal_offer_inputs(enrolment, today)` (list price, promotions applicable at the branch, the
early-renewal and sibling conditions of `app_promotion_conditions_core`) with `autoSelection` and
`computeQuote` (`src/features/pricing/quote.ts`). One pricing rule serves the enrol form, the
reminder and the staff preview; a fee, promotion, renewal or payment change between filing and
sending is reflected; a reminder approved late after the window shows the normal price (row 341).
The definer returns figures to the system actor, so it is on the reviewed allowlist of
`tests/db/tuition-definers.test.ts`. For it, `course_fee`, `promotion` and `promotion_branch` get
owner-role read twins admitting the system actor (the app role's policies are unchanged).

**Cancellation (AC2).** `app_message_render_values` returns `cancelled` for a renewal reminder when
`app_renewal_reminder_obsolete` holds: the renewal is no longer open, the enrolment is cancelled or
paused that day, or a payment was recorded for a later enrolment of the student at the branch made
since the renewal opened. The §3c re-check, so also a staff request about an enrolment without an
open renewal is cancelled.

**Counted when sent.** Trigger `message_renewal_reminder_sent` (AFTER UPDATE OF status, to `sent`)
sets `renewal.reminders_sent` to the number of distinct sent occasions, which makes the renewal
`reminded` (0063 derives it). It never blocks the delivery (errors become a WARNING).

**Links.** `app_portal_link_create` and `render_values.portal_account_id` include
`renewal_reminder`; the app adds it to `PORTAL_LINK_MESSAGE_TYPES` with its target page.

**Preview (AC3).** Not a stored message: the renewal list renders, for the owner, branch managers
and sales of the branch, the text the reminder would have now (active template, the same values,
the price from `app_renewal_offer_inputs` called in their own context, a placeholder link), and
audits `renewal.reminder_previewed`. Approving `waiting_approval` rows stays with #130.

### 3i. Template editor, sending modes and the approval queue (amendment for #130, migration `0143_message_templates_approval`)

Numbered 0143 (journal idx 111, after `0142_portal_link_class_change`, idx 110, and
`0140_makeup_enrolment_ended_guard`, idx 109; neither changes an audit action or a function 0143
touches; 0141 was never used on main).

**Templates (AC1, AC2): no schema change.** `message_template` (§2) already is the versioned
override table: the owner (only: `message_template_owner_insert` / `_owner_update`) adds revision
n+1 and switches the previous override off in one transaction; going back to the built-in text
switches the active override off; `message_template_guard` keeps every stored revision's text,
parameters and Zalo template id fixed, so `message.template_revision` keeps its meaning. A new Zalo
template id is a new revision too, so "Zalo template ids are edited only by the owner" holds by the
same policy. Which parameters a type may use, and the channel length limits, are the catalog's
(`catalog.ts`, `params.ts`, `limits.ts`); the app refuses an unknown parameter, a stray brace, a
text over the limit at maximum parameter length and `{lien_ket}` in SMS (row 351), and stores
`parameters = placeholders(body)`. *Not* in the database: the per-type parameter list would be a
second copy of the catalog, and an unknown parameter cannot leak data (the worker's values come
from `app_message_render_values` per type; a placeholder without a value fails `value_missing`).

**Sending mode and switch apply to messages filed afterwards (AC3).** *Options:* (a) the worker
reads the settings at pickup (as before: a change also caught messages held for quiet hours or
scheduled later, and a retry) / **(b) the settings are stamped on the message when it is filed** /
(c) the enqueue helper sets the status at insert. *Decision: (b).* Columns `rule_sending_mode`,
`rule_enabled` (`message_rule_check`), set by trigger `message_rules_filed` (BEFORE INSERT, every
role, invoker) from `message_setting` (no row: automatic, enabled, row 53). A caller cannot choose
them: the trigger overwrites them, except on a guardian row whose values equal those of the
student request it fans out from (§3a; the worker copies them), so the fan-out a few seconds later
does not pick up a change made in between. They never change afterwards (`message_guard`: not
delivery columns; no column grant). Rows filed before 0143 keep NULL and the worker reads
`app_message_rules` for them. (c) was rejected because fan-out must come before the rules (§3a)
and the rule order (consent, address) belongs to the worker. Row 348.

**Approval (AC4).** *Options:* a `SECURITY DEFINER` approve function / **a status transition under
the caller's own policies, as the retry of §3e** / a new final status `discarded`.

*Decision:* the transition, and discard = `cancelled` with a decision column, not a new status
(every definer listing final statuses, the log filters and `app_message_obsolete` callers already
treat `cancelled` as "not sent, not due"; a new status would replace several function bodies for a
label). Columns `approval_decision` (`approved` / `discarded`), `approval_decided_by` (FK to
`app_user`), `approval_decided_at`, set together (`message_approval_check`: a discarded row is
`cancelled`; an approved row is never `waiting_approval` again).

- `message_guard`: a `waiting_approval` row leaves that status **only** by a signed-in owner or
  branch manager: approved -> `queued` with `send_after = greatest(old send_after, now())`, or
  discarded -> `cancelled` with `send_after` unchanged; `approval_decided_by` = the caller,
  `approval_decided_at = now()`, every other column unchanged. This holds for every role: the
  worker, the sweeper or a definer cannot release or drop a waiting message. The decision columns
  never change otherwise.
- `message_update` gains: old row `waiting_approval`, new row `queued` or `cancelled` with
  `approval_decided_by` = the caller, for owner and branch manager; `tenant_branch_isolation` limits
  a branch manager to their branches. Accountant, HR, sales and teacher cannot read `message`
  (`message_select`), so their UPDATE matches no row. A set-based UPDATE over the ids shown on the
  screen is "approve all" / "discard all".
- The worker skips the approval step for a row with `approval_decision = 'approved'` (so it is not
  held again, §8), and runs every other check again (related record, no longer due, consent,
  quiet hours, rate). An approved row that later fails transiently or is retried keeps its decision.
- **Order of the rules (amends §8):** switched off, recipient still valid, consent, address,
  rendering, **then** approval, then quiet hours. A message that would be skipped or fail anyway
  never reaches the queue, and a waiting row stores its `rendered_text` (link redacted, as always)
  and template revision, so the approver reads what the family would get; after approval the
  worker renders again with current values (row 353).
- Audit `message.approved` / `message.discarded` (actor the staff user, entity the message, branch
  the message's, metadata `bulk` only: no recipient, text or type, §8a point 4; not restricted),
  in the same transaction; the approval's delivery job is sent in the same transaction too.
- A discarded schedule change notice is "not told": 0133's carry-over includes its changes in the
  next notice to the family (row 353).

**Audit for templates and modes:** `message_template.saved` (type, channel, revision,
`wordingChanged`, `providerTemplateChanged`; never the text) and `message_template.reset`; the
existing `message_setting.changed` gains optional `oldMode` / `newMode` (TypeScript metadata only).
None is restricted, so `app_audit_action_category` is unchanged.

**Rollback** (`drizzle/down/0143_message_templates_approval.sql`): refuses while a message carries a
decision or `audit_log` holds a #130 action; restores 0096's `message_guard` and `message_update`
verbatim and 0139's action list (unchanged by 0140 and 0142); drops the trigger, columns, checks and indexes (pending messages
fall back to the settings at pickup).
### 3j. Homework reminders (amendment for #129, migration `0144_homework_reminders`)

Numbered 0144 (journal idx 112, after `0143_message_templates_approval`, idx 111, §3i; 0143
replaces no function 0144 replaces and adds nothing 0144 depends on, so 0144's
`app_message_render_values` is 0139's plus the homework columns and its down restores 0139's; 0144
adds no audit action).

`homework_reminder` stays about an `exercise`, so the CHECKs, the role table of §3 and
`app_message_related_holds` are unchanged. A job reminder covers all of a student's homework due
on one day at one branch (AC2): its related record is the first exercise of that list (the
"anchor", which keeps the idempotency key and the portal lesson link) and its occasion is
`due_YYYYMMDD`. A staff request keeps `''` and is about its one exercise.

**Filing.** A job (`homework.reminders`, every five minutes) calls
`app_homework_reminders_due(NULL)` (system actor only) and files each row with `enqueueMessage`
as a student request, no params, sent at once. A row appears from the tenant's send time
(`messaging.homework_reminder_minute`, default 18:00 local, defaults row 62) until local
midnight, for homework due the next local day, when no job reminder of that student, branch and
occasion exists in any status. Nothing for the due day or earlier (no late or go-live backlog,
row 354); nothing when the type is switched off (`message_setting.enabled`, row 53, AC3).

**The list at pickup.** `app_message_render_values` treats a job homework reminder as being about
the list, not the anchor: `related_ok` holds (the job named the student and branch itself), the
list is read again with `app_homework_reminder_items` (regular place running on the due date,
not paused on the lesson day or the due date, student not left, session not cancelled), and
`cancelled` is set when it is empty (row 355) or when the tenant's local date is after the due date
(row 354: a reminder held past its due date, for staff approval or while the worker was down, is
never sent; one held by quiet hours until the morning of the due day still goes). A removed anchor
is therefore not a `related_mismatch`. New last columns `exercise_count` and `exercise_titles` (at most 20, list
order); `class_name` joins the list's classes with `, `; `class_session_id` is the first item's
session. Quiet hours, consent and approval apply as for every message (AC4). The portal link and
the family fan-out still check the anchor (`app_message_related_holds`): a fan-out happens at the
first pickup, right after filing; a guardian row picked up after its anchor was removed gets the
plain portal address instead of a signed link.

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
  request is exempt, row 27, `CONSENT_EXEMPT_MESSAGE_TYPES`; since #175 only while no `messages` decision is
  recorded: after a withdrawal the consent request is skipped too, row 370, ADR `0010` §5). Since `0037`, `recipient_allowed`
  is also true for the confirmation of a portal report to its reporter (§3b). The worker records `not_linked`
  (link gone or student no longer in the branch) or `recipient_not_allowed` and sends nothing.
- `app_message_render_values(p_message_id)` (`0033`; `SECURITY DEFINER`, `STABLE`, pinned
  `search_path`, `system` actor of the current tenant only, else 42501; EXECUTE to `iem_app`
  only; no row for an unknown id, another tenant's or a final message): `related_ok` (the §3
  worker check: the
  record exists, is of the type's kind, is in the message's branch and is the student's, by the
  rules of `app_message_related_belongs` minus its caller conditions, shared through the
  invoker helper `app_message_related_holds`, which the app role cannot call; unlike the enqueue
  check, the class roster must cover the session's local day, `joined_on` to `left_on`), and, only when
  `related_ok` and only for the types whose templates use them (`catalog.ts`): `center_name`,
  `student_name` (full name), `class_name`, `branch_name` (make-up types),
  `session_starts_at` (the session, or the report's session; for a schedule change the current,
  i.e. new, start), `previous_starts_at` (schedule change; **NULL until slice C records session
  moves**), `due_date` (homework), `absence_from`/`absence_to`, `course_name` and
  `sessions_left` (renewal; purchased minus sessions with attendance present, late or absent,
  defaults row 29; NULL for courses sold by months), `amount_due_vnd`/`payment_due_date`
  (payment and overdue reminders: **NULL, with every other value of those two types**, even
  though `0032` added `payment_schedule`: the message does not name the instalment, payments
  without an instalment have no allocation rule, and the `system` actor reads no tuition row;
  the migration that settles these fills them with the same signature), and
  `portal_account_id` for `{lien_ket}`, and since `0037` `cancelled` (§3c). **Since `0136` (§3g):** the two tuition reminders get
  `student_name`, `course_name`, `amount_due_vnd`, `payment_due_date` and `portal_account_id`. Everything else is NULL: no other student field, no
  guardian data, no notes, no money yet. The worker records `failed` / `value_missing` when a
  value its template uses is NULL. Times are UTC and local dates as stored; the worker formats
  them in the tenant's time zone.
- **Which portal account a link opens:** the recipient's own account (a guardian recipient:
  the guardian's; a student recipient: the student's), and only when it is active, still holds
  its holder's current phone and the message's student is one of its eligible students
  (`app_portal_eligible_students`, as `app_portal_account_student_ids` checks on every portal
  request); only for the types whose Zalo text carries a link (lesson report ready, homework
  reminder, make-up confirmation, schedule change, consent request). A parent who never signed
  in has no account (accounts are created at the first sign-in, `0010`): the worker then puts
  the plain portal address in `{lien_ket}` (sign-in with a code), never a link for another
  holder. The portal-link sign-in must refresh the account's `portal_account_student` rows as
  code sign-in does, since a child linked after the last sign-in is not in them yet.
- `app_message_family_guardians(p_message_id)` (`0033`; same definer rules as above): the
  guardian ids a student request fans out to (§3a), primary contact first: only for a
  student-kind, non-final message whose related record holds, when the student's
  `message_recipient` is `parent` or `both`, the student still belongs to the message's branch
  (home branch or an enrolment there) and the guardian is linked. Ids only; phone, consent and
  quiet hours are checked per guardian row afterwards.
- For these definers (which run as `iem_owner` under the `system` context, bound by FORCE
  RLS), `0033` lets the owner-role SELECT policies `lesson_report_owner_select`,
  `exercise_owner_select` and `attendance_owner_select` admit `system`, and splits
  `restricted_portal_identity` on `portal_account` (until then for every role) into the
  unchanged policy `TO iem_app` and per-command owner-role policies with the same rule, SELECT
  also admitting `system`. The app role's own policies are unchanged: a system context still
  reads no student, guardian, link, consent, lesson report, exercise, attendance, absence report
  or portal account row directly (tested). Every other definer that reads these tables checks
  for a staff role or the anonymous actor itself; `app_message_related_belongs` called directly
  by a system context now answers true for a valid lesson report or exercise instead of false.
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

**Since `0040` (#79, ADR `0010` §4):** the app role no longer reads, inserts or updates link rows
(it keeps the cleanup DELETE and SELECT of `tenant_id` and `expires_at`). The worker mints a link with
`app_portal_link_create(message_id, token_hash, target_path)` (system only), which picks the
recipient's account by the rule of "Which portal account a link opens" (§4) and the lifetime
from the tenant setting `portal.link_valid_days` (default 7); the portal redeems it with
`app_portal_link_redeem(...)` (anonymous only): single use, no reuse window (the link route
redeems on a button press, not on GET, so chat previews do not spend it), per-IP throttle shared
with code checks, access re-checked (including that the account still holds the phone the link
was sent to), students refreshed. A new link for a message ends its earlier unused ones, so each
retry's text carries the only live link. Target paths are portal pages only (`/portal` and
below). Stored message texts and params never contain a token (`message_no_link_token_check`;
the worker stores `redactPortalLinkTokens(text)` and never puts the link in `params`).

### 6. `message_send_log` stays, for one-time codes only

One-time codes never go through the queue (they are sent inside the sign-in request and must
not wait for quiet hours, consent or approval), and their log has a different shape: masked
phone, no recipient ids, owner-only reads, append-only. Queue messages keep their delivery
state in `message` (one row per message; the channel used last, attempts, last error, cost).
So `0009` §5's plan that "the queue writes each delivery attempt here" is withdrawn:
`message_send_log.purpose` stays `portal_sign_in` only. If per-attempt history of queued
messages is needed (e.g. a Zalo failure followed by an SMS success, both charged), it becomes
a `message_attempt` child table of `message`, not rows in the send log.

### 7. The worker's database role and pg-boss grants (amendment for #80)

**Options:** the worker shares the app role `iem_app` / a dedicated role (e.g. `iem_worker`).

**Decision: the worker shares `iem_app`.** Isolation comes from the request context, not the
role: the worker opens `withSystemActor(tenantId)` for every job, and every restriction on the
`system` actor (no student records, `message` updates only, the definers above) is written
against `iem_app` or against the context. A dedicated role would not be narrower: the restrictive
policies written `TO iem_app` (`restricted_student_records`, `class_enrolment_not_teacher`,
`absence_report_select`, ...) would not apply to it, so every one of them would have to be
repeated for the new role, and any one missed would widen what the worker reads. One role also
means one connection setting for the web app (which sends jobs after enqueue) and the worker.
Revisit if the worker ever needs a privilege the web app must not have.

**pg-boss grants plan** (implemented by #80 in the migrate step, not in a migration):

- The pg-boss schema `pgboss` is created and upgraded only by the migrate step with the owner
  connection (`iem_owner`): pg-boss started with its migration on, then stopped; the worker and
  the web app start pg-boss with migration off (`0006` §4). Queues (e.g. `message.deliver`,
  `message.sweep`) are created in the same step: on pg-boss versions that create a partition
  per queue, that DDL needs the owner, so the app never creates queues at run time.
- After it, the migrate step grants `iem_app`: `USAGE` on schema `pgboss`; `SELECT, INSERT,
  UPDATE, DELETE` on all its tables; `USAGE, SELECT` on its sequences; `EXECUTE` on its
  functions; and `ALTER DEFAULT PRIVILEGES FOR ROLE iem_owner IN SCHEMA pgboss` for the same, so
  tables added by a pg-boss upgrade are covered. No `CREATE` on the schema, no ownership.
- `pgboss` has no RLS and is not tenant data: a job carries `{ tenantId, messageId }` only (no
  names, phones or text, §1), so `iem_app` reading every tenant's jobs reveals ids only. The
  tenancy suite covers schema `public`; #80 adds a check that job payloads hold no other keys.

### 8. Implementation choices of #80

- **Retries are the worker's, not pg-boss's.** A channel failure that may pass (`send_failed`)
  sets the row back to `queued` with `send_after` 1, 5 or 30 minutes later and sends a new job
  with that `startAfter`, in one transaction; after the fourth attempt the row is `failed`. So
  the schedule is exact (pg-boss's backoff is exponential with jitter) and the row, not the job,
  says what happened. pg-boss's own retry (2, after 60 s) only covers an unexpected handler
  error that could not be recorded (database down); after it the sweeper takes over.
- **An unexpected error in the checks or rendering is bounded** (a render bug, a bad time zone
  setting would otherwise run every minute for ever): the worker records it on the row as a
  delivery attempt with the same schedule (back to `queued` after 1, 5, 30 minutes, then
  `failed`), with code `send_failed`, because the 0030/0033 CHECK list has no code for an internal
  error; a dedicated `internal_error` code needs a migration (follow-up; **since `0045` the code
  is `internal_error`, §8a**). Only the error's class name is logged. A student request that hits such an error before its fan-out can no longer be
  `forwarded` (that needs `attempts = 0`); it then goes through the rules as a student message.
- **The sweep goes tenant by tenant with its own error handling:** one tenant's error is logged
  with the tenant id and error class only, and the later tenants are still swept.
- **`attempts` counts delivery attempts, not channel calls:** a permanent Zalo failure
  (`rejected`, `invalid_phone`, `fake_phone_refused`) hands the same attempt to SMS, once per
  message; a retry after that fallback starts with SMS (the route of the last template used).
  `last_error_code` keeps the Zalo error when SMS then succeeds.
- **Queue `message.deliver` has the `stately` policy, singleton key = message id:** at most one
  waiting and one running job per message, so the sweeper (every minute, `message.sweep`) can
  send a job for every due `queued`/`held_quiet_hours` row without doubling deliveries. The
  worker also locks the row (`FOR UPDATE`) and acts only on `queued`/`held_quiet_hours` rows that
  are due. Rows left in `sending` (crash during a channel call) are not swept (since `0045` the
  sweeper marks them `failed` / `send_unknown` after a while, never re-sending them, §8a).
- **Jobs are written in the caller's transaction** (pg-boss's drizzle adapter on the same `tx`),
  for staff enqueue, fan-out, holds and retries: a committed row always has its job.
- **Order of the rules** after the related-record check and fan-out: switched off, staff
  approval, recipient still valid (`not_linked`, `recipient_not_allowed`), consent, address
  (`no_address`), then rendering (`value_missing`, `template_missing`, checked before a quiet-hours
  hold so a message that cannot render fails at once), then quiet hours.
- **Channels:** `MESSAGE_CHANNEL` (`fake` only; default `fake` outside production, none in
  production, where rows fail `channel_not_configured`). Such a failure is final: those messages
  are not retried or re-sent once a channel is configured later; they stay in the send log as
  failed. The fake channel stores `channel =
  'fake'`, cost 0 and a `fake-<route>-<uuid>` provider id; `/dev/outbox` reads these rows (the
  worker is a separate process).
- **`{lien_ket}`:** the app role cannot read a tenant's subdomain (`tenant_domain`, `0002`), so the
  worker has no portal address yet. Zalo texts with a link then do not render and those messages
  go by their SMS text (no link). A system-only read of the tenant's subdomain (and the signed
  link of §5) is needed before real Zalo sending.
  **Resolved by `0040` (#230 item 3):** `app_tenant_subdomain()` (system only) returns the
  subdomain; the worker builds `portalOrigin(subdomain, APP_ROOT_DOMAIN)` and either a signed
  link (`app_portal_link_create`, §5) or, when the recipient has no eligible account, the plain
  `<origin>/portal`. **Wired (#79 worker side):** `deliver.ts` reads the origin with
  `app_tenant_subdomain()` and `APP_ROOT_DOMAIN`, renders with a placeholder link of the longest signed form (`<origin>/l/` + 43 characters; the address is read only when a template uses `{lien_ket}`) for the
  checks and the quiet-hours hold (nothing minted, nothing stored), and mints the link
  (`./portal-link.ts`) in the transaction that sets `sending`, one per attempt. The channel gets
  `<origin>/l/<token>`; `message.rendered_text` keeps `/l/***`. A center without a subdomain still
  falls back to the SMS text. Targets per type: `PORTAL_LINK_TARGET_PATHS`. Contract: ADR `0010` §4.
  `/dev/outbox` shows `/l/***`, so local testers cannot click a real link (by design).
- **`cancelled` (#98, §3c):** after `related_ok`, the worker reads `cancelled` and records the
  status; implemented with #98.
- **Not done in #80:** the per-recipient rate check of §3 (staff cannot count messages; needs a
  definer), audit entries for deliveries (no `message.*` audit actions; the row is the log), the
  quiet-hours exemption for replies (inbound messages, week 4), and approval of
  `waiting_approval` rows (week 4; the approved row must not be held for approval again).
  The first two are done by `0045` (§8a).

### 8a. Follow-ups of #230 (migration `0045_message_queue_followups`)

**1. Rows stuck in `sending`.** The worker sets `sending` (with `last_attempt_at`, now a CHECK:
`message_sending_check`) and commits before the channel call, so a crash or forced stop during
the call leaves the row there; resending could deliver twice, so the worker never does.

*Options:* (a) leave such rows and only show them / (b) the owner marks each one sent or failed
by hand (an UPDATE path for staff, a screen) / **(c) the sweeper marks them `failed` with code
`send_unknown` after N minutes, never re-sending, and the call's late outcome may still be
recorded** / (d) re-send automatically (rejected: double sends to families).

*Decision: (c).* `markSendUnknown` (`src/lib/messaging/queue/sweep.ts`) runs in every sweep per
tenant, after the due jobs and in its own transaction, as `system`: rows `sending` whose
`last_attempt_at` is at least `messaging.send_unknown_after_minutes` ago (tenant setting, integer
5 to 1440, default 10, defaults row 106; read with `app_setting_int`, so a value out of range
raises 22023 and the sweep logs that tenant's error) become `failed` / `send_unknown`, at most 500
per sweep, `FOR UPDATE SKIP LOCKED` (a worker recording an outcome right now wins), with one audit
entry `message.send_unknown` each (point 4). The worker logs the count per tenant.

Why this is the most reversible choice: nothing is ever re-sent, the row stays honest ("unknown",
not "failed to send"), and the truth can still win: `message_guard` admits exactly one more
change of a `failed` / `send_unknown` row, to the outcome its own channel call reports late
(`sent` with sent_at, cost and provider id, or `failed` with a channel error code), with attempt,
channel, template and text unchanged. The worker's phase 2 does that when it finds its row
already marked (no fallback, no retry; a late success keeps `last_error_code = 'send_unknown'` as
the trace that the answer came late) and writes `message.send_resolved` (point 4), so the audit
log shows both the "unknown" and its resolution. A late *transient* failure (`send_failed`) is
final too: it is not retried and gets no SMS fallback, so the family may not receive that
message at all (defaults row 106). Manual resolution by the owner, (b), can be added later on
the same transition (a definer for owners and branch managers, e.g.
`app_message_resolve_unknown(id, outcome)`; "sent" by hand has no cost to record, so it may want
its own code; a migration either way), and "send again" belongs to the retry path of
Consequences; both wait for row 106. Not a new status: `failed` + code needs no change to the
status CHECK, the final-status lists or a log filter, and the future retry path for failed
messages covers it too.

Channel adapters (Zalo, SMS stories) must time out their call well below the setting's minimum
(contract: at most 60 seconds), so only a stopped worker leaves a row past the limit.

**2. `internal_error`.** Added to `message_last_error_code_check` (`MESSAGE_ERRORS`); the
worker's `recordUnexpectedError` records it instead of `send_failed` (same 1, 5, 30 minute
schedule, then final).

**3. Per-recipient rate check (§3).** *Where:* in the enqueue helper (§3's first plan; staff
contexts cannot count other messages, and system jobs, most of the volume, would need their own
check) / **in the worker, right before the channel call**. *Over the cap:* hold until the window
frees a place / **fail, final, code `rate_limited`** / a new status.

*Decision:* after the quiet-hours hold and the render checks, before minting a link and setting
`sending` (so a held or unrenderable message never counts), the worker calls
`app_message_recipient_rate(message_id, at)` (`SECURITY DEFINER`, `STABLE`, pinned
`search_path`, system actor of the tenant only, else 42501; EXECUTE to `iem_app` only; returns a
count and the two settings, never a phone or an id). It counts the tenant's other messages to the
**same phone number** (the recipient's phone of record now: a guardian's, or the student's own;
so siblings' messages to one parent, or a student sharing the parent's number, are one
recipient) that were `sent` within the window, or whose call started within it and is open or
unknown (`sending`, `failed` / `send_unknown`). When that count is at least
`messaging.max_per_recipient` (integer 1 to 1000, default 20) within
`messaging.recipient_window_hours` (rolling, integer 1 to 168, default 24; defaults row 107), the
row becomes `failed` / `rate_limited`, nothing is minted or sent, and the worker writes
`message.rate_limited`. The decision is the pure `rateLimited()` in `rules.ts`.

Failing rather than holding: the guard exists for enqueue loops (a bug filing messages under
ever new related records), and a held flood would trickle out at the cap every day for days; a
dropped notice is visible in the log, and the owner can ask for the hold variant (row 107). It
is a soft cap: two jobs for one phone running at the same moment may both pass (worker
concurrency 4), enough for a loop guard. *Query shape* (it runs inside the worker's locked
phase-1 transaction on every delivery, so it must never scan the tenant's history): the definer
first resolves the recipients holding the phone (the guardian by `guardian_tenant_phone_key`,
students by `student_tenant_phone_idx`), then counts a `UNION ALL` of two index range scans:
`sent` rows through `message_tenant_sent_at_idx (tenant_id, sent_at) WHERE sent_at IS NOT NULL`,
and open or unknown calls through the partial `message_tenant_open_attempt_idx (tenant_id,
last_attempt_at) WHERE status = 'sending' OR (status = 'failed' AND last_error_code =
'send_unknown')`, which holds only those few rows. (A single `OR` of both conditions could use
neither index for the second branch and scanned every message of the tenant: about 200 ms cold
on 200,000 rows. With the two branches, EXPLAIN on the same rolled-back dataset shows both
index scans, about 1 ms with a generic plan and 0.2 ms with a custom one, where the planner may
pick `message_tenant_guardian_idx` instead.) Every type is counted and capped, the consent request
included (row 107 asks about exemptions). Counting uses each recipient's current phone: messages
to a number that has since changed count under the new number (the record keeps no history).

**4. Audit entries.** *Options:* one entry per outcome (`message.sent`, `.failed`,
`.cancelled`, ...) / failures only / **only the outcomes a person should look at**.

*Decision:* two actions, actor `system`, entity type `message` (new in `AUDIT_ENTITY_TYPES`),
entity id = the message, branch = the message's branch:
- `message.send_unknown`: metadata `channel` (`fake`/`sms`/`zalo`) and `attempt` (1 to 20);
- `message.send_resolved`: the late outcome of a `send_unknown` row (point 1); metadata
  `channel`, `attempt` and `outcome` (`sent` or the channel's error code,
  `MESSAGE_SEND_RESOLVED_OUTCOMES`);
- `message.rate_limited`: metadata `recentCount`, `maxCount`, `windowHours`.

The message row is already the delivery log (status, code, times, cost, text) for owners and
branch managers; an entry per message would double the writes of the busiest table and copy the
row, and every entry about a minor's message is one more place holding a reference to them.
Metadata never holds the recipient, phone, text or **message type**: a type such as
`overdue_reminder` would tell every audit reader that an enrolment is overdue (a tuition fact).
With ids, codes and counts only, the actions are **not** in `AUDIT_RESTRICTED_ACTIONS` (no change
to `app_audit_action_category`); opening the message itself needs `message` read rights (owner,
branch managers). Later manual actions on messages (approve a `waiting_approval` row, resend,
resolve an unknown outcome; week 4) add their own `message.*` actions with the staff user as
actor, in their migrations; one that puts an amount or a type into metadata must be classified
`tuition` there.

The worker writes entries with `writeAudit` (`src/lib/audit/write.ts`), which no longer carries
the `server-only` marker (the module index `src/lib/audit/index.ts` keeps it), so the worker,
run by `tsx` outside Next, can import it.

**Rollback** (`drizzle/down/0045_message_queue_followups.sql`): refuses while messages use the
new codes or `audit_log` holds the new actions (`message.send_unknown`, `message.send_resolved`,
`message.rate_limited`) (history is not rewritten, as in `0037` and
`0040`); otherwise exact.

**Left for builders** (no migration needed): the message log screen (week 4) shows the three
codes with glossary labels (ux-content) and lets owners and branch managers filter
`failed` / `send_unknown`; the tenant settings screen exposes the three integer settings with
their ranges; the Zalo and SMS channel adapters keep their call timeout at 60 seconds or less.

### 9. Staff messages: a table of their own (amendment for #178, migration `0112_staff_message`)

#178 adds an email channel for staff emails: the set-password link of an invitation (#77), the
password reset link (#179) and, later, the weekly owner summary (#162). `message` cannot carry them:
its channel, error and type lists lack them, its recipient is a guardian or a student with
`student_id NOT NULL`, every row has a branch and a related record, and its readers (owner and
branch managers of the branch) are the wrong audience for a staff member's reset email or the
owner's figures.

**Options:** (a) a recipient kind `staff` on `message` with `user_id`, `student_id` nullable for
that kind only (CHECK), plus the new types, channel and codes / **(b) a tenant-level table
`staff_message`** / (c) send in the request, no queue (as one-time codes, §6).

**Decision: (b).** (a) would touch nearly every invariant of `message`: `branch_id NOT NULL` and
`tenant_branch_isolation` (a login is not in one branch; the owner holds them all), the
idempotency key (one row per related record, type and recipient: a second reset request for the
same login would be refused), `message_insert` / `message_owner_insert` and
`app_message_recipient_in_branch` (all written around a student), `message_select` (branch
managers would read staff rows unless every policy grew a kind clause), the retry by hand, the
rate check by phone, the render read, the fan-out and the message log's queries, each needing a
"not for staff" branch that a later change can forget. The worker's rules (consent, quiet hours,
fan-out, related record, templates in the database) do not apply to staff emails at all. (c)
loses the retry on transient SMTP failures that #178 AC3 asks for. A separate table keeps both
paths simple; what they share is code (backoff schedule, the `send_unknown` sweep, pg-boss), not
rows.

- **Table `staff_message`** (tenant-level, no `branch_id`): `message_type`
  (`STAFF_MESSAGE_TYPES`: `staff_invitation`, `password_reset`; #162 adds its own), `user_id`
  (the recipient login, FK `(tenant_id, user_id)` to `app_user`, cascade), `status`
  (`queued`, `sending`, `sent`, `failed`, `cancelled`; the last three final), `send_after`,
  `channel` (`STAFF_MESSAGE_CHANNELS`: `fake` for `EMAIL_DRIVER=fake`, `email` for a real driver),
  `attempts`, `last_error_code` (`STAFF_MESSAGE_ERRORS`: the email driver's `invalid_address`,
  `fake_address_refused`, `rejected`, `send_failed`, plus `channel_not_configured`,
  `recipient_not_allowed`, `internal_error`, `send_unknown`), `last_attempt_at`,
  `provider_message_id`, `cost_vnd` (bigint đồng), `sent_at`, `requested_by`. CHECKs as on
  `message`: sent has `sent_at`, channel, cost and an attempt; failed has a code; sending has
  `last_attempt_at`; cancelled has no provider id or cost.
- **No address, text or link on the row.** The worker reads the address at send time with
  `app_staff_message_recipient(id)` (`SECURITY INVOKER`, `STABLE`, system actor of the tenant
  only, else 42501; no row for an unknown, another tenant's or a final message): `message_type`,
  `email`, `user_status`, `recipient_allowed` (`STAFF_MESSAGE_RECIPIENT_STATUS`: an invitation
  while the login is `invited`, a reset while it is `active`) and `center_name`. Invoker, not
  definer: every actor of a tenant already reads `app_user` and `tenant` (`tenant_isolation`
  only), so a definer would add no right; the function keeps the address out of the row and the
  rule in one place. The text is rendered from `messages/vi.json`
  (`messageTemplates.staffEmail`, `renderStaffEmail`) and not stored: it holds a single-use link.
  The link's token is minted by the worker in the transaction that sets `sending` (as portal
  links, §5), one per attempt, and only its hash is kept, in the consumer's token table (#77,
  #179), which references `staff_message(tenant_id, id)`; a new token for a message ends its
  earlier unused ones.
- **Templates stay in code**, not in `message_template`: they are platform account emails with
  a link and the center's name, not center-to-family messages; a center override is a later
  migration if the owner asks (adds `email` to `MESSAGE_TEMPLATE_CHANNELS` and the staff types).
- **Access** (policies without `TO`, so they bind `SECURITY DEFINER` functions running as
  `iem_owner` too):

  | | system actor | owner | other staff roles | anonymous |
  |---|---|---|---|---|
  | read | yes | yes | no | no |
  | insert | any type | `staff_invitation` request only: `queued`, no delivery facts, `requested_by` = self | no | no |
  | update | delivery columns only (column grant + `staff_message_guard`) | no | no | no |
  | delete | no | no | no | no |

  Branch managers read none: an invitation or a reset is about a login, which is tenant-level
  administration (#77 is owner-only, defaults row 59 open), and the owner summary will carry
  center-wide figures. #179's request comes from a signed-out page: its migration adds the
  insert path it needs (an anonymous clause on `staff_message_insert` for `password_reset`
  from its own definer, or the request opens a system context); #162's adds its type.
- **`staff_message_guard`** (every role): only delivery columns change, `attempts` never goes
  down, a stored provider id or cost is never replaced; final rows are frozen except the late
  outcome of a `failed` / `send_unknown` row (`sent`, or `failed` with a driver code), as §8a.
- **No consent, quiet hours, approval, fan-out or per-recipient phone cap**: a staff member
  asked for the email (reset) or is being let in (invitation). Throttling reset requests is
  #179's AC3, in its own tables; index `staff_message_tenant_user_created_idx` serves "the
  latest request for this login".
- **`message_send_log` and `message` are unchanged** (`MESSAGE_CHANNELS` keeps `fake`, `sms`,
  `zalo`): one-time codes are not sent by email.
- **Rollback** (`drizzle/down/0112_staff_message.sql`): refuses while a staff message is
  `queued` or `sending`, then drops the function, the table with its rows (ids and delivery
  facts only) and the guard.
- **Invitations (amendment for #77, `0118`, ADR `0004` §10):** `recipient_allowed` for a
  `staff_invitation` also needs it to be the login's newest invitation (an older one still queued
  when the owner resends fails as `recipient_not_allowed`), and filing an invitation ends the
  login's live link at once (trigger `staff_message_invitation_resent`). The link table is
  `staff_invitation_token`, minted by `app_staff_invitation_mint` (72 hours).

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
- Teacher-triggered messages to parents (the absent notice) are enqueued as student requests
  and fanned out by the worker (§3a, `0033`).
- The portal writes exactly one kind of message, the confirmation of its own absence report
  (§3b), inside its definer; any other portal-triggered message needs its own reviewed clause in
  `message_owner_insert`.
- A message can become moot before delivery; the worker's `cancelled` check (§3c) is the one
  place that decides it, per type, in `app_message_obsolete`.
- Messages about a lesson link to the lesson itself (§3d): the worker builds the path from
  `class_session_id`; adding another session page target needs no migration.
- Until a reminder names its instalment (architecture.md §5, "Values the worker cannot render
  yet"), payment and overdue reminders cannot be rendered (the worker records `value_missing`); likewise renewal reminders of courses sold by months, and schedule
  changes until session moves are recorded (`previous_starts_at`).
- Staff cannot resend a message about the same record (`occasion = ''`); a failed one is
  retried once from the log (§3e, `0096`).
- Message types, statuses and error codes are `CHECK` lists: adding one is a migration.
- A message whose outcome is unknown is never re-sent automatically (§8a): until the owner
  decides otherwise (row 106), a family may miss a notice rather than get it twice.
- Approval of `waiting_approval` messages is `0143` (§3i): a guarded transition for owners and
  branch managers, like the retry of a `failed` message (`0096`, §3e); these are the two staff
  UPDATEs of `message`.
- `message_template_default` is the second table without `tenant_id` that the app reads
  (after `tenant`); it has forced RLS like every other table, so the suite's rules still hold.
- Staff emails (invitation, password reset, owner summary) are `staff_message` rows (§9), never
  `message` rows; the message log does not show them.

## Merged parents and the inbound Zalo webhook (#529, follow-up of #493)

Migration 0159 refuses (SQLSTATE 23514, constraint `guardian_merged_target` or `student_merged_target`)
any row that names a merged parent or student, including `inbound_message.matched_guardian_id`
and `message` rows. A merge can commit between the moment the webhook looks the parent up and the
moment it writes the row. When the inbound Zalo webhook (week 4) is built it must therefore:

- Treat that refusal as "the parent was just merged", never as a failure of the message. Recognise it
  with `isMergedRecordRefusal()` in `src/lib/sql/merged-record.ts` (it sees through wrapped driver errors).
- Roll back the failed statement (savepoint), then retry the lookup once, which now finds the kept
  parent (a merged parent has no phone, so the phone no longer matches it). If no parent is found, or
  the write is refused again, store the message unmatched (`matched_guardian_id` NULL) so that staff can
  link it: the merged parent's phone may have been dropped. The message is never dropped,
  and the webhook still answers Zalo with a success so Zalo does not redeliver it.
- Never put the kept parent's id in a log line or in an answer to Zalo.

Staff-facing writes: `handleStaffAction` and `handleStaffRoute` answer the same
refusal with `record_merge.record_merged` ("Hồ sơ này đã được gộp vào hồ sơ khác. Hãy mở hồ sơ còn lại."). Routes that catch errors themselves must
check `isMergedRecordRefusal()` before their own fallback; the import commit
(`src/app/api/import/jobs/[jobId]/commit/route.ts`) does, answering `import.check_changed` without marking the job failed.
Jobs (the queue worker, reminders) keep the rule of defaults row 403: the job's transaction rolls back and
its retry reads the kept record.
