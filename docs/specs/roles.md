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
