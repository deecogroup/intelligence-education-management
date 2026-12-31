# Visual guide

**Clickable demo: <https://deecogroup.github.io/intelligence-education-management/>** (goes live once the repository owner enables GitHub Pages and sets `DEMO_PAGES=on`, see below). Click through the real screens as the owner, a teacher and a parent, with sample data. Saving, sign-in and downloads do not work in the demo.

What the app looks like, without running it. Each screen is shown at 1280 px (desktop, left) and 375 px (phone, right). For tokens, components and rules, see the text guide [`docs/content/design-system.md`](../content/design-system.md); the live component page is `/design-system` in the running app. Reports follow the analytics dashboard pattern in [`report-dashboards.md`](report-dashboards.md) (sample at the bottom of `/design-system`).

All people, centers and numbers in these images are generated sample data from `pnpm db:seed` (names end in "(Mẫu)", phone numbers use the fake `0100 xxx xxx` range). Tall pages are cut at a fixed height.

## Clickable demo

The demo is a static snapshot of the seeded app (decision record [0015](../decisions/0015-design-prototype.md)). The workflow `.github/workflows/demo.yml` ("Design demo (GitHub Pages)") rebuilds it on every push to `main`: it seeds a throwaway database, builds and starts the real app, signs in as the seed owner, teacher and a parent, saves the rendered screens, scans the result for anything that must not be public, smoke-tests it and publishes it.

- **Clickable:** every link between captured screens (sidebar, bottom navigation, lists to detail pages, tabs, report drill-downs); menus, dialogs, the phone menu and the branch switcher open.
- **Not working, by design:** saving (a notice "Đây là bản xem thử" appears), sign-in and sign-out, filters and `?week=`-style variants (the default view shows, except the listed query screens below), downloads and exports. Screens that are not captured open a demo "not available" page with a way back.
- **Query screens:** a tab or filter that differs only by its query string is captured as its own page when it is listed in `QUERY_VARIANTS` in `scripts/design/demo-routes.mts` (class tabs "Danh sách chờ" and "Lên trình độ", the class list filter "Cần đề xuất lớp kế tiếp"). It is saved at `<path>/<slug>` (for example `/staff/classes/<id>/tab-next-level`); links to it are rewritten in the saved pages and by the demo script, so a click opens it. To add one, add a row and make sure the seed has data for it.
- **Demo-only data:** `scripts/design/demo-next-level.mts` (a workflow step before the crawl, throwaway database only, refuses a non-local database) names a next course on the renewal rules and raises the lead days so a class is due for a next-level proposal. The shared seed and the tests are not touched. Run it locally after `pnpm db:seed` before `pnpm demo:build` to see the same.
- **Design-only screens (proposals, not in the app yet):** `scripts/design/demo-consent.mts` writes static pages for "Rút lại đồng ý" (#175, ADR 0010 section 5) under `/design/175/` and `build-demo.mts` adds them to the site; the landing page links to them and each page has a menu of the others. They are listed in `DESIGN_ONLY_PAGES` in `scripts/design/demo-routes.mts`, use only fake names ("(Mẫu)") and are removed when the real screens ship. The Vietnamese text is in one table (`COPY`) at the top of the script, which moves to `messages/vi.json` when the screens are built.
- **Design pages, #172 "Thông tin thêm của học viên" (approved by the owner; the real screens are built behind `FEATURE_STUDENT_FIELDS`):** `scripts/design/demo-student-fields.mts` writes static pages under `/design/172/` (fake names "(Mẫu)" only): Settings → "Thông tin thêm của học viên" (list with reorder, add and edit dialogs, "Gỡ trường" with its keeps-values explanation, "Trường đã gỡ" with "Dùng lại trường"), "Thông tin thêm" on the student form and profile, the import mapping and check with custom fields, the teacher roster (phone) and the HR attendance list showing only fields marked visible to them. Listed in `DESIGN_ONLY_PAGES`; the Vietnamese text is in one table (`COPY`); the real screens read the same words from `messages/vi.json`. Screenshots of these pages at 375 px and 1280 px: `docs/design/previews/172/`; of the real screens (e2e, seed data): `docs/design/previews/172-real/` (Settings list, edit dialog and remove dialog, student form and profile, import mapping, teacher attendance sheet, HR attendance list).
- **Design pages, #185 "Truy cập hỗ trợ" (platform support access, ADR 0027 §12; approved; the owner's screens and the support staff screens are built):** `scripts/design/demo-support-access.mts` writes static pages under `/design/185/` (fake data only, no form, no script): the support staff screens (sign-in with its error and too-many-attempts notices, first-time setup, find a center and my requests, request form, opening an approved visit, the three read-only views, visit over) and the center owner's screens (notification, approve or decline, "Hủy duyệt" before the visit is opened, Settings → Truy cập hỗ trợ with "Kết thúc ngay" and history, audit log). Each page has a menu of the others; they are listed in `DESIGN_ONLY_PAGES`. Look at them at 375 px and 1280 px. The Vietnamese text is the `COPY` table, which moves to `messages/vi.json` when the screens are built.
- **Zalo linking, #137 (`FEATURE_ZALO_LINKING`):** the real card on an enrolment, the parent badge and menu on a student and the page `/zalo` are crawled (the seed links one parent, so a linked and a not-linked family both show). The QR dialog makes a code when it opens, so its states are design pages under `/design/137/` written by `scripts/design/demo-zalo-linking.mts`, with the words from `messages/vi.json` and a fake code.
- **Design pages, #138 AI lesson summary (proposal for the owner; the real teacher screen is not changed until approved):** `scripts/design/demo-lesson-summary.mts` writes static pages under `/design/138/` (phone-first, fake lesson, no form, no script): `button` ("Viết tóm tắt" next to the teacher note), `writing`, `draft` ("Dùng bản này" puts the text in the note, nothing is saved until "Lưu báo cáo"; "Bỏ bản này"; editable), `names-removed`, `error` (report still saves), `topic-required` and `off` (button hidden). **#704 wording (owner approved, now in the real app):** `wording-704` shows before/after for three wording changes (neutral "Tính năng viết tóm tắt đang tắt…" when the feature is off at save and in the API; replace dialog "Thay bản tóm tắt hiện tại?"; hint "Bản này do AI viết…" instead of "máy"); the pages `off`, `draft`, `names-removed` and `replace-confirm` show the new text without a before/after note.  Wording is the approved text now in `messages/vi.json` (the #704 before/after stays only on `wording-704`). Screenshots at 375 px and 1280 px are in the PR.
  - **#699 follow-up (approved; the real portal lesson and attendance pages now show the label):** the same menu has `parent-ai` (the small label under the teacher note when a note was written with AI help; wording option A), `parent-manual` (no label), `parent-wording` (options A and B), and the teacher phone fixes `scroll-draft`, `scroll-error`, `focus-after` and `replace-confirm` ("Thay bản tóm tắt hiện tại?") and `save-confirm` ("Còn một bản tóm tắt chưa dùng").
- **Owner approvals ("Cần duyệt", #163, #497):** the real screens `/staff/approvals/m` and `/staff/approvals/m/:type/:id` now show every kind (discount, refund, pay statement, commission statement, promotion draft). `scripts/design/demo-owner-approvals.mts` (workflow step after the manual discounts, throwaway database only, refuses a non-localhost database, safe to run again) adds a waiting refund, puts the seed's second payroll period in review, adds a draft commission statement of a past month and relies on the seed's draft promotion. The old design-only pages under `/design/163/` are retired; `/design/163/inbox` redirects to the real list. The decision dialogs (amount, note, refund method) are not routes, so PR screenshots show them.
- **Demo-only data, #157:** `scripts/design/demo-owner-overview.mts` (a workflow step before the crawl, throwaway database only, refuses a non-local database, safe to run again) adds a year of fake students, renewals that ended renewed, lost or open, leavers with reasons, leads by source, monthly targets and payments, so the owner's "Học viên và tăng trưởng" screen has history in the demo. The shared seed and the tests are not touched.
- **Design pages, #162 "Báo cáo tuần" (weekly owner summary by email, `FEATURE_WEEKLY_SUMMARY`, stays off until the owner approves):** `scripts/design/demo-weekly-summary.mts` writes static pages under `/design/162/`: `settings` and `settings-off` (Settings → Báo cáo tuần: on or off, weekday, time, channel "Email"), `email` (the whole email) and `email-short` (without the alerts and approvals sections, as when those features are off). Responsive; look at them at 375 px and 1280 px. Fake data only; the email text is checked against the real renderer by `scripts/design/demo-weekly-summary.test.mts`.
- **Design pages, #161 "Cảnh báo" (owner alerts, `FEATURE_OWNER_ALERTS`):** `scripts/design/demo-owner-alerts.mts` writes static pages under `/design/161/` (same pattern as #163): `settings` and `settings-error` (Settings → Cảnh báo: six alerts with their thresholds and "Kế toán xem được cảnh báo"), `overview`, `overview-manager` and `overview-none` (the alert panel at the top of the owner overview for the owner, a branch manager and with nothing open), and `bell` (the alert items in the bell list). All responsive; look at them at 375 px and 1280 px. The real screens behind the flag are captured by the crawl too (the seed opens a class-under-minimum alert per branch and an approvals-waiting alert). Fake data only; the Vietnamese text is the `COPY` table, which mirrors `messages/vi.json`.
- **Design pages, #159 "Chi phí và lãi gộp" (known costs and teaching margin, ADR 0024; the real screen is built: `/staff/overview/costs`):** `scripts/design/demo-costs-margin.mts` writes static pages under `/design/159/` (same pattern as #161): `owner` (all branches, finished month, folded table open), `provisional` ("Tạm tính" and "Chưa trừ"), `branch` (one branch chosen), `negative` (margin "Âm"), `notes` (messages without a cost, gifts without a value, enrolments without a price), `empty`, `manager` (branch manager, setting on), `refused` (role the setting leaves out: tab hidden, forbidden state) and `settings` (Settings → Center rules, "Ai xem chi phí và lãi gộp giảng dạy"). All figures come from one small fake model, so courses plus "Chưa tách theo khóa học" equal the branch (checked by `demo-costs-margin.test.mts`). Look at them at 375 px and 1280 px. The Vietnamese text is the `COPY` table, which moves to `messages/vi.json` when the screen is built.
- **Design pages, #642 (trend chart that draws negative values below zero) and #643 (overview section tabs visible at 375 px); approved and built:** `scripts/design/demo-trend-tabs.mts` writes static before/after pages under `/design/642/` (`negative`: one month of negative margin, axis with round ticks below zero, a visible zero line, soft area filled to the zero line; `positive`: all values from zero up, drawn exactly as today) and `/design/643/` (`last`: the last section is open, the strip scrolled so it is fully visible, its neighbour peeking out, scroll shadow on the side that still has tabs; `first`: the first section open, no shadow on the left). The real components (`src/components/charts/trend-line.tsx`, `src/app/staff/overview/overview-tabs.tsx` with its small client part `overview-tabs-reveal.tsx`) now do the same; the axis rule is `signedAxis` in `src/components/charts/scale.ts` (the demo's `scaleAfter`) and is covered by `demo-trend-tabs.test.mts`. Look at them at 375 px and 1280 px. Screenshots: branch `screenshots/642-643`.
- **Data export demo row:** `scripts/design/demo-data-export.mts` (workflow step, throwaway database only) adds one ready export next to the seed's failed one, so Settings → Data export (`/staff/settings/data-export`) shows a "Sẵn sàng" row. The download button and the request button do nothing in the static demo, by design.
- **Real-screen captures, #651 (e2e, seed data):** `docs/design/previews/651-real/` (merge compare: before, with the note under "Thông tin thêm", and with identical extra fields) at 375 px and 1280 px, written by `SHOTS_DIR=<dir> pnpm test:e2e tests/e2e/record-merge.spec.ts`.
- **Real-screen captures, #553 (e2e, seed data):** `docs/design/previews/553-real/` (calendar all-day block, neutral "Bận", shared make-up list, class capacity warning) at 375 px and 1280 px.
- **Real-screen captures, #177 (e2e, seed data):** `docs/design/previews/177-real/` (import of teachers, rooms and classes: HR's one kind, the teacher match choices, an unreadable schedule fixed by hand, the confirm step with the reason for clashes, an undo refused with the room named, the teacher form with phone and email) at 375 px and 1280 px, written by `SHOTS_DIR=<dir> pnpm test:e2e tests/e2e/schedule-import.spec.ts`. The real first step is crawled at `/staff/students/import`; the later steps stay as the illustration pages under `/design/177/`.
- **Which screens:** the allow-list is `scripts/design/demo-routes.mts`. A new screen appears once a link reaches it from a seed page and it has seed data; excluded on purpose: dev tools, API and downloads, signed links, audit log, security and account screens, the import wizard's later steps (they need an uploaded file).
- **Safety:** only `pnpm db:seed` data, no secrets in the workflow, no cookies stored. The build fails if the site contains a session cookie, the seed password, a one-time code, an environment value, an e-mail address outside `*.example`, a phone number outside the fake `0100` range or a form pointing off-site. If the smoke test fails with scripts on, the site is rebuilt as plain HTML (links only) and the job logs a warning.
- **Preview a branch before it merges (#392, #403):** run the workflow by hand on the branch: GitHub > Actions > "Design demo (GitHub Pages)" > Run workflow > pick the branch, or `gh api -X POST repos/<owner>/<repo>/actions/workflows/demo.yml/dispatches -f ref=<branch>`. It builds, scans and smoke-tests that branch like main (with the base path `/<repo>/preview/<slug>`, so every link stays inside the preview) and publishes it at `https://<owner>.github.io/<repo>/preview/<slug>/`. The slug is the branch name in lower case with anything other than letters and digits turned into `-` (`ux/382-menu` becomes `ux-382-menu`, at most 60 characters). The run summary prints the address. Main stays at the root; a preview never touches main or other previews, and a merge to `main` does not remove them. On every deploy (main or preview), previews of branches without an open pull request (merged, closed, deleted, or not yet opened as a PR) are removed to keep the site small (#423), so open the PR first and then start the preview; if the PR list cannot be read, nothing is removed. The Pages deploy step gives up after 10 minutes (a fixed limit of `actions/deploy-pages`), so the site must stay small. Previews built before demo format 2 (no `demo-format.json` marker, written by `build-demo.mts`; #432) are removed on the next deploy because they were too large: start the workflow on that branch again to rebuild it. The run summary lists the site size and each preview size. Starting the same branch again replaces its preview. Pull-request runs never publish and get no write token. A page missing inside a preview shows the root "not in the demo" page (Pages serves one 404 for the whole site). **How it works:** Pages publishes one artifact, so each deploy takes the whole site from the orphan branch `demo-site` (one generated commit, overwritten on every deploy; never edit or merge it), replaces its part, saves it again and publishes the lot. Deploys run one at a time; if three queue up GitHub cancels the oldest waiting one, so run it again. **A failed deploy (#419):** the Pages artifact is named `github-pages-<attempt>`, so "Re-run failed jobs" on the run works (it uploads a fresh artifact), and the deploy step is retried once automatically after a transient failure. If both tries fail (for example the 10-minute timeout), use "Re-run failed jobs" once, and only on the latest run of that branch (re-running an older failed main run would put the older build back at the site root); if it still fails, start the workflow again on the branch (Run workflow). **Owner, once:** Settings > Environments > github-pages > Deployment branches and tags > add a rule `*/*` (branches such as `ux/382-...`; `main` is already allowed). Without it the deploy job of a preview run is rejected. If branch protection or a ruleset covers all branches, exclude `demo-site` (the workflow token pushes to it). The branch must contain this workflow (rebase on `main`); on an older branch the run builds but skips the deploy job.
- **Switching it on (repository owner, once):** Settings > Pages > Source: GitHub Actions, then add the repository variable `DEMO_PAGES` with value `on`. Until then the workflow builds, scans and uploads the site as an artifact and skips the deploy job.

Build it locally (same prerequisites as "Refresh the images"; the app must be built **and** crawled with the same base path):

```bash
export DEMO_BASE_PATH=/intelligence-education-management     # the Pages project path
pnpm db:migrate && pnpm db:seed
pnpm build                                                    # reads DEMO_BASE_PATH (build-time only)
set -a; . ./.env.local; set +a
PORT=3000 APP_ROOT_DOMAIN=localhost:3000 TRUSTED_PROXY_HOPS=1 DEPLOY_ENV=test OTP_CHANNEL=fake \
  AUTH_EMAIL_HMAC_KEY=local-capture-only-email-hmac-key-not-secret FILE_STORAGE_DIR=/tmp/iem-capture-files \
  FEATURE_IMPORT_WIZARD=on FEATURE_PORTAL_CONSENT=on FEATURE_SESSION_CHANGES=on FEATURE_STUDENT_MOVE=on FEATURE_WAITING_LISTS=on FEATURE_NEXT_LEVEL=on FEATURE_MAKEUP_SCHEDULING=on FEATURE_PLACEMENT_TESTS=on FEATURE_VOUCHERS=on FEATURE_TEACHER_AVAILABILITY=on FEATURE_LEAVE_REQUESTS=on FEATURE_SUBSTITUTES=on FEATURE_CLOSURE_REPLAN=on FEATURE_WEEKLY_CALENDAR=on pnpm start &
pnpm demo:build              # crawl, assemble ./demo-site, safety scan (about 2 minutes)
pnpm demo:check              # smoke test from a plain file server at http://localhost:4173$DEMO_BASE_PATH/
# Fallback build without scripts, from the same crawl:  pnpm demo:build --no-js && pnpm demo:check --no-js
# Re-assemble without crawling again:                   pnpm demo:build --reuse
```

`demo-site/` and `.demo-work/` are generated and git-ignored; never commit them. Before publishing a change to the crawl or the routes, open a few generated pages and check they show only generated sample data (names end in "(Mẫu)").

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
  FEATURE_IMPORT_WIZARD=on FEATURE_PORTAL_CONSENT=on FEATURE_SESSION_CHANGES=on FEATURE_STUDENT_MOVE=on FEATURE_WAITING_LISTS=on FEATURE_NEXT_LEVEL=on FEATURE_MAKEUP_SCHEDULING=on FEATURE_PLACEMENT_TESTS=on FEATURE_VOUCHERS=on FEATURE_TEACHER_AVAILABILITY=on FEATURE_LEAVE_REQUESTS=on FEATURE_SUBSTITUTES=on FEATURE_CLOSURE_REPLAN=on FEATURE_WEEKLY_CALENDAR=on FEATURE_ZALO_LINKING=on FEATURE_ABSENCE_MESSAGES=on pnpm start &
# In another terminal (same .env.local):
NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-absence-review.mts   # rows for the absence queue
pnpm exec tsx --env-file-if-exists=.env.local scripts/design/capture-screens.mts   # all screens
#   (the owner teaching screen needs fake history and Zalo links first: demo-owner-overview.mts, then demo-zalo-portal.mts,
#    each as NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/<file>)
#   (the usage screen needs counts: seed, then run the usage job for the last 12 months)
#   add --only=public | owner | sales-dashboard | teacher | leave | closure | calendar | absences | portal for one group
python3 scripts/design/compress-png.py   # or: pngquant --force --ext .png docs/design/screens/*.png
```

Notes:

- The script signs in as the seed owner, the seed teacher and a seed parent (a one-time code read from the fake dev outbox; nothing is sent). It writes `docs/design/screens/<screen>-desktop.png` and `-phone.png`.
- The closure flow (`--only=closure`, needs `FEATURE_CLOSURE_REPLAN=on FEATURE_WEEKLY_CALENDAR=on`) adds one closure at the turn of the year and leaves its move for later (each run adds one closure; reseed to start over).
- It moves one seed session of class TN1-A to today in the local database, so the teacher's Today screen has content. The leave flow (`--only=leave`) also has the seed teacher request leave for next week and approves the branch 1 part, so the cover list and the substitute picker have rows (each run adds one request; reseed to start over). It refuses a database that is not on localhost.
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

## Platform support host (#185)

`admin.<domain>`, for platform support staff only, behind `FEATURE_SUPPORT_ACCESS`. Not part of the clickable demo or `capture-screens.mts`: these are copies of captures from a local end-to-end run with fake accounts (the setup keys shown belong to throwaway test accounts).

**Sign-in: email, password and code in one form.**

<table>
<tr>
<td valign="top"><img src="screens/support-sign-in-desktop.png" width="640" alt="Support sign-in at 1280 px"></td>
<td valign="top"><img src="screens/support-sign-in-phone.png" width="240" alt="Support sign-in at 375 px"></td>
</tr>
</table>

**One answer for every failed sign-in.**

<table>
<tr>
<td valign="top"><img src="screens/support-sign-in-error-desktop.png" width="640" alt="Support sign-in error at 1280 px"></td>
<td valign="top"><img src="screens/support-sign-in-error-phone.png" width="240" alt="Support sign-in error at 375 px"></td>
</tr>
</table>

**Too many attempts.**

<table>
<tr>
<td valign="top"><img src="screens/support-sign-in-locked-desktop.png" width="640" alt="Support sign-in, too many attempts at 1280 px"></td>
<td valign="top"><img src="screens/support-sign-in-locked-phone.png" width="240" alt="Support sign-in, too many attempts at 375 px"></td>
</tr>
</table>

**First-time setup from the one-time link.**

<table>
<tr>
<td valign="top"><img src="screens/support-setup-desktop.png" width="640" alt="Support account setup at 1280 px"></td>
<td valign="top"><img src="screens/support-setup-phone.png" width="240" alt="Support account setup at 375 px"></td>
</tr>
</table>

**Setup with a wrong code: the same key stays.**

<table>
<tr>
<td valign="top"><img src="screens/support-setup-code-error-desktop.png" width="640" alt="Support setup, wrong code at 1280 px"></td>
<td valign="top"><img src="screens/support-setup-code-error-phone.png" width="240" alt="Support setup, wrong code at 375 px"></td>
</tr>
</table>

**A used or expired setup link.**

<table>
<tr>
<td valign="top"><img src="screens/support-setup-expired-desktop.png" width="640" alt="Support setup, expired link at 1280 px"></td>
<td valign="top"><img src="screens/support-setup-expired-phone.png" width="240" alt="Support setup, expired link at 375 px"></td>
</tr>
</table>

**Home page after sign-in.**

<table>
<tr>
<td valign="top"><img src="screens/support-home-desktop.png" width="640" alt="Support home page at 1280 px"></td>
<td valign="top"><img src="screens/support-home-phone.png" width="240" alt="Support home page at 375 px"></td>
</tr>
</table>

### Center owner's screens

`/staff/settings/support-access`, the notification and the audit log (#185, ADR 0027 §13 PR 7). Captured by `tests/e2e/support-access-owner.spec.ts` with `SHOTS_DIR` set.

#### Settings, support access: no request yet

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-access-empty-desktop.png" width="640" alt="Settings, support access: no request yet at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-access-empty-phone.png" width="240" alt="Settings, support access: no request yet at 375 px"></td>
</tr>
</table>

#### The owner's notification

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-notifications-desktop.png" width="640" alt="The owner's notification at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-notifications-phone.png" width="240" alt="The owner's notification at 375 px"></td>
</tr>
</table>

#### Approve or decline a request

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-request-desktop.png" width="640" alt="Approve or decline a request at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-request-phone.png" width="240" alt="Approve or decline a request at 375 px"></td>
</tr>
</table>

#### Approved, not opened: cancel the approval

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-approved-desktop.png" width="640" alt="Approved, not opened: cancel the approval at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-approved-phone.png" width="240" alt="Approved, not opened: cancel the approval at 375 px"></td>
</tr>
</table>

#### An open visit

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-access-open-desktop.png" width="640" alt="An open visit at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-access-open-phone.png" width="240" alt="An open visit at 375 px"></td>
</tr>
</table>

#### Confirming End now

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-access-end-desktop.png" width="640" alt="Confirming End now at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-access-end-phone.png" width="240" alt="Confirming End now at 375 px"></td>
</tr>
</table>

#### History after the visit

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-access-history-desktop.png" width="640" alt="History after the visit at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-access-history-phone.png" width="240" alt="History after the visit at 375 px"></td>
</tr>
</table>

#### Refusal for staff who are not the owner

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-access-refused-desktop.png" width="640" alt="Refusal for staff who are not the owner at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-access-refused-phone.png" width="240" alt="Refusal for staff who are not the owner at 375 px"></td>
</tr>
</table>

#### Audit log with support entries

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-owner-audit-log-desktop.png" width="640" alt="Audit log with support entries at 1280 px"></td>
<td valign="top"><img src="screens/support-owner-audit-log-phone.png" width="240" alt="Audit log with support entries at 375 px"></td>
</tr>
</table>

### Support staff's screens

On the admin host `admin.<domain>` (#185, ADR 0027 §13 PR 8). Captured by `tests/e2e/support-visit.spec.ts` with `SHOTS_DIR` set.

#### Find a center

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-find-desktop.png" width="640" alt="Find a center at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-find-phone.png" width="240" alt="Find a center at 375 px"></td>
</tr>
</table>

#### Request form

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-request-desktop.png" width="640" alt="Request form at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-request-phone.png" width="240" alt="Request form at 375 px"></td>
</tr>
</table>

#### My requests

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-home-desktop.png" width="640" alt="My requests at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-home-phone.png" width="240" alt="My requests at 375 px"></td>
</tr>
</table>

#### Open an approved visit

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-open-desktop.png" width="640" alt="Open an approved visit at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-open-phone.png" width="240" alt="Open an approved visit at 375 px"></td>
</tr>
</table>

#### Overview during a visit

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-overview-desktop.png" width="640" alt="Overview during a visit at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-overview-phone.png" width="240" alt="Overview during a visit at 375 px"></td>
</tr>
</table>

#### Message delivery

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-delivery-desktop.png" width="640" alt="Message delivery at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-delivery-phone.png" width="240" alt="Message delivery at 375 px"></td>
</tr>
</table>

#### Imports

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-imports-desktop.png" width="640" alt="Imports at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-imports-phone.png" width="240" alt="Imports at 375 px"></td>
</tr>
</table>

#### Ended by the center's owner

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-ended-by-owner-desktop.png" width="640" alt="Ended by the center's owner at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-ended-by-owner-phone.png" width="240" alt="Ended by the center's owner at 375 px"></td>
</tr>
</table>

#### Ended by support

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-ended-desktop.png" width="640" alt="Ended by support at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-ended-phone.png" width="240" alt="Ended by support at 375 px"></td>
</tr>
</table>

#### Time is up

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-expired-desktop.png" width="640" alt="Time is up at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-expired-phone.png" width="240" alt="Time is up at 375 px"></td>
</tr>
</table>

#### Approved, never opened

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-never-opened-desktop.png" width="640" alt="Approved, never opened at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-never-opened-phone.png" width="240" alt="Approved, never opened at 375 px"></td>
</tr>
</table>

#### Declined

<table>
<tr><th>1280 px</th><th>375 px</th></tr>
<tr>
<td valign="top"><img src="screens/support-visit-declined-desktop.png" width="640" alt="Declined at 1280 px"></td>
<td valign="top"><img src="screens/support-visit-declined-phone.png" width="240" alt="Declined at 375 px"></td>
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

**Holiday calendar: a closure with sessions still to move shows "n buổi cần dời" and a "Dời buổi học" button.**

<table>
<tr>
<td valign="top"><img src="screens/staff-holidays-desktop.png" width="640" alt="Holiday calendar at 1280 px"></td>
<td valign="top"><img src="screens/staff-holidays-phone.png" width="240" alt="Holiday calendar at 375 px"></td>
</tr>
</table>

**Weekly calendar (#140, `/staff/schedule`): one branch and week by Phòng học, Giáo viên or Lớp học; a teacher's time at another branch shows only as "Bận"; an approved leave at this branch shows as "Nghỉ" (no reason; only people who can read leave see it); at 375 px a day-by-day list replaces the grid. The image shows the teacher view of the week of a sample leave (run `--only=leave` before `--only=calendar`).**

<table>
<tr>
<td valign="top"><img src="screens/staff-weekly-calendar-desktop.png" width="640" alt="Weekly calendar at 1280 px"></td>
<td valign="top"><img src="screens/staff-weekly-calendar-phone.png" width="240" alt="Weekly calendar at 375 px"></td>
</tr>
</table>

**Move-sessions preview: the sessions on the closure, where each one goes, the new end date of each class and any clash, before anything is changed.**

<table>
<tr>
<td valign="top"><img src="screens/staff-holiday-impact-desktop.png" width="640" alt="Move-sessions preview at 1280 px"></td>
<td valign="top"><img src="screens/staff-holiday-impact-phone.png" width="240" alt="Move-sessions preview at 375 px"></td>
</tr>
</table>

**Tuition ledger: amounts due, paid and overdue per enrolment.**

<table>
<tr>
<td valign="top"><img src="screens/staff-tuition-ledger-desktop.png" width="640" alt="Tuition ledger at 1280 px"></td>
<td valign="top"><img src="screens/staff-tuition-ledger-phone.png" width="240" alt="Tuition ledger at 375 px"></td>
</tr>
</table>

**Leave inbox: teachers' leave requests for the branch, one card per branch part; a manager opens a part to approve or decline.**

<table>
<tr>
<td valign="top"><img src="screens/staff-leave-inbox-desktop.png" width="640" alt="Leave inbox at 1280 px"></td>
<td valign="top"><img src="screens/staff-leave-inbox-phone.png" width="240" alt="Leave inbox at 375 px"></td>
</tr>
</table>

**Sessions that need a substitute, from approved leave in the next 28 days.**

<table>
<tr>
<td valign="top"><img src="screens/staff-leave-cover-desktop.png" width="640" alt="Cover list at 1280 px"></td>
<td valign="top"><img src="screens/staff-leave-cover-phone.png" width="240" alt="Cover list at 375 px"></td>
</tr>
</table>

**Choose a substitute teacher for one session: suggested teachers first, then the others with the reason they are not suggested.** Reached from "Chọn giáo viên dạy thay" on each row of the list above (behind `FEATURE_SUBSTITUTES`).

<table>
<tr>
<td valign="top"><img src="screens/staff-leave-picker-desktop.png" width="640" alt="Substitute picker at 1280 px"></td>
<td valign="top"><img src="screens/staff-leave-picker-phone.png" width="240" alt="Substitute picker at 375 px"></td>
</tr>
</table>

**Absence review queue (#134, `/staff/absences/review`, behind `FEATURE_ABSENCE_MESSAGES`): parents' messages the system could not record, longest waiting first; table on desktop, cards on a phone.**

<table>
<tr>
<td valign="top"><img src="screens/staff-absence-queue-desktop.png" width="640" alt="Absence review queue at 1280 px"></td>
<td valign="top"><img src="screens/staff-absence-queue-phone.png" width="240" alt="Absence review queue at 375 px"></td>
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

**Active students per month (Settings, owner only): total with change, 12-month chart per branch (patterns and labels, current month dashed), table folded below.**

<table>
<tr>
<td valign="top"><img src="screens/settings-usage-desktop.png" width="640" alt="Active students per month at 1280 px"></td>
<td valign="top"><img src="screens/settings-usage-phone.png" width="240" alt="Active students per month at 375 px"></td>
</tr>
</table>

**Business performance, money (owner menu "Hiệu quả kinh doanh"): seven figure cards with change against last month and last year, 12-month charts (patterns and labels, current month dashed and marked "Tạm tính"), overdue by age, branch comparison, table folded below.**

<table>
<tr>
<td valign="top"><img src="screens/owner-overview-money-desktop.png" width="640" alt="Owner money overview at 1280 px"></td>
<td valign="top"><img src="screens/owner-overview-money-phone.png" width="240" alt="Owner money overview at 375 px"></td>
</tr>
</table>

**Business performance, students and growth (second tab of "Hiệu quả kinh doanh"): seven student tiles (đang học, ghi danh mới, gia hạn, ngừng học, tỷ lệ gia hạn, thời gian học, doanh thu / học viên) and three growth tiles (học viên tiềm năng, chuyển đổi, tiến độ chỉ tiêu), each with change against last month and last year; 12-month trend with three line styles, leavers by reason, branch comparison, leads and conversion by source, sales against target per branch; every tile and bar opens its list; table folded below.**

<table>
<tr>
<td valign="top"><img src="screens/owner-overview-students-desktop.png" width="640" alt="Owner students and growth overview at 1280 px"></td>
<td valign="top"><img src="screens/owner-overview-students-phone.png" width="240" alt="Owner students and growth overview at 375 px"></td>
</tr>
</table>

**Business performance, teaching and parents (third tab of "Hiệu quả kinh doanh", #158): eight teaching tiles (tỷ lệ lấp đầy, tỷ lệ sử dụng phòng, tỷ lệ chuyên cần, buổi học bị hủy, buổi học có giáo viên dạy thay, báo cáo buổi học trong ngày, lượt học bù chưa dùng và hết hạn) and three parent tiles (tài khoản đã đăng nhập cổng thông tin, đã có xác nhận đồng ý, gia đình đã liên kết Zalo). Each tile has a change against last month and last year, except the Zalo one, which is as of today and has none; rate bars per branch, 12-month trends of cancelled and substituted sessions and of make-up credits, branch comparison; every tile and bar opens its list; table folded below.**

<table>
<tr>
<td valign="top"><img src="screens/owner-overview-teaching-desktop.png" width="640" alt="Owner teaching and parents overview at 1280 px"></td>
<td valign="top"><img src="screens/owner-overview-teaching-phone.png" width="240" alt="Owner teaching and parents overview at 375 px"></td>
</tr>
</table>

**Costs and teaching margin ("Chi phí và lãi gộp", #159): five tiles, margin trend, costs, branch and course ranking, reference figures, folded table. Owner only by default.**

<table>
<tr>
<td valign="top"><img src="screens/owner-overview-costs-desktop.png" width="640" alt="Owner costs and margin overview at 1280 px"></td>
<td valign="top"><img src="screens/owner-overview-costs-phone.png" width="240" alt="Owner costs and margin overview at 375 px"></td>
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

**Weekly availability of the teacher, per branch.**

<table>
<tr>
<td valign="top"><img src="screens/teacher-availability-desktop.png" width="640" alt="Teacher availability at 1280 px"></td>
<td valign="top"><img src="screens/teacher-availability-phone.png" width="240" alt="Teacher availability at 375 px"></td>
</tr>
</table>

## Parent and student portal (phone first)

Child switcher (when a family has more than one child), bottom navigation, built for Zalo's in-app browser. The desktop and phone images may show different sample families.

**Home: summary cards (next session, newest lesson report, homework due this week, make-up credits, balance where allowed) and the five-entry bottom bar.**

<table>
<tr>
<td valign="top"><img src="screens/portal-home-desktop.png" width="640" alt="Portal home at 1280 px"></td>
<td valign="top"><img src="screens/portal-home-phone.png" width="240" alt="Portal home at 375 px"></td>
</tr>
</table>

**Lịch học: classes and upcoming sessions.**

<table>
<tr>
<td valign="top"><img src="screens/portal-schedule-desktop.png" width="640" alt="Portal schedule at 1280 px"></td>
<td valign="top"><img src="screens/portal-schedule-phone.png" width="240" alt="Portal schedule at 375 px"></td>
</tr>
</table>

**Thêm: absence report, attendance, results, syllabus and sign out.**

<table>
<tr>
<td valign="top"><img src="screens/portal-more-desktop.png" width="640" alt="Portal more at 1280 px"></td>
<td valign="top"><img src="screens/portal-more-phone.png" width="240" alt="Portal more at 375 px"></td>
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

**Results: class test scores, level and teacher comment (Bài học, third tab).**

<table>
<tr>
<td valign="top"><img src="screens/portal-results-desktop.png" width="640" alt="Portal results at 1280 px"></td>
<td valign="top"><img src="screens/portal-results-phone.png" width="240" alt="Portal results at 375 px"></td>
</tr>
</table>

**Tuition (Học phí, fifth tab): agreed price, paid, balance, instalments, payment history and receipt download.**

<table>
<tr>
<td valign="top"><img src="screens/portal-payments-desktop.png" width="640" alt="Portal tuition at 1280 px"></td>
<td valign="top"><img src="screens/portal-payments-phone.png" width="240" alt="Portal tuition at 375 px"></td>
</tr>
</table>

