# 0002 – Technology stack

**Status:** Accepted by the owner on 2026-12-07.

## Proposal

| Area | Choice | Why |
|---|---|---|
| App | Next.js (App Router) + TypeScript | One codebase for staff, teacher and portal screens; server actions; strong agent support |
| UI | Tailwind CSS + shadcn/ui | Consistent design system, easy theming per tenant |
| Database | PostgreSQL 15+ with row-level security | Multi-tenant isolation as a second layer; portable across providers |
| ORM / migrations | Drizzle ORM (alternative: Prisma) | Typed queries, plain SQL migrations, works well with RLS |
| Jobs / queue | pg-boss in a worker container | No extra infrastructure; portable |
| Auth | Auth.js or a small custom session layer (decide in week 1) | Staff password login + parent phone one-time code |
| i18n | next-intl | Vietnamese first, English later |
| Testing | Vitest (unit), Playwright (end-to-end) | Standard, fast, CI-friendly |
| Errors / traces | Sentry + OpenTelemetry | Provider-independent |
| CI/CD | GitHub Actions → Docker images | No manual deploys |
| Infra as code | Terraform / OpenTofu | Portable across providers |

## Consequences

Builders and agents assume this stack once Accepted. Changes after week 1 are expensive.

## Small libraries added since

| Library | Used for | Added in |
|---|---|---|
| fflate | Reading `.xlsx` files (zip) in the import wizard; no dependencies, MIT | #11 |
