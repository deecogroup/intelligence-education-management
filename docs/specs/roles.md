# Roles and permissions

A staff user has one account per center, one role, and a list of branches. Every request is checked against the tenant **and** the allowed branches. Parents and students use the portal only.

| Role | Branch access | Typical use | Tuition & payments | Teacher pay | Sales figures & commission |
|---|---|---|---|---|---|
| Owner | All | Combined reports, settings, users, approvals | Yes | Yes | All |
| Branch manager | Assigned | Classes, rooms, staff, substitutes, leave, tuition, discount proposals | Yes | Their branches | Their branches |
| Accountant | Assigned | Payments, receipts, ledger, finance reports, payroll | Yes | Yes | All |
| HR | Assigned | Teacher records, leave records, pay rates, payroll | No | Yes | No |
| Sales (incl. front desk) | Assigned | Leads, enrolments, payments, offers, trials, referrals | Yes | No | Own only, plus leaderboard rank |
| Teacher | Branches taught at | Timetable, availability, leave, attendance, lesson reports, homework, scores | No | Own only | No |
| Parent | Own children | Portal | Own children only | No | No |
| Student | Self | Portal | Own, unless the center hides it | No | No |

Platform support staff use a separate admin login; their actions inside a center are written to that center's audit log.

The product spec per module is in `docs/specs/` (start with `00-overview.md`).

## In code

- The table above is encoded in `src/lib/permissions/map.ts` (`can()`, `authorize()`); change both together. Tuition, teacher pay and commission are checked again by the database (`0006` §2); `tests/db/permissions.test.ts` keeps `can()` and the tuition helpers in agreement.
- Course catalogue (`courses`, issue #29, `defaults.md` row 30): every staff role reads course names; the owner edits every course and a branch manager the courses offered only at their branches. List prices (`course_fees`) are read like tuition (not HR, not teachers) and set by the owner only.
- Rooms and holiday calendar (`rooms`, `holidays`, `center_holidays`, issue #35, `defaults.md` row 20): every staff role reads the rooms of its branches and every closure; the owner and branch managers manage the rooms of their branches; a branch closure is written by the owner or a branch manager of that branch, a center-wide closure by the owner only (the database checks the same in `app_can_write_holiday()`). The holiday screen lists center-wide closures and those of the branches in the switcher's scope.
- Student and family records (`students`, issues #32, #33): the owner, branch managers, sales and the accountant read them in their branches; only the owner, branch managers and sales add or change students, parents and consent (the accountant is read-only). HR and teachers get none (teachers see rosters only, `defaults.md` row 23). The database checks writes again (`app_can_write_student_records()`, migration 0018).
- Teacher profiles (`teachers`, issue #36, `defaults.md` row 85): the owner, HR and branch managers see the teachers of their branches (a teacher at none of the user's branches answers `not_found`); sales, accountants and teachers are refused. Only the owner, HR or a manager of the teacher's home branch edit a profile, and branches are added or removed only by someone who also holds that branch (the database checks the same, `teacher_branch` policies in `0015`). No pay data on these screens. Planners choose a class's teacher through `classes` (active teachers of the branch only).
- Teacher timetable (`teacher_timetable`, issue #40, `defaults.md` row 91): a teacher sees their own (the active profile linked to the login; a login without one is told to contact the branch manager); the owner and branch managers open the timetable of any teacher of their branches, with details only for sessions at their branches and "busy" elsewhere (the `class_session` policies decide, through `app_teacher_timetable`). Another teacher's session page is a 404. Sales, accountants and HR are refused the teacher screens. No pay data.
- Attendance (`attendance`, issue #41, `defaults.md` rows 22, 40, 42 as changed by `0015`, and 92): the owner, branch managers, accountants, sales and HR read the attendance of their branches (class detail, read-only for all but the owner and branch managers); a teacher reads the sessions they teach or substitute. The effective teacher (the substitute if set) takes and edits attendance inside the attendance window; the owner and branch managers correct it at any time once the window has opened, with a reason code after the teacher's window. Sales, accountants and HR are refused writes (403, audited); a session of another teacher, branch or center is a 404. No tuition on the sheet. Notes on a mark are read only by the owner, branch managers and the session's teachers; the others get the statuses without notes (row 92).
- Payments and receipts (`tuition`, issue #72, `defaults.md` rows 45-47, migration 0032): the owner, branch managers, accountants and sales of the branch read instalments, payments, receipts and tuition status and record payments; voiding is for the owner, branch managers and accountants, and for sales only their own payment on the day it was recorded. Who records and voids are tenant settings (`payments.record_roles`, `payments.void_roles`, `payments.void_own_same_day_roles`) that can narrow these roles, never widen them; the database checks them in `app_record_payment()` / `app_void_payment()`. HR, teachers, the portal and background jobs read no payment row.
- "All" for the accountant's commission is read as the accountant's assigned branches (`defaults.md` row 34).
- Audit log (issue #227, migration 0034): entries that carry tuition figures (`payment.recorded`, `payment.voided`, `enrolment.created`, `course.fee_changed`) are read only by the owner, branch managers, accountants and sales of the entry's branch, never by HR, teachers, the portal or background jobs; the database enforces it (`audit_log_restricted_read`, `architecture.md` §2). Pay and commission entries will follow the same rule for their families.
- A refused request answers 403 (`auth.forbidden`) and writes `permission.denied` to the audit log. A branch outside the user's list is refused the same way.
- Staff with two or more branches get a branch switcher ("Tất cả chi nhánh" plus each branch); the choice is a cookie that the server re-checks against the user's branches on every request.
