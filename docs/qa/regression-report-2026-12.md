# Regression report before feature freeze (issue #186), December 2026

Run by QA against a **local** build of `main` (rebased on origin/main, 2026-12-23). Staging does not exist yet, so every "on staging" part of the issue is still open (see the last section).

## Environment

- Postgres 16 (local cluster), roles and database from `scripts/db/bootstrap.sql`, then `pnpm db:migrate` and `pnpm db:seed` (fake centers `mau-a`, `mau-b`).
- Node 22, `pnpm build` (production build), app served by Playwright's web server (`pnpm start`) with the same feature flags as CI.
- Playwright 1.65.2 (lockfile and installed package). It expects Chromium revision 1255; the local image has 1243, so the run used the environment override `PLAYWRIGHT_CHROMIUM_PATH` (the config supports it). CI downloads the matching build.
- One run of the whole e2e suite (both projects, 4 workers, no retries, so a flaky test cannot hide behind a retry). CI splits the same list into three shards.

## Results

| Suite | Result |
|---|---|
| Unit (`pnpm test`) | 301 files, 4826 tests passed |
| Database and isolation (`pnpm test:db`) | 261 files, 4354 tests passed (about 10 min) |
| Playwright (375 px "phone" and 1280 px "desktop" projects) | 1664 tests: 1547 passed, 116 skipped by design, 1 failed on the first run |

Skipped tests are the ones marked to run once (desktop project only) or for one width only; one skip depends on the date ("the seeded class has no sessions left ahead"); see the notes below.

### The one failure: flaky test, fixed

`owner-teaching-overview.spec.ts` "no tuition, pay or commission amount appears on the page or the lists" failed once at 1280 px. It has two causes, both in the test (no app bug):

1. **Label clash.** The check looks for "doanh thu" in the page's `main`, and the section tabs inside `main` contain the money tab "Tiền và doanh thu" (added with #158/#160). The tabs are navigation, not figures. The check now reads `main` without the `overview-tabs` element.
2. **No wait for streamed content (the cause of the intermittency).** The page and both lists stream their content behind `<Suspense>`, and the test read `main` straight after `page.goto`. The architect review measured the read right after `goto` as the skeleton ("Đang tải báo cáo…", 17 characters) or empty in 24 of 24 loads, against 5000 to 12000 characters after 2 s. So the test only failed when the content happened to win the race, and mostly passed without checking anything. The earlier "30 of 30 alone" and "16 of 16 repeats" results are therefore **not evidence** and are not relied on here.

Fix (test only): before reading, the test waits for `teaching-cards` on the page and `teaching-list-scope` on both lists. The same missing wait was in `owner-students-overview.spec.ts` ("no commission amount, rate or teacher pay ...", fixed the same way: waits for `students-cards` and `growth-sales`). To prove the checks can fail, a word known to be in the loaded content was added temporarily to each forbidden list ("buổi" for teaching, "học viên" for students): both specs failed with the word reported on the right page, and the change was reverted. With the real words both pass (desktop project, run alone). No app code or screen changed.

Similar negative checks right after `goto` exist elsewhere (for example `message-log.spec.ts` lines 281-284); they are listed for audit in issue #584.

### Other flaky tests seen in this PR's CI run

The local run used no retries and saw no other failure, but CI on this PR showed two more (not caused by this PR's diff):

- `makeup-scheduling.spec.ts:160` (phone): failed on both tries with "the room is already in use at that time". The test picks a room free for the future slot, then moves the booking 40 minutes earlier in the database, where that room can be taken (what is on at that hour depends on the time of day). Issue #582, fixed in this PR: `moveBookingEarlier` in `tests/e2e/db.ts` keeps the room only when it is free for the whole new window and otherwise moves the booking to a free, non-fixture room of the branch. Passes locally at 375 px and 1280 px; the old code also passed locally at 12:55 UTC, so the failure was not reproduced here (the local seed has no session in the way), and the fix is argued from the guard's logic.
- `room-bookings.spec.ts:205` (phone): 30 s timeout waiting for "Sửa hoặc dời", passed on retry. Cause not investigated. Issue #583.

## Acceptance criteria

1. **Every closed story of weeks 2 to 5 has a passing Playwright test: met locally, open for staging.** 100 closed non-infrastructure stories carry a `week-2` to `week-5` label. 92 are named by issue number in an e2e spec. The other 8 map as follows:
   - #27, #28, #30 (import check, import, enrolment import): `import-wizard.spec.ts` (check, commit, enrolments).
   - #124 (earned tuition): `earned-outstanding.spec.ts`, `earned-outstanding-qa.spec.ts`, plus `tests/db/earned-*`.
   - #80, #81, #178 (queue, Zalo adapter, email adapter): no screen; covered by `tests/db/message-queue`, `message-worker`, `staff-message-worker` and the channel tests, and by `fake-outbox.spec.ts`, `message-log.spec.ts` for the visible effect.
   - #129 (homework reminder): no screen of its own; `src/jobs/homework-reminders.test.ts`, `tests/db/homework-reminders*.test.ts`, and the homework card in `portal-home.spec.ts` / `portal-lessons.spec.ts`.
   Every spec runs at both widths. The 100 stories are those labelled `week-2` to `week-5` and not `ux`, `qa`, `platform` or `architecture`; stories with those labels (for example the `ux` issues #82 and #328, which no spec names) are not counted here.
2. **Permission matrix for each role: met locally, with one caveat.** The "no amounts" checks in `owner-teaching-overview` and `owner-students-overview` read the page before its content had loaded until this PR, so they proved nothing before; now fixed (see above). Staff roles (owner, branch manager, accountant, HR, sales, teacher) are walked over every staff and teacher page by `isolation-pages.spec.ts` against `can()`, with exactly one `permission.denied` entry per refused visit. `tests/db/permissions.test.ts` keeps `can()` equal to the database helpers for tuition, teacher pay and commission. Per-feature specs check allowed and denied roles for the three restricted families: tuition and payments (`tuition-ledger`, `record-payment`, `payment-void`, `refund`, `earned-outstanding`), teacher pay (`pay-rates`, `payroll`, `payroll-approve`, `week4-pay-visibility`, `my-pay-trend`, `pay-commission-people`), commission (`commission`, `commission-rules`, `commission-statements`, `sales-targets-access`, `sales-dashboard`). Parent and student: `portal-isolation.spec.ts` (every portal page and route, other family, adult student account, receipts) and `portal-payments.spec.ts` (student with payments shown or hidden by the center).
3. **Isolation on every endpoint: met locally.** `src/app/entry-points.test.ts` (static: every route, page and server action checks the session), `isolation-routes.spec.ts` (every `route.ts` method: 401, foreign ids, branch, replayed cookie), `isolation-pages.spec.ts`, `portal-isolation.spec.ts`, `tests/db/tenancy.test.ts` and `branch-isolation.test.ts` (every table with `tenant_id` or `branch_id`). All passed.
4. **Failures listed as `bug` issues before freeze: met for what was found, not yet green.** The local failure was a test defect, fixed in this branch; no app bug was found. Two more flaky tests seen in CI are filed as `bug` issues #582 and #583, and the audit of similar checks as #584. #582 is fixed in this PR; CI is not green until #583 is dealt with or passes on retry.

## Gaps and notes (not blocking)

- Server actions are covered by the static entry-point test and by the feature specs' denied-role cases, but no HTTP walker calls every action as every role the way `isolation-routes` does for route handlers. The database policies and the entry-point test still protect them. A generic action walker would be a possible later story.
- One e2e skip is date-dependent (a seeded class with no sessions left ahead). It is a silent coverage hole near the end of the seed's horizon; worth replacing with a fixture that creates its own sessions.
- `isolation-pages.spec.ts` takes about 6 minutes per project, the longest file; consider splitting it if the CI shard time grows.
- The Playwright version (1.65.2) wants Chromium 1255; the local image has 1243; `PLAYWRIGHT_CHROMIUM_PATH` avoids the problem.
- The weekly dependency audit was run by hand once for this report and reported 1 moderate advisory (esbuild <= 0.24.2, in dev tooling only, not in the shipped app).

## What waits on staging

- Running the suite against the deployed staging environment (AC1 to AC3 wording "on staging"), including real subdomains and TLS instead of `<slug>.localhost`.
- The nightly regression run and its failure-to-issue reporting (needs the staging URL and credentials as repository secrets).
- Real-channel checks (Zalo, email, SMS) stay on the fake channels until the accounts exist.
