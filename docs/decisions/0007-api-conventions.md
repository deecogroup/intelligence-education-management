# 0007 – API conventions: Server Actions, Route Handlers, errors and wire formats

**Status:** Accepted by the architect on 2026-12-07, under the owner's delegation of technical decisions.

## Context

Four builders add screens and mutations in parallel on Next.js 16.5 (App Router,
`cacheComponents` on). Without one convention each slice would invent its own error shape,
pagination and date format, and permission checks would drift. Facts from the bundled Next.js
docs (`node_modules/next/dist/docs/app/guides/server-actions.md`, `data-security.md`,
`getting-started/route-handlers.md`):

- A Server Action is a POST reachable by anyone who can send it; render-time gating is not a
  security boundary. Next.js compares `Origin` with `Host` for actions only, not for Route
  Handlers. Action bodies are capped at 1 MB by default.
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
| Read data for a page | Server Component calling the slice's server-only query function |
| Mutation from our own UI (forms, buttons) | Server Action (`'use server'`, `src/modules/<slice>/actions.ts`) |
| Webhooks (Zalo, SMS), health, signed portal links | Route Handler |
| File upload (Excel import) and download (exports, receipts, error files) | Route Handler (streaming, own size limit) |
| Client-side lookups (search-as-you-type, polling an import's progress) | Route Handler `GET`, read-only |

No tRPC and no public REST API in v1. Server Actions are not used for reads.

### Layers inside a slice

`src/modules/<slice>/`: `schemas.ts` (zod), `queries.ts` and `commands.ts` (`server-only`,
functions take `tx` as their first argument), `actions.ts` / `app/**/route.ts` (entry points),
`index.ts` (functions other slices may call, also taking `tx`). Only entry points call
`requireStaff()` and `withTenant`, **once per request**, so cross-slice calls share one
transaction and one context.

Every entry point, in this order:

1. `const session = await requireStaff()` (`0004`); Route Handlers that mutate also call the
   shared same-origin check (below).
2. Parse input with zod. Unknown keys are rejected (`z.strictObject`). Never accept
   `tenantId`, `role`, actor ids, branch lists, computed prices or totals from the client;
   send references (ids) plus the user's change and re-read the rest.
3. Permission check: `can(session, "<slice>.<action>", { branchId })` from the platform's
   permission module, encoding `roles.md`. Fails fast with `auth.forbidden` before any write.
4. `withTenant(session.ctx, (tx) => command(tx, input))`. RLS (`0003`, `0006`) is the backstop
   if step 3 is wrong. A row hidden by RLS is reported as `not_found`, never as forbidden, so
   existence does not leak.
5. Return a DTO shaped for the screen (never a raw row; never `password_hash`, tokens or
   restricted figures the role cannot see), then `revalidatePath`/`refresh` as needed.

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
  success bodies are the DTO itself.

### Lists: keyset pagination, whitelisted filters and sorts

- **Cursor pagination everywhere.** Input `{ cursor?: string, limit?: number }` (default 50,
  max 200); output `{ items, nextCursor: string | null }`. The cursor is an opaque base64url of
  the last row's sort value and `id`; the query is `WHERE (sort_col, id) > ($1, $2) ORDER BY
  sort_col, id LIMIT n + 1` on an index `(tenant_id, [branch_id,] sort_col, id)`.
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
- Edits to existing records send the `updatedAt` they loaded; if the row changed meanwhile the
  command returns `conflict.stale` (optimistic locking).

### Security around the edges

- **Origin:** keep Next.js's built-in Server Action check. Do not set
  `serverActions.allowedOrigins` to a wildcard of all center subdomains: that would allow one
  center's page to post to another's. Mutating Route Handlers call a shared
  `assertSameOrigin(request)` helper (platform-owned); webhooks instead verify the provider's
  signature. `GET` never mutates.
- **Rate limits:** sign-in per `0004`. Other abusable or expensive operations (one-time codes,
  exports, imports, message sends) use the same Postgres-backed limiter keyed by tenant and
  user or IP, return `rate_limited`, and read limits from environment variables. Coarse per-IP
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

- One pattern per need: reviewers can reject a PR that reads through a Server Action, returns
  raw rows, sends display strings or skips `requireStaff()` → zod → `can()` → `withTenant`.
- Platform must provide `can()`, `assertSameOrigin()`, the error catalogue and the rate
  limiter before the first slice ships mutations; ux-content adds the `errors` namespace.
- No page numbers in staff tables, only next/previous; a screen that needs "page 7 of 12"
  needs a decision.
- Idempotency storage and optimistic locking need schema support (follow-up migrations).
