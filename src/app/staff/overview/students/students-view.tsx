import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, compactVnd } from "@/components/charts/figures";
import { GroupedBars, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { deltaTone, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { ProgressBar } from "@/components/charts/progress-bar";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { GROWTH_SERIES, type GrowthSeries } from "@/features/owner-overview/growth-series";
import { avgStayMonths, conversionRate, isEmptyOverview, renewalRate, revenuePerActive, type OverviewFigures, type OverviewMonth, type OwnerStudentsOverview } from "@/features/owner-overview/students-model";
import { branchGroups, figureCards, figureSpark, figuresOf, leadsHref, monthlyGroups, salesHref, studentsDrillHref, type FigureChange, type FigureCard, type StudentsView } from "@/features/owner-overview/students-chart";
import { STUDENTS_COMPARE_SERIES, STUDENTS_TILE_SERIES, STUDENTS_TREND_SERIES, studentsVisible, type FigureUnit, type StudentsSeries } from "@/features/owner-overview/students-series";
import { LEAVING_REASON_KEYS, type LeavingReasonKey } from "@/features/student-reports/params";
import { formatVnd } from "@/lib/format/money";

// Owner > Business performance > Students and growth (issue #157) in the report dashboard pattern
// (docs/design/report-dashboards.md): seven student tiles and three growth tiles with the change chip against last month,
// the same month last year as a note and a sparkline; one trend panel (new, renewals, leavers: line style and marker tell
// them apart); breakdown panels (leavers by reason, branch comparison when the request covers more than one branch; leads
// and conversion by source; sales against target per branch as progress bars); the exact figures folded away as the text
// alternative. The chosen month is provisional when it is the current one: a word and a dashed outline, never colour
// alone. Every tile and bar is a real link to the list behind it. Synchronous server components, no client state.
type T = (key: string, values?: Record<string, string | number>) => string;
const int = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const flex = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

type Props = { overview: OwnerStudentsOverview; view: StudentsView; reasonName: (key: LeavingReasonKey) => string; sourceName: (s: { systemKey: string | null; name: string | null }) => string };

export function StudentsView(props: Props) {
  const t = useTranslations("ownerOverview.students");
  if (isEmptyOverview(props.overview)) {
    return <EmptyState title={t("empty.title")} description={t("empty.description")} action={<Link href="/staff/students" className="inline-flex min-h-touch items-center rounded-md border px-3 text-sm font-medium hover:bg-muted">{t("empty.action")}</Link>} />;
  }
  return <StudentsCharts {...props} />;
}

function StudentsCharts({ overview, view, reasonName, sourceName }: Props) {
  const tr = useTranslations("ownerOverview.students");
  const tg = useTranslations("ownerOverview.growth");
  const t = tr as unknown as T;
  const g = tg as unknown as T;
  const month = overview.month;
  const scope = view.branchId;
  const current = overview.currentMonth;
  const provisional = month === current;
  const open = (m: string) => m === current;
  const m1 = { month: Number(month.slice(5)), year: month.slice(0, 4) };
  const monthText = (m: string) => t("panels.trend.monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`compact.${c.unit}`, { value: flex.format(Math.abs(c.value)) });
  };
  const here = figuresOf(overview, month, scope);
  const provisionalChip = provisional ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground" data-testid="students-provisional">{t("provisional")}</span> : undefined;

  // ---- values and changes -------------------------------------------------------------------
  const valueText = (unit: FigureUnit, v: number | null, whole = false): string => {
    if (v === null) return t("noData");
    if (unit === "count") return int.format(v);
    if (unit === "percent") return t("units.percentValue", { value: whole ? int.format(v) : one.format(v) });
    if (unit === "months") return t("units.monthsValue", { value: one.format(v) });
    return short(v);
  };
  const fullText = (unit: FigureUnit, v: number | null, whole = false): string => (v === null ? t("noData") : unit === "vnd" ? formatVnd(v) : valueText(unit, v, whole));

  const chip = (c: FigureChange | null, moreIsBetter: boolean | null, unit: FigureUnit): KpiDelta | undefined => {
    if (!c) return undefined;
    if (c.kind === "percent") {
      const x = changeText(c.change);
      const amount = unit === "vnd" ? formatVnd(x.change) : int.format(x.change);
      if (x.kind === "previousZero") return { direction: "previousZero", text: t("kpi.previousZero"), srText: t("kpi.srPreviousZero"), tone: "neutral" };
      if (x.kind === "none") return { direction: "flat", text: t("units.percentValue", { value: "0" }), srText: t("kpi.srFlat"), tone: "neutral" };
      const percent = flex.format(x.percent);
      return { direction: x.kind, text: `${x.kind === "up" ? "+" : "−"}${percent}%`, srText: t(x.kind === "up" ? "kpi.srUp" : "kpi.srDown", { amount, percent }), tone: deltaTone(x.kind, moreIsBetter) };
    }
    if (c.previous === null) return { direction: "previousZero", text: t("kpi.previousNone"), srText: t("kpi.srPreviousNone"), tone: "neutral" };
    const points = c.unit === "points";
    if (c.diff === 0) return { direction: "flat", text: t(points ? "kpi.flatPoints" : "kpi.flatMonths"), srText: t("kpi.srFlat"), tone: "neutral" };
    const up = c.diff > 0;
    const value = one.format(Math.abs(c.diff));
    const dir = up ? "up" : "down";
    return {
      direction: dir,
      text: t(points ? "kpi.deltaPoints" : "kpi.deltaMonths", { sign: up ? "+" : "−", value }),
      srText: t(`kpi.${up ? "srUp" : "srDown"}${points ? "Points" : "Months"}`, { amount: value }),
      tone: deltaTone(dir, moreIsBetter),
    };
  };
  const yoy = (c: FigureChange | null, unit: FigureUnit, key: string): ReactNode => {
    if (!c) return undefined;
    let text: string;
    let sr: string;
    if (c.kind === "percent") {
      const x = changeText(c.change);
      const percent = flex.format(x.percent);
      const amount = unit === "vnd" ? formatVnd(x.change) : int.format(x.change);
      [text, sr] =
        x.kind === "previousZero" ? [t("kpi.yoyZero"), t("kpi.srYoyZero")] : x.kind === "none" ? [t("kpi.yoyFlat"), t("kpi.srYoyFlat")] : x.kind === "up" ? [t("kpi.yoyUp", { percent }), t("kpi.srYoyUp", { amount, percent })] : [t("kpi.yoyDown", { percent }), t("kpi.srYoyDown", { amount, percent })];
    } else if (c.previous === null) {
      [text, sr] = [t("kpi.yoyNone"), t("kpi.srYoyNone")];
    } else if (c.diff === 0) {
      [text, sr] = [t("kpi.yoyFlat"), t("kpi.srYoyFlat")];
    } else {
      const points = c.unit === "points";
      const up = c.diff > 0;
      const value = one.format(Math.abs(c.diff));
      text = t(points ? "kpi.yoyPoints" : "kpi.yoyMonths", { sign: up ? "+" : "−", value });
      sr = t(points ? "kpi.srYoyPoints" : "kpi.srYoyMonths", { direction: t(up ? "kpi.up" : "kpi.down"), amount: value });
    }
    return (
      <span data-testid={`students-kpi-${key}-yoy`}>
        <span aria-hidden>{text}</span>
        <span className="sr-only">{sr}</span>
      </span>
    );
  };
  const sparkLabel = (unit: FigureUnit, v: number[], whole = false) => t("sparkSummary", { count: v.length, from: valueText(unit, v[0], whole), to: valueText(unit, v[v.length - 1], whole) });

  // ---- students tiles -----------------------------------------------------------------------
  const studentCards = figureCards(overview, STUDENTS_TILE_SERIES, scope);
  const studentTile = (c: FigureCard<StudentsSeries>) => {
    const s = c.series;
    const spark = figureSpark(overview, s.value, scope);
    return (
      <KpiTile
        key={s.key}
        testId={`students-kpi-${s.key}`}
        label={t(`kpi.${s.i18nKey}`)}
        value={valueText(s.unit, c.value)}
        valueFull={t("kpi.tileName", { label: t(`kpi.${s.i18nKey}`), value: fullText(s.unit, c.value) })}
        delta={chip(c.lastMonth, s.moreIsBetter, s.unit)}
        note={yoy(c.lastYear, s.unit, s.key)}
        spark={spark}
        sparkLabel={sparkLabel(s.unit, spark)}
        provisionalLabel={c.provisional ? t("provisional") : undefined}
        href={studentsDrillHref(s.drill, c.value, month, scope)}
      />
    );
  };

  // ---- growth tiles -------------------------------------------------------------------------
  const growthCardsList = figureCards(overview, GROWTH_SERIES, scope);
  const growthTile = (c: FigureCard<GrowthSeries>) => {
    const s = c.series;
    const whole = s.key === "salesProgress";
    const spark = figureSpark(overview, s.value, scope);
    const href = s.drill === "leads" ? leadsHref({ count: here?.leads ?? 0, month, branchId: scope }) : s.drill === "conversion" ? leadsHref({ count: here?.enrolledLeads ?? 0, month, branchId: scope, enrolledOnly: true }) : salesHref(month, scope, here?.salesRevenueVnd ?? 0);
    const sub = s.key === "salesProgress" ? (here && here.salesTargetVnd !== null ? g("tiles.salesSub", { revenue: short(here.salesRevenueInTargetVnd), target: short(here.salesTargetVnd) }) : g("tiles.salesNone")) : null;
    const yoyNote = yoy(c.lastYear, s.unit, s.key);
    return (
      <div key={s.key} className={s.key === "salesProgress" ? "col-span-2 flex flex-col *:flex-1 lg:col-span-1" : "flex flex-col *:flex-1"}>
        <KpiTile
          testId={`students-kpi-${s.key}`}
          label={t(`kpi.${s.i18nKey}`)}
          value={valueText(s.unit, c.value, whole)}
          valueFull={t("kpi.tileName", { label: t(`kpi.${s.i18nKey}`), value: fullText(s.unit, c.value, whole) })}
          delta={chip(c.lastMonth, s.moreIsBetter, s.unit)}
          note={
            sub ? (
              <span className="flex flex-col gap-0.5">
                {yoyNote}
                <span data-testid="students-kpi-salesProgress-sub">{sub}</span>
              </span>
            ) : (
              yoyNote
            )
          }
          spark={spark}
          sparkLabel={sparkLabel(s.unit, spark, whole)}
          provisionalLabel={c.provisional ? t("provisional") : undefined}
          href={href}
        />
      </div>
    );
  };

  // ---- trend --------------------------------------------------------------------------------
  const trendSeries = studentsVisible(STUDENTS_TREND_SERIES, view.hide);
  const seriesName = (s: StudentsSeries) => t(`panels.trend.series.${s.key}`);
  const lineSeries: TrendLineSeries[] = trendSeries.map((s) => ({ key: s.key, label: seriesName(s), color: s.color, line: s.line, marker: s.marker }));
  const trendGroups: TrendLineGroup[] = monthlyGroups(overview, trendSeries, scope).map((grp) => {
    const isOpen = open(grp.key);
    const top = trendSeries.reduce((a, s) => (grp.values[s.key] > grp.values[a.key] ? s : a), trendSeries[0]);
    return {
      key: grp.key,
      shortLabel: t("panels.trend.monthTiny", { month: Number(grp.key.slice(5)) }),
      current: isOpen,
      note: isOpen ? t("currentMonthOpen") : undefined,
      href: studentsDrillHref(top.drill, grp.values[top.key], grp.key, scope),
      ariaLabel: `${monthText(grp.key)}: ${trendSeries.map((s) => t("panels.trend.pointLabel", { series: seriesName(s), count: grp.values[s.key] })).join("; ")}${isOpen ? `. ${t("currentMonthOpen")}` : ""}`,
      testId: `students-trend-${grp.key}`,
      points: trendSeries.map((s) => ({ seriesKey: s.key, value: grp.values[s.key], valueText: int.format(grp.values[s.key]), provisional: isOpen })),
    };
  });
  const trendFrom = overview.months[1].month;

  // ---- leavers by reason --------------------------------------------------------------------
  const reasonCounts = LEAVING_REASON_KEYS.map((k) => ({ key: k, count: here?.leftByReason[k] ?? 0 }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);
  const reasonTotal = reasonCounts.reduce((a, r) => a + r.count, 0);
  const reasonItems: BarListItem[] = reasonCounts.map((r) => {
    const percent = Math.round((r.count * 100) / reasonTotal);
    const href = studentsDrillHref("left", r.count, month, scope, r.key);
    const args = { reason: reasonName(r.key), count: r.count, percent };
    return {
      key: r.key,
      label: reasonName(r.key),
      value: r.count,
      valueText: t("panels.reasons.value", { count: r.count, percent }),
      pattern: provisional ? "light" : "solid",
      href,
      ariaLabel: t(href ? "panels.reasons.labelOpen" : "panels.reasons.label", args),
      testId: `students-reason-${r.key}`,
    };
  });

  // ---- branch comparison --------------------------------------------------------------------
  const compare = overview.branches.length > 1;
  const names = new Map(overview.branches.map((b) => [b.id, b.name]));
  const chartSeries: ChartSeries[] = STUDENTS_COMPARE_SERIES.map((s) => ({ key: s.key, label: seriesName(s), shortLabel: seriesName(s), color: s.color, pattern: s.pattern }));
  const branchChart: ChartGroup[] = compare
    ? branchGroups(overview, STUDENTS_COMPARE_SERIES).map((grp) => ({
        key: grp.key,
        label: names.get(grp.key) ?? "",
        cells: STUDENTS_COMPARE_SERIES.map((s) => {
          const value = grp.values[s.key];
          const args = { series: seriesName(s), scope: names.get(grp.key) ?? "", count: value, note: t("currentMonthOpen") };
          return { seriesKey: s.key, value, valueText: int.format(value), href: studentsDrillHref(s.drill, value, month, grp.key), ariaLabel: t(provisional ? "panels.branches.cellLabelOpen" : "panels.branches.cellLabel", args), testId: `students-bar-branch-${s.key}-${grp.key}`, provisional };
        }),
      }))
    : [];

  // ---- leads by source ----------------------------------------------------------------------
  const rows = overview.leadsBySource.map((r) => ({ row: r, ...(scope ? (r.byBranch[scope] ?? { leads: 0, enrolled: 0, lost: 0 }) : r.total) })).filter((r) => r.leads > 0);
  const leadsTotal = rows.reduce((a, r) => a + r.leads, 0);
  const label = (r: (typeof rows)[number]) => (r.row.leadSourceId ? sourceName(r.row) : g("sources.none"));
  const leadItems: BarListItem[] = rows.map((r) => {
    const percent = Math.round((r.leads * 100) / leadsTotal);
    const href = leadsHref({ count: r.leads, month, branchId: scope, sourceId: r.row.leadSourceId, noSource: r.row.leadSourceId === null });
    return { key: r.row.key, label: label(r), value: r.leads, valueText: g("panels.sources.value", { count: r.leads, percent }), pattern: provisional ? "light" : "solid", href, ariaLabel: g(href ? "panels.sources.labelOpen" : "panels.sources.label", { source: label(r), count: r.leads, percent }), testId: `students-source-${r.row.key}` };
  });
  const convItems: BarListItem[] = [...rows]
    .sort((a, b) => b.enrolled / b.leads - a.enrolled / a.leads || b.leads - a.leads)
    .map((r) => {
      const percent = Math.round((r.enrolled * 100) / r.leads);
      const href = leadsHref({ count: r.enrolled, month, branchId: scope, sourceId: r.row.leadSourceId, enrolledOnly: true, noSource: r.row.leadSourceId === null });
      const args = { source: label(r), enrolled: r.enrolled, leads: r.leads, percent };
      return { key: r.row.key, label: label(r), value: percent, valueText: g("panels.conversion.value", args), pattern: provisional ? "light" : "solid", href, ariaLabel: g(href ? "panels.conversion.labelOpen" : "panels.conversion.label", args), testId: `students-conversion-${r.row.key}` };
    });

  // ---- sales against target -----------------------------------------------------------------
  const salesRows = overview.salesByBranch.filter((b) => scope === null || b.branchId === scope);

  return (
    <>
      <section className="flex flex-col gap-3 lg:gap-4" aria-labelledby="students-h-students" data-testid="students-section">
        <h2 id="students-h-students" className="text-lg font-semibold">
          {t("sections.students")}
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="students-cards">
          {studentCards.map(studentTile)}
        </div>
        <HelpCard label={t("help.title")} items={(tr.raw("help.tiles") as { term: string; text: string }[]).map((i) => [i.term, i.text])} testId="students-help" />

        <DashboardPanel testId="students-trend" title={t("panels.trend.title")} subtitle={t("panels.trend.subtitle")} helpLabel={t("helpLabel")} help={t("panels.trend.help")} actions={<a href="#students-data" className="text-sm text-primary-text underline underline-offset-4">{t("table.show")}</a>}>
          <TrendLine series={lineSeries} groups={trendGroups} axisText={(v) => int.format(v)} caption={t("panels.trend.caption", { from: monthText(trendFrom), to: monthText(month) })} testId="students-chart-trend" />
        </DashboardPanel>

        <PanelGrid>
          <DashboardPanel testId="students-reasons" title={t("panels.reasons.title")} subtitle={t("panels.reasons.subtitle", m1)} helpLabel={t("helpLabel")} help={t("panels.reasons.help")} actions={provisionalChip}>
            {reasonItems.length ? <BarList framed={false} items={reasonItems} caption={t("panels.reasons.caption", m1)} testId="students-chart-reasons" /> : <p className="text-sm text-muted-foreground" data-testid="students-reasons-none">{t("panels.reasons.empty")}</p>}
          </DashboardPanel>
          {compare ? (
            <DashboardPanel testId="students-branches" title={t("panels.branches.title")} subtitle={t("panels.branches.subtitle", m1)} actions={provisionalChip}>
              <GroupedBars framed={false} series={chartSeries} groups={branchChart} layout="columns-from-lg" caption={t("panels.branches.caption", m1)} testId="students-chart-branches" />
            </DashboardPanel>
          ) : null}
        </PanelGrid>
      </section>

      <section className="flex flex-col gap-3 lg:gap-4" aria-labelledby="students-h-growth" data-testid="growth-section">
        <h2 id="students-h-growth" className="text-lg font-semibold">
          {t("sections.growth")}
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="growth-cards">
          {growthCardsList.map(growthTile)}
        </div>
        <PanelGrid>
          <DashboardPanel testId="growth-sources" title={g("panels.sources.title")} subtitle={g("panels.sources.subtitle", m1)} helpLabel={t("helpLabel")} help={g("panels.sources.help")} actions={provisionalChip}>
            {leadItems.length ? <BarList framed={false} items={leadItems} caption={g("panels.sources.caption", m1)} testId="growth-chart-sources" /> : <p className="text-sm text-muted-foreground">{g("panels.sources.none")}</p>}
          </DashboardPanel>
          <DashboardPanel testId="growth-conversion" title={g("panels.conversion.title")} subtitle={g("panels.conversion.subtitle", m1)} helpLabel={t("helpLabel")} help={g("panels.conversion.help")} actions={provisionalChip}>
            {convItems.length ? <BarList framed={false} items={convItems} max={100} caption={g("panels.conversion.caption", m1)} testId="growth-chart-conversion" /> : <p className="text-sm text-muted-foreground">{g("panels.sources.none")}</p>}
          </DashboardPanel>
        </PanelGrid>
        <DashboardPanel testId="growth-sales" title={g("panels.sales.title")} subtitle={g("panels.sales.subtitle", m1)} helpLabel={t("helpLabel")} help={g("panels.sales.help")} actions={provisionalChip}>
          <ul className="flex flex-col gap-4" data-testid="growth-chart-sales">
            {salesRows.map((b) => {
              const name = overview.branches.find((x) => x.id === b.branchId)?.name ?? "";
              const href = salesHref(month, b.branchId, b.revenueVnd);
              const percent = b.revenueTargetVnd && b.revenueTargetVnd > 0 ? Math.round((b.revenueVnd * 100) / b.revenueTargetVnd) : null;
              const ariaLabel = percent === null ? g("panels.sales.barLabelNone", { branch: name, revenue: formatVnd(b.revenueVnd) }) : g("panels.sales.barLabel", { branch: name, revenue: formatVnd(b.revenueVnd), target: formatVnd(b.revenueTargetVnd!), percent });
              const body = (
                <>
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <strong className="text-sm">{name}</strong>
                    {percent === null ? (
                      <span className="text-sm text-muted-foreground">{g("panels.sales.revenue", { amount: short(b.revenueVnd) })}</span>
                    ) : (
                      <span className="text-sm tabular-nums">
                        <b>{int.format(percent)}%</b>
                        {percent >= 100 ? <> · <span className="font-medium">{g("panels.sales.reached")}</span></> : null}
                      </span>
                    )}
                  </span>
                  {percent === null ? (
                    <span className="text-sm text-muted-foreground" data-testid={`growth-sales-none-${b.branchId}`}>{g("panels.sales.none")}</span>
                  ) : (
                    <>
                      <ProgressBar percent={percent} label={ariaLabel} provisional={provisional} size="md" testId={`growth-sales-bar-${b.branchId}`} />
                      <span className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
                        <span>{g("panels.sales.revenue", { amount: short(b.revenueVnd) })}</span>
                        <span>{g("panels.sales.target", { amount: short(b.revenueTargetVnd!) })}</span>
                      </span>
                    </>
                  )}
                </>
              );
              const cls = "flex min-h-touch flex-col gap-1 rounded-md px-1 py-1";
              return (
                <li key={b.branchId}>
                  {href ? (
                    <Link href={href} className={`${cls} hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none`} data-testid={`growth-sales-${b.branchId}`}>
                      {body}
                    </Link>
                  ) : (
                    <div className={cls} data-testid={`growth-sales-${b.branchId}`}>
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </DashboardPanel>
      </section>

      <details id="students-data" className="group rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="students-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">{t("table.show")}</summary>
        <div className="mt-3 flex flex-col gap-6">
          <FiguresTable id="all" scope={t("table.scopeAll")} overview={overview} pick={(m) => (scope === null ? m.total : m.byBranch[scope])} />
          {scope === null && compare ? overview.branches.map((b) => <FiguresTable key={b.id} id={b.id} scope={b.name} overview={overview} pick={(m) => m.byBranch[b.id]} />) : null}
          {scope === null && compare ? <p className="text-xs text-muted-foreground">{t("table.note")}</p> : null}
        </div>
      </details>
    </>
  );
}

function HelpCard({ label, items, testId }: { label: string; items: [string, string][]; testId: string }) {
  return (
    <details className="group rounded-xl border bg-card px-3 text-sm shadow-sm lg:px-5" data-testid={testId}>
      <summary className="inline-flex min-h-touch cursor-pointer items-center gap-1 rounded-md text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">
        <span aria-hidden className="inline-flex size-4 items-center justify-center rounded-full border border-current text-[10px] leading-none font-semibold">
          i
        </span>
        {label}
      </summary>
      <dl className="flex flex-col gap-3 pb-3 text-muted-foreground">
        {items.map(([term, text]) => (
          <div key={term}>
            <dt className="font-medium text-foreground">{term}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

type Col = { key: string; head: string; value: (f: OverviewFigures) => number | null; unit: FigureUnit | "text"; whole?: boolean };

function FiguresTable({ id, scope, overview, pick }: { id: string; scope: string; overview: OwnerStudentsOverview; pick: (m: OverviewMonth) => OverviewFigures | undefined }) {
  const tr = useTranslations("ownerOverview.students");
  const t = tr as unknown as T;
  const cols: Col[] = [
    { key: "active", head: "cols.active", value: (f) => f.active, unit: "count" },
    { key: "new", head: "cols.new", value: (f) => f.newCount, unit: "count" },
    { key: "renewal", head: "cols.renewal", value: (f) => f.renewalCount, unit: "count" },
    { key: "returning", head: "cols.returning", value: (f) => f.returningCount, unit: "count" },
    { key: "left", head: "cols.left", value: (f) => f.leftCount, unit: "count" },
    { key: "renewalRate", head: "cols.renewalRate", value: renewalRate, unit: "percent" },
    { key: "open", head: "cols.open", value: (f) => f.open, unit: "count" },
    { key: "avgStay", head: "cols.avgStay", value: avgStayMonths, unit: "text" },
    { key: "revenuePerActive", head: "cols.revenuePerActive", value: revenuePerActive, unit: "vnd" },
    { key: "leads", head: "cols.leads", value: (f) => f.leads, unit: "count" },
    { key: "lostLeads", head: "cols.lostLeads", value: (f) => f.lostLeads, unit: "count" },
    { key: "conversion", head: "cols.conversion", value: conversionRate, unit: "percent" },
    { key: "salesRevenue", head: "cols.salesRevenue", value: (f) => f.salesRevenueVnd, unit: "vnd" },
    { key: "salesTarget", head: "cols.salesTarget", value: (f) => f.salesTargetVnd, unit: "vnd" },
    { key: "salesEnrolments", head: "cols.salesEnrolments", value: (f) => f.salesEnrolments, unit: "count" },
    { key: "enrolmentTarget", head: "cols.enrolmentTarget", value: (f) => f.enrolmentTarget, unit: "count" },
  ];
  const text = (c: Col, v: number | null) => {
    if (v === null) return t("noData");
    if (c.unit === "percent") return t("units.percentValue", { value: one.format(v) });
    if (c.unit === "vnd") return formatVnd(v);
    if (c.unit === "text") return one.format(v);
    return int.format(v);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`students-table-${id}`}>
      <h3 className="text-sm font-semibold">{t("table.caption", { scope })}</h3>
      <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={t("table.caption", { scope })}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.month")}</TableHead>
              {cols.map((c) => (
                <TableHead key={c.key} className="text-right">
                  {t(`table.${c.head}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...overview.months].reverse().map((m) => {
              const f = pick(m);
              const label = t("panels.trend.monthLabel", { month: Number(m.month.slice(5)), year: m.month.slice(0, 4) });
              return (
                <TableRow key={m.month} data-testid={`students-row-${id}-${m.month}`} className={m.provisional ? "border-dashed" : undefined}>
                  <TableCell className="whitespace-nowrap">{m.provisional ? t("table.provisionalRow", { month: label, provisional: t("provisional") }) : label}</TableCell>
                  {cols.map((c) => {
                    const v = f ? c.value(f) : null;
                    return (
                      <TableCell key={c.key} className="text-right tabular-nums" data-testid={`students-cell-${id}-${c.key}-${m.month}`} data-value={v ?? ""}>
                        {text(c, v)}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
