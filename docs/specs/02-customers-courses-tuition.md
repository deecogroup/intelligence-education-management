# 2. Customers, courses, tuition (priority 2)

**Purpose:** one source of truth for who studies what and what they owe, from first enquiry to enrolment, payment and leaving.
**Users:** sales (front desk staff are salespeople), accountant, branch managers, owner.

## Leads

- A lead is a student in an early status; one record runs from enquiry to enrolment, keeping history. Sales see leads in their pipeline.
- Stages (assumption): enquiry → placement test → trial lesson (optional) → trial done (optional) → enrolled, or lost with a reason. The placement result is stored as an assessment and sets the starting level. Placement tests and trials are booked against rooms and real sessions (module 3).
- Automatic capture from website form, Facebook and Zalo with source recorded, duplicates matched by phone, assignment to a salesperson (assumption: round-robin per branch, tenant setting). Which integrations are possible: to verify. Planned for a later release.
- A lead can record the referring parent (module 5).

## Students and families

- Siblings linked through the parent; one parent account covers several children (enables sibling discount).
- Details: name, phone, parents and contacts, date of birth, school and grade, level and placement result, learning goal (e.g. IELTS, school support, communication), lead source. Custom fields per center.
- **Consent at enrolment:** parental consent for Zalo messages, portal and data use, with date and who recorded it. Imported students are "consent not yet recorded" until a parent confirms (portal or Zalo link).
- **Leaving reasons:** finished, moved, unhappy, price, schedule, other.
- **Duplicate merge:** merge two records of the same student or parent, keeping all enrolments, payments, attendance and messages. Logged; managers only (assumption).

## Courses and enrolments

- Courses sold by sessions or by months (per course). Sessions left drive renewal for session-based courses; end date for month-based.
- Each course has a syllabus.
- Each enrolment stores its own agreed price and the promotions/manual discounts applied. Fee changes apply to new enrolments only.
- Registration form or contract generated from a template per center (student, course, price, payment schedule, policies), printable. On-screen signing later (assumption).

## Payments, receipts and overdue

- Payments recorded by hand with method (cash, bank transfer, card). No automatic bank or QR matching.
- Recorded and edited by sales, accountant and managers (to confirm).
- Only sales, managers, owners and accountants see tuition amounts and payments. Parents see their own children's.
- Instalments: payment schedule per enrolment, with a due date and reminder per instalment.
- Each payment produces a receipt (print and PDF), also shown in the portal. E-invoice connection later.
- Refunds, course transfers and pauses are proper flows with their own screens; money and session rules are tenant settings (to agree). A refund reverses the commission earned on it.
- **Overdue rules (defaults, tenant settings):**
  1. Overdue after a grace period (3 days after due date).
  2. Then: one polite Zalo reminder with the amount, student on the overdue list, follow-up task for the assigned salesperson.
  3. After 7 days overdue: escalate to the branch manager.
  4. New enrolments and renewals blocked until settled, unless a manager overrides.
  5. Never automatic: no flag on the teacher's roster, no block on attending class. Stopping a student is a manual manager decision.
  6. Parents see the overdue amount in the portal.

## How tuition works

- Amount due = agreed price; balance = amount due − payments.
- Status: paid, partly paid, overdue (after grace period).
- Earned tuition: as sessions are taught (or months pass), paid tuition becomes earned; the rest is received but not yet earned.

## Finance reports

**Chart-first (`reports.md`, issues #322, #323, #328).** Every finance report leads with figure cards (change against the previous period), a monthly trend, breakdowns and a branch comparison for users with more than one branch; the tables below are folded underneath as the text alternative, and the exports are unchanged. Cash collected: cards (cash, refunds, net, transfers out and in, pauses started), trend of cash, refunds and net per month, split by method, branch comparison. Earned and outstanding: cards (earned in month, earned to date, paid, received-not-earned, outstanding), trend over the last six month ends, overdue buckets and courses as bar lists, branch comparison. Pay and commission (#170): trend of approved pay and approved commission with drafts marked provisional; HR sees the pay series only.

Cash collected per month per branch and combined, by method; tuition received but not yet earned; outstanding and overdue by age (0–7, 8–30, 30+ days); refunds, transfers and pauses per month; enrolments, renewals and leavers with reasons; discounts given per month; teacher pay per month per branch (restricted); commission per month (restricted).

**Earned and outstanding (issue #168, Reports > Finance).** For a chosen month end, per branch and course: *earned* (Doanh thu đã ghi nhận: in the month and to the month end, the #124 rule), *received-not-earned* (Học phí thu trước: paid to the month end minus earned to the month end, per enrolment, never below 0) and *outstanding* (Công nợ: earned to the month end minus paid to the month end, per enrolment, never below 0). Overdue by age is always as of today (the overdue rule is live, #118): buckets 0-7, 8-30 and more than 30 days counted from the oldest unpaid due date (the grace period decides whether an instalment is overdue, not the age), with amount and number of students (a student with enrolments in two buckets counts once in each, once in the total); each bucket opens the overdue list filtered to it. Excel export of both; the download is audited as `finance_report.exported` (tuition-restricted, migration 0070) with `report: earned_outstanding`. Owner, branch managers and accountants of their branches; sales, HR and teachers get 403.

**Cash collected, refunds, transfers and pauses (issue #167, Reports > Finance, `/staff/reports/cash-collected`).** A month range (default: the current month and the five before it; at most 24 months back) per branch (one, or all of the user's) and combined, in the tenant time zone. Definitions:
- *Cash collected* (Tổng thu): payments not voided, by the day the money was received (`paid_at`) in the tenant's calendar month, split by method (Tiền mặt, Chuyển khoản, Thẻ, Khác). A voided payment leaves the month it was dated in; a corrected payment counts once, in the month of the replacement's own date (the original is voided). Imported payments count with their method (method Khác when the file gave none).
- *Refunds* (Hoàn học phí): approved refunds only, by the day the money went back (`paid_at`), count and amount; requested or rejected ones are not counted. The effective date is shown in the list behind them. *Thu sau hoàn* = cash collected minus refunds of the same month and branch (may be negative).
- *Transfers* (Số tiền mang sang): the carried amount of each side, "out" at the old branch and "in" at the new one, by the transfer date; count and amount. Carried money is not cash and is never added to cash collected. A branch manager or accountant sees only the sides of their own branches.
- *Pauses* (Bảo lưu): pauses not cancelled; started and ended in a month by their dates, active when their dates overlap the month. The range total leaves "active" out (a pause over several months would count twice).
- Drill-down: lists of the refunds, transfers and pauses in the range (student, course, dates, amounts; first 200 on the page, up to 5000 in the file) linking to the student profile. Payments are listed per enrolment in the tuition ledger.
- Excel export: sheet 1 has the page's figures, then the refund, transfer and pause lists; audited as `finance_report.exported` (migration 0070) per exported branch with `report: cash_collected`, `month` (first month) and `toMonth`. Owner, branch managers and accountants of their branches; sales, HR and teachers get 403 on the page and the export (audited). Pauses are readable by these roles only (row security).

**Students: enrolments, renewals and leavers (issue #169, Reports > Students, `/staff/reports/students`).** A month range per branch (one, or all of the user's) and combined, as the cash report. Per month and branch: *new enrolments*, *renewals* (renewed on the renewal list), *other re-enrolments* of students who studied before, and *leavers* by leaving reason (finished, moved, unhappy, price, schedule, other, none recorded). Enrolments count in the month they start; cancelled ones and the new side of a transfer do not count. Leavers count in the month their status became "left" (tenant time zone), at their branch that day, also if they came back later; students imported as left have no leaving date and do not count (defaults rows 181-184). Each figure opens the list of students behind it; Excel export of the figures and lists. No amounts anywhere. Owner, branch managers, accountants and sales of their branches; HR and teachers get 403. Opening a list and exporting are audited (`student_report.*`). Definitions and contract: `architecture.md` §4 "Migrated: students report and student_leaving (#169)".

## Excel import (built first)

1. Upload the file, choosing the branch.
2. The system suggests column mapping (using the saved mapping for that branch); the user corrects it.
3. Checks: duplicates (same phone, similar names), missing fields, odd values; siblings linked by parent phone.
4. Preview of what will be created before saving.
5. Import runs, with undo and a downloadable error file.
6. Mapping saved for the branch.
- Scope: current and past students (past ones as "left"), past enrolments, full payment history.

## Key screens

Import wizard; lead list and pipeline; student list with search and filters; student profile with history (enrolments, payments, attendance, messages, assessments, consent); family view; merge tool; course catalogue with syllabus; enrolment with price calculator; payment schedule and contract; refund, transfer and pause flows; payment entry with receipt; tuition ledger with overdue list and follow-up tasks; finance reports.

## Automation

Import checks, sibling linking and undo; tuition status; instalment reminders; overdue tasks and escalation; lead → enrolled on first enrolment; receipt per payment.

## Open questions

Excel format per branch and samples; lead stages; lead sources and assignment; contract and receipt templates; overdue rules; refund/transfer/pause rules; who may record and edit payments; instalments.
