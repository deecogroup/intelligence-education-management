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
| 14 | What visitors see on a suspended center's subdomain | Branded "temporarily unavailable" page (HTTP 503), no sign-in; closed centers show "not found" (404) | No (platform rule) | Should a suspended center show its name and a notice, or look like it doesn't exist? | open |

Add new rows as questions come up. Never change a status to confirmed without the owner.
