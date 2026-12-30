# 0030 – Reading parents' absence messages with AI

**Status:** Proposed (architect, 2026-12-30, issue #136; §8 for #134). Builds on ADR `0011`, `0020` and `0028`. Number `0029` is
taken by #137. Business questions: `defaults.md` rows 63, 480 to 485 and 496 to 501.

> **No AI provider is chosen and none is connected.** Only a fake exists, and it cannot start in production.
> Whether messages about children may go to a provider is the owner's decision (row 63).

> **The Zalo facts in §6 are from memory** and *unverified*, like those in ADR `0028` §8.

## Context

A parent writes "Mai con nghỉ nhé, bị sốt" to the center's Zalo account. #135 stores it and knows the parent. #136
turns it into an absence report, asks for what is missing at most twice, and confirms once. What stays unclear goes
to staff (#134, the next slice).

- `inbound_message` and `absence_conversation` exist since `0063`. Nothing filled the second one.
- The text is written by a person we do not control, about a child, often about health.
- A wrong absence is worse than a late one: the teacher would not look for the child.

## Options

**How a question reaches the parent**

1. Its own reply table and worker: a second copy of consent, rate limit, retry and log.
2. **The `message` queue with a new type `absence_follow_up`.** The log, the consent check and the limits already exist.

**When to read a message**

1. In the webhook: an AI call of up to 10 s before we answer Zalo.
2. **A job per parent, 10 seconds after the message.** Parents send one thought in several messages; they are read together.

**What the AI decides**

1. Let it hold the conversation: its words would reach parents, and its output would decide whose absence is recorded.
2. **It only fills in fields.** Our code decides the next step and the texts are templates.

## Decision

### 1. Three switches

| Switch | Values | Meaning |
|---|---|---|
| `FEATURE_ABSENCE_MESSAGES` | `off` (default), `on` | The whole feature. Stays off in production until #134 is live, because staff have no list of unclear messages before that |
| `AI_PROVIDER` | `fake` | Unset: the fake outside production, **no provider in production**. `fake` with `DEPLOY_ENV=production` is a startup error, like `MESSAGE_CHANNEL` (ADR `0009`) |
| Tenant setting `absence.ai_enabled` | false (default), true | The center agrees to AI. Without it, or without a provider, free text goes to staff; buttons still work |

`absence.max_follow_ups` (0 to 2, default 2) is the second tenant setting. Both are in the `support` group, on no
screen: an owner's switch that does nothing would mislead. They move to a visible group when a provider is chosen.

### 2. The job

`inbound.process` `{ tenantId, guardianId }`, one at a time per parent (singleton key = parent). The webhook sends it
in the transaction that stores the message, inside a savepoint: if it cannot be sent, the message is kept and the sweep
sends the job later. This changes ADR `0028` §4 ("no job before the answer"); it is one insert, not a network call.

1. **Transaction:** lock the parent's `received` messages, add one to `process_attempts` (more than 3 goes to staff as
   `internal_error`), read the children (`app_absence_candidates`).
2. **AI call, outside any transaction.** A button press skips it.
3. **Transaction:** check that nothing changed, then record, ask, or hand over.

`absence.sweep` runs every minute: it sends lost jobs again and hands unanswered questions to staff.

### 3. What the AI receives and returns

| Sent | Never sent |
|---|---|
| The text without phone numbers, web addresses and email addresses | Phone numbers, ids of any kind |
| Per child: `c1`, `c2`…, the given name, session dates for 31 days | Family name, class, center, parent's name |
| Today's date, and which fields we last asked for | Earlier messages |

- Text is sent only when **every** child of this parent who is a lead or enrolled has consent for `data_use`
  (row 482): the text may be about any of them.
- The removal of phone numbers is a filter, not a guarantee. A parent can still write a full name or an illness, and
  this reaches the provider. The owner has to know this when deciding row 63.
- 10 seconds, no second try. A timeout, an error or an answer that does not match the schema goes to staff.
- Over 1000 characters, or more than 20 calls for one parent in 24 hours: to staff, unread.
- The answer is untrusted: a strict schema, a child only from the list we sent, no free text. A field below 0.7 confidence
  counts as missing. 0.7 is a guess, to be set again with a real provider.
- Neither the text nor the answer is logged.

### 4. The next step

| Situation | Step |
|---|---|
| Not an absence | Nothing is recorded; the message waits for staff, without a conversation |
| Child, dates and reason known | Record and confirm |
| Something missing, questions left | One question naming everything that is missing |
| Something missing, no question left | Staff (`follow_ups_used`) |
| Several children or separate absences in one message | Staff (`several_absences`) |
| Parent has no child here | Staff (`no_child`) |
| No child with consent for messages | Staff (`no_consent`), because we may not ask |
| No class on these dates | The dates count as missing; asked again if a question is left, else staff (`no_sessions`) |
| Class already begun or marked, or a past day | Staff; the parent is not told (row 481) |
| Further ahead than `absence.portal_max_days_ahead` | Staff (`too_far_ahead`) |

- One child only: that child is meant, unless the text names another.
- A newer certain answer replaces an older one. The conversation keeps its fields in `extracted`.
- **No answer:** a question waits until the next class of the child starts, or 24 hours, whichever is first (row 480). Then
  staff have it (`no_answer`).
- **Once staff have it, the job asks nothing.** Messages of the next 24 hours are added to the same conversation; one that
  is complete by itself starts a new one and is recorded.

### 5. Recording

`app_absence_conversation_record` is the only way the job writes a report (source `zalo`). It repeats the checks of the
portal (`0037`): the child is the parent's, no past day, no begun or marked class. The app role still cannot insert one.

- The reason is stored as the portal's label ("Ốm"). The parent's words stay in `inbound_message`: the accountant reads
  reports but not messages. No AI text is stored anywhere staff read as fact.
- A report that already covers the dates is not written twice.
- One confirmation (`absence_confirmation`), to the parent who wrote, not to the other one.
- Audit: `absence.recorded` by the system, source `zalo`, never the reason.

### 6. Questions and answers on Zalo

- Text: "… trung tâm cần biết thêm: ngày vắng và lý do." It never names a child, because it may be asking which one.
- Buttons for **one** thing: the child first, else the next session dates (at most 4), else the four reasons.
  Each carries only its own field in the format of ADR `0028` §6. If there is room, a link to the portal form `https://<center>/portal/absence` (a plain address; the parent signs in).
- At most 5 buttons (*unverified*). A parent with more than 5 children gets the first 4 and the form.
- A question goes to the Zalo user who wrote. **Never by SMS**: there is no button and no way to answer.
- The confirmation goes to the same Zalo user, and by SMS when Zalo refuses it, as for every message.
- **Quiet hours** do not hold an answer while the parent's last message is at most 60 minutes old (row 483). Otherwise
  they do. Consent, the center's switch and approval, and the limit per recipient apply as always.
- An older question that was not sent yet is cancelled when a newer one is filed.
- Buttons are template messages with `oa.query.hide` and `oa.open.url`, titles up to 100 characters (*unverified*).
- Outside production nothing is sent to followers (ADR `0020`); staging uses the fake channel and `/dev/zalo-inbound`.

### 7. Who sees it

Nothing new: branch managers and sales of a branch where the parent has a child, and the owner (`0063`, row 484).
`review_reason` is a code from a list, never text. Staff may close a conversation but not change what the job read or its deadline.

### 8. The staff queue (#134, migration `0191`)

**What is in it.** Two kinds of item, both only for the people of §7:

| Item | When |
|---|---|
| A conversation | `needs_review`, whatever the reason; `no_answer` and "still unclear when class starts" are included |
| A parent's messages | Known parent, `needs_review`, no conversation: not about an absence, or not read. One item per parent |

- Later messages of the same parent that were not read as an absence are shown **beside** the conversation, and are no
  second item. They are not linked by the job: it does not know what they are about. Staff close them with the item.
- Messages of unknown senders are **not** here. They have their own page for the owner (#135, PR 673). The two lists
  never share a row: one needs a known parent, the other an unknown one.

**Recording** goes through one database function, `app_absence_review_record`. The alternatives were to let staff insert
conversations directly (a role could then forge one), or to record without a conversation (the confirmation would not
find the Zalo user who wrote, and might go out by SMS).

- Staff may do what the job may not: past days (at most 31 days back, row 496), a class that began, a class with attendance.
- **The teacher's saved mark is not changed** (row 498). The roster shows that the absence was announced; the teacher, or a
  manager with the reason "Báo muộn", corrects it (row 92). Changing it here could create a make-up credit nobody decided on.
- A notice "absent" that was not sent yet is withdrawn: the existing check of `0037` at sending time already does it.
- One confirmation, to the parent who wrote. It is filed like any staff message, with the same consent check.
- One absence per item. For several (`several_absences`), staff record the others on the student's page (row 499).
- An item someone else handled, or that got a new message, is refused as `stale` and shown again.

**Dismissing** a conversation needs a note; for ordinary messages it is optional (row 497), or staff would explain every
"cảm ơn". Notes stay with the item. They are not in the audit log.

**The flag on the roster** says only "there is an unclear absence report". It comes from
`app_session_absence_flags`, which returns student ids and nothing else. If the message does not say which child, each of the
parent's children in the class is flagged; without dates, for one week (row 500). Ordinary messages put no flag:
with AI off that would be every message.

**The question needs no approval** (#678): the database refuses `staff_approval` for `absence_follow_up`. When a center
switches the question off, conversations go to staff at once with the reason `questions_off`.

## Consequences

- The system actor gets two definer functions. Both check the actor and the center themselves.
- Matched messages without a conversation are listed by #134 (§8). Until its screens are live, a parent's ordinary question
  is visible to nobody, so the feature stays off.
- An absence recorded from the queue cannot be deleted on the student's page: `deleteAbsence` (#96) only removes `staff` reports.
- Choosing a provider needs: an answer to row 63, a class next to the fake, its name in `AI_PROVIDER`, its key in the
  secret store of the worker only, and a test with made-up messages for the 0.7 limit.
- The fake reads a small set of Vietnamese phrases. Passing tests say nothing about how well a real provider reads.
- #137 changes the same database functions and lists. Whichever merges second gets the next migration number and must
  repeat the other's lines (`architecture.md`, "Migrated: absence conversations").
