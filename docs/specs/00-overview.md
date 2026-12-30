# Product overview and shared foundations

Client-neutral product spec. "(assumption)" marks rules not yet confirmed with the pilot center; defaults for those live in `docs/decisions/defaults.md`.

## Product decisions

**Decided**
- Multi-tenant SaaS. The pilot center is the first tenant; other language centers use the same platform later.
- Production software from the start.
- Web app only, no native apps. Phone-first for teacher screens (attendance, lesson reports, homework, timetable, leave) and the parent/student portal; desktop-first for office screens.
- Parents and students are reached by Zalo Official Account (alerts and messages) and the web portal (details). Zalo messages link into the portal.
- One subdomain per tenant (`<center>.<domain>`) with its own logo and colors on the login page. Staff, parents and students all use it.
- Each student belongs to one branch; moving branch is a transfer.
- In-person classes only for now.
- Parents and students are not staff users.

**Proposed, not yet confirmed**
- One shared database with `tenant_id` on every table and row-level security. A very large tenant can move to its own database later.
- Everything that differs between centers is a tenant setting: commission and promotion rules, message templates and timing, course structure, lead stages, overdue rules, custom student fields, contract templates, holiday calendar, pay rates, travel buffer, referral rewards, roles.
- Billing is a plan setting per tenant; the system counts active students per branch per month ("active" = enrolled during the month).
- Accounts are per center (the same email can exist separately in two centers).
- A person with access to several branches counts as one user per center.
- Consent and data handling for minors' and parents' data must follow Vietnam's personal data rules (legal check pending).

## Tenants, branches and access

- **Subdomain = center.** The subdomain identifies the center before sign-in; a session is tied to that center and cannot open another center's data. Unknown subdomains show "not found"; `www`, `app`, `admin`, `api`, `mail` are reserved.
- **Database safeguard:** every record carries the center ID, protected by row-level security as a second layer.
- **Branches belong to the center.** Students, enrolments, classes, rooms, payments and sales figures belong to a branch. Teachers belong to the center with a list of branches they teach at and one home branch.
- **Reports** per branch and combined for the owner, all chart-first (`reports.md`). Teacher clash checks run across the whole center.
- **One user, several branches:** one account per center, a role (what) and a list of branches (where). Users with several branches get a branch switcher and an "All branches" view. Every request is checked against center and allowed branches.
- **Parents and students:** a parent account links to one or more children and sees only them; a student account sees only that student. Portal only.
- **Platform staff** use a separate admin login; their actions inside a center go to that center's audit log.
- Roles and visibility: see `roles.md`.

## Core entities

Tenant, Branch, Room, Room booking, Holiday calendar, User (staff, role, branch list), Parent account, Student (one branch, parents and siblings, status lead → enrolled → left, leaving reason, consent record, Zalo ID), Lead source, Referral, Course (sold by sessions or months), Course syllabus (planned lessons with content and exercises), Class (weekly pattern, capacity, minimum to open), Waiting list, Enrolment (agreed price, promotions applied, credited salesperson), Contract/registration form, Payment schedule, Payment, Receipt, Promotion, Voucher, Manual discount request, Salesperson, Target, Commission rule, Commission statement, Teacher (one profile per center, branches, home branch, availability per branch, levels), Teacher leave request (one part per affected branch), Pay rate, Payroll period, Pay statement, Session (room, teacher, substitute), Lesson report, Attendance, Absence report, Make-up credit, Homework (exercises), Assessment, Message log.

## How the modules connect

The student-and-enrolment record is the hub. A lead (manual, referral, or automatic capture) becomes a student when enrolled, keeping its history. Promotions and approved manual discounts set the enrolment's agreed price, stored on the enrolment. Payments update tuition status, produce receipts, earn commission for the credited salesperson and trigger referral rewards. Enrolments and payments drive sales targets. Classes hold enrolled students; waiting lists fill new classes; each class has a teacher and a room. Sessions are generated from the class pattern, follow the next syllabus lesson, skip holidays, and have attendance, a lesson report and exercises; attendance triggers Zalo messages. Sessions taught drive teacher pay and turn paid tuition into earned revenue. Excused absences create make-up credits. Schedule changes are announced to parents. Sessions left or course end date drive the renewal reminder, early renewal discount and next-level class. The portal is a read-only view of these records plus the absence form.

## Excel-first

Centers send Excel files rather than typing data. The import wizard (column mapping, duplicate detection, error report) is built first. Column mappings are saved per tenant and per branch (assumption: each branch may have its own format). Full history is imported: current and past students, past enrolments and payment history, plus syllabi, classes, rooms and teachers. A teacher appearing in several branches' files is matched into one profile.

## Production requirements

Login and per-branch permissions, audit log, automatic backups with tested restore, encryption, a reliable Zalo message queue with retries and send log, per-tenant data export at any time, monitoring, a staging environment, monthly active-student count per branch. Student data includes minors, so privacy and recorded parental consent for messaging, portal access and data use are requirements. Teacher pay and commission are restricted to the roles in `roles.md`.

## Module index

1. `01-student-care.md` (priority 1)
2. `02-customers-courses-tuition.md` (priority 2)
3. `03-classes-schedules-rooms.md` (priority 3)
4. `04-teacher-calendar-pay.md` (priority 3)
5. `05-promotions.md` (priority 4)
6. `06-sales.md` (priority 4)
7. `07-owner-dashboard.md` (cross-module)

Shared rules: `roles.md` (permissions) and `reports.md` (every report leads with charts: layout, chart forms, drill-down, money, provisional values, permissions, accessibility).
