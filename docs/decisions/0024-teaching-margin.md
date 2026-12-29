# 0024 – Known costs and teaching margin

**Status:** Accepted by the architect on 2026-12-29, under the owner's delegation of technical
decisions (issue #159; built as written in PR #635). Accepted here: the sources and months of each
figure, direct attribution with a separate "not split by course" line, the provisional state, reading at
request time, and the enforcement in the database. Who sees the margin was decided by the owner
(2026-12-27, recorded on #159): the owner only by default, with a setting to show it to accountants and
branch managers.

**Still open with the owner** (business rules; the page uses the defaults until they are answered):
spreading costs that belong to no course (`defaults.md` row 440), deducting draft pay and commission
(row 441), deducting gift rewards and their value (row 442), the price of a Zalo message (row 443).
Another answer to row 440 or 441 changes the calculation and the page's texts, not stored data. Row 442
also needs a value for gifts: the reward job stores none today and a given reward is final (migration
`0149`). Row 443 needs a place to enter the price, used from the day it is entered.

## Context

The owner wants the known costs (teacher pay, commission, discounts, referral rewards, message costs)
and the teaching margin per branch and per course. The issue fixes the formula: revenue earned − teacher
pay − commission − message costs. It is labelled "Lãi gộp giảng dạy", never profit: rent, office salaries
and marketing are not in it.

- Revenue is known per enrolment. Pay is recorded per lesson, commission per enrolment, a message per
  related record. A few amounts belong to a branch but to no course (a bonus on a pay statement, a
  commission tier bonus, a consent request).
- Pay and commission are final only once their statement is approved.
- Accountants do not read messages, but may be allowed to see the margin, which contains message costs.
- A manager who sees revenue, pay, commission and message costs side by side can work out the margin.

## Options

**Costs without a course:** spread by a key (revenue, lessons, students) / **keep as their own line, not
split by course** / leave out.

**Months with drafts:** deduct the drafts / **deduct approved amounts only, mark the month provisional and
print the amount not yet deducted** / hide the month.

**Page for a role the setting leaves out:** show the costs without the margin / **refuse the page**.

**Message costs for accountants:** let accountants read messages / **sums only, through one definer** /
leave message costs out of their margin (a different margin per role).

**Where the numbers are computed:** a stored monthly snapshot / **read at request time from the slices'
own functions**.

## Decision

### 1. Figures and sources

| Figure | Source | Month it counts in | In the margin |
|---|---|---|---|
| Revenue earned | `getEarnedTuitionMonths` (slice A), as on the money overview | the month it was earned | + |
| Teacher pay | approved pay statements; drafts apart | the month the pay period starts | − approved |
| Commission | approved commission statements (tier bonus included); drafts and lines on no statement apart | the statement's month; a line on no statement: the day it was earned | − approved |
| Message costs | `message.cost_vnd` of sent messages | the local month it was sent | − |
| Discounts | `getDiscountMonths` (slice A), as on the money overview | the month the discount was saved | shown only |
| Referral rewards | `referral.reward_value_vnd` of given rewards | the local month the reward was given | shown only |

- **Discounts are not deducted.** Revenue is earned from the agreed price, which is already after discount.
- **Referral rewards are not deducted**: the issue's formula leaves them out, and a reward given as a
  discount code lowers revenue later, when the code is used (it is then also a discount line). For the
  same reason the page never adds discounts and rewards up, and has no "total costs" figure.

### 2. Revenue per course

The course of the enrolment (`EarnedTuitionLine.courseId`), summed per branch and course from the same
lines as the branch total. An enrolment without a price has no revenue; the page repeats the money
overview's note with their number.

### 3. Costs per course: direct attribution only

- **Pay:** a lesson line goes to the course of the lesson's class; a correction of a lesson line to that
  lesson's course; any other adjustment to no course.
- **Commission:** the course of the line's enrolment; the tier bonus to no course.
- **Messages:** the course of the related enrolment, or of the class of the related lesson, lesson report,
  exercise, absence report or class place. Consent requests and schedule notices to no course.
- **Nothing is spread by a key.** What belongs to no course is one separate line, "not split by course".
  Courses plus that line equal the branch exactly, and a spreading rule can be added later in the model
  without touching stored data. This is the most reversible rule.

### 4. Provisional

A branch and month is provisional when any of these holds: the month has not ended; a pay or commission
statement is a draft; commission lines are on no statement yet; revenue was earned but there is no pay
statement at all. The margin deducts **approved** amounts only; the pending amount (drafts and unfiled
commission) is printed next to it as not yet deducted. A combined figure is provisional when any branch in
it is. A course takes the state of its branch.

### 5. Who sees it

- Permission `teaching_margin` (read): the owner; branch managers and accountants for their branches at
  most. For those two the tenant setting `reports.teaching_margin_roles` (role list, default empty) must
  also name the role. HR, sales and teachers never.
- **The whole page is refused (403, audited)** to a role the setting leaves out, not shown without the
  margin: its other figures add up to the margin. Those figures stay where these roles already read them
  (finance, pay and commission reports).
- The database enforces the same rule: `app_teaching_cost_months` and `app_message_cost_months` raise
  42501 `teaching_margin_role`. An invalid stored setting reads as empty, so a mistake closes the page.
- Message costs reach an admitted accountant as sums only. `message_select` is unchanged for the app role;
  only definers let the admitted accountant through (`message_owner_select`).

### 6. Migration `0177_teaching_margin_costs`

Three functions and one policy split; no table, column, index or data change. Contract:
`docs/specs/architecture.md`, "Migrated: known costs and teaching margin".

## Consequences

- The margin always matches the approved statements and the finance reports: no second bookkeeping.
- Figures of a past month can still change (a late refund, a rate correction in a later period counts in
  that later period), as in the reports they come from.
- **Zalo reports no price** (ADR `0020` section 7), so its messages are stored with cost 0 and message costs
  are too low until the template price is recorded. The page says how many messages have no cost.
- One-time code messages and staff emails have no stored cost per branch and are not included.
- When the pay period does not start on day 1, pay and revenue of a month cover slightly different days.
- If the read is too slow at pilot size, a monthly snapshot is the next step (architect decision).
