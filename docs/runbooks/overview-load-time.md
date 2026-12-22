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

Time until the dashboard is complete (the page streams: the first byte, the loading skeleton, arrives after about 0.01 s). Seven timed runs after one first run.

| Page | First run | Median | Min | Max |
|---|---|---|---|---|
| `/staff/overview/money`, owner, 3 branches | 2.14 s | 1.88 s | 1.62 s | 2.02 s |
| `/staff/overview/students`, owner, 3 branches | 1.65 s | 1.75 s | 1.67 s | 2.05 s |
| `/staff/overview/money`, branch manager, 1 branch | 0.69 s | 0.70 s | 0.68 s | 0.79 s |
| `/staff/overview/students`, branch manager, 1 branch | 0.75 s | 0.70 s | 0.68 s | 0.75 s |

A first sweep of five runs gave 1.80 s and 1.67 s medians for the owner pages (maximum 2.01 s and 1.96 s, first run 2.09 s on the money page), so the owner pages sit at about 1.7 to 1.9 s with single runs just over 2 s.

## Results (database and service time of the page reads, no rendering)

The reads each page starts in parallel (one connection each), as the owner and as a branch manager. Seven timed runs after one first run.

| Read | First run | Median | Min | Max |
|---|---|---|---|---|
| money page reads, owner, 3 branches | 1.19 s | 1.16 s | 1.13 s | 1.23 s |
| students page reads, owner, 3 branches | 1.14 s | 1.17 s | 1.14 s | 1.22 s |
| money page reads, branch manager, 1 branch | 0.47 s | 0.49 s | 0.46 s | 0.53 s |
| students page reads, branch manager, 1 branch | 0.47 s | 0.49 s | 0.48 s | 0.51 s |

Parts, owner, 3 branches, one at a time:

| Read | Median |
|---|---|
| `getOverviewEarned` (earned tuition at 13 month ends, both pages) | 1.15 s |
| `getOverviewFlows` (cash, discounts, overdue; money page) | 0.05 s |
| `getOverviewStudents` (student report, activity, renewal outcomes) | 0.23 s |
| `getOverviewGrowth` (leads by source, sales trend) | 0.03 s |
| `getLeadSourceMonths` | 0.02 s |
| `getStudentActivityMonths` | 0.06 s |
| `getRenewalOutcomeMonths` | 0.03 s |

## EXPLAIN (ANALYZE, BUFFERS) of the three named reads (owner, 3 branches, 13 months)

| Read | Execution time | Plan |
|---|---|---|
| `getLeadSourceMonths` | 15 ms | Seq Scan on `lead` (5,000 rows, 197 buffers), hash join to `lead_source`, one HashAggregate |
| `getStudentActivityMonths`, active students | 56 ms (of which JIT about 37 ms) | Seq Scan on `enrolment` (3,028 rows) crossed with 13 months, anti join to `student_leaving`; 9,968 rows grouped |
| `getStudentActivityMonths`, length of stay of leavers | 5 ms | `student_leaving` (300 rows) with index scans on `enrolment_tenant_student_idx` and `student_leaving_tenant_student_idx` |
| `getRenewalOutcomeMonths` | 25 ms | Seq Scan on `renewal` (2,463 rows) hash joined to `enrolment`, two groupings |

All buffers were cache hits. Together the three reads take about 0.1 s of the page.

## Verdict

- Branch manager (one branch): met, about 0.7 s.
- Owner (all branches): borderline. Median 1.7 to 1.9 s, but single runs reach 2.0 to 2.1 s (first run of the money page 2.14 s). The 2 s target is not met with margin.
- The three reads named in the issue are not the problem (about 0.1 s together) and need no index at this size.
- The time is in `getOverviewEarned`, the earned-tuition read (`app_earned_tuition_inputs_months`, migration 0103, replaced in 0132): about 1.15 s of the 1.2 s of database time, and both pages run it. An `auto_explain` of the function shows the time in its attendance branch: a nested loop from `attendance` (index scan `attendance_tenant_class_enrolment_idx`) to `class_session` (primary key lookup) over about 97,000 attendance rows (about 0.7 s), then several merge joins over the result. It is not an unindexed scan: it reads every attendance row of the 13 months, so it grows with attendance volume (a real center keeps adding rows every day). Only the number of branches changes it (one branch is about 0.5 s).

## Indexes

- Planned `lead (tenant_id, branch_id, created_at)`: not needed to reach the target. The overview window is 13 months and this data set has all its leads inside it, so the query reads every lead either way (15 ms). It would only pay off once a center holds many leads older than 13 months. Low priority.
- For the architect to judge (not tested, no schema was changed): the earned-tuition read is the one to look at. Candidates are a covering index so the `attendance` to `class_session` join avoids the heap and primary key lookups (for example `attendance (tenant_id, class_enrolment_id) include (class_session_id, status)` and `class_session (tenant_id, id) include (starts_at, status)`), or reading earned tuition once per page from one query instead of in both parallel reads. Re-measure on staging data before choosing.

## Caveats

- One developer machine (4 cores, 16 GB), default PostgreSQL settings (JIT on, 128 MB shared buffers), warm cache, one user. Production concurrency and network add to these numbers.
- Attendance of 102,000 rows is an estimate of one year of a three-branch center; the real pilot figure may differ and moves `getOverviewEarned` roughly in proportion.
- Server-side work only. Browser time to render and hydrate 400 to 700 KB of HTML is not included.
