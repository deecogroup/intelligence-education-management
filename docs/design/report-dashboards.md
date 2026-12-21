# Report dashboards: the analytics pattern

Issue #382 (phase 1). Owner feedback on the live demo: the reports "do not look user friendly" and should be "more analytics like". This page is the pattern every report converts to (phase 2, one issue per report). It sits on top of `docs/specs/reports.md`, which keeps all its rules: drill-down (section 3), money (4), permissions (5), provisional values (7), accessibility (9), export (10). Where this page and that spec differ on look, this page wins; on data and permissions, the spec wins.

Live sample: `/design-system`, section "Báo cáo dạng dashboard" (in the clickable demo). Primitives: `src/components/charts/` (`KpiTile`, `KpiRow`, `Sparkline`, `DashboardPanel`, `PanelGrid`, `DashboardSkeleton`, `FilterBar`, `DashboardHeader`, `periodPresets`, `TrendLine`, `BarList framed={false}`).

## 0. Audit of today's screens (earned-outstanding, as the example)

- A 4-line explanatory paragraph and a second "as of" paragraph sit before anything useful; on a phone the first figure is below the fold.
- The filter is a separate 2-field form with a submit button ("Xem báo cáo") below it; changing the month is 3 steps.
- Five figure cards are small and use long labels ("Doanh thu đã ghi nhận lũy kế"); the change text wraps over 2 lines; no compact trend in the card.
- The trend puts three series of very different size in one bar chart with heavy diagonal hatching on every bar, tiny 10 px labels and zeros printed; it reads as noise. Seen on the phone: a list of three mini bars per month, 18 rows.
- Breakdowns are thin grey bars in bordered boxes, and the same facts are repeated in footnotes and captions (5 captions on one screen).
- No visual grouping: everything is a bordered rectangle of equal weight on a white page.
- Same pattern in the other chart-first reports (cash, pay and commission, sales dashboard, commission overview): they were built against `reports.md` section 1 literally, with the same intro paragraph, form and caption habit.

## 1. Page header and filter bar

1. `DashboardHeader`: h1 (`text-xl`, `lg:text-2xl`), **one** subtitle line (what the report answers, max about 80 characters), and one small "as of" line when it matters (`Tính đến hết ngày 31/12/2026`). No paragraph.
2. `FilterBar` right under it, one rounded card, one row at desktop, wrapping on a phone:
   - **Period presets** as a segmented control of plain links: `Tháng này`, `3 tháng`, `6 tháng`, `12 tháng` (URL parameter `months`; a report that works on one month end, like earned-outstanding, uses its month picker as a select in the same bar and no presets). Active preset has `aria-current`. One tap, works without JavaScript.
   - **Branch picker** (native select) with `Tất cả chi nhánh`, next to a small `Áp dụng` button; rendered only for users who may see more than one branch (reports.md section 5). Hidden parameters (`hide=`, `months=`) are carried.
   - **Export** (`Xuất Excel`) aligned right in the same bar; unchanged route and permissions.
3. Explanation text that is today a paragraph moves to the **help** of the panel it explains (`DashboardPanel` `help`, a folded `Giải thích` details with an "i"), or becomes the subtitle if it fits one line. Footnotes and captions that restate the legend are deleted; those that carry a rule (as-of date, "Tháng hiện tại chưa kết thúc", branch scope) stay as one short line under the panel title.
4. A refused role sees the same forbidden state as today, before anything is looked up.

## 2. Layout, spacing and type scale

- Page: `max-w-6xl`, vertical gap `gap-3` (phone) and `gap-4` (desktop). Optional soft page tint (`bg-muted/40`) behind the cards; cards are white.
- Cards (tiles and panels): `rounded-xl border bg-card shadow-sm`, padding `p-3` phone, `p-4`/`p-5` desktop. No other box styles on a report.
- Type: h1 20/24 px semibold; panel title 16 px semibold (`h2`); KPI value 24 px (phone) / 30 px (desktop) semibold, tabular numerals; labels and subtitles 14 px muted; chips, ticks, captions 12 px (never below 11 px).
- Order: header, filter bar, KPI row, main trend panel, breakdown panels (2-column grid at `lg`, 1 column on a phone), branch comparison (a breakdown panel, only when allowed), folded detail table. Same order as `reports.md` section 1, minus the free-standing section headings (panel titles do that job).
- Colour: no new tokens. Tiles and panels use `card`, `border`, `muted`; series use `chart-1..5`; change chips use `success`, `destructive` at 10% tint with the token as text colour (6.5:1 and above on the tint). Tenant theming applies through the same variables.

## 3. KPI tile row (`KpiRow` + `KpiTile`)

- 2 columns on a phone, 4 across at desktop (up to 5 where they fit; more than 5 tiles means the extra ones are breakdown panels, not tiles).
- Tile: short label (at most 3 words, sentence case; the long glossary label goes into the accessible name or the help), **big number** in the short money form (full amount as visually hidden text), **delta chip**, optional **sparkline** of the selected period's months (none for `Tháng này`; summary `6 tháng gần nhất, từ 1,8 triệu đến 1,3 triệu`). Flows are the period total, balances the value at the period end (reports.md section 1).
- Delta chip: arrow (▲ ▼) plus a signed percent (`+12%`, `−6%`), coloured by meaning: `deltaTone(direction, moreIsBetter)` makes a rise in outstanding tuition red and a rise in cash green; no judgement (grey) when neither is better (headcount, `Kỳ trước: 0`, flat). The screen-reader text says the full amount: `Tăng 1.300.000 ₫ (12%) so với kỳ trước`. Previous period 0: grey chip `Kỳ trước: 0`, no arrow, no percent. Colour is never the only cue: arrow and sign carry it (reports.md section 9).
- Provisional figure (a draft, an unfinished month): the word `Tạm tính` in a dashed outline on the tile; wherever the same figure is a bar, the light pattern too (section 5).
- The whole tile is one link to the rows behind it (reports.md section 3) when such a list exists; otherwise a plain tile. Tiles are 2.75rem or taller.

## 4. Main trend panel

- One panel, full width, title `Diễn biến theo tháng` plus a one-line subtitle naming the measures and months. Legend inside the chart, actions slot holds `Xem bảng số liệu` as a link to the folded table.
- **One unit, at most 3 series, and series of similar size.** A measure ten times larger than the others (outstanding tuition against monthly refunds, a balance against flows) is not drawn in the same chart: it becomes a KPI tile with a sparkline, or its own panel. This replaces "three series in one grouped chart".
- **Form.** Two to three money series over 6 to 12 months: `TrendLine` (line, soft area under the first series only). One series of counts or amounts per month where the bar itself is the message (cash per month, enrolments): solid-fill columns (`ColumnTrend` or `GroupedBars` with a single series). Parts of a total are a ranked list (section 6), not a chart.
- **Look.** Solid colours only; rounded bar tops; light gridlines at five round values from zero (`niceMax`); y-axis labels in the compact money form, 11 px; month labels `T7 … T12` (phone with more than 8 months: bare numbers `1 … 12`, see section 9; year markers such as `T1/26` keep their "T", so a 12-month report across a year boundary reads `T1/26 2 3 …`); the current month in a soft highlight band with the word `Tháng hiện tại chưa kết thúc` under the plot, its values printed; other months print values only in the accessible name and the table (no clutter).
- **Series without colour only** (reports.md section 9): line style (solid, dashed, dotted) plus marker shape (circle, square, diamond) plus colour; the legend shows all three. Bars keep their series colour and use pattern only as below.
- **Provisional.** A provisional bar uses the new light hatch (`pattern: "light"`: thin stripes every 8 px, the bar stays mostly solid) with the dashed outline and the word; a provisional line marker is a hollow dashed marker. Solid is the default fill: the heavy `diagonal`, `dots`, `cross` patterns stay available only to tell two bar series of one chart apart, and a chart that needs them is a sign it has too many series.
- **Drill-down.** In `TrendLine` each month label under the plot is one real link (2.75rem) whose accessible name lists all values of the month with full amounts; per-series drill-down stays on the KPI tiles and in the table. Bars stay links per bar.
- **States.** One month: the single group, no line. Zero month: marker on the axis, value `0` in the name and table. No data: panel replaced by the shared empty state (section 8).

**ADR 0014 Amendment 2 (accepted 2026-12-11).** `TrendLine` and `Sparkline` are accepted for reports. The open questions of phase 1 are settled in `docs/specs/reports.md`: period presets and the `months` parameter (section 1a, default 6 months unchanged), earned-outstanding keeps its month select (section 1a), solid fills in the registries (section 6), similar magnitude (section 2).

## 5. Provisional and draft values

reports.md section 7 stands: pattern **and** label. Lighter look: the pattern is applied only to the provisional bar or marker, never to the series by default (`pattern: "light"` in `chart-style.ts`); the word `Tạm tính` or `Bản nháp` is on the tile, in the legend, in the accessible name and in the table.

## 6. Breakdown panels (`DashboardPanel` + `BarList framed={false}`)

- Cards in a 2-column `PanelGrid` at desktop, stacked on a phone; the panel title says the split (`Theo hình thức thanh toán`, `Theo khóa học`, `Theo chi nhánh`).
- Ranked list, largest first, at most 6 rows then `Xem tất cả` (the folded table), each row: label, rounded bar on a light track, value in the compact form and the **share** (`21,4 triệu · 68%`). The share comes from the same integers; shares of a total the user may not see are not shown (reports.md section 5).
- Own row (leaderboard): `highlight` as today. Overdue by age: the same list, oldest bucket last, bar colour stays neutral (no red ladder).
- Branch comparison is one more breakdown panel: a `BarList` per measure, or a two-series `GroupedBars` with `framed={false}`; omitted for one branch.

## 7. Detail table

Folded at the bottom in a card (`details`, summary `Xem bảng số liệu`, same wording and place as today), always in the page, a real table with the full amounts and the provisional marker. Export keeps its content.

## 8. States

- **Empty:** the shared `EmptyState` (`Chưa có dữ liệu trong khoảng này`, hint to widen the period); header and filter bar stay so the user can change the period.
- **Loading:** `DashboardSkeleton` as the Suspense fallback (header, tiles, one large panel, same sizes, so nothing jumps).
- **Error:** the shared `ErrorState` with `Thử lại`.
- **Refused:** `ForbiddenState`, unchanged.

## 9. Responsive and accessibility

- **375 px:** one column; presets fill the width (each 2.75rem tall); branch picker and `Áp dụng` on the next line, export under them; KPI tiles 2 across with the label above the value, the sparkline 72 px wide beside the chip (wraps under it when tight); trend panel full width, plot 12 rem high, six months readable (5 to 6 axis labels, 12 months show every month label at 11 px (as bare numbers `1 … 12`, the "T" is dropped on a phone; the full month is in the link name) and print values only on the highlighted month, stacked at least 10 % of the plot height apart when series are close); breakdown panels stacked, label above bar. No horizontal page scroll (checked on the sample).
- **1280 px:** tiles 4 across, trend 16 rem high, two breakdown panels side by side.
- Text 4.5:1, bars, lines and markers 3:1 (tokens already pass, reports.md section 9); every figure, row and month is keyboard-reachable; focus rings come from the base style; sparklines and swatches are `aria-hidden` or `role="img"` with a summary; the help is a native `details`.
- Zalo's in-app browser (parent portal) is unaffected: this pattern is for staff, teacher and owner screens; the portal keeps its own phone-first pages.

## 10. Per-report mapping (the phase 2 issues)

Common to all: header with one subtitle, filter bar (presets plus branch plus export where one exists), KPI row, trend panel, breakdown panels, folded table. "Moves out" lists text that leaves the page body (to a subtitle, a panel help or the table) or is deleted. Series pairs follow section 4 (similar size, one unit).

| Report (route) | KPI tiles (label, sparkline of the period's months) | Main trend | Breakdown panels | Moves out of the page |
|---|---|---|---|---|
| Students (`/staff/reports/students`) | Học viên đang học, Ghi danh mới, Ngừng học, Bảo lưu | Line: Ghi danh mới, Ngừng học (counts); headcount is a tile, not a series | Ngừng học theo lý do (ranked, share), Theo khóa học, Theo chi nhánh | Intro paragraph to subtitle plus help; chart captions deleted |
| Cash collected (`/staff/reports/cash-collected`) | Tiền thu, Hoàn học phí, Thu sau hoàn, Chuyển học phí (count), Bắt đầu bảo lưu (count) | Columns of Tiền thu per month; Hoàn học phí as a second (hatched) column series only if of similar size (largest month at least a fifth of cash's), else tile only; no `hide=` legend (at most 2 series) | Theo hình thức thanh toán, Theo khóa học, Theo chi nhánh | Intro and "doesn't include revenue" note to the help; transfer and pause lists stay as tiles linking out |
| Earned and outstanding (`/staff/reports/earned-outstanding`) | Doanh thu đã ghi nhận (note `Trong tháng`), Học phí thu trước (no judgement, grey chip), Công nợ (rise = red), Quá hạn (as of today: no delta chip, no sparkline) | Line: Doanh thu đã ghi nhận and Học phí thu trước (similar size). Công nợ is a tile with a sparkline (a balance, not a flow). Glossary terms, never "Thu trước" (glossary `earnedSeriesLabel`) | Quá hạn theo số ngày (ranked buckets), Theo khóa học, Theo chi nhánh | The 4-line intro to the help of the trend panel; "as of" stays as the header line; 3 footnotes deleted or folded into panel help |
| Pay and commission (`/staff/reports/pay-commission`) | Lương đã duyệt, Hoa hồng đã duyệt, Tạm tính (provisional, light pattern), Bản nháp | Line: Lương and Hoa hồng approved; provisional month marked on the last point and the tile | Theo chi nhánh, Theo giáo viên or tư vấn viên where the role allows | Intro to help; legend text on drafts shortened to `Tạm tính` / `Bản nháp` |
| Sales dashboard (`/staff/commission/dashboard`) | Doanh số, Ghi danh, Tiến độ chỉ tiêu (percent, progress bar kept), Hoa hồng của tôi (sales: own only) | Columns of Doanh số per month; target as a dashed line series only when the month has one | Bảng xếp hạng (ranked list, own row highlighted, sales see rank not amounts), Theo chi nhánh (manager) | Per-role intro paragraphs to subtitle; target explanation to help |
| Commission overview and statements (`/staff/commission`, `/statements`) | Hoa hồng đã duyệt, Bản nháp, Chưa vào bảng (provisional), Số bảng | Line: approved, draft and not yet filed per month on the overview (the two provisional lines dashed and dotted, so a month with only unfiled commission still draws); approved and draft on the statements header; sales: own approved plus the running total of the open month | Overview only: Theo tư vấn viên (manager), Theo chi nhánh; the statements header has none (the list below is the breakdown) | Intro to help; overview uses presets with `month` as the period end (no month select); statements keep the month select beside the presets; `hide=` dropped as in #386; statements list stays a table below |
| Payroll list and period overview (`/staff/payroll`, `/[periodId]`) | Tổng lương kỳ, Số giáo viên, Có bản nháp, So với kỳ trước | Columns of total per period, last 6 periods | Theo chi nhánh, Theo giáo viên (top 6, share) | Intro and read-only note to subtitle; period table stays |
| Teacher's own pay (`/teacher/pay`, phone only) | Lương tháng này (provisional only if allowed by roles.md: approved only), Số buổi dạy | Columns, last 6 approved months, one series | Theo chi nhánh if more than one | Intro to subtitle; list of months stays below as the table |

Dependencies and cautions for the issues: sales and teachers get only their own figures (reports.md section 5), so tiles, sparklines and shares must be built from the same permitted rows; a teacher never sees draft figures; the `FilterBar` branch picker is rendered only for users with more than one permitted branch; `months` is a new optional URL parameter, default 6 months as today, resolved into `from`/`to` before links and export (reports.md section 1a).

## 11. Done list for a conversion

1. Header, filter bar, KPI row, trend panel, breakdowns, folded table in this order; no paragraph above the fold.
2. At most 3 series in the trend, one unit, similar magnitude.
3. Sparkline and delta chip on every tile that has a previous period; tile links to rows or is plain.
4. Provisional by light pattern and word; solid otherwise.
5. 375 px and 1280 px screenshots in the PR; demo route and `docs/design/screens/` refreshed; strings in `messages/vi.json`, new terms in the glossary.
6. Export, permissions tests and QA checklist of reports.md section 11 pass unchanged.
