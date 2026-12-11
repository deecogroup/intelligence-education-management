# 0015 – Clickable design demo: static snapshot of the seeded app on GitHub Pages

**Status:** Accepted by the architect on 2026-12-10, under the owner's delegation of technical decisions.

## Context

The owner wants people browsing this public repository to *click through* the app's look and feel,
not only look at the screenshots in `docs/design/` (#349). There is no staging host (ADR 0001 is
open). Pages are Next.js 16 server components reading Postgres under RLS, so a screen cannot be
rendered without a database. Constraints: generated seed data only; rebuilt automatically on merge
to `main` (no manual deploys); little upkeep for `ux-content`; no second component library; no
demo-only branches in app code. GitHub Pages is free for a public repo but must be enabled by the
repository owner (Source = GitHub Actions).

## Options

1. **Static snapshot crawl.** In CI: migrate and seed a throwaway Postgres, build and start the
   real app, sign in per role with Playwright (as `scripts/design/capture-screens.mts` already
   does), save the rendered HTML and `_next/static` assets of a bounded set of routes, deploy to
   Pages. Screens are the real ones, always current, zero fixtures.
2. **Storybook with screen compositions on fixtures.** Needs a mocked data layer for server
   components, a second set of fixtures beside the seed, and stories kept in step with every
   screen. Adds tooling and upkeep; drifts from the real app. Rejected.
3. **Next static export of a demo route group with a mocked data layer.** Requires a second data
   path (or `if (demo)` branches) in app code, and `output: "export"` conflicts with server actions
   and the proxy. Distorts the app. Rejected.
4. **Option 1 without client JavaScript** (pure HTML). Most robust, but menus, tabs, dialogs and the
   phone navigation do not open. Kept as the automatic fallback of option 1.

## Decision

**Option 1, keeping client JavaScript, with option 4 as an automatic fallback.**

- **Build.** The demo build sets `DEMO_BASE_PATH=/<repo-name>` (read in `next.config.ts` as
  `basePath` only when set; production builds are unchanged), so every `Link`, asset and chunk URL
  works under the Pages project path and client-side navigation stays on-site. Pages cannot answer
  RSC requests; Next then falls back to a full page load of the saved HTML, so links keep working.
- **What is clickable.** Every link between captured screens (sidebar, bottom navigation, lists to
  detail pages, tabs, report drill-downs to captured targets); client-side widgets (menus, dialogs,
  phone tabs, branch switcher, child switcher) open. **Not working, by design:** saving anything
  (forms and server actions are intercepted by a small demo script that shows "demo, not saved"),
  sign-in and sign-out, query-string variants (`?week=`, `?child=`, filters: a static host ignores
  the query, so the default view shows), downloads and exports. Links to routes not captured land on
  a demo 404 page with a way back.
- **Roles.** Owner for `/staff/**` (incl. reports), teacher for `/teacher/**`, one parent for
  `/portal/**`, plus `/design-system` and the sign-in page as a visual. One static tree; the route
  prefixes do not overlap.
- **Kept current.** Workflow `Design demo` runs on every push to `main` and on manual dispatch; the
  snapshot shows the seed data as of the build date (the banner says so).
- **Fallback.** After capture, a smoke test opens the static site from a plain file server (no
  Next) and clicks the main navigation of each role. If it fails with JavaScript, the site is
  re-written without scripts (option 4, links rewritten to the `.html` files) and the job logs a
  warning, so the demo never goes dark.

## Public safety (all enforced by the build, failing it)

- **Data:** only `pnpm db:seed` data on a CI-local Postgres service. The workflow uses **no
  repository secrets**; every value is a throwaway literal like the CI jobs'.
- **Excluded routes, never fetched:** `/dev/**` (fake outbox), `/api/**`, `/l/**`, audit log and
  security/account screens, sign-out, any export or download. Crawl is an allow-list of route
  prefixes with a page cap, not an open spider.
- **Scrubbed and scanned output:** no cookies are written (HTML only; `Set-Cookie` never stored).
  A scan fails the build if the output contains: the crawl's session cookie values, the seed
  password, one-time codes or outbox markup, any environment value used by the build (database
  URLs and passwords, HMAC keys), e-mail addresses outside `*.example`, phone numbers outside the
  fake `0100` range, or `<form>` actions pointing off-site.
- **No working sign-in:** there is no server behind the demo; the sign-in page is a picture with
  a blocked form, and the landing page does not show credentials.
- Inline RSC payloads carry the same fake seed data the page shows; the scan covers them too.

## Consequences

- One small, build-time-only change to `next.config.ts`. A link that drops the base path (a
  hard-coded `<a href="/...">` instead of `Link`) is caught by the crawler's link check and fixed
  in the app, which is correct for any future base path anyway.
- New screens appear in the demo once their route is listed in the demo route file; screens with
  no seed data look empty, so seed data is part of a screen's done.
- The screenshots in `docs/design/screens/` remain for README readers and PRs, but the demo is the
  primary visual reference; refresh the images only for major layout changes.
- Pages must be enabled once by the repository owner (Settings → Pages → Source: GitHub Actions)
  and the repository variable `DEMO_PAGES=on` set; until then the workflow builds, scans and
  uploads the site as an artifact but skips the deploy job, so `main` stays green.
- If staging hosting is decided (ADR 0001), a live demo tenant may replace this; revisit then.

## Amendment (2026-12, issue #403): previews live side by side with main

A manual run no longer replaces main. Main is at the Pages root; a branch preview is at
`/<repo>/preview/<slug>/`, built with `DEMO_BASE_PATH=/<repo>/preview/<slug>`. Pages takes one artifact,
so the deploy job keeps the assembled site on the orphan branch `demo-site` (a single commit, force
pushed each time, so history does not grow), restores it, replaces its part (`scripts/design/demo-site.mts`:
root for main, `preview/<slug>` for a preview), prunes previews whose branch no longer exists (on main
deploys, from `git ls-remote --heads`), pushes the branch and publishes the whole tree. Deploys are
serialized by the shared concurrency group. `contents: write` is granted to the deploy job only, which
never runs for pull requests. Each build still scans and smoke-tests its own base path. The one root
`404.html` serves missing pages for the whole site, previews included.
