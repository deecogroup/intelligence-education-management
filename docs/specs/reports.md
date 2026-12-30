# Reports: the shared chart-first pattern

Owner request: every report leads with charts, not tables, and reads as an analytics dashboard (issue #382). **Look and layout:** `docs/design/report-dashboards.md` (header, filter bar, KPI tiles, trend panel, breakdown panels, folded table; live sample on `/design-system`). **This page:** the data, permission, money and accessibility rules every report keeps. Technical basis: `docs/decisions/0014-charts.md` with Amendment 2 (server-rendered bars, line trend and sparkline; no chart library, no client JavaScript). Roles: `roles.md`. Number and word rules: `docs/content/glossary.md` ("Numbers and money").

This applies to every report and dashboard in the app (finance, students, pay, commission, sales, promotions, owner overview, usage). It does not apply to workflow screens (approving one statement, a ledger, an overdue list) except that their aggregate header figures follow the same cards rule. A report story is not done until it follows this page; QA tests it from the checks below.

## 1. Page layout, top to bottom

The visual form of each part is in `docs/design/report-dashboards.md` (sections 1 to 8); the content rules are here.

1. **Header and filter bar** (`DashboardHeader`, `FilterBar`): title, **one** subtitle line and the as-of line where it matters; no explanatory paragraph above the figures (explanations go into a panel's folded `Giải thích`). Period presets, branch picker and export in one bar; everything is a URL parameter and works before JavaScript (period rules in section 1a).
2. **KPI tiles** (`KpiRow`, `KpiTile`): the headline figures of the period. A **flow** (cash, enrolments, refunds) is the total of the period's months; a **balance** (outstanding, headcount) is its value at the end of the period. Each tile carries a change chip against the previous period (`Kỳ trước`: the same number of months immediately before; for a balance, its value at the end of that period) with arrow, sign and percent, the full signed amount in the screen-reader text (`Tăng 1.300.000 ₫ (12%) so với kỳ trước`). Previous period zero: `Kỳ trước: 0`, never a percentage. A sparkline shows the period's months (none for a one-month period).
3. **Main trend panel**: the figures over the selected months, one chart (section 2), series from the registry (section 6).
4. **Breakdown panels**: parts of a total (by method, reason, type, course, stage, source), ranked lists with share.
5. **Branch comparison** (a breakdown panel): only when the user may see more than one branch (for this report's data, not for all data). Omitted for one branch, and never shown to a role that has no branch totals for this data (for example sales on money figures: they see their own figures only).
6. **Detail table(s)**, folded under `Xem bảng số liệu`: the former table, unchanged in content. It is the accessible text alternative and the place for exact amounts.

**Captions and footnotes.** A chart's title is its panel's `h2`; the `figcaption` is visually hidden (`framed={false}`) and only names the chart for assistive technology. No caption or footnote restates the legend or the title. A line under a panel title stays only when it carries a rule the figures depend on (as-of date, `Tháng này chưa kết thúc`, branch scope); everything else moves to the panel's `Giải thích` or is deleted.

### 1a. Period: presets and the `months` parameter (decided for #382 phase 2)

- **Presets** `Tháng này`, `3 tháng`, `6 tháng`, `12 tháng` are links that set `months=1|3|6|12`: a rolling range of that many months **ending with the current month** (so a bookmark keeps moving). `months` is optional; any other value is ignored.
- **Default unchanged: 6 months** ending with the current month (`CASH_DEFAULT_MONTHS`), so a report without parameters looks at the same range as today, and the `6 tháng` preset is the active one.
- **Precedence.** A valid `months` wins over `from`/`to`. Without `months`, `from`/`to` are read exactly as today (bookmarks, back links from lists keep working). Preset links drop `from`/`to`; the branch form carries `months` (or `from`/`to`) as hidden inputs, and `hide=` is carried everywhere.
- **Resolved range downstream.** The page resolves `months` into `from`/`to` once, in the report's params parser (pure, unit-tested next to `parseCashParams`). Drill-down links, the export link and the service call use the resolved `from`/`to`; the export route and list pages do not learn `months` (section 10: export unchanged).
- **Active preset.** The preset whose range equals the resolved range is `aria-current`; a custom `from`/`to` range from an old link shows no active preset and the range in the subtitle. The visible from/to selects are removed from the bar; a visible custom-range picker is not part of phase 2 (question in `docs/decisions/defaults.md` if the owner wants it back).
- **Unfinished month.** Every preset includes the current month, so flow tiles carry `Tạm tính` and the trend marks the month `Tháng này chưa kết thúc` (section 7). The change chip compares with the same number of full months before, as today.
- **Single month-end reports** (earned and outstanding) keep their **month select** in the filter bar, no presets and no `months`: the figures are balances at one month end, not a range. Its sparklines and trend cover the six month ends up to the chosen month, from the one range query it already has.

A section with nothing the user may see, or no data, is omitted (section 5 and 8), not shown as zeros.

## 2. Which chart for which question

| Question | Form | Primitive |
|---|---|---|
| How did 2 or 3 measures of one unit and similar size move over months | Line trend, at most 3 series | `TrendLine` |
| How did one measure move over months (the bar itself is the message) | Solid columns, one series | `GroupedBars` (one series) |
| A headline figure's recent shape | Sparkline on the tile (summary, not a chart) | `Sparkline` via `KpiTile` |
| Which parts make up the total (method, reason, type, age bucket) | Horizontal bar list with count/amount and share | `BarList` |
| Who or what ranks highest (leaderboard, courses, branches on one figure) | Horizontal bar list, sorted, own row marked | `BarList` |
| One value against a target (sales target, fill rate) | Progress bar with `role="progressbar"`, the value and the target printed | existing `ProgressBar` in `src/app/staff/commission/dashboard/parts.tsx`; move to `src/components/charts/` (with tests) when a second screen uses it |
| Branches against each other over several measures | Grouped bars, one group per branch | `GroupedBars` |
| Single figure | Figure card, no chart | |

No pie or donut, no dual axes, no stacked area. Line trends are allowed through `TrendLine` only (ADR 0014 Amendment 2); no other line or area chart. Bars start at zero; the trend's y-axis starts at zero and goes below zero only when a value is negative (all-non-negative charts are unchanged). Bar lists keep length 0 with the word "Âm" for a negative value.

- **One unit per chart.** All series in one `GroupedBars` or `TrendLine` share one scale, so they must share a unit: money with money, counts with counts. Revenue and enrolments are two charts, never one.
- **Similar magnitude.** Series in one chart are of similar size: if a series' largest value is below about a fifth of the largest series' largest value, it does not share the chart (it is drawn flat on the axis). It becomes a KPI tile with a sparkline, or its own panel. Example: refunds (hundreds of thousands) never share a chart with cash collected (tens of millions); a balance (outstanding) never shares one with monthly flows.
- **No stacked bars** (the primitives do not stack). Parts of one figure (approved and draft, cash and refunds) are separate series side by side.
- **Targets** are their own series (`chart-neutral` with a distinct pattern, labelled `Chỉ tiêu` (glossary `target`)) or a progress bar; a month without a target has no target cell, not a zero. There is no reference-line primitive; adding one is a change to `src/components/charts/` with tests.
- **Negative values** (net after refunds can be below zero) draw no bar (`barPercent` returns 0) and print the signed value in the label, accessible name and table.

## 3. Drill-down

Every figure card, bar and list row is a real link (`next/link`) to the rows behind it, filtered the same way (same month, branch, series). `GroupedBars` and `BarList` link only bars with a value above 0; a zero or negative value is not a link, and the folded table is the route to its rows. It is reachable by keyboard (Tab, Enter) and by tap, with a touch target of at least 2.75rem on phones. If no list exists yet for a figure, the figure is plain text, never a dead link. Opening a list that carries restricted data is audited as it is today. A drill-down never shows more than the user could already open from the existing screens.

## 4. Money

- VND integer only. Compact form on cards, axes and bar labels follows the glossary (`12,5 triệu`, `2,3 tỷ`). Where space is too tight even for that on a phone, ux-content may add a short form (`12,5 tr`) to the glossary first; builders do not invent one.
- The accessible name of every bar and card, and the folded table, carry the **full** amount (`12.500.000 ₫`). Never only the rounded one. The compact label and the full amount must come from the same integer.
- Negative amounts (refunds, deductions) keep the sign in the label and the table.
- Cash collected, revenue earned, received-not-earned, outstanding: each figure uses the labelled terms from the glossary; two different measures are never put in one series.

## 5. Permissions: a chart never shows what the table hides

- Charts are built from the same service call, as the same user, as the table. No separate, wider query. Figures, bars, axes (max value), legend entries, tooltips and accessible names all use only rows the user may read.
- Restricted data (`roles.md`): tuition and payments (owner, branch manager, accountant, sales of the branch; finance totals not for sales), teacher pay (owner, accountant, HR, branch managers of their branches, teacher own approved only), commission (owner, accountant of assigned branches, branch managers of their branches, sales own only). Leaderboard shows rank without other people's amounts for sales.
- A series or section the user may not see is **omitted** (no bar, no legend entry, no zero, no placeholder). A bar's scale and a total must not let a user compute a figure they may not see (no total that includes branches or series outside their permission; the branch comparison lists only the user's branches). Series the user hid with a `hide=` legend link are a view choice and do not change totals.
- Draft values follow the read rules too: a teacher never sees a draft pay figure, and a salesperson never sees a draft commission statement amount (their current month may show the running total of their own commission lines, labelled `Tạm tính`).
- Branch scope: one branch, all of the user's branches, never others. Roles refused today (403, audited) stay refused, before anything is looked up.
- Export contains only what the user may see, as today. Charts are view-only and not exported.

## 6. Reuse and series registry

- Build with `src/components/charts/` (`GroupedBars`, `BarList`, scale, chart-style). New shared needs are added there with unit tests, not hand-rolled per page. Required shared additions, each made by the first story that needs it and reused by later ones:
  - Progress bar and figure card with change.
  - (a) A text label per `GroupedBars` bar. `ChartCell` has no label field and prints the raw `cell.value` today, so money would show `12500000` instead of `12,5 triệu`; `BarList` already has `valueText`, and `GroupedBars` gets the equivalent.
  - (b) A provisional flag per bar in `GroupedBars`: one month's bar is marked by pattern plus label, not a whole series.
  - (c) A highlighted row in `BarList` (own row in a leaderboard, best and worst in the owner dashboard), marked by label and pattern, not by colour alone.
- **Glossary terms**: `Tạm tính` is confirmed (glossary, `provisional`), as is `Chưa vào bảng` (`commissionUnfiled`; the legend and accessible name read "Tạm tính (chưa vào bảng)"). `Kỳ trước: 0` stays a proposal for ux-content to confirm. (`Bản nháp` and `Tháng này chưa kết thúc` are already in use and are not proposals.) Builders do not invent wording.
- One **series registry** per report in `src/features/<report>/series.ts` (as `src/features/student-reports/series.ts`): key, glossary label, short label, colour token (`chart-1..5`, `chart-neutral`), pattern, line style and marker (for `TrendLine`), value getter, drill-down kind. Cards, chart, legend and the folded table iterate it; a new measure is one registry entry plus its glossary strings.
- **Fills (decided for #382 phase 2): solid by default.** Registries move to `pattern: "solid"` for the first series. A heavy pattern (`diagonal`, `dots`, `cross`, ...) is used only on the second and later series of a bar chart that shows two or more series at once (branch comparison), because colour alone does not separate the series in greyscale (section 9). A provisional bar uses `light` plus its word. In a `TrendLine`, series are separated by line style and marker, never by pattern.
- Series can be hidden through legend links that write `hide=` into the URL; the last visible series cannot be hidden. No client JavaScript is required.
- No new chart dependency without a new decision record.

## 7. Provisional and draft values

Values from drafts (a pay or commission statement not yet approved, the current unfinished month, estimates) are visually different **and** labelled: a distinct pattern plus the word (`Tạm tính`, or `Bản nháp` for statements), in the legend, in the accessible name and in the folded table. Colour alone is never the signal. The current month is marked `Tháng này chưa kết thúc`. Provisional values are never added into an approved total without saying so.

## 8. States

- **No data in the period:** one empty state with the existing wording pattern, no charts.
- **One month:** cards and breakdowns show; the trend chart shows the single group (no empty axis); the previous-period change is shown if the previous period has data.
- **Zero value in a month for a series the user may see:** a zero-height bar with the value `0` (distinct from an omitted series).
- **Loading and errors:** as other report pages (Suspense, error state); no layout shift when the chart appears (server-rendered).

## 9. Accessibility and responsive

- 375 px: cards in two columns, trend chart readable with a printed short label per cell or a horizontally scrollable chart with the folded table as fallback; legend wraps; no horizontal page scroll. 1280 px: cards in one row where they fit, charts and branch comparison side by side where space allows.
- Contrast at least 4.5:1 for text, 3:1 for bars against the background (tokens already meet this). Series differ by colour **and** pattern; the legend shows both.
- **Measured (issue #331).** Contrast of the chart tokens in `src/app/globals.css` against white: chart-1 6.70, chart-2 5.47, chart-3 5.18, chart-4 5.70, chart-5 6.04, neutral 7.58, all above 3:1. The series differ from each other by only 1.04 to 1.46, so in greyscale colour alone does not separate them: **the pattern carries the greyscale distinction.** Rules that follow: in a bar chart with two or more series, at most one series is solid and no two share a pattern (unit test `src/components/charts/series-patterns.test.ts` over every report chart's series config; phase 2 updates it to this rule); in a `TrendLine`, no two series share a line style or a marker (same test file); dots are 3.2 px in diameter on a 7 px grid, clearly coarser than the 1 px diagonal stripes; the legend swatch (`SeriesSwatch`) draws the same pattern as the bars. No colour token changed.
- Each chart has a visible title (the panel's `h2`), a visually hidden `figcaption`, a list/table semantic structure, and an accessible name on every bar (`<label>, <series>: <full value>`) and every `TrendLine` month label (`<month>: <series> <full value>; ...`). KPI tiles read the full amount from visually hidden text (not `aria-label` on a plain element).
- The folded table is a real table, always in the page (not loaded on demand), and keyboard reachable.

## 10. Export, filters, performance

- Where a report has an export (Excel, PDF), it is unchanged in content, route, audit entry and permissions; the chart-first change must not touch it. A screen without an export does not gain one.
- Filters, URL parameters and defaults are unchanged unless the story says so. The dashboard conversion (#382 phase 2) adds the optional `months` parameter (section 1a) and keeps the 6-month default.
- A report with an existing time target keeps it (for example under 2 seconds at pilot size). A new trend (for example earned and outstanding over six month ends, payroll over the last six periods, sales monthly trends) may add one query covering the whole range, never one query per month (no N+1), plus at most one query for the previous period. The existing time target stays. Where a trend is too heavy for that, the architect decides between fewer months and a snapshot before building (note kept in #323).

## 11. Acceptance checklist for any report story or conversion

1. Layout order of section 1; omitted sections when empty or not permitted.
2. Cards with previous-period change; trend (one unit per chart, no stacking); at least one breakdown where the data has one; branch comparison for users with more than one branch.
3. Each figure, bar and row links to its rows; keyboard and tap tested.
4. Money: compact label, full amount in accessible name and table; integers only.
5. Provisional values distinct by pattern and label.
6. Permission tests: each denied role gets 403 as before; a restricted series or branch is absent from the HTML (query the page as that role, not only the UI); sales see own only where `roles.md` says so.
7. 375 px and 1280 px screenshots; contrast; series distinguishable in greyscale.
8. Folded table present and equals the chart's figures to the đồng.
9. Export unchanged where one exists (existing export test passes untouched); no export added where there was none.
10. Vietnamese from the glossary; no strings outside the i18n files.

## Where each report stands

| Report | Screen | Form today | Conversion issue |
|---|---|---|---|
| Students | `/staff/reports/students` | Dashboard | Done (#300, #384) |
| Cash collected, refunds, transfers, pauses | `/staff/reports/cash-collected` | Chart-first | Done (#322) |
| Earned and outstanding, overdue by age | `/staff/reports/earned-outstanding` | Dashboard | Done (#323, #386) |
| Sales dashboard | `/staff/commission/dashboard` | Chart-first | Done (#324) |
| Commission overview and statements list | `/staff/commission`, `/staff/commission/statements` | Chart-first | Done (#325) |
| Payroll periods and period overview | `/staff/payroll`, `/staff/payroll/[periodId]` | List and table | #326 |
| Teacher's own pay | `/teacher/pay` | List of months | #327 |
| Pay and commission in finance reports | Reports > Finance | In review (#170) | #328 |
| Sales targets | `/staff/commission/targets` | Entry form with progress | Not converted: an entry screen; progress is on the sales dashboard |
| Statement detail, approvals, ledger, overdue list | various | Workflow screens | Not converted |
| Owner overview: money (cards, three trends, overdue by age, branch comparison) | `/staff/overview/money` (hub `/staff/overview`) | Chart-first | Done (#156) |
| Promotion usage: discounts by type, referrals, promotions | `/staff/reports/promotions` | Chart-first (#166, behind `FEATURE_PROMOTION_REPORTS`) | Done (#166) |
| Owner overview money, students and growth, branch comparison, teaching and parents | built | `/staff/overview/money`, `/students`, `/teaching`, `/compare` | Dashboard pattern (#156, #157, #158, #160) |
| Owner comparison by course and level (four figures: revenue earned, students studying, new, left) | built | `/staff/overview/compare?by=course`, `?by=level` | Dashboard pattern, breakdown-led like the branch comparison (#505) |
| Owner overview costs and margin (`/staff/overview/costs`) | built (#159) | Dashboard pattern | Done (#159) |

Umbrella: #321.
