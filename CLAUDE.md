# Intelligence Education Management – project rules

Every agent and every session reads this file first. Keep it short and current; details live in `docs/`.

## What we are building

A multi-tenant SaaS web app that runs language centers end to end: students and families, leads, courses, enrolments, tuition and payments, classes, rooms and schedules, teachers (calendar, leave, pay), student care (attendance, lesson reports, homework, renewals), promotions, sales and commission, and an owner dashboard. Parents and students use a portal and receive messages through Zalo Official Account.

- **Web app only.** No native apps. Responsive: phone-first for teacher and parent/student screens, desktop-first for office staff screens. Optionally installable as a PWA.
- **Multi-tenant:** one center = one tenant = one subdomain (`<center>.<domain>`), with its own logo and colors. Centers have branches.
- **Production software**, not a prototype. Target: pilot go-live with the first tenant 6 weeks after kickoff.
- **Vietnamese first:** all user-facing text is Vietnamese, from the glossary in `docs/content/glossary.md`. Code, comments and docs are in English.

## This repository is PUBLIC

- **Never commit** real customer names, real personal data (students, parents, teachers, phone numbers), customer files (Excel, syllabi), pricing or commercial terms, secrets, keys, connection strings, or `.env` files.
- Refer to customers as "tenant" or "the pilot center". Sample data is generated and obviously fake.
- Business-sensitive analysis stays in the team's private workspace, not here.
- If you notice anything sensitive in a diff, stop and tell the owner instead of committing it.

## Team of agents (`.claude/agents/`)

| Agent | Owns |
|---|---|
| `analyst` | Stories, acceptance criteria, backlog (GitHub Issues), decisions-and-defaults register |
| `architect` | Schema and migrations (sole owner), tenancy and RLS design, API contracts, decision records, **the only reviewer and approver of PRs** |
| `platform-engineer` | Infra, CI/CD, environments, subdomains, auth, permissions plumbing, audit log, backups, monitoring |
| `ux-content` | Design system, theming, Vietnamese copy and glossary, message templates, UI checks on request |
| `fullstack-builder` | One vertical slice per session: API + screens + unit tests |
| `integrations-ai` | Zalo, SMS one-time codes, email, AI features, message queue |
| `qa` | Test plans, Playwright end-to-end tests, tenant-isolation and permission tests |

The owner (a human) is the Product Owner and makes all business decisions. The main session acts as orchestrator.

### How work is run: always through subagents

- **The main session is only the orchestrator.** It picks issues, plans the order, delegates, checks results, keeps the owner informed and opens or updates PRs. It does not write feature code, migrations, tests, copy or reviews itself.
- **Every task is delegated to the named agent as a subagent** (Agent tool with `subagent_type` set to the agent's name, e.g. `architect`, `fullstack-builder`). Each agent runs on the model set in its file: `architect` on Opus, all others on Sonnet.
- **One subagent per issue.** Give it the issue number, the slice, the branch name and the acceptance criteria; ask it to report what it changed, what it tested and any open question.
- **Follow the workflow order with subagents:** `architect` first if the schema or a contract changes, then `fullstack-builder` (or `integrations-ai` / `platform-engineer` / `ux-content`), then `qa` for tests, and `architect` last to review the finished PR.
- **Any PR that adds or changes a screen includes a `ux-content` step** (see "Look and feel on GitHub" in its agent file): demo route list updated, before/after screenshots in the PR, visual guide refreshed when the change is substantial.
- **Only the `architect` reviews and approves PRs.** No other agent posts PR reviews or approvals. The architect may ask `ux-content` for a UI and wording check and `qa` for test results as input to its review. For a PR the architect wrote itself (e.g. a migration), start a separate `architect` subagent run that did not write it to do the review.
- **Parallel work:** independent issues from different slices can run as parallel subagents, each on its own branch. Keep at most 2 builders running at once to stay within usage limits.
- **Usage limits:** if a subagent stops because of a usage limit, record where it stopped in the issue and continue later from that point; do not restart the work from scratch.

## Slices (each builder owns one)

- **A – Records & money:** Excel import, students and families, merge, courses, enrolments, payments, receipts, overdue, refunds/transfers/pauses, finance reports
- **B – Student care & portal:** syllabus, attendance, absences, lesson reports and exercises, make-up credits, renewals, parent/student portal
- **C – Schedule & teachers:** rooms, classes, sessions, holidays, clash checks, waiting lists, availability, leave, substitutes, teacher pay
- **D – Growth & owner:** leads, promotions, price calculator, vouchers, referrals, discount approval, targets, commission, owner dashboard

## Workflow

```
analyst story → architect (schema/contract OK) → fullstack-builder → qa tests → architect review (sole approver) → owner merges
```

1. Work only from a GitHub Issue with acceptance criteria. No issue, no code.
2. One issue per branch and per PR. Branch name: `<slice>/<issue-number>-<short-name>`, e.g. `a/42-excel-import-mapping`.
3. Small PRs. Unfinished features merge behind a feature flag, so `main` always deploys.
4. Never change the database schema yourself unless you are the `architect`. Ask for a schema change in the issue.
5. Never deploy by hand. Deployment happens only through GitHub Actions.
6. When a business rule is unclear, do not invent one silently. Use the default in `docs/decisions/defaults.md` if one exists; otherwise add a question to that file, implement the most reversible option as a tenant setting, and mention it in the PR.

## Engineering rules

- **Stack:** see `docs/decisions/0002-stack.md` (Accepted).
- **Tenancy:** every tenant-owned table has `tenant_id`, and Postgres row-level security enforces it. Every request is checked against tenant **and** allowed branches. Never query without tenant context.
- **Permissions:** role × branch. Tuition and payments, teacher pay, and sales commission each have restricted visibility (see `docs/specs/roles.md`). Test the restriction, not just the happy path.
- **Anything that differs between centers is a tenant setting**, not hard-coded: commission and promotion rules, message templates and timing, lead stages, overdue rules, holidays, pay rates, custom fields, roles.
- **Money:** store VND as integer amounts. Never floats.
- **Dates and times:** store UTC, display in the tenant's time zone (default `Asia/Ho_Chi_Minh`).
- **Minors' data:** collect only what the spec requires, record parental consent, log access to sensitive records in the audit log.
- **Portability:** Docker images, plain Postgres, storage/email/SMS behind adapters, config only through environment variables. Hosting is not decided (`docs/decisions/0001-hosting.md`).
- **Tests:** unit tests with every change; Playwright tests for every user-visible story; the tenant-isolation suite must pass on every PR.
- **Reports:** every new or changed report follows `docs/design/report-dashboards.md` (analytics dashboard: header + filter bar with period presets, KPI tiles with delta and sparkline, one trend panel, ranked breakdown panels, folded table) in addition to `docs/specs/reports.md`. Where an issue's wording differs (e.g. "figure cards, grouped bars, folded table"), the dashboard doc wins on look.

## Definition of done (every PR)

- [ ] Meets the issue's acceptance criteria
- [ ] Unit tests and relevant Playwright tests added and passing
- [ ] Tenant-isolation and permission tests pass
- [ ] Works at 375 px (phone) and 1280 px (desktop); route added or updated in `scripts/design/demo-routes.mts`; before/after screenshots at both widths in the PR description for user-facing changes; when a screen changes substantially, refresh its image in `docs/design/` (`scripts/design/capture-screens.mts`, see `docs/design/README.md`)
- [ ] Reports only: follows `docs/design/report-dashboards.md` and its section 11 done list
- [ ] All user-facing text in Vietnamese from the glossary; no hard-coded strings outside the i18n files
- [ ] No secrets, real data or customer names in the diff
- [ ] Architect approved (the only review that counts)

## Where things live

- `docs/specs/` – product spec per module, roles and permissions
- `docs/decisions/` – decision records (`NNNN-title.md`) and `defaults.md`
- `docs/content/` – glossary, message templates, copy guidelines
- `docs/design/` – visual guide (screenshots of the main screens at 375 px and 1280 px) and the clickable demo (GitHub Pages, rebuilt on merge to `main`)
- `docs/runbooks/` – deploy, restore, incident
- `infra/` – infrastructure as code
