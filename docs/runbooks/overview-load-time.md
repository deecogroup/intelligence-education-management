# Owner overview load time (issue #501)

Target: `/staff/overview/money` and `/staff/overview/students` open in under 2 s at pilot size, for the owner (all branches) and for a branch manager (one branch).

All numbers below are from generated, obviously fake data on a local PostgreSQL 16 (no network hop, one user at a time), so read them as a relative guide and re-measure on staging.

## Data set

`pnpm db:perf-seed` builds one fake tenant (`perf-mau`) in a local database. Rows after a run (they vary a little between runs):

| Table | Rows |
|---|---|
| branches | 3 |
| leads (over the 13 months of the overview) | 5,000 |
| students (5,000 leads plus 1,000 older students) | 6,000, of which about 1,930 have enrolments |
| enrolments (about 1,000 are renewals) | about 3,080 |
| renewals (renewed, open and lost) | about 2,460 |
| leavers (`student_leaving`) | 300 |
| payments (1 to 3 instalments per enrolment, some unpaid or half paid) | about 3,700 |
| attendance (18 classes, twice-weekly sessions) | about 102,000 |

The seed runs as the migration owner, refuses any database host except localhost, 127.0.0.1, ::1, the compose service `db` or a Unix socket (`ALLOW_FAKE_SEED` does not override this) and refuses `NODE_ENV=production`. Re-running replaces the tenant. It writes rows only, no schema. Discounts, vouchers and receipts are not generated.

## How to repeat

```
pnpm db:perf-seed                       # about 25 s, local database only
pnpm db:perf-measure --runs=7           # service-level timings and EXPLAIN (ANALYZE, BUFFERS)
pnpm build
PORT=3111 APP_ROOT_DOMAIN=localhost:3111 TRUSTED_PROXY_HOPS=0 AUTH_EMAIL_HMAC_KEY=<32+ random characters> pnpm start
pnpm db:perf-http --runs=7              # whole page over HTTP (creates two local sessions, no sign-in)
```

`db:perf-measure` connects as the app role (`DATABASE_URL`), so row-level security applies as in the pages. Add `--no-explain` to skip the plans.

## Results (page over HTTP, production build)

Time until the dashboard is complete (the page streams: the first byte, the loading skeleton, arrives after about 0.01 s). "Before" is the function body of migration 0132, "after" is migration 0160; same build, same data, same machine. Two sweeps each, alternating before and after, seven timed runs per sweep after one first run; medians of both sweeps, lowest and highest run of both.

| Page | Before: medians | Before: min to max | Before: first runs | After: medians | After: min to max | After: first runs |
|---|---|---|---|---|---|---|
| `/staff/overview/money`, owner, 3 branches | 1.99 s, 1.61 s | 1.43 to 2.02 s | 2.26 s, 1.92 s | 1.27 s, 1.34 s | 1.18 to 1.48 s | 1.19 s, 1.40 s |
| `/staff/overview/students`, owner, 3 branches | 1.87 s, 1.69 s | 1.52 to 1.99 s | 2.07 s, 1.64 s | 1.33 s, 1.30 s | 1.20 to 1.52 s | 1.54 s, 1.33 s |
| `/staff/overview/money`, branch manager, 1 branch | 0.78 s, 0.67 s | 0.64 to 0.83 s | 0.82 s, 0.63 s | 0.55 s, 0.61 s | 0.52 to 0.63 s | 0.54 s, 0.56 s |
| `/staff/overview/students`, branch manager, 1 branch | 0.73 s, 0.68 s | 0.65 to 0.81 s | 0.75 s, 0.68 s | 0.58 s, 0.62 s | 0.54 to 0.67 s | 0.58 s, 0.65 s |

An earlier measurement of the "before" state on another run of the seed agrees (owner medians 1.88 s and 1.75 s, first run of the money page 2.14 s).

## Results (database and service time of the page reads, no rendering)

The reads each page starts in parallel (one connection each), then single reads for the owner. Median of seven timed runs after one first run.

| Read | Before | After |
|---|---|---|
| money page reads, owner, 3 branches | 1.21 s | 0.89 s |
| students page reads, owner, 3 branches | 1.13 s | 0.87 s |
| money page reads, branch manager, 1 branch | 0.48 s | 0.37 s |
| students page reads, branch manager, 1 branch | 0.49 s | 0.38 s |
| `getOverviewEarned` (earned tuition at 13 month ends, both pages) | 1.15 s | 0.87 s |
| `getOverviewFlows` (cash, discounts, overdue; money page) | 0.04 s | unchanged |
| `getOverviewStudents` (student report, activity, renewal outcomes) | 0.09 s | unchanged |
| `getOverviewGrowth` (leads by source, sales trend) | 0.03 s | unchanged |
| `getLeadSourceMonths` | 0.02 s | unchanged |
| `getStudentActivityMonths` | 0.03 s | unchanged |
| `getRenewalOutcomeMonths` | 0.02 s | unchanged |

## EXPLAIN (ANALYZE, BUFFERS) of the three named reads (owner, 3 branches, 13 months)

| Read | Execution time | Plan |
|---|---|---|
| `getLeadSourceMonths` | 15 ms | Seq Scan on `lead` (5,000 rows, 197 buffers), hash join to `lead_source`, one HashAggregate |
| `getStudentActivityMonths`, active students | 56 ms (of which JIT about 37 ms) | Seq Scan on `enrolment` (3,028 rows) crossed with 13 months, anti join to `student_leaving`; 9,968 rows grouped |
| `getStudentActivityMonths`, length of stay of leavers | 5 ms | `student_leaving` (300 rows) with index scans on `enrolment_tenant_student_idx` and `student_leaving_tenant_student_idx` |
| `getRenewalOutcomeMonths` | 25 ms | Seq Scan on `renewal` (2,463 rows) hash joined to `enrolment`, two groupings |

All buffers were cache hits. Together the three reads take about 0.1 s of the page.

## Verdict

- Owner (all branches): met with margin after migration 0160, about 1.3 s, slowest run 1.54 s. Before it, 1.6 to 2.0 s with single runs up to 2.26 s.
- Branch manager (one branch): met, about 0.6 s.
- The three reads named in the issue are not the problem (about 0.1 s together) and need no index at this size.

## Cause and fix

`getOverviewEarned` (`app_earned_tuition_inputs_months`, one call per page) was nearly all of the database time. `auto_explain` showed about 97,000 attendance marks, each looking up its class session by primary key: about 97,000 lookups of 3,456 sessions, with the row-security conditions of `class_session` evaluated on every lookup. All pages were in memory, so the time was those conditions, not disk or index reads.

Migration `0160_earned_months_sessions_once` reads the center's sessions once and joins the marks to them. The result is the same (same row count and checksum over all 13 months here; `tests/db/earned-tuition-months.test.ts` compares every month with the single-month function), and row security still applies as the caller.

Options measured directly on the function (13 months, owner, `psql`, eight runs, typical time; before: 1.0 s):

| Option | Time | Decision |
|---|---|---|
| Covering indexes on `attendance (tenant_id, class_enrolment_id)` and `class_session (tenant_id, id)` | 1.0 s | Not added: no gain |
| Sessions read once (materialized step) | 0.65 s | Done, migration 0160 |
| Enrolment ids as a variable with custom plans | 1.1 s (0.75 s with JIT off) | Not done: slower than the materialized step |
| Row-security settings evaluated once per statement (policies of `attendance` and `class_session`), on top of 0160 | 0.5 s | Not done here: it changes the tenancy policies, so it needs its own issue and review |

Decision on the planned `lead (tenant_id, branch_id, created_at)` index: **not added**. The overview window is 13 months and the lead read takes about 20 ms over 5,000 leads. It would only pay off once a center holds many leads older than 13 months.

The function still reads every attendance mark up to the chosen month, so its time grows with attendance volume. Re-measure on staging, and again when a center passes about 200,000 marks.

## Out-of-date planner statistics

If the database's statistics do not know a center yet (for example right after a very large first import, before autovacuum has analyzed the tables), the earned-tuition function can take more than 40 s, before and after migration 0160 alike. Simulated here by analyzing the tables without the center's rows. With only some tables out of date the new body was as fast or faster than the old one; with no statistics at all it was slower (2.1 s against 1.45 s). Autovacuum normally corrects this within minutes; `ANALYZE` corrects it at once.

Since migration 0161 (#534) an import that creates 500 rows or more refreshes the statistics of the tables it wrote as soon as it has committed. If the server log says `analyze after import failed`, or data was loaded another way, run `ANALYZE` as the migration owner (`iem_owner`). The app role cannot: PostgreSQL answers with a warning and skips the table.

## Caveats

- One developer machine (4 cores, 16 GB), default PostgreSQL settings (JIT on, 128 MB shared buffers), warm cache, one user. Production concurrency and network add to these numbers.
- Attendance of 102,000 rows is an estimate of one year of a three-branch center; the real pilot figure may differ and moves `getOverviewEarned` with it.
- Server-side work only. Browser time to render and hydrate 400 to 700 KB of HTML is not included.
