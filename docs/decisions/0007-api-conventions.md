# 0007 – API conventions: Server Actions, Route Handlers, errors and wire formats

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical decisions.

## Context

Four builders add screens and mutations in parallel on Next.js 16.5 (App Router,
`cacheComponents` on). Without one convention each slice would invent its own error shape,
pagination and date format, and permission checks would drift. Facts from the bundled Next.js
docs (`node_modules/next/dist/docs/app/guides/server-actions.md`, `data-security.md`,
`getting-started/route-handlers.md`):

- A Server Action is a POST reachable by anyone who can send it; render-time gating is not a
  security boundary. Next.js compares `Origin` with `Host` (or `x-forwarded-host`) for actions
  only, not for Route Handlers, and requests without an `Origin` header skip that comparison
  (`api-reference/config/next-config-js/serverActions.md`). Action bodies are capped at 1 MB
  by default.
- Layouts do not re-render on client navigation, so an auth check in a layout does not run
  for every route change and does not stop nested segments from rendering
  (`guides/authentication.md`, "Layouts and auth checks"). Checks belong in pages and in the
  data-access layer.
- Actions are dispatched one at a time per client; action ids change between deployments
  ("Failed to find Server Action" must be a retry path).
- Route Handlers use the Web `Request`/`Response` APIs and are the place for webhooks,
  downloads and non-React callers.

`0004` provides `requireStaff()`/`getSession()`; `0003` provides `withTenant`. User-facing text
comes from `messages/vi.json` via next-intl.

## Options

- Transport: REST Route Handlers for everything / tRPC / **Server Actions for UI mutations,
  Server Components for reads, Route Handlers only where HTTP itself matters**.
- Pagination: offset (`page`, `pageSize`) / **keyset cursor**.
- Errors: throw and catch in error boundaries / **return a typed result for expected
  failures, throw only for bugs**.

## Decision

### When to use what

| Need | Use |
|---|---|
| Read data for a page | `page.tsx` or a Server Component below it calling the slice's server-only query function (never a layout) |
| Mutation from our own UI (forms, buttons) | Server Action (`'use server'`, `src/modules/<slice>/actions.ts`) |
| Webhooks (Zalo, SMS), health, signed portal links | Route Handler |
| File upload (Excel import) and download (exports, receipts, error files) | Route Handler (streaming, own size limit) |
| Client-side lookups (search-as-you-type, polling an import's progress) | Route Handler `GET`, read-only |

No tRPC and no public REST API in v1. Server Actions are not used for reads.

### Layers inside a slice

`src/modules/<slice>/`: `schemas.ts` (zod), `queries.ts` and `commands.ts` (`server-only`,
functions take `tx` as their first argument), `index.ts` (functions other slices may call,
also taking `tx`). Entry points are:

- **Reads:** `page.tsx` and the Server Components below it that load data, and `GET` Route
  Handlers. Layouts never gate access and never load restricted data; a layout may show the
  user's name and menu from `getSession()`, nothing more.
- **Writes:** Server Actions (`actions.ts`) and mutating Route Handlers.

Only entry points call `requireStaff()`, `can()` and `withTenant`. `requireStaff()` is
memoised per request with React `cache()` (`0004` §6), so calling it in several Server
Components costs one session lookup and works with `cacheComponents` streaming. Each data
load (one Server Component, one `GET` handler) runs its own `withTenant`; each mutation runs
in **exactly one** `withTenant`, so cross-slice commands share one transaction and one context.
Slice functions never open their own `withTenant`.

### Entry point sequence

Every entry point, read or write, in this order:

1. `const session = await requireStaff()` (`0004`). Mutating Route Handlers also check
   `isSameOriginRequest(request.headers)` (below; `src/lib/auth/origin.ts`).
2. Validate input with zod: action arguments, route `params`, `searchParams` and request
   bodies. Unknown keys are rejected (`z.strictObject`). Never accept `tenantId`, `role`, actor
   ids, branch lists, computed prices or totals from the client; send references (ids) plus
   the user's change and re-read the rest.
3. Permission check (for an existing row, steps 3 and 4 swap order, see below): `authorize(ctx, action, resource, branchId?, options?)` (throws `ForbiddenError`,
   answered as `auth.forbidden`) or its boolean form `can(ctx, action, resource, branchId?,
   target?)`, from `src/lib/permissions` (`action` is `"read"` or `"write"`, `resource` a
   name from the permission map such as `"tuition"`), encoding `roles.md`. `branchId` comes from the session (the branch
   being listed must be one of `session.ctx.branchIds`) or from the target row as re-read on
   the server inside the transaction, **never** from the client. For an existing row the order
   inside `withTenant` is: re-read the row, `can()` with its `branchId`, then write. Fails with
   `auth.forbidden` before any write. Permissions with `own` scope (teacher pay for teachers,
   commission for sales) need more: `authorize()` refuses unless the call names the row's
   owner (`{ subjectUserId }`) or says `{ ownRows: true }` because the rows are filtered or
   decided per row elsewhere. List loaders get their filter from `listFilter(ctx, action,
   resource)`: the allowed branch ids and, for `own` scope, the user id to filter by (issue
   #62). Same-origin refusals of mutating Route Handlers (403) are not audited on purpose;
   only `permission.denied` is.
4. `withTenant(session.ctx, (tx) => ...)` runs the query or command. RLS (`0003`, `0006`)
   backstops tenant, branch and the restricted families (tuition, pay, commission) for reads
   **and** writes; finer action rules (who may approve a discount or a refund) exist only in
   `can()`, so tests must cover `can()` too. A row hidden by RLS is reported as `not_found`,
   never as forbidden, so existence does not leak.
5. **Audit sensitive access** in the same transaction with the platform's `writeAudit(tx, ...)`:
   every write to student, guardian, consent and money records, and every read of a minor's
   personal details (profile, contacts, date of birth), of restricted figures (tuition, pay,
   commission) and every export. List screens audit one entry per list load, not per row.
   (`CLAUDE.md`, minors' data.)
6. Return a DTO shaped for the screen (never a raw row; never `password_hash`, tokens or
   restricted figures the role cannot see); after a mutation, `revalidatePath`/`refresh` as
   needed.

### Result and error shape

```ts
type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ErrorCode; fields?: Record<string, ErrorCode>; meta?: Record<string, string | number> } };
```

- `ErrorCode` is a stable, dotted, lowercase string listed in one `as const` catalogue
  (`src/lib/errors.ts`, created with the first slice PR). Generic codes:
  `auth.unauthenticated` (401), `auth.forbidden` (403), `not_found` (404),
  `validation.invalid` (422), `conflict.stale` (409), `idempotency.mismatch` (409),
  `rate_limited` (429), `internal` (500). Domain codes are `<area>.<reason>`, e.g.
  `schedule.teacher_clash`, `payment.exceeds_balance`.
- Field errors use codes too (`validation.required`, `validation.too_long`, ...), mapped from
  zod issues; zod's English messages never reach users.
- The client renders `` t(`errors.${code}`, meta) `` from the `errors` namespace in
  `messages/vi.json` (copy owned by `ux-content`). Servers never send display strings.
- Expected failures are **returned**; only bugs throw. Thrown errors are logged with the
  request id and shown as `internal`. `redirect()`/`notFound()` keep their normal control flow.
- Route Handlers return the same `error` object as JSON with the HTTP status in brackets above;
  success bodies are the DTO itself. The app's own Route Handlers give no bare (empty-body) error answers: a route
  behind a feature flag that is off answers `not_found` (404), as if it did not exist, and an
  upload without a valid `Content-Length` answers `import.length_required` (411) (issue #70).
  Framework answers (an automatic 405) and the proxy's early refusals are outside this rule.

### Lists: keyset pagination, whitelisted filters and sorts

- **Cursor pagination everywhere.** Input `{ cursor?: string, limit?: number }` (default 50,
  max 200); output `{ items, nextCursor: string | null }`. The cursor is an opaque base64url of
  the last row's sort value and `id`; the query is `WHERE (sort_col, id) > ($1, $2) ORDER BY
  sort_col, id LIMIT n + 1` on an index `(tenant_id, [branch_id,] sort_col, id)`.
- **Descending sorts** flip both the comparison and both directions: `WHERE (sort_col, id) <
  ($1, $2) ORDER BY sort_col DESC, id DESC`. Mixed directions (`sort_col DESC, id ASC`) are not
  allowed, because a row comparison cannot express them.
- **Sort keys must be `NOT NULL`.** A nullable column may be a sort key only through an
  expression that removes nulls (`coalesce(due_date, '9999-12-31')`), used identically in the
  index, the `ORDER BY`, the `WHERE` and the cursor value.
  Reasons: stable while rows are added (payments, attendance, audit grow during the day), cost
  does not grow with page depth, and it avoids `COUNT(*)` under RLS on every page.
- Total counts are a separate query, only where a screen shows one.
- Sorting: each list declares a zod enum of allowed sort keys, each mapped to an indexed
  column; default sort is fixed per list. Filters are a typed zod object (status, branch, date
  range, search text of at least 2 characters). List state lives in URL search params, parsed
  with the same schema.

### Naming and formats

- URL paths: kebab-case, plural nouns (`/api/imports/{id}/error-file`,
  `/api/webhooks/zalo`). Actions: verb + object (`recordPayment`, `createClass`).
- JSON and TypeScript: camelCase; database: snake_case (Drizzle maps, `0005`).
- Instants on the wire: ISO 8601 UTC with `Z` (`2026-12-07T02:30:00.000Z`). Calendar dates:
  `YYYY-MM-DD`. Server Actions may pass `Date` objects (React serialises them), with the same
  meaning. Wall-clock input from forms (`YYYY-MM-DDTHH:mm`, no offset) is interpreted in
  **the tenant's** time zone on the server, not the browser's.
- Money: integer VND as a JSON number, field names ending in `Vnd` (`amountVnd`). zod:
  `z.int().nonnegative()` (or a signed variant for adjustments). Formatting (`1.500.000 ₫`)
  happens only in the UI.
- Ids: uuid strings, validated with `z.uuid()`.

### Idempotency and concurrency

- Commands that create money rows or have external effects (payments, refunds, transfers,
  import runs, sending messages) take an `idempotencyKey` (uuid created when the form or
  wizard step opens). The server stores it unique per tenant with the operation name and a hash
  of the input; a repeat returns the first result, a repeat with different input returns
  `idempotency.mismatch`. The architect adds the storage with the first payment story.
  *Amended 2026-12-08 (issue #72, migration `0032`):* for payments the key is stored on the
  payment row itself (`payment.idempotency_key`, unique per tenant), and the input check
  compares the stored row (enrolment, amount, method, paid-at time, instalment, recording
  user) with the repeat instead of keeping an operation name and an input hash. A general
  idempotency store for the other commands (refunds, transfers, imports, messages) comes later,
  with the first of them that needs it; it may then take over payments too.
- Edits to existing records send the integer `version` they loaded; the update matches on
  `version` and increments it, and zero updated rows returns `conflict.stale` (optimistic
  locking, `0005`). `updatedAt` is never used for this: PostgreSQL keeps microseconds,
  JavaScript `Date` milliseconds, so the round-tripped value would cause false conflicts.

### Security around the edges

- **Origin:** keep Next.js's built-in Server Action check. Do not set
  `experimental.serverActions.allowedOrigins` to a wildcard of all center subdomains: that
  would allow one center's page to post to another's. Mutating Route Handlers call the shared
  `isSameOriginRequest(headers)` helper (`src/lib/auth/origin.ts`, platform-owned): it refuses
  a mismatched `Origin` (host differs, or `null`) and a browser-reported `Sec-Fetch-Site` of
  `cross-site` or `same-site` (another subdomain), with 403 `auth.forbidden` (not audited).
  *Amended 2026-12-11 (issue #255):* it also refuses a request with **no** `Origin`, whatever
  `Sec-Fetch-Site` says (a `Sec-Fetch-Site` alone never stands in for `Origin`). Reasons:
  browsers send `Origin` on every POST, PUT, PATCH and DELETE (Fetch standard), so our own pages
  always have one, and a missing `Origin` from a browser can only come from something unusual
  (an old browser, an extension or a proxy stripping it) that we would rather refuse than trust;
  and none of the callers of these routes is a non-browser client (the import wizard is the only
  one; health checks, metrics, the worker and CI only use `GET` on routes without the check).
  Earlier, a request without `Origin` passed as "a non-browser client", the same rule as the
  built-in Server Action check; that rule is kept for Server Actions (Next.js owns it), but the
  three public auth actions that call `isSameOriginRequest` (forgot and reset password, accept
  invitation) now also need an `Origin`. Callers without a browser are an explicit allowlist:
  a mutating Route Handler that does not call the check (a webhook, a future `/api/v1/`) must be
  listed in `NON_BROWSER_MUTATING_ROUTES` in `src/app/entry-points.test.ts` with what protects
  it instead, and that test fails for any other mutating handler without the check. Such routes
  never use the session cookie: webhooks verify the provider's signature, a public API its own
  token. Scripts and tests that call a mutating route send the center's `Origin`, as a page
  would (the check compares hosts only). `GET` never mutates.
- **Rate limits:** sign-in per `0004`. Other abusable or expensive operations (one-time codes,
  exports, imports, message sends) use the same Postgres-backed limiter keyed by tenant and
  user or IP, return `rate_limited`, and read limits from environment variables (heavy signed-in
  requests: per user, limits in tenant settings, ADR `0021`). Coarse per-IP
  limits belong to the ingress (`infra/`).
- **Body size:** keep the 1 MB action limit; large files go through Route Handlers or the
  storage adapter.
- **Caching:** no `'use cache'` on tenant data in v1; freshness comes from `revalidatePath` /
  `refresh` after mutations.

### Versioning

Server Actions and internal Route Handlers are unversioned: they ship together with the UI
that calls them. The client treats "Failed to find Server Action" as "reload and retry".
Anything consumed outside our UI (a future public API) goes under `/api/v1/`. Schema changes
behind an API follow expand-then-contract across two deployments.

### Logging

Structured JSON lines with `requestId`, `tenantId`, `userId`, action or route name, error code
and duration. Never log names, phone numbers, emails, addresses, dates of birth, free text,
request or response bodies, cookies, tokens, passwords or money amounts; zod failures log issue
paths and codes, not values. The same scrubbing applies to error reporting. Who looked at
which sensitive record goes to `audit_log`, not to logs.

## Consequences

- One pattern per need: reviewers can reject a PR that reads through a Server Action, gates
  access in a layout, returns raw rows, sends display strings, takes `branchId` for `can()`
  from the client, or skips `requireStaff()` → zod → `can()` → `withTenant` → audit.
- Platform must provide `can()`, `isSameOriginRequest()`, the error catalogue and the rate
  limiter before the first slice ships mutations; ux-content adds the `errors` namespace.
- No page numbers in staff tables, only next/previous; a screen that needs "page 7 of 12"
  needs a decision.
- Idempotency storage and the `version` column need schema support (follow-up migrations,
  `0005`).
