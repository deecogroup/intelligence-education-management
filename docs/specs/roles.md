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
- Teacher profiles (`teachers`, issue #36, `defaults.md` row 83): the owner, HR and branch managers see the teachers of their branches (a teacher at none of the user's branches answers `not_found`); sales, accountants and teachers are refused. Only the owner, HR or a manager of the teacher's home branch edit a profile, and branches are added or removed only by someone who also holds that branch (the database checks the same, `teacher_branch` policies in `0015`). No pay data on these screens. Planners choose a class's teacher through `classes` (active teachers of the branch only).
- "All" for the accountant's commission is read as the accountant's assigned branches (`defaults.md` row 34).
- A refused request answers 403 (`auth.forbidden`) and writes `permission.denied` to the audit log. A branch outside the user's list is refused the same way.
- Staff with two or more branches get a branch switcher ("Tất cả chi nhánh" plus each branch); the choice is a cookie that the server re-checks against the user's branches on every request.
