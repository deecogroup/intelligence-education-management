# 4. Teacher calendar and pay (priority 3)

**Purpose:** know who teaches when and who is free, cover absences, and pay teachers correctly, including teachers at several branches.
**Users:** teachers, branch managers, HR, accountant, owner.

## Rules

- Teachers log in on their phones (attendance, lesson reports, timetable, availability, leave, own pay).
- **Availability:** weekly hours and days off, set by the teacher or a manager; per branch where relevant.
- **Leave goes to each affected branch:** one form with dates; the system finds branches with sessions on those days and sends a request to each branch manager, who approves or declines for their own sessions. Approved sessions are flagged as needing a substitute. If no sessions are affected, the request goes to the home branch manager for the record (proposed). HR sees the whole request and every decision.
- **Substitutes:** the manager assigns one; the system suggests teachers who are free and qualified for the level (including other branches, with travel buffer). The substitute gets the roster, syllabus lesson and lesson report for that session. Parents are told.
- **Pay:** rates hourly or per session, optionally by course or level; the most specific rate applies. Rate changes apply from a chosen date; past statements are not recalculated.
- **Paid sessions:** only sessions actually taught, including as substitute. A session counts as taught when the teacher saves attendance (assumption).
- **Visibility:** owner, accountant, HR, and branch managers for their branches; each teacher sees their own.

## Teachers at several branches

- One profile per teacher per center, with branches taught at and one home branch (HR, leave records, pay approval).
- One login and one combined timetable, each session labelled with its branch.
- Clash checks across branches plus a travel buffer (default 30 minutes, tenant setting).
- Branch managers see full details of sessions in their branch; other branches show only as "busy".
- One pay statement per teacher per month across branches, each line showing its branch; branch managers see only their lines; home branch HR or accountant approves.

## Payroll

- **Chart-first (`reports.md`, issues #326, #327).** The payroll overview leads with figure cards (total pay, teachers paid, sessions taught, draft and approved amounts, change against the previous period), a trend of pay over the last six periods with drafts shown as provisional, teachers ranked by pay in the period, and a branch comparison for users holding more than one branch; branch managers see only their branches' lines. A teacher's My pay shows a small trend of their last approved months (never drafts). The statement review and approval screens are workflow screens and stay as they are.

- Monthly period (tenant setting): totals sessions and hours per teacher, applies rates, produces a statement.
- HR or accountant reviews, adds adjustments (bonus, deduction) with a note, approves; the teacher then sees it.
- Export to Excel or PDF. Payment happens outside the system.

## Data

Teacher profile (branches, home branch, levels, employment type), availability per branch, leave requests with a part and decision per branch, sessions taught and substituted, pay rates with effective date, payroll periods, pay statements with lines per branch, adjustments and approval.

## Key screens

Teacher timetable on phone; availability editor; leave request and per-branch approval; substitute assignment with suggestions; manager view of availability across branches; pay rate setup; payroll review and approval; teacher's own statement; export.

## Open questions

How teachers are paid today; payroll period and payday; bonuses and deductions; who can teach which levels; full-time/part-time; teachers at several branches and travel times.
