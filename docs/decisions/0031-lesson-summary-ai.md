# 0031 – AI lesson summary for parents

**Status:** Proposed (architect, 2026-12-30, issue #138; §3 and §8 updated for #692, §9 added for #699). Builds on ADR `0030` (AI adapter) and `0013` (settings).
Business questions: `defaults.md` rows 50, 63 and 505.

> **No AI provider is chosen and none is connected.** Only a fake exists, and it cannot start in production.
> The button therefore does not appear in production until the owner has answered row 63.

## Context

A teacher taps "Viết tóm tắt" on the lesson report, gets a short Vietnamese text, edits it and accepts or discards it.
Nothing is stored before the report is saved.

- `lesson_report.teacher_note` is already the text parents of the **whole class** read in the portal. The form says so
  and asks teachers not to write about single students.
- Teachers type freely. A name can be in the note although it should not be.

## Options

**Where the accepted text goes**

1. A new column `parent_summary`: a migration, a second text on the portal, and two notes that say the same thing.
2. **The existing `teacher_note`.** It has the right readers, limit, audit and portal screen.

**How the screen calls the server**

1. A Server Action. Next.js runs a page's actions one after the other: saving would wait up to 10 s for the AI (AC4).
2. **A Route Handler (`POST`).** It runs beside the save and can be cancelled.

**A student's name in the text**

1. Refuse: a teacher is stuck when a name is also a word ("Mai", "An").
2. **Replace it with "học viên" and tell the teacher.** They read the result anyway.

## Decision

**No migration for the draft itself.** The label for parents (§9) is migration `0195`.

### 1. Provider

- `AI_PROVIDER` and its rules are reused unchanged: only `fake`; unset means fake outside production and none in
  production; `fake` with `DEPLOY_ENV=production` is a startup error (reword its text: it now covers both features).
- New folder `src/lib/ai/lesson-summary/` with the files of `absence/`: `types.ts`, `provider.ts`
  (`createLessonSummaryAi(env)`, null in production), `fake.ts`, `write.ts`.
- Shared code moves up, without a change in behavior: `redact.ts` to `src/lib/ai/redact.ts`, and the time limit of `read.ts` to
  `src/lib/ai/call.ts`. The interfaces stay separate: one reads a message, the other writes a text.
- The fake builds its text from the input with fixed sentences and no network.

### 2. Switches

| Switch | Values | Meaning |
|---|---|---|
| `FEATURE_LESSON_SUMMARY` | `off` (default), `on` | The whole feature; off = the route answers `not_found` |
| Tenant setting `lesson_summary.ai_enabled` | false (default), true | The center agrees (AC5). Group `support`, `defaultsRow` 63, on no screen, like `absence.ai_enabled`; it moves to a visible group when a provider is chosen |

Apart from `absence.ai_enabled`, because a center may want one and not the other: that one sends parents' messages.

`LessonReportView` gets `canSummarize: boolean`: flag on, setting on, a provider exists, `canSave`, and the caller
is the session's teacher or substitute. The button is shown only then. The server checks all of it again.

### 3. What is sent

| Sent | Never sent |
|---|---|
| Topic | Names and ids of students, parents, teacher, class, branch, center |
| Vocabulary, grammar and skills **that were covered** | Parts not covered, the note on what is left |
| `full` or `partial` | Attendance, scores, dates, level |
| The teacher's note | Materials (links), exercises |

The server builds this object field by field from a strict schema; an unknown key in the request is an error. Then
every text goes through two filters, in this order:

1. **Names** (`removeNames(text, names)`, new, pure). The server reads the names itself: the session's students
   (`app_session_roster`, trial students included) and the signed-in teacher. The browser never sends them.
   - Full name and its last two words: any case, with or without Vietnamese accents.
   - Given name alone: as a whole word with a capital letter, or in any case after "bé", "bạn", "em" or "cháu" unless
     "các" or "những" comes before ("các em mai nhớ…").
   - A stored name may carry a suffix: the bracketed part and anything after a separator (" - ", comma, slash, bar,
     semicolon, colon, or a hyphen before a digit) is ignored, the first part with words is the name, and words without a
     letter or with a digit (a class code) are dropped ("Trần Thị Mai (Mẫu)", "Trần Thị Mai 3A", "3A - Trần Thị Mai"
     are "Trần Thị Mai"). A bracketed name such as "(Tommy)" is a name of its own.
   - A one-letter given name ("Ý") is removed only after "bé", "bạn", "em" or "cháu", never on its own.
   - Each becomes "học viên". The answer says `namesRemoved: true`, and the screen tells the teacher.
2. **`redactForAi`:** phone numbers, web and email addresses.

**This is a filter, not a guarantee.** It misses nicknames, a given name in lower case, parents, students who are no longer
on the roster or paused, a one-letter given name on its own ("Ý làm tốt"; known miss, on purpose, because a capital
letter alone would also hit every word starting a sentence), and any description of a child ("bạn bị ốm hôm qua"). It also removes too much: with a
student An, "An apple" becomes "học viên apple"; with a student Mai, "Các em Mai nhớ" becomes "Các em học viên nhớ" (a
capital-letter name wins over the "các em" rule); with a student Ý, "em ý kiến" becomes "học viên kiến". The hint on the form stays, and the owner has to know this for row 63.

**Class words and codes in a stored name (issue #692).** Every stored name below is "Trần Thị Mai" to the filter:

- A class word ("lớp", "lop", "class"; any case, compared with its accents, so the given name "Lợp" is not one) after the name ends
  the name: "Trần Thị Mai lớp 3A", "Trần Thị Mai Lớp: 3A". As the very last word it is part of the name. The unaccented
  "Lop" is a class word: in "Nguyen Van Lop 3A" it ends the name, so a "Lop" in the text stays; in "Nguyen Van Lop" (last word)
  it is part of the name and is removed.
- A part that starts with a class word is the class: "Lớp 3A - Trần Thị Mai", "Lớp Mầm - Trần Thị Mai", "Lớp 3A Trần Thị Mai".
- A hyphen next to a code with a digit separates, on either side: "Trần Thị Mai-A3", "3A-Trần Thị Mai". "Anne-Marie" stays one name.
- When the part taken as the name also held a code or a class word, the next part with words counts as a name too
  ("KET 3A - Trần Thị Mai"). This may remove too much ("Trần Thị Mai 3A - Tiếng Anh" also removes "Anh"); that is the safe side.

**Known misses that stay:** a class written with letters only and no class word ("Trần Thị Mai-KET", "Trần Thị Mai KET",
"Starters - Trần Thị Mai"): nothing tells it from a name, so it removes nothing by itself. With one of these stored, neither the given name "Mai" on its
own nor the full name "Trần Thị Mai" in a text is removed ("Trần Thị Mai nhớ" comes back unchanged); only the whole stored
form, such as "Trần Thị Mai-KET", is. `namesRemoved` does not show a miss: it can be
`true` because another word was replaced. The owner has to know this for row 63.

Also known misses, not blocking:

- Unaccented `Nguyen Van Lop 3A`: "Lop" is read as the class word, so the given name "Lop" on its own is not removed
  (the accented `Nguyễn Văn Lợp 3A` is handled).
- `Lớp Mầm-Trần Thị Mai` and `Lớp Mầm Trần Thị Mai`: "Trần" stays in the text; "Thị Mai" and "Mai" are removed.

If the names cannot be read, nothing is sent (`lesson_summary.unavailable`).

### 4. The contract

`POST /api/lesson-reports/[sessionId]/summary`

```ts
// request: what is on the screen now, saved or not; limits as in saveLessonReportSchema
{ topic: string; content: { vocabulary, grammar, skills: string | null };
  coverage: "full" | "partial"; notCovered: ContentPart[]; teacherNote: string | null }
// 200, Cache-Control: no-store
{ summary: string; namesRemoved: boolean }
// error, the usual shape
{ error: { code, fields? } }

// src/lib/ai/lesson-summary/types.ts
type LessonSummaryInput = { topic: string; vocabulary: string | null; grammar: string | null; skills: string | null;
                            coverage: "full" | "partial"; note: string | null };
interface LessonSummaryProvider { readonly name: "fake"; summarize(input: LessonSummaryInput, signal: AbortSignal): Promise<unknown> }
// src/features/lesson-reports/summary.ts
draftLessonSummary(deps, ctx, sessionId, raw, signal): Promise<Result<{ summary: string; namesRemoved: boolean }>>
```

| Code | Status | When |
|---|---|---|
| `lesson_summary.unavailable` (new) | 503 | No provider, time limit, provider error, or an answer that does not fit |
| `lesson_summary.off` (new) | 409 | The center switched it off while the form was open |
| `not_found` | 404 | Flag off, or a session the caller cannot see |
| `auth.forbidden` | 403 | §5, or a foreign `Origin` |
| `lesson_report.closed`, `.session_cancelled`, `.attendance_first` | 409 | As for saving |
| `validation.*` | 422 | For example no topic |

- **Steps:** origin, sign-in, flag, input; one short transaction for permission, setting and names; then the AI call
  **outside any transaction**. Nothing is written after it.
- **Time:** the provider gets 9 seconds and no second try. The browser gives up at 10 and shows the same error
  (AC1). Leaving the form or tapping discard cancels the call.
- **The answer is untrusted:** strict `{ summary }`, 1 to 1000 characters, through `redactForAi` once more, shown as plain
  text only. An empty or longer answer is an error, never cut off.
- **On the form:** the draft appears in its own editable box, and saving ignores it. "Accept" replaces the text of
  the note field; "discard" leaves the note as it was. Only "Lưu báo cáo" stores it, through the unchanged save.
- An error is shown next to the button. The save button and everything typed stay as they are (AC4).

### 5. Who

New permission resource `lesson_summary`: read nobody, write `teacher: "own"`. "Own" is the teacher who may write
this report: the substitute if there is one, else the class teacher, inside the time window (`app_can_write_lesson_report`).

- The class teacher of a covered session gets 403, as for saving.
- The owner and branch managers may correct reports but get no button and 403: the issue names only the teacher.
- Another teacher's, branch's or center's session is `not_found`.

### 6. Records

- **No text is logged:** not the input, the names, the answer or a provider's error message.
- Refusals write `permission.denied`, as everywhere. The save writes `lesson_report.saved` with the field name `teacherNote`.
- Usage: add the route to `STAFF_ROUTE_PATTERNS`. The existing metric then counts calls, duration and 5xx, without center
  or user.
- No audit entry per draft: nothing is stored and no record is opened, and a new action needs a migration.

### 7. Tests

- `removeNames`: each rule above, with made-up names, and the words it must keep ("các em mai nhớ").
- A provider that records its input: with names, a phone number and a link in **every** field, none of them arrives, and
  the object has exactly the six keys. Uncovered parts, materials and exercises do not arrive.
- No row changes in `lesson_report`, `message` or `audit_log` after a draft.
- Roles: teacher and substitute yes; covered teacher, owner, manager, accountant, sales, HR no; other center and branch 404.
- Time limit, thrown error, wrong shape, too long: 503, nothing logged. Setting off: no button, 409.
- Playwright at 375 px: write, edit, accept, save; discard; error, then save.

### 8. Limit per teacher and usage per center: later, with the provider

Not built now (issue #692), and **no migration is written**. Until a provider is connected there is nothing to protect:
production has no provider, the flag and the setting are off, no form calls the route, and the fake costs nothing. The
numbers and the usage columns (calls, tokens or characters, cost) depend on the provider and its price. A new audit
action or request class would also be a schema change that nothing uses.

When row 63 is answered with yes, and before the provider's key exists, one migration with this outline:

- **Limit:** a class `ai_summary` in `user_request_hit`, with the existing table, policies, cleanup and
  `admitUserRequest()` (ADR `0021`): per login, 429 `rate_limited`, one `request.rate_limited` entry per window.
  `limits.ai_summary_max` is a tenant setting in the `support` group and shares `limits.window_minutes`; its default is
  set with the provider's price.
  The count is taken in its own transaction after the permission, setting and name checks and just before the AI call, so
  refusals are free and a failed or cancelled call counts. The route passes it in as a dependency of `draftLessonSummary`.
- **Usage:** a tenant-owned table with one row per center, month (tenant time zone) and feature (`lesson_summary`,
  `absence`): numbers only, no user, session or text. A per-center monthly ceiling, if the owner wants one, is checked there.
- **Absence reading (#134, #136)** shares the usage table but not the limit: it runs in the worker as `system`, without a
  login, so it needs a limit per conversation or center, decided with #678.

### 9. The label for parents and students (issue #699 item 5)

The owner decided that parents and students are told when AI helped write a note. Migration
`0195_lesson_report_ai_assisted` adds `lesson_report.ai_assisted` (`boolean NOT NULL DEFAULT false`).

**Options for the mark**

1. A flag in the audit log only: the portal cannot read it.
2. A table of drafts and who accepted them: stores texts §6 says we do not store, for one yes or no.
3. **One column on the report**, next to the note it describes.

**Label:** "Tóm tắt có sự hỗ trợ của AI, giáo viên đã duyệt", under the note, wherever the portal shows the note: the lesson
page and the attendance list. Same for parents and students. The "lesson report ready" message does not contain the note.

**When the mark is set.** The form sends `aiAssisted: boolean` with the save (`saveLessonReportSchema`, default `false`). It
is true when a draft was accepted in this form and the note has not been empty since. The server decides what is stored,
from the locked report (`before`) and the note after trimming:

| Case, first match wins | Stored |
|---|---|
| The note to save is empty | `false` |
| The stored report is already marked | `true`, whatever the form sends |
| The form sends `true` | `true`, after the check below |
| Otherwise | `false` |

- **Editing keeps the mark,** however much is changed, and also when the owner or a manager corrects the report. Nobody
  measures how much of the draft is left. To remove it, save the report with an empty note, then write a new one.
  This may label a note that was rewritten by hand; that is the safe side.
- **Check for a new mark:** `FEATURE_LESSON_SUMMARY` is on, and the caller is the session's teacher or substitute with
  `write` on `lesson_summary` (§5). Flag off: `lesson_summary.off`. Another role: 403 like every refusal. Never save
  the note and drop the mark silently: the parents would not be told.
- **The center's setting and the provider are not checked here.** A center can switch AI off between the draft and the save;
  the text was still written with AI help.
- **The mark is a change of its own.** `aiAssisted` joins `LESSON_REPORT_AUDIT_FIELDS` and `changedFields()`. Without that,
  accepting a draft equal to the stored note would count as "nothing changed" and the mark would be lost.

**The database** refuses a mark without a note (`lesson_report_ai_assisted_check`). It does not check the rest: it cannot know
about the draft. The server trusts the form for the first mark; a changed browser could hide it. Storing drafts to
prevent that is not worth it (§6).

**Unchanged:** row security, permissions and audit actions. The app may update the column under the same rule as the note.
The data export contains the column without further work.

**Existing notes** are `false`: the feature was never on.

**Rollback** refuses while a marked note exists, because dropping the column would hide what parents have to be told. To
stop the feature, switch the flag off. Going back to an older version of the app only: marks stay stored but the label is
not shown, and emptying a marked note fails there.

**Tests for the build:** each row of the table; a refused `true` (flag off, manager, owner) stores nothing; the same text with a new
mark is saved; the portal shows the label on both screens for a parent and a student, and not for a note typed by hand.

## Consequences

- Parents and students see that AI helped with a note (§9). We store that it did, not which words it wrote.
- Accepting replaces the teacher's own words in the form. Until saving, reloading brings back the saved note.
- **Before a real provider is switched on:** the answer to row 63; the limit per teacher and the usage record per center
  (§8, one migration); a class next to the fake; its key in the
  secret store of the **web app**, which until now needs no AI key; and a check of the texts with made-up lessons. Without the limit, one login
  could cause unlimited cost.
- `AI_PROVIDER` is one switch for both features. The flags and the settings keep them apart.
- The fake says nothing about how good a real summary is.
