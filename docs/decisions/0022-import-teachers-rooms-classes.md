# 0022 – Import of teachers, rooms and classes

**Status:** Accepted in part by the architect on 2026-12-30, under the owner's delegation of technical
decisions (issue #177). Rationale: it reuses the existing wizard with its check, undo and audit, and row-level
security separates the kinds. This includes the 404 for another kind's job in §9: it shows no data and does not
reveal that the job exists; such a request is not audited as refused.
**Not accepted, open with the owner:** the business and access defaults it builds on, `defaults.md` rows 41 and
424 (sales import classes), 422 (running classes, §5), 423 (teacher matching, §3), 425 (who sees a teacher's phone
and email, §3), 427 (class maximum) and 428 (clashes and limits, §6 and §7). They stay as built until answered.
Row 421 (day ranges, §4) was answered by the owner on 2026-12-30.

## Context

The import wizard (upload, column mapping, check, save, undo) brings in students (#27, #28), enrolments
(#30), syllabi (#91) and payment history (#87). A center that moves over still types its teachers, rooms,
classes and class lists by hand. We have no sample files yet: the owner decided (2026-12) to build now with
the same column mapping, to flag schedule texts we cannot read for staff to fix by hand, and to tune with
real samples later. Every column name and synonym below is therefore **a guess**.

Three things differ from the earlier kinds:
- a teacher belongs to the center and may already exist at a branch the user does not hold;
- a class needs a weekly pattern, sessions and clash checks (#100), not only a row;
- HR may import teachers, but HR may not see student files, and import rows hold the raw file line.

## Options

1. **A separate one-off script per center.** No screens, but no check step, no undo, no audit; every center
   is a developer task.
2. **One workbook with several sheets, saved together.** Closest to how files may look, but one bad sheet
   blocks everything, and one job would mix data with different readers (HR, sales).
3. **Three new kinds in the existing wizard, saved one after the other** (rooms, teachers, then classes with
   their class lists).

For running classes: (a) create past sessions too, (b) only sessions from the save day on, with the number
of lessons already held.

## Decision

Option 3 with (b). Schema: `drizzle/0175_import_teachers_rooms_classes.sql`; the builder contract and the
functions are in `docs/specs/architecture.md`, "Migrated: import of teachers, rooms and classes".

**1. Kinds.** `teachers`, `rooms`, `classes`. One job imports into one branch, as today. `classes` holds one
row per class, or one row per class and student; there is no separate roster kind.

**2. Fields** (`*` = must be mapped and filled).

| Kind | Fields |
|---|---|
| teachers | full name*, phone, email, display name, levels, full/part time |
| rooms | name*, capacity* (1 to 500), equipment note |
| classes | class code*, class name, course*, teacher name / phone / email, room, start date*, schedule text*, max and min students, lessons already held, student code, student name, parent phone |

- A teacher without phone and email is allowed with a warning (matched by name only). An unknown full/part
  time value is stored as empty with a warning.
- Rows of a class are grouped by class code. Class fields come from the first row where they are filled; two
  different values in one group are an error. A row with student columns and no class columns belongs to the
  class above it (merged cells). Course, start date and schedule are required once per new class.
- A room or class that already exists at the branch (same name or code) is **never changed**. The room row is
  skipped; the class row only adds its students.

**3. Teacher match, across branches.** By normalised phone and email (contact row or login email) through
`app_import_match_teachers`, plus the name compared without accents and case.
- Same phone or email **and** same name: linked by default.
- Same phone or email with another name, the same name without a contact match, or more than one candidate:
  a **possible match**. The row has no action and blocks the save until staff choose the person, "new
  teacher" or "skip".
- A candidate shows name, branch names and why it matched, never its stored phone or email.
- Linking adds the branch to the teacher (and to their login), fills only an empty phone or email, and never
  overwrites. An inactive teacher cannot be linked; staff reactivate first.

Only roles that import teachers look up by phone or email. When sales check a **class** file, the teacher is
matched by name only, and a phone or email in the file makes it a question for staff.

Phone and email are personal data that teachers' readers did not see before, so they live in
`teacher_contact`, readable only by owner, HR and branch managers of one of the teacher's branches.

**4. Schedule text.** One pure function; it never guesses.

```ts
parseScheduleText(text: string): { ok: true; slots: Slot[] } | { ok: false; reason: ScheduleTextProblem }
type ScheduleTextProblem = "empty" | "noDay" | "noTime" | "noEndTime" | "dayRange" | "leftover" | "invalidSlots" | "tooMany";
```

- Days: `T2`..`T7`, `Thứ 2`..`Thứ 7`, `Thứ hai`..`Thứ bảy`, `CN`, `Chủ nhật` (T2 = Monday = weekday 1, CN = 7).
  Separators `,` `/` `&` `+` or a space. Compact `T2,4,6` and `T246` are lists too.
- **A dash between two days is a range** (owner decision 2026-12-30, defaults row 421): first to last day inclusive.
  `T2-T6`, `T2 - T6`, `Thứ hai - Thứ sáu`, `T2 đến T6`, `T2 -> T6` = Monday to Friday; `T2-T4` and `T2-4` = Monday,
  Tuesday, Wednesday. Ranges mix with lists: `T2-T4, T7`, `T2-T4 18:00-19:30; T7 18:00-19:30`. Refused as `dayRange`
  (unclear, never guessed): descending or wrapping (`T6-T2`, `T7-T2`, `CN-T2`), single-day (`T4-T4`), chained
  (`T2-T4-T6`) and a compact list at an end (`T246-T7`); staff type the weekly slots in the check step. Compact `T2,4,6`
  and `T246` stay lists. A time range `18:00-19:30` is unaffected.
- Times: `18:00`, `18h`, `18h30`, `18.30`; start and end are both required.
- The start and end time stand together, joined by `-` or `đến`, with the days on one side of them. `T2 18:00, T4 19:30`
  is two start times and is flagged, not read as one lesson time.
- Several groups, separated by `;` or a new line: `T2 18:00-19:30; T7 8:00-10:00`.
- Anything left over, or slots that `slotProblems` refuses, or more than 14 slots: not readable.

An unreadable text is an error row (`scheduleUnreadable`) shown with the original text. Staff type the weekly
slots in the check step (stored in `import_row.corrections`), skip the class, or upload a fixed file. A file
is never saved with an unreadable class silently left out.

**5. Running classes.** Only sessions from the save day on are created. `class.sessions_from` is the first
day planned; `class.prior_session_count` is the number of lessons held before: from the file, otherwise the
pattern's days from the start date to yesterday without closed days. Numbering and syllabus lessons continue
after that number. Past sessions, attendance and pay for them are not created. A class with no lesson left is
an error (skip).

**6. Clash checks.** The check step runs the #100 checks for every class and compares the classes of the file
with each other; the save runs them again, class by class. Room clash: blocks. Teacher or student clash:
only roles in `schedule.clash_override_roles` may continue, with one reason for the file. Closed days and
unavailable teachers: warnings. A class whose teacher or room is unknown, or that clashes, can be imported
"schedule later" (class and pattern, no sessions; opened with the existing #145 screen).

**7. Class lists.** The student is found at the job's branch as in the enrolment import (code, else name and
parent phone) and must have exactly one active enrolment in the class's course there; otherwise the row is
an error telling staff to import enrolments first. The student joins from the first planned day (never back
in time). Already in the class: skipped. On the class's waiting list: error, placed from that list. Room
capacity blocks; above the class maximum needs the owner or a branch manager with a reason.

**8. Save, audit, undo.** Save is all or nothing, after a re-check that nothing changed since the check step.
Each record writes the audit entry its own screen writes; the job writes `import.committed` with counts;
each linked teacher writes `import.teacher_linked`. Undo is for the whole file and is refused, naming the
records, when anything the import created was changed or used since (session taught or moved, teacher given
another class or branch, room booked, student added, and so on). It deletes what the import created and takes
back exactly the branch and contact values that linking added.

**9. Who.** Enforced by row-level security on jobs, rows and saved mappings (`app_can_use_import_kind`), not
only in the API.

| Kind | Owner | Branch manager | HR | Sales | Accountant | Teacher |
|---|---|---|---|---|---|---|
| teachers | yes | yes | yes | no | no | no |
| rooms | yes | yes | no | no | no | no |
| classes | yes | yes | no | yes (row 41) | no | no |

"No" is a 403 at upload. A teacher, who has no import kind at all, gets 403 on every import route; a role with
other kinds (accountant, HR, sales) gets 404 for the id of a job it may not see. Managers only for their branches.

## Consequences

- The order for a new center is students, enrolments, rooms, teachers, classes. The upload screen should say so.
- Imported enrolments still do not know how many lessons a student already used (`defaults.md` row 426).
- A teacher file with many same-name teachers asks staff many questions; that is intended.
- Reading an import row now depends on its job's kind, so a job must be inserted before its rows, in its own
  statement.
- The down script refuses while new-kind jobs, teacher contacts or `import.teacher_linked` entries exist.
- The upload accepts only the old kinds (`UPLOADABLE_IMPORT_KINDS`) until the builder adds the steps, so the
  schema can merge first.
