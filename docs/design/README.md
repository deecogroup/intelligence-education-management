# Visual guide

What the app looks like, without running it. Each screen is shown at 1280 px (desktop, left) and 375 px (phone, right). For tokens, components and rules, see the text guide [`docs/content/design-system.md`](../content/design-system.md); the live component page is `/design-system` in the running app.

All people, centers and numbers in these images are generated sample data from `pnpm db:seed` (names end in "(Mẫu)", phone numbers use the fake `0100 xxx xxx` range). Tall pages are cut at a fixed height.

## Refresh the images

Refresh an image when its screen changes substantially (see `CLAUDE.md`). The images come from a locally seeded app and a script, so they stay reproducible.

Prerequisites: Node.js 22, pnpm, PostgreSQL 16 with the roles from `scripts/db/bootstrap.sql`, a Chromium for Playwright (`pnpm exec playwright install chromium`, or point `PLAYWRIGHT_CHROMIUM_PATH` at an installed one), and `.env.local` copied from `.env.example`.

```bash
pnpm install
pnpm db:migrate && pnpm db:seed          # fake data only
pnpm build
# Production build on localhost:3000. All values are local, fake or public:
set -a; . ./.env.local; set +a
PORT=3000 APP_ROOT_DOMAIN=localhost:3000 TRUSTED_PROXY_HOPS=1 DEPLOY_ENV=test OTP_CHANNEL=fake \
  AUTH_EMAIL_HMAC_KEY=local-capture-only-email-hmac-key-not-secret FILE_STORAGE_DIR=/tmp/iem-capture-files \
  FEATURE_IMPORT_WIZARD=on FEATURE_PORTAL_CONSENT=on FEATURE_SESSION_CHANGES=on pnpm start &
# In another terminal (same .env.local):
pnpm exec tsx --env-file-if-exists=.env.local scripts/design/capture-screens.mts   # all screens
#   add --only=public | owner | sales-dashboard | teacher | portal for one group
python3 scripts/design/compress-png.py   # or: pngquant --force --ext .png docs/design/screens/*.png
```

Notes:

- The script signs in as the seed owner, the seed teacher and a seed parent (a one-time code read from the fake dev outbox; nothing is sent). It writes `docs/design/screens/<screen>-desktop.png` and `-phone.png`.
- It moves one seed session of class TN1-A to today in the local database, so the teacher's Today screen has content. It refuses a database that is not on localhost.
- Parents' phones may get only a few codes per 15 minutes; if the portal step fails, wait and run `--only=portal` again.
- **Before committing, open every image and check it shows only generated sample data** (this repository is public): no real center name, logo, price or person.
- Keep the folder lean (about 2 MB now).

## Design system page

Colors per center, buttons, forms, status badges, table, dialog, toast, empty and error states (`/design-system` on the root domain).

**Components on one page, with a default theme and a center theme side by side.**

<table>
<tr>
<td valign="top"><img src="screens/design-system-desktop.png" width="640" alt="Design system page at 1280 px"></td>
<td valign="top"><img src="screens/design-system-phone.png" width="240" alt="Design system page at 375 px"></td>
</tr>
</table>

## Sign-in

**Staff and teacher sign-in on a center subdomain, in the center's colors. Parents and students use a phone number link.**

<table>
<tr>
<td valign="top"><img src="screens/sign-in-desktop.png" width="640" alt="Sign-in at 1280 px"></td>
<td valign="top"><img src="screens/sign-in-phone.png" width="240" alt="Sign-in at 375 px"></td>
</tr>
</table>

## Staff (office), desktop first

Sidebar navigation, branch switcher with "All branches", user menu. On a phone the sidebar becomes a menu.

**Lead pipeline: columns on desktop, one stage per tab on a phone.**

<table>
<tr>
<td valign="top"><img src="screens/staff-leads-desktop.png" width="640" alt="Leads at 1280 px"></td>
<td valign="top"><img src="screens/staff-leads-phone.png" width="240" alt="Leads at 375 px"></td>
</tr>
</table>

**Student list with search and filters: table on desktop, cards on a phone.**

<table>
<tr>
<td valign="top"><img src="screens/staff-students-desktop.png" width="640" alt="Students at 1280 px"></td>
<td valign="top"><img src="screens/staff-students-phone.png" width="240" alt="Students at 375 px"></td>
</tr>
</table>

**Student profile: details, parents, consent, enrolments and the tuition schedule with payments.**

<table>
<tr>
<td valign="top"><img src="screens/staff-student-profile-desktop.png" width="640" alt="Student profile at 1280 px"></td>
<td valign="top"><img src="screens/staff-student-profile-phone.png" width="240" alt="Student profile at 375 px"></td>
</tr>
</table>

**Class list with weekly schedule, teacher, room and capacity.**

<table>
<tr>
<td valign="top"><img src="screens/staff-classes-desktop.png" width="640" alt="Classes at 1280 px"></td>
<td valign="top"><img src="screens/staff-classes-phone.png" width="240" alt="Classes at 375 px"></td>
</tr>
</table>

**Class detail with the weekly calendar and the sessions list.**

<table>
<tr>
<td valign="top"><img src="screens/staff-class-detail-desktop.png" width="640" alt="Class detail at 1280 px"></td>
<td valign="top"><img src="screens/staff-class-detail-phone.png" width="240" alt="Class detail at 375 px"></td>
</tr>
</table>

**Tuition ledger: amounts due, paid and overdue per enrolment.**

<table>
<tr>
<td valign="top"><img src="screens/staff-tuition-ledger-desktop.png" width="640" alt="Tuition ledger at 1280 px"></td>
<td valign="top"><img src="screens/staff-tuition-ledger-phone.png" width="240" alt="Tuition ledger at 375 px"></td>
</tr>
</table>

## Chart-first reports

Reports lead with a summary and a chart; each chart has a table or list alternative and a text legend, so color is never the only signal.

**Earned revenue and outstanding balance: key figures, six-month chart, overdue by age.**

<table>
<tr>
<td valign="top"><img src="screens/report-earned-outstanding-desktop.png" width="640" alt="Earned and outstanding report at 1280 px"></td>
<td valign="top"><img src="screens/report-earned-outstanding-phone.png" width="240" alt="Earned and outstanding report at 375 px"></td>
</tr>
</table>

**Sales dashboard: branch comparison against targets, six-month trend, funnel and sources.**

<table>
<tr>
<td valign="top"><img src="screens/report-sales-dashboard-desktop.png" width="640" alt="Sales dashboard at 1280 px"></td>
<td valign="top"><img src="screens/report-sales-dashboard-phone.png" width="240" alt="Sales dashboard at 375 px"></td>
</tr>
</table>

## Teacher (phone first)

Bottom navigation (Today, Timetable, Reports, Me), one column, large tap targets. The desktop images show the same screens in a wide window.

**Today: the teacher's sessions with room and branch.**

<table>
<tr>
<td valign="top"><img src="screens/teacher-today-desktop.png" width="640" alt="Teacher today at 1280 px"></td>
<td valign="top"><img src="screens/teacher-today-phone.png" width="240" alt="Teacher today at 375 px"></td>
</tr>
</table>

**Weekly timetable, today marked.**

<table>
<tr>
<td valign="top"><img src="screens/teacher-timetable-desktop.png" width="640" alt="Teacher timetable at 1280 px"></td>
<td valign="top"><img src="screens/teacher-timetable-phone.png" width="240" alt="Teacher timetable at 375 px"></td>
</tr>
</table>

**Taking attendance: four large buttons per student and one save button.**

<table>
<tr>
<td valign="top"><img src="screens/teacher-attendance-desktop.png" width="640" alt="Attendance at 1280 px"></td>
<td valign="top"><img src="screens/teacher-attendance-phone.png" width="240" alt="Attendance at 375 px"></td>
</tr>
</table>

## Parent and student portal (phone first)

Child switcher (when a family has more than one child), bottom navigation, built for Zalo's in-app browser. The desktop and phone images may show different sample families.

**Home: current class and upcoming sessions.**

<table>
<tr>
<td valign="top"><img src="screens/portal-home-desktop.png" width="640" alt="Portal home at 1280 px"></td>
<td valign="top"><img src="screens/portal-home-phone.png" width="240" alt="Portal home at 375 px"></td>
</tr>
</table>

**Attendance history and make-up credits.**

<table>
<tr>
<td valign="top"><img src="screens/portal-attendance-desktop.png" width="640" alt="Portal attendance at 1280 px"></td>
<td valign="top"><img src="screens/portal-attendance-phone.png" width="240" alt="Portal attendance at 375 px"></td>
</tr>
</table>

**Lessons taught, with homework and a link to the syllabus.**

<table>
<tr>
<td valign="top"><img src="screens/portal-learning-desktop.png" width="640" alt="Portal learning at 1280 px"></td>
<td valign="top"><img src="screens/portal-learning-phone.png" width="240" alt="Portal learning at 375 px"></td>
</tr>
</table>

