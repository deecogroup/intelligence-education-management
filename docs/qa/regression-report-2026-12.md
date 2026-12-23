# Regression report before feature freeze (issue #186), December 2026

Run by QA against a **local** build of `main` (rebased on origin/main, 2026-12-23). Staging does not exist yet, so every "on staging" part of the issue is still open (see the last section).

## Environment

- Postgres 16 (local cluster), roles and database from `scripts/db/bootstrap.sql`, then `pnpm db:migrate` and `pnpm db:seed` (fake centers `mau-a`, `mau-b`).
- Node 22, `pnpm build` (production build), app served by Playwright's web server (`pnpm start`) with the same feature flags as CI.
- Playwright 1.63, Chromium build 1243 from the local image through `PLAYWRIGHT_CHROMIUM_PATH` (the config supports it). CI uses the downloaded build; no difference in behaviour was seen.
- One run of the whole e2e suite (both projects, 4 workers, no retries, so a flaky test cannot hide behind a retry). CI splits the same list into three shards.

## Results

| Suite | Result |
|---|---|
| Unit (`pnpm test`) | 301 files, 4826 tests passed |
| Database and isolation (`pnpm test:db`) | 261 files, 4354 tests passed (about 10 min) |
| Playwright (375 px "phone" and 1280 px "desktop" projects) | 1664 tests: 1547 passed, 116 skipped by design, 1 failed on the first run |

Skipped tests are the ones marked to run once (desktop project only) or for one width only; one skip depends on the date ("the seeded class has no sessions left ahead"); see the notes below.

### The one failure: flaky test, fixed

`owner-teaching-overview.spec.ts` "no tuition, pay or commission amount appears on the page or the lists" failed once at 1280 px (alone it passed 30 of 30, but a repeat run of 15 at four workers failed most of the time). Cause: a test bug, not an app bug. The check looks for the word "doanh thu" in the page's `main`, and the section tabs inside `main` contain the money tab "Tiền và doanh thu" (added with #158/#160). The tabs are navigation, not figures. Fix (test only): the check now reads `main` without the `overview-tabs` element. After the fix, 16 of 16 repeats passed. No app code or screen changed.

No other flaky test was seen in this run (no retries were used). The CI config retries once, so a test that fails only on the first try would show in CI logs as "flaky" rather than here.

## Acceptance criteria

1. **Every closed story of weeks 2 to 5 has a passing Playwright test: met locally, open for staging.** 100 closed non-infrastructure stories carry a `week-2` to `week-5` label. 92 are named by issue number in an e2e spec. The other 8 map as follows:
   - #27, #28, #30 (import check, import, enrolment import): `import-wizard.spec.ts` (check, commit, enrolments).
   - #124 (earned tuition): `earned-outstanding.spec.ts`, `earned-outstanding-qa.spec.ts`, plus `tests/db/earned-*`.
   - #80, #81, #178 (queue, Zalo adapter, email adapter): no screen; covered by `tests/db/message-queue`, `message-worker`, `staff-message-worker` and the channel tests, and by `fake-outbox.spec.ts`, `message-log.spec.ts` for the visible effect.
   - #129 (homework reminder): no screen of its own; `src/jobs/homework-reminders.test.ts`, `tests/db/homework-reminders*.test.ts`, and the homework card in `portal-home.spec.ts` / `portal-lessons.spec.ts`.
   Every spec runs at both widths.
2. **Permission matrix for each role: met locally.** Staff roles (owner, branch manager, accountant, HR, sales, teacher) are walked over every staff and teacher page by `isolation-pages.spec.ts` against `can()`, with exactly one `permission.denied` entry per refused visit. `tests/db/permissions.test.ts` keeps `can()` equal to the database helpers for tuition, teacher pay and commission. Per-feature specs check allowed and denied roles for the three restricted families: tuition and payments (`tuition-ledger`, `record-payment`, `payment-void`, `refund`, `earned-outstanding`), teacher pay (`pay-rates`, `payroll`, `payroll-approve`, `week4-pay-visibility`, `my-pay-trend`, `pay-commission-people`), commission (`commission`, `commission-rules`, `commission-statements`, `sales-targets-access`, `sales-dashboard`). Parent and student: `portal-isolation.spec.ts` (every portal page and route, other family, adult student account, receipts) and `portal-payments.spec.ts` (student with payments shown or hidden by the center).
3. **Isolation on every endpoint: met locally.** `src/app/entry-points.test.ts` (static: every route, page and server action checks the session), `isolation-routes.spec.ts` (every `route.ts` method: 401, foreign ids, branch, replayed cookie), `isolation-pages.spec.ts`, `portal-isolation.spec.ts`, `tests/db/tenancy.test.ts` and `branch-isolation.test.ts` (every table with `tenant_id` or `branch_id`). All passed.
4. **Failures listed as `bug` issues before freeze: met.** The only failure was a test defect, fixed in this branch; no app bug was found, so no `bug` issue was filed.

## Gaps and notes (not blocking)

- Server actions are covered by the static entry-point test and by the feature specs' denied-role cases, but no HTTP walker calls every action as every role the way `isolation-routes` does for route handlers. The database policies and the entry-point test still protect them. A generic action walker would be a possible later story.
- One e2e skip is date-dependent (a seeded class with no sessions left ahead). It is a silent coverage hole near the end of the seed's horizon; worth replacing with a fixture that creates its own sessions.
- `isolation-pages.spec.ts` takes about 6 minutes per project, the longest file; consider splitting it if the CI shard time grows.
- The Playwright version in the local image wants a newer Chromium build than is installed; `PLAYWRIGHT_CHROMIUM_PATH` avoids the problem.

## What waits on staging

- Running the suite against the deployed staging environment (AC1 to AC3 wording "on staging"), including real subdomains and TLS instead of `<slug>.localhost`.
- The nightly regression run and its failure-to-issue reporting (needs the staging URL and credentials as repository secrets).
- Real-channel checks (Zalo, email, SMS) stay on the fake channels until the accounts exist.
