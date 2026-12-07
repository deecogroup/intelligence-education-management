# Decisions and defaults register

Maintained by the `analyst`. Builders use the default when a rule is not yet confirmed. Every default that varies between centers is a tenant setting.

| # | Rule | Default we build | Tenant setting? | Question for the customer | Status |
|---|---|---|---|---|---|
| 1 | Attendance statuses | present, absent, late, excused | No | – | confirmed |
| 2 | Quiet hours for automatic messages | 21:00–07:00; replies to a parent's own message exempt | Yes | Confirm hours | open |
| 3 | Payment/renewal reminder timing | 14, 7 and 3 days before due date | Yes | Confirm timing | open |
| 4 | Overdue grace period | 3 days after due date; escalate to branch manager after 7 days | Yes | Confirm overdue rules | open |
| 5 | Excused absence earns a make-up credit | Yes; credit expiry and maximum held are settings | Yes | Make-up policy, expiry, limit, fee | open |
| 6 | Lead stages | enquiry → placement test → trial (optional) → trial done (optional) → enrolled / lost | Yes | Confirm stages | open |
| 7 | Lead assignment | Round-robin per branch | Yes | How are leads assigned today? | open |
| 8 | Session counts as taught (for teacher pay) | When the teacher saves attendance | Yes | Confirm | open |
| 9 | Commission earned | On payment received; refunds reverse it | Yes | Commission formula and timing | open |
| 10 | Referral reward given | On the referred student's first payment | Yes | Reward and timing | open |
| 11 | Refunds, transfers, pauses | Flows built; money and session rules configurable | Yes | Exact rules | open |
| 12 | Travel buffer between branches | 30 minutes | Yes | Travel times | open |
| 13 | Teacher payroll period | Monthly | Yes | Period and payday | open |
| 14 | Required columns for a student import | Student full name and parent phone; everything else optional | Yes (once import tables exist) | Which columns do your student files always have? Send sample files | open |
| 15 | How spreadsheet headings map to student fields | Built-in Vietnamese heading list (`src/features/import/fields.ts`); a bare "Lớp" is not guessed (center class vs school grade) | Saved per branch | Send sample files from each branch | open |

Add new rows as questions come up. Never change a status to confirmed without the owner.
