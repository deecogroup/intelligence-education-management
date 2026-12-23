# Security review before feature freeze

Issue #187. Reviewed on the code at `main` plus the changes listed under "Fixed in this review". Statuses: **OK** (checked, evidence given), **Finding** (issue filed), **Open** (cannot be checked until infrastructure exists), **N/A**. Severity labels on issues: `severity: high` blocks go-live (AC5), `medium` should be fixed before go-live or accepted by the owner in writing, `low` is scheduled.

Re-run: `pnpm security:scan` (secrets), `pnpm audit --prod --audit-level high` (dependencies), `pnpm test`, `pnpm test:db tests/db/restricted-policies.test.ts tests/db/tenancy.test.ts tests/db/branch-isolation.test.ts`.

## Findings

| Id | Severity | Issue | Status |
|---|---|---|---|
| S-1 | medium | #573 No Content-Security-Policy header | Part one fixed; script-src open. Shipped (enforced) in `src/lib/security-headers.ts`: `frame-ancestors 'none'; object-src 'none'; base-uri 'self'`. `form-action` left out: tenant subdomains and the open hosting/domain decision may redirect a form post to another host, which it would block. Remaining: decide nonce vs hash approach (nonces conflict with Partial Prerendering / `cacheComponents`), owner's written acceptance of the trade-off, roll out `script-src`/`default-src`/`style-src` as report-only first, then a Playwright check that pages load with no CSP violations, then enforce. Issue stays open |
| S-2 | low | #574 Dependency audit covers production only; 1 moderate dev-only advisory (esbuild via drizzle-kit) | Mitigated. PR CI keeps `pnpm audit --prod --audit-level high` (blocking). New weekly `.github/workflows/audit-full.yml` (plus manual run) runs `pnpm audit --audit-level moderate` on all dependencies, reports in the job summary and never blocks merges. The advisory stays until drizzle-kit drops `@esbuild-kit` |
| S-3 | low | #575 No rate limit on heavy signed-in endpoints | Fixed for staff in #575: per user, class and window (`src/lib/auth/user-request-limit.ts`, ADR `0021`, `user-request-limits.md`; 429 and an audit entry). Remaining: the portal receipt PDF (families) is not limited, defaults row 417 |
| S-4 | low | Audit metadata sanitiser kept a string such as a connection string with a password under a harmless key | Fixed here (`src/lib/audit/sanitize.ts`, tests in `sanitize.test.ts`, `secret-leak.test.ts`) |
| S-5 | low | No security response headers at all (nosniff, framing, referrer, HSTS) | Fixed here (`src/lib/security-headers.ts`, `next.config.ts`); CSP script-src stays S-1 |

No high findings. Nothing blocks go-live on the application side. Open items outside the code are listed under "Not checkable yet".

## OWASP Top 10 (2021)

| Item | Status | Evidence |
|---|---|---|
| A01 Broken access control | OK | Role x branch checks in `src/lib/permissions/map.ts`; every route walked by `tests/e2e/isolation-routes.spec.ts` and every staff page by `isolation-pages.spec.ts`; RLS on every tenant table (`tests/db/tenancy.test.ts`, `branch-isolation.test.ts`); restricted families by `tests/db/restricted-policies.test.ts` (new). Entry points are checked statically in `src/app/entry-points.test.ts` (public Server Actions are an allowlist with reasons). |
| A02 Cryptographic failures | OK | Passwords argon2id (`src/lib/auth/password.ts`); session and link tokens 32 random bytes, only sha256 stored (`src/lib/auth/token.ts`); cookie `httpOnly`, `secure`, `sameSite=lax` (`src/lib/auth/config.ts`). TLS and storage encryption depend on hosting: see "Not checkable yet". |
| A03 Injection | OK | Drizzle parameterised queries. `sql.raw` never receives request input: `follow-ups/after-payment.ts` validates its value with `/^\d+(ms\|s)$/`, `data-export/build.ts` uses catalog type names checked against `SAFE_TYPE`, the others take constants or fixed aliases from code. No `dangerouslySetInnerHTML` except one constant script (`class-detail-view.tsx`). CSV export guards formula injection (`features/data-export/csv.ts`, tested). |
| A04 Insecure design | OK | Tenant resolved from Host, never from input; hidden rows answer 404 (ADR 0007); consent gate before messages (AC4 below); threat notes in ADRs 0004, 0007, 0017. |
| A05 Security misconfiguration | Finding | S-1 (CSP script-src open), S-5 fixed. `poweredByHeader` is off. Production TLS redirect, HSTS scope and DB network exposure: see "Not checkable yet". |
| A06 Vulnerable and outdated components | Finding | CI runs `pnpm audit --prod --audit-level high`: no known vulnerabilities. Full `pnpm audit`: 1 moderate, dev tooling only (S-2). Image scanning is a platform item (see below). |
| A07 Identification and authentication failures | OK | See "Authentication" below. |
| A08 Software and data integrity failures | OK | `pnpm-lock.yaml` with `--frozen-lockfile` in CI; migrations are append-only with a journal test (`scripts/db/migrations-journal.test.mts`); signed portal links are HMAC tokens, single purpose (`src/lib/auth/portal/link.ts`). CI action versions are pinned by major tag, not by SHA (accepted, low). |
| A09 Logging and monitoring failures | OK | Audit log of sign-ins, denials, restricted reads (`tests/db/audit*.test.ts`); error reports scrubbed (`src/lib/observability/scrub.ts`); alerts runbook `alerts.md`. Same-origin refusals are deliberately not audited (see `origin.ts`). |
| A10 SSRF | OK | The server fetches only fixed provider URLs (`src/lib/messaging/zalo/client.ts` constants) and two operator-set URLs from environment variables (`ERROR_REPORTER_URL`, `ALERT_WEBHOOK_URL`, validated as https in `src/lib/env.ts`). No user-supplied URL is ever fetched; the only `fetch` calls in `src` are relative browser calls or those constants. Re-check when an "import from URL" or a logo-by-URL feature is proposed. |

## Specific checks

| Check | Status | Evidence |
|---|---|---|
| Authentication (staff) | OK | argon2id with rehash on login; per-email and per-IP throttle and a cross-center per-IP layer (`signin-limits.md`, ADR 0017); generic "invalid" answer for wrong user, wrong password, disabled and not-yet-active accounts (`src/lib/auth/sign-in.ts`); password reset and invitation tokens single use, `Referrer-Policy: no-referrer` on those pages (`proxy.ts`); disabling an account deletes its sessions. |
| Authentication (parents, students) | OK | Phone plus one-time code with attempt and request limits (`src/lib/auth/portal`, `tests/db/portal-sign-in.test.ts`, `code_check_failure`); signed links per purpose (`portal-link-types.test.ts`). |
| Session fixation | OK | The session id is created server-side after the password check (`createSession`, 32 random bytes); the app never accepts a client-chosen session value; sign-in creates a new row and cookie; password reset ends all of the user's sessions. Idle (14 days) and absolute (30 days) expiry in `config.ts`. |
| CSRF and Origin | OK | Cookies are `SameSite=lax`. Every mutating Route Handler must refuse a missing or foreign Origin, enforced statically for all routes by `src/app/entry-points.test.ts` (`isSameOriginRequest`, `src/lib/auth/origin.test.ts`); public Server Actions are an allowlist; other Server Actions get Next.js's own Origin check. Centers are separate hosts, so the Origin must match the exact host (cookie replay across centers is covered in `isolation-routes.spec.ts`). |
| Rate limits | OK, Finding | Signed-out endpoints: per center and per IP, tested (`rate-limit.test.ts`, `signed-out-limit.test.ts`, `tests/db/signed-out-limits.test.ts`). Signed-in heavy staff endpoints: per user (`user-request-limit.test.ts`, `tests/db/user-request-limit.test.ts`); portal receipt PDF: none (S-3). |
| File upload | OK | Import upload (`src/app/api/import/files/route.ts`): staff only, same-origin, role x branch checked before the body is read, `Content-Length` required, 10 MB cap, zip signature check, zip-bomb and cell limits in `parse-xlsx.ts`; the file is parsed, never executed or served back; stored in the storage adapter, not on a public path. Never logged. |
| SSRF | OK | See A10. |
| XSS | OK | React escaping; no raw HTML sinks (A03); no script-src CSP yet (S-1). |
| Dependency audit | Finding | `pnpm audit --prod`: clean. `pnpm audit`: 1 moderate dev-only (S-2). |
| Secrets in repository and logs | OK | See AC3 below. |
| Tenant data export | OK | Owner only, audited, signed short-lived download (`data-export.md`, `src/features/data-export`). |

## AC2: RLS enabled, forced, and restricted-table role policies

- Every tenant table (`tenant_id`) has RLS enabled and forced, and a new table without it fails: `tests/db/tenancy.test.ts` (existing, discovers tables from the catalog; probe table proves the check can fail). `tablesWithoutForcedRls` in `tests/db/catalog.ts` goes further and covers every public table.
- `tests/db/restricted-policies.test.ts` (new): discovers every table with a `restricted_*` policy and compares it with a pinned list (tuition and payments, teacher pay, commission and sales targets, promotions, student records and consent, imports, portal identity, credentials). Each pinned policy must exist, be RESTRICTIVE, cover the right command and call the role helper; a new restricted table fails the test until it is listed. Tables with a money column (`*_vnd`) are discovered as well, so one added without any role policy fails, and every command the app role holds on a restricted table must have a restrictive policy. It also checks that the app role is neither superuser nor BYPASSRLS, and that the helpers refuse the roles that `docs/specs/roles.md` denies (tuition, pay read and write, commission own and others, a branch the user does not hold).
- Branch scoping: `tests/db/branch-isolation.test.ts` (existing). Permission map against the database: `tests/db/permissions.test.ts` (existing).

## AC3: secrets in history and logs

- `scripts/security/secret-scan.mjs` (`pnpm security:scan`): scans the working tree and the whole git history, no network, no dependencies. It finds private keys, cloud and vendor tokens, JWTs, connection strings with a password, long literals assigned to secret-like names (quoted, or unquoted as in `.env` and YAML), and committed `.env`, key, certificate, Terraform state or variable, Excel and dump files. Findings are printed masked. Merge commits are included, and a failing `git log` fails the scan. Files marked `-diff` or binary in `.gitattributes` are scanned as text, and added lines starting with `++` are not skipped. Only partly detected: the history pass reads most binary files as text, so plain-text secrets inside them are usually found, but secrets that are encoded, compressed or in UTF-16 files are not. Not detected: secrets under 16 characters outside a connection string, and secrets in commit messages, so review still matters. Documented fake values (local development passwords, `example.com`, placeholders, the fake test passwords) are allowed in one reviewed list at the top of the script. Rules are tested in `scripts/security/secret-scan.test.mts`.
- CI job `secrets` in `.github/workflows/ci.yml` runs it with `fetch-depth: 0` and `--require-full-history`.
- Result on this review: full history (1377 commits, all refs) and 2472 working-tree files: **clean**.
- Logs and audit: `src/lib/audit/sanitize.ts` drops secret-like keys and secret-shaped values (S-4 fix); `src/lib/audit/secret-leak.test.ts` states this as a whole and statically checks every `console.*` call in `src` for a secret-named argument; error reports scrub text, paths and stacks (`scrub.test.ts`); the three auth `console.error` calls log fixed strings only.

## AC4: minors' data

- Reads of sensitive records are audited: `student.list_viewed`, `student.viewed` (profile; one entry per view window, also for Server Action re-renders: `tests/db/audit-page-view.test.ts`, `src/lib/audit/page-view.test.ts`, `tests/e2e/students.spec.ts`), tuition, pay and commission entries restricted in reads (`tests/db/audit-restricted.test.ts`), finance report reads (`tests/db/finance-report-audit.test.ts`), audit log views (`audit-log-viewed.test.ts`). Metadata holds ids and counts only (`sanitize.test.ts`, `metadata.test.ts`).
- Consent is enforced before any message is sent: `src/lib/messaging/queue/rules.ts` (`decideRules`). `src/lib/messaging/queue/consent-gate.test.ts` (new) checks **every** message type: no delivery after a withdrawal (even with staff approval), none without a recorded decision except the consent request, delivery with consent. The worker path against the database: `tests/db/message-worker.test.ts` ("skips a message without recorded consent, and with consent withdrawn"). Consent withdrawal: `tests/db/consent-withdrawal*.test.ts`; consent records readable only with student-record rights (`restricted-policies.test.ts`).

## Not checkable yet (platform, no infrastructure code in the repository)

These need the hosting decision (`docs/decisions/0001-hosting.md`) and are required before real data arrives. They are not findings against the code, so no issue was filed; the platform engineer re-checks them on staging.

- TLS everywhere, HTTP to HTTPS redirect, HSTS scope (`includeSubDomains`) once the domain is fixed.
- Postgres has no public access; separate migration and app roles (the roles exist in `scripts/db/bootstrap.sql`).
- Container image vulnerability scan in CI.
- Backups and a restore test (`docs/runbooks/restore.md` does not exist yet).
- Secrets come from the provider's secret store, not from files.
