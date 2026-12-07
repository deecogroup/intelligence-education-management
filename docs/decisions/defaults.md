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
| 16 | Duplicate students on import and manual entry | "Likely duplicate" = same name (case and accent-insensitive) + same parent phone; similar name + same phone = "possible"; different names + same phone = siblings. Never merged or overwritten automatically; staff choose skip or fill empty fields | No | How do branches tell two students apart today (student code, parent phone)? Can two siblings share one phone number? | open |
| 17 | Layout of enrolment history files | One row per enrolment; student matched by student code, else name + parent phone; course matched by name; agreed price optional | Mapping saved per branch | Send a sample of enrolment and course history from each branch | open |
| 18 | Undoing an import | Allowed while no created record has been used (class, attendance, payment, consent, hand edit); whole job only | No | Is undo by whole file enough, or do staff need to remove single rows? | open |
| 19 | Student code | Generated per tenant with a prefix (tenant setting); a code in the imported file is kept unless it is already used in the tenant; a clashing row goes to the error file for staff to fix | Yes (prefix) | Do you use student codes today, and in what format? | open |
| 20 | Holiday calendar | Center-wide closures plus optional closures per branch; Vietnamese public holidays offered as a suggestion list the owner confirms; lunar dates entered by hand. All staff read all closures; only the owner writes center-wide closures, and a branch manager writes closures for their branches (checked in the database) | Yes | Which holidays and closures each year (length of the Tết break)? Do branches close on different days? | open |
| 21 | Changing an enrolment's agreed price before discount approval exists (weeks 2–3) | Defaults to the course's current fee; only the owner may change it directly, with a reason kept in the audit log. A branch manager's change stays pending until the owner approves (as in the promotions spec); sales cannot | No | Who may change a price today, and up to what limit without approval? | open |
| 22 | Attendance window | Teacher can open attendance from 30 minutes before start and edit until 23:59 the next day in the tenant's time zone; after that only branch manager or owner, with a reason kept in the audit log | Yes | Confirm, and say whether front desk may take attendance for a teacher | open |
| 23 | What teachers see about students | Student name and code, attendance and notes for their own sessions; no parent phone numbers, no tuition | No | Do teachers contact parents directly today? | open |
| 24 | Class maximum override | Owner or branch manager can exceed the class maximum with a reason; nobody can exceed the room capacity | Yes | Typical class maximum and minimum to open; may managers overfill a class? | open |
| 25 | Student portal accounts | A student gets their own login only when staff record the student's own phone and turn portal access on, and only after a parent has granted the portal consent (row 27) for a minor; no age rule. A minimum age can be added because date of birth is stored | Yes (minimum age, if any) | From what age may students have their own login? | open |
| 26 | Channel for portal one-time codes | SMS first (fake channel until a provider is chosen), Zalo once the OA is approved; 6 digits, 5 minutes, 5 attempts | Yes (channel order) | Which SMS provider and sender name; who pays message costs? | open |
| 27 | Consent for imported students | Parent confirms on first portal sign-in (one-time code or Zalo link), per scope (messages, portal, data use). Importing never records consent: imported students read as "consent not yet recorded". Sign-in codes and the consent request itself are exempt from "no messages without consent"; all other messages wait for consent. A parent who declines the portal scope can still finish the consent screen, and the portal then stays closed. Only a parent consents for a minor. Wording is a placeholder | Wording yes | Legal check: consent wording, age of majority for own consent, retention of minors' data | open |
| 28 | Holidays in month-based courses | Sessions on closed days are pushed to the end, as for session-based courses, so the end date moves | Yes | For courses sold by month, are closed days added at the end or simply lost? | open |
| 29 | Sessions purchased when joining a running class | For courses sold by sessions only: enrolment stores sessions purchased (default = course length; empty for courses sold by months); sessions left = purchased − sessions used, where used = present, late and unexcused absent (an excused absence earns a make-up credit instead, row 5); the student continues into the next class if the current one ends first | No | When a student joins a class mid-course, what do they pay for and how many sessions do they get? | open |
| 30 | Course catalogue scope | One catalogue per center; each course lists the branches where it is offered; one fee per course. Only the owner edits courses offered at more than one branch and all fees; a branch manager may edit courses offered only at their own branches | Yes | Do fees or courses differ between branches? | open |
| 31 | Students see payments in the portal | Shown, unless the center turns it off | Yes | Should student accounts see tuition and payments? | open |

Add new rows as questions come up. Never change a status to confirmed without the owner.
