# 0014 – Charts: server-rendered bar charts, no chart library

**Status:** Accepted by the architect on 2026-12-09, under the owner's delegation of technical decisions.

## Context

Issue #300 turns Reports → Students into a chart-first view; the owner dashboard
(`docs/specs/07-owner-dashboard.md`) will need trends and branch comparisons next. Requirements
that shape the choice:

- Every bar, point and summary figure opens the student list behind it, as a **real link**
  reachable by keyboard and tap, not a click handler on a canvas or SVG shape.
- An accessible text alternative; series distinguishable without colour; WCAG contrast.
- Readable at 375 px and 1280 px; touch targets of `--spacing-touch` (2.75rem) on phones.
- Tenant theming through the CSS variables of `src/lib/theme/tenant-theme.ts`.
- Next.js 16.5 with `cacheComponents`, React 19.3, pages are server components; no CSP is set
  today, but inline scripts or `eval` should not become a reason we cannot add one.
- The figures are small: at most 24 months × 4 measures, 7 leaving reasons, a handful of branches.

## Options

1. **Recharts 3.11.3** (checked on npm 2026-12-09; peer `react ^19` fits). Client-only
   (`"use client"`), `ResponsiveContainer` renders nothing on the server so the chart pops in after
   hydration; pulls in `@reduxjs/toolkit`, `react-redux`, `immer`, `victory-vendor` (d3). Bars are
   SVG shapes with `onClick`; turning each into a link needs a custom shape per chart and fights its
   own keyboard layer. Unpacked size about 9 MB.
2. **Chart.js 4.6 / ECharts 6.1.** Canvas: no links inside the chart at all, text alternative
   entirely separate, larger bundles. Rejected.
3. **visx 4.0** (low-level d3 + React). Flexible, but still client-side for responsive sizing,
   needs `@react-spring/web`, and we would write most of the chart ourselves anyway.
4. **No library: small server-rendered chart primitives** (HTML/CSS bars, each bar a `next/link`),
   in `src/components/charts/`.

## Decision

Option 4. Charts are server components built from HTML lists and CSS widths/heights set from a
pure scale function: zero client JavaScript, present in the server HTML (no layout shift, simple
Playwright locators), every bar a normal link with an `aria-label`, values printed as text next to
each bar, colours from design tokens (`bg-primary-text`, `bg-muted-foreground`), so tenant
branding and contrast rules apply automatically. Series are separated by **small multiples**
(one titled panel per measure) rather than by colour and legend.

No new dependency is added.

## Consequences

- Only bar-style charts (vertical columns, horizontal rows) and figure cards are available. No
  tooltips, zoom, animated or continuous line/area charts.
- Shared primitives live in `src/components/charts/` with unit tests (scale function and static
  markup); new screens reuse them instead of hand-rolling bars.
- **Revisit** when a screen needs a true line or area chart, dense time series, or interactive
  exploration (likely the owner dashboard). Recharts 3.x is then the first candidate, loaded only on
  that screen with `next/dynamic`, with links kept outside the chart (figure cards and the data
  table) for drill-down.

## Amendment 1 (2026-12-09): one combined chart per question, data-driven series

**Context.** The owner asked for all measures in one chart instead of four panels, so that a fifth
or sixth measure later is "just another series". Small multiples do not scale that way.

**Options.** (a) Recharts 3.x line or grouped-bar chart, links kept outside the chart; (b) keep
option 4 and add a **grouped bar** primitive. (a) still cannot put a link on each point, adds the
client bundle and hydration pop-in for figures that remain small (24 groups × a few series).

**Decision.** (b). `src/components/charts/grouped-bars.tsx`: one server-rendered chart whose
groups are months (trend) or branches (comparison) and whose series come from a **registry**
(`src/features/student-reports/series.ts`); every bar is still a link. Series are told apart by a
legend plus **colour and pattern** (solid, stripes, dots, ...) and, on phones, by a printed short
label in every cell. Colours are new theme tokens `--chart-1..5` and `--chart-neutral`:
`chart-1` is the tenant's `primary-text`, the others come from a fixed list of hues (teal `#0f766e`, orange `#c2410c`, violet `#7c3aed`, pink `#be185d`, lime
`#4d7c0f`: each at least 35 degrees from the others and 4.5:1 on white, so at least 3:1 on any
background the theme allows) with any hue too close to the tenant's primary skipped. Series can be hidden
through legend links that write `hide=` into the URL (no client JavaScript). The "small multiples"
sentence of the decision above is superseded; leavers by reason stays a single-series `BarList`.

**Consequences.** Adding a measure = a registry entry, its figures field and its glossary strings;
no new panel. Dense ranges (many months × series) print values only in the cell's accessible name,
hover title and the folded tables, not above every bar on desktop. The Recharts revisit trigger
above is unchanged.
