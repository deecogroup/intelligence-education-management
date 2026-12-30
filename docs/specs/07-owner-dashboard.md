# 7. Owner business performance (cross-module)

**Purpose:** one place where the owner sees how the business is doing across branches and over time, and what needs a decision.
**Users:** owner (all branches); accountant sees the same (assumption); branch managers see their own branches, following `roles.md`.

No new data source: every figure comes from the other modules. Optional new data: monthly fixed costs per branch and marketing spend per lead source.

## Figures (proposed; to confirm with the pilot center)

- **Money:** revenue earned, cash collected by method, received but not yet earned, outstanding and overdue by age, refunds, discounts.
- **Known costs:** teacher pay, commission, discounts and referral rewards, message costs.
- **Teaching margin:** revenue earned − teacher pay − commission − message costs, per branch and course. Labelled "teaching margin", not profit. Optional estimated profit if fixed costs are entered.
  How each cost is counted, which month it belongs to and how it reaches a course: ADR `0024`. Shown to the owner only unless the owner names accountants or branch managers in the settings.
- **Students:** active, new, renewals, leavers with reasons, renewal rate, average length of stay, revenue per active student.
- **Growth:** leads by source, conversion, sales vs target, cost per new student (if marketing spend entered).
- **Teaching:** class fill rate, room usage, attendance rate, sessions cancelled or substituted, lesson reports sent the same day, make-up credits outstanding and expired.
- **Parents:** families linked to Zalo, portal activity, consent recorded.

## Views

Every view leads with charts and follows `reports.md` (issues #156-#160): figure cards with change against last month and the same month last year, 12-month trend bars (cash collected and revenue earned as separate labelled series), breakdowns (leavers by reason, leads by source, costs by type), rates as progress bars, margin per branch and course as ranked bars with drafts provisional, branch comparison as a ranked bar chart on a chosen figure (best and worst marked by label and pattern), and the tables folded underneath. Restricted series (teacher pay, commission, margin) appear only for roles allowed to see them.

This month vs last month and same month last year, 12-month trend; branch comparison sortable by any figure with highlights; by course or level (built, #505: four figures only, revenue earned, students studying, new students, students who left; other figures stay per branch); drill-down from every figure to the underlying list.

## Alerts and weekly summary

- Alerts (thresholds are tenant settings): branch behind revenue target by a set day; renewal rate dropping; overdue above a set amount; class below minimum or low fill; more leavers than usual; approvals waiting too long.
- Weekly summary to each owner by email, Monday 07:30 by default (day, time and on/off are settings; Zalo later), with key figures, alerts and the number of waiting approvals, never a student name (#162, ADR `0023`).

## Definitions

- Revenue: show both cash collected and revenue earned, clearly labelled.
- Active student: enrolled during the month.
- Renewal rate: renewed ÷ students whose course ended in the period.
- Fill rate: average students per session ÷ session capacity.

## Key screens

Business performance overview (desktop); branch comparison by course/level; alert, summary and cost settings; owner's weekly summary and approvals on the phone.

## Open questions

Figures the owner tracks today; cash vs earned revenue; entering fixed costs; which alerts and thresholds; summary channel and day; accountant and branch manager visibility of margin.
