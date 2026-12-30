import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText } from "@/components/charts/figures";
import { GroupedBars, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { deltaTone, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { ProgressBar } from "@/components/charts/progress-bar";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PARENTS_SERIES, type ParentsSeries } from "@/features/owner-overview/parents-series";
import type { FigureChange } from "@/features/owner-overview/students-chart";
import type { FigureUnit } from "@/features/owner-overview/students-series";
import {
  COMPARE_RATE_SERIES,
  teachingBranchGroups,
  teachingCards,
  teachingDrillHref,
  teachingFiguresOf,
  teachingMonthlyGroups,
  teachingSpark,
  type TeachingCard,
  type TeachingView,
} from "@/features/owner-overview/teaching-chart";
import { attendanceRate, avgStudentsPerSession, consentRate, fillRate, isEmptyTeaching, roomUsage, sameDayReportRate, zaloLinkRate, type OwnerTeachingOverview, type TeachingFigures, type TeachingMonth } from "@/features/owner-overview/teaching-model";
import { TEACHING_SERIES, TEACHING_TREND_SERIES, type TeachingSeries, type TeachingTrend } from "@/features/owner-overview/teaching-series";

// Owner > Business performance > Teaching and parents (issue #158) in the report dashboard pattern (docs/design/report-dashboards.md):
// eight teaching tiles and two parents tiles with the change chip against last month (points for a rate), the same month last year as
// a note and a sparkline; the rates as progress bars with the value and the counts printed (one row per branch plus the combined
// row); two monthly trends as grouped bars (cancelled and substituted sessions, make-up credits outstanding and expired); a branch
// comparison of the rates when the request covers more than one branch; the exact figures folded away as the text alternative.
// The chosen month is provisional when it is the current one: a word and a dashed outline, never colour alone. Every tile, bar and
// row is a real link to the list behind it; portal sign-ins open the list of logins (#514). Families linked to Zalo (#514, only
// with FEATURE_ZALO_LINKING: `overview.zalo`) is one tile and one bar block as of today: no change chip, sparkline, list or monthly
// column, because no earlier month can be worked out. Synchronous server components.
type T = (key: string, values?: Record<string, string | number>) => string;
const int = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const flex = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const hours = (minutes: number) => Math.round(minutes / 60);

type Props = { overview: OwnerTeachingOverview; view: TeachingView };

export function TeachingView(props: Props) {
  const t = useTranslations("ownerOverview.teaching");
  if (isEmptyTeaching(props.overview)) {
    return <EmptyState title={t("empty.title")} description={t("empty.description")} action={<Link href="/staff/schedule" className="inline-flex min-h-touch items-center rounded-md border px-3 text-sm font-medium hover:bg-muted">{t("empty.action")}</Link>} />;
  }
  return <TeachingCharts {...props} />;
}

type RateKey = "fillRate" | "roomUsage" | "attendanceRate" | "sameDayReports" | "consentRate";
type RateDef = { key: RateKey; section: "teaching" | "parents"; series: TeachingSeries | ParentsSeries; rate: (f: TeachingFigures) => number | null; counts: (f: TeachingFigures) => [number, number]; hours?: boolean };
const RATES: RateDef[] = [
  { key: "fillRate", section: "teaching", series: TEACHING_SERIES[0], rate: fillRate, counts: (f) => [f.placeSum, f.capacitySum] },
  { key: "roomUsage", section: "teaching", series: TEACHING_SERIES[1], rate: roomUsage, counts: (f) => [hours(f.roomMinutesUsed), hours(f.roomMinutesOpen)], hours: true },
  { key: "attendanceRate", section: "teaching", series: TEACHING_SERIES[2], rate: attendanceRate, counts: (f) => [f.attended, f.marks] },
  { key: "sameDayReports", section: "teaching", series: TEACHING_SERIES[5], rate: sameDayReportRate, counts: (f) => [f.reportSameDay, f.reportDays] },
  { key: "consentRate", section: "parents", series: PARENTS_SERIES[1], rate: consentRate, counts: (f) => [f.consentRecorded, f.active] },
];

function TeachingCharts({ overview, view }: Props) {
  const tr = useTranslations("ownerOverview.teaching");
  const t = tr as unknown as T;
  const month = overview.month;
  const scope = view.branchId;
  const current = overview.currentMonth;
  const provisional = month === current;
  const m1 = { month: Number(month.slice(5)), year: month.slice(0, 4) };
  const monthText = (m: string) => t("panels.trend.monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const here = teachingFiguresOf(overview, month, scope);
  const provisionalChip = provisional ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground" data-testid="teaching-provisional">{t("provisional")}</span> : undefined;
  const names = new Map(overview.branches.map((b) => [b.id, b.name]));

  // ---- values and changes -------------------------------------------------------------------
  const valueText = (unit: FigureUnit, v: number | null): string => {
    if (v === null) return t("noData");
    return unit === "percent" ? t("units.percentValue", { value: one.format(v) }) : int.format(v);
  };
  const chip = (c: FigureChange | null, moreIsBetter: boolean | null): KpiDelta | undefined => {
    if (!c) return undefined;
    if (c.kind === "percent") {
      const x = changeText(c.change);
      const amount = int.format(x.change);
      if (x.kind === "previousZero") return { direction: "previousZero", text: t("kpi.previousZero"), srText: t("kpi.srPreviousZero"), tone: "neutral" };
      if (x.kind === "none") return { direction: "flat", text: t("units.percentValue", { value: "0" }), srText: t("kpi.srFlat"), tone: "neutral" };
      const percent = flex.format(x.percent);
      return { direction: x.kind, text: `${x.kind === "up" ? "+" : "−"}${percent}%`, srText: t(x.kind === "up" ? "kpi.srUp" : "kpi.srDown", { amount, percent }), tone: deltaTone(x.kind, moreIsBetter) };
    }
    if (c.previous === null) return { direction: "previousZero", text: t("kpi.previousNone"), srText: t("kpi.srPreviousNone"), tone: "neutral" };
    if (c.diff === 0) return { direction: "flat", text: t("kpi.flatPoints"), srText: t("kpi.srFlat"), tone: "neutral" };
    const up = c.diff > 0;
    const value = one.format(Math.abs(c.diff));
    const dir = up ? "up" : "down";
    return { direction: dir, text: t("kpi.deltaPoints", { sign: up ? "+" : "−", value }), srText: t(up ? "kpi.srUpPoints" : "kpi.srDownPoints", { amount: value }), tone: deltaTone(dir, moreIsBetter) };
  };
  const yoy = (c: FigureChange | null, key: string): ReactNode => {
    if (!c) return undefined;
    let text: string;
    let sr: string;
    if (c.kind === "percent") {
      const x = changeText(c.change);
      const percent = flex.format(x.percent);
      const amount = int.format(x.change);
      [text, sr] =
        x.kind === "previousZero" ? [t("kpi.yoyZero"), t("kpi.srYoyZero")] : x.kind === "none" ? [t("kpi.yoyFlat"), t("kpi.srYoyFlat")] : x.kind === "up" ? [t("kpi.yoyUp", { percent }), t("kpi.srYoyUp", { amount, percent })] : [t("kpi.yoyDown", { percent }), t("kpi.srYoyDown", { amount, percent })];
    } else if (c.previous === null) {
      [text, sr] = [t("kpi.yoyNone"), t("kpi.srYoyNone")];
    } else if (c.diff === 0) {
      [text, sr] = [t("kpi.yoyFlat"), t("kpi.srYoyFlat")];
    } else {
      const up = c.diff > 0;
      const value = one.format(Math.abs(c.diff));
      text = t("kpi.yoyPoints", { sign: up ? "+" : "−", value });
      sr = t("kpi.srYoyPoints", { direction: t(up ? "kpi.up" : "kpi.down"), amount: value });
    }
    return (
      <span data-testid={`teaching-kpi-${key}-yoy`}>
        <span aria-hidden>{text}</span>
        <span className="sr-only">{sr}</span>
      </span>
    );
  };
  const sparkLabel = (unit: FigureUnit, v: number[]) => t("sparkSummary", { count: v.length, from: valueText(unit, v[0]), to: valueText(unit, v[v.length - 1]) });

  const tile = (c: TeachingCard<TeachingSeries | ParentsSeries>, sub?: ReactNode) => {
    const s = c.series;
    const spark = teachingSpark(overview, s.value, scope);
    const yoyNote = yoy(c.lastYear, s.key);
    return (
      <KpiTile
        key={s.key}
        testId={`teaching-kpi-${s.key}`}
        label={t(`kpi.${s.i18nKey}`)}
        value={valueText(s.unit, c.value)}
        valueFull={t("kpi.tileName", { label: t(`kpi.${s.i18nKey}`), value: valueText(s.unit, c.value) })}
        delta={chip(c.lastMonth, s.moreIsBetter)}
        note={
          sub ? (
            <span className="flex flex-col gap-0.5">
              {yoyNote}
              <span data-testid={`teaching-kpi-${s.key}-sub`}>{sub}</span>
            </span>
          ) : (
            yoyNote
          )
        }
        spark={spark}
        sparkLabel={sparkLabel(s.unit, spark)}
        provisionalLabel={c.provisional ? t("provisional") : undefined}
        href={teachingDrillHref(s.drill, c.value, month, scope)}
      />
    );
  };

  const teachingCardList = teachingCards(overview, TEACHING_SERIES, scope);
  const parentsCardList = teachingCards(overview, PARENTS_SERIES, scope);

  // ---- progress bars: one row per branch plus the combined row -------------------------------
  const rowScopes: { id: string | null; name: string }[] =
    scope !== null ? [{ id: scope, name: names.get(scope) ?? "" }] : overview.branches.length > 1 ? [{ id: null, name: t("panels.rates.all") }, ...overview.branches.map((b) => ({ id: b.id as string | null, name: b.name }))] : [{ id: null, name: overview.branches[0]?.name ?? t("panels.rates.all") }];
  type RateRow = { value: number | null; part: number; whole: number; href: string | null };
  const rateItems = (key: RateKey | "zaloLinked", row: (scopeId: string | null) => RateRow, marked: boolean, hoursUnit = false) =>
    rowScopes.map((sc) => {
      const { value, part, whole, href } = row(sc.id);
      const title = t(`panels.rates.${key}.title`);
      const label = value === null ? t("panels.rates.labelNone", { scope: sc.name, name: title }) : t(hoursUnit ? "panels.rates.labelHours" : "panels.rates.label", { scope: sc.name, name: title, part, whole, percent: one.format(value) });
      const body = (
        <>
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <strong className="text-sm">{sc.name}</strong>
            <span className="text-sm tabular-nums" data-testid={`teaching-bar-${key}-${sc.id ?? "all"}-value`}>
              {value === null ? t("panels.rates.none") : t(hoursUnit ? "panels.rates.valueHours" : "panels.rates.value", { part, whole, percent: one.format(value) })}
            </span>
          </span>
          {value === null ? null : <ProgressBar percent={value} label={label} provisional={marked} size="md" testId={`teaching-bar-${key}-${sc.id ?? "all"}`} />}
        </>
      );
      const cls = "flex min-h-touch flex-col gap-1 rounded-md px-1 py-1";
      return (
        <li key={sc.id ?? "all"}>
          {href ? (
            <Link href={href} aria-label={t("panels.rates.labelOpen", { label })} className={`${cls} hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none`} data-testid={`teaching-row-${key}-${sc.id ?? "all"}`}>
              {body}
            </Link>
          ) : (
            <div className={cls} data-testid={`teaching-row-${key}-${sc.id ?? "all"}`}>
              {body}
            </div>
          )}
        </li>
      );
    });
  const panel = (key: RateKey | "zaloLinked", items: ReactNode, actions?: ReactNode) => (
    <DashboardPanel key={key} testId={`teaching-rate-${key}`} title={t(`panels.rates.${key}.title`)} subtitle={t(`panels.rates.${key}.subtitle`, m1)} helpLabel={t("helpLabel")} help={t(`panels.rates.${key}.help`)} actions={actions}>
      <ul className="flex flex-col gap-3" data-testid={`teaching-chart-${key}`}>
        {items}
      </ul>
    </DashboardPanel>
  );
  const ratePanel = (r: RateDef) =>
    panel(
      r.key,
      rateItems(
        r.key,
        (id) => {
          const f = teachingFiguresOf(overview, month, id);
          const value = f ? r.rate(f) : null;
          const [part, whole] = f ? r.counts(f) : [0, 0];
          return { value, part, whole, href: teachingDrillHref(r.series.drill, value, month, id) };
        },
        provisional,
        r.hours,
      ),
      provisionalChip,
    );

  // ---- families linked to Zalo (as of today; no list, never provisional) ---------------------
  const zalo = overview.zalo;
  const zaloOf = (id: string | null) => (zalo ? (id === null || overview.branches.length === 1 ? zalo.total : zalo.byBranch[id]) : undefined) ?? null;
  const zaloPanel = zalo
    ? panel(
        "zaloLinked",
        rateItems(
          "zaloLinked",
          (id) => {
            const f = zaloOf(id);
            return { value: zaloLinkRate(f), part: f?.zaloLinked ?? 0, whole: f?.active ?? 0, href: null };
          },
          false,
        ),
      )
    : null;
  const zaloHere = zaloOf(scope);
  const zaloTile = zaloHere ? (
    <KpiTile
      testId="teaching-kpi-zaloLinked"
      label={t("kpi.zaloLinked")}
      value={valueText("percent", zaloLinkRate(zaloHere))}
      valueFull={t("kpi.tileName", { label: t("kpi.zaloLinked"), value: valueText("percent", zaloLinkRate(zaloHere)) })}
      note={
        <span className="flex flex-col gap-0.5">
          <span data-testid="teaching-kpi-zaloLinked-asof">{t("tiles.asOfToday")}</span>
          <span data-testid="teaching-kpi-zaloLinked-sub">{t("tiles.zaloSub", { linked: zaloHere.zaloLinked, active: zaloHere.active })}</span>
        </span>
      }
    />
  ) : null;

  // ---- monthly trends (grouped bars, two series each) ----------------------------------------
  const trendFrom = overview.months[1].month;
  const trendPanel = (trend: TeachingTrend) => {
    const series = TEACHING_TREND_SERIES(trend);
    const chartSeries: ChartSeries[] = series.map((s) => ({ key: s.key, label: t(`kpi.${s.i18nKey}`), shortLabel: t(`kpi.${s.i18nKey}`), color: s.color, pattern: s.pattern }));
    const groups: ChartGroup[] = teachingMonthlyGroups(overview, series, scope).map((grp) => {
      const isOpen = grp.key === current;
      return {
        key: grp.key,
        label: monthText(grp.key),
        shortLabel: t("panels.trend.monthTiny", { month: Number(grp.key.slice(5)) }),
        note: isOpen ? t("currentMonthOpen") : undefined,
        cells: series.map((s) => {
          const value = grp.values[s.key];
          const href = teachingDrillHref(s.drill, value, grp.key, scope);
          const args = { series: t(`kpi.${s.i18nKey}`), month: monthText(grp.key), count: value };
          return { seriesKey: s.key, value, valueText: int.format(value), href, ariaLabel: t(href ? "panels.trend.cellLabelOpen" : "panels.trend.cellLabel", args), testId: `teaching-bar-${s.key}-${grp.key}`, provisional: isOpen };
        }),
      };
    });
    return (
      <DashboardPanel key={trend} testId={`teaching-trend-${trend}`} title={t(`panels.trend.${trend}.title`)} subtitle={t(`panels.trend.${trend}.subtitle`)} helpLabel={t("helpLabel")} help={t(`panels.trend.${trend}.help`)} actions={<a href="#teaching-data" className="text-sm text-primary-text underline underline-offset-4">{t("table.show")}</a>}>
        <GroupedBars framed={false} series={chartSeries} groups={groups} layout="columns-from-lg" caption={t(`panels.trend.${trend}.caption`, { from: monthText(trendFrom), to: monthText(month) })} testId={`teaching-chart-trend-${trend}`} />
      </DashboardPanel>
    );
  };

  // ---- branch comparison (the five rates) ----------------------------------------------------
  const compare = overview.branches.length > 1 && scope === null;
  const compareSeries: ChartSeries[] = COMPARE_RATE_SERIES.map((s) => ({ key: s.key, label: t(`kpi.${s.i18nKey}`), shortLabel: t(`kpi.${s.i18nKey}`), color: s.color, pattern: s.pattern }));
  const branchChart: ChartGroup[] = compare
    ? teachingBranchGroups(overview).map((grp) => ({
        key: grp.key,
        label: names.get(grp.key) ?? "",
        cells: COMPARE_RATE_SERIES.map((s) => {
          const f = teachingFiguresOf(overview, month, grp.key);
          const raw = f ? s.value(f) : null;
          const value = grp.values[s.key];
          const sc = names.get(grp.key) ?? "";
          const href = teachingDrillHref(s.drill, raw, month, grp.key);
          const printed = raw === null ? t("noData") : t("units.percentValue", { value: one.format(raw) });
          const args = { series: t(`kpi.${s.i18nKey}`), scope: sc, value: printed, note: t("currentMonthOpen") };
          return { seriesKey: s.key, value: Math.min(100, value), valueText: printed, href, ariaLabel: raw === null ? t("panels.branches.cellNone", args) : t(provisional ? "panels.branches.cellLabelOpen" : "panels.branches.cellLabel", args), testId: `teaching-bar-branch-${s.key}-${grp.key}`, provisional };
        }),
      }))
    : [];

  return (
    <>
      <section className="flex flex-col gap-3 lg:gap-4" aria-labelledby="teaching-h-teaching" data-testid="teaching-section">
        <h2 id="teaching-h-teaching" className="text-lg font-semibold">
          {t("sections.teaching")}
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="teaching-cards">
          {teachingCardList.map((c) => tile(c))}
        </div>
        <HelpCard label={t("help.title")} items={[...(tr.raw("help.tiles") as { term: string; text: string }[]), ...(zalo ? [tr.raw("help.zalo") as { term: string; text: string }] : [])].map((i) => [i.term, i.text])} testId="teaching-help" />
        <PanelGrid>{RATES.filter((r) => r.section === "teaching").map(ratePanel)}</PanelGrid>
        <PanelGrid>
          {trendPanel("sessions")}
          {trendPanel("makeup")}
        </PanelGrid>
        {compare ? (
          <DashboardPanel testId="teaching-branches" title={t("panels.branches.title")} subtitle={t("panels.branches.subtitle", m1)} actions={provisionalChip}>
            <GroupedBars framed={false} series={compareSeries} groups={branchChart} layout="columns-from-lg" caption={t("panels.branches.caption", m1)} testId="teaching-chart-branches" />
          </DashboardPanel>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 lg:gap-4" aria-labelledby="teaching-h-parents" data-testid="parents-section">
        <h2 id="teaching-h-parents" className="text-lg font-semibold">
          {t("sections.parents")}
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="parents-cards">
          {parentsCardList.map((c) =>
            tile(c, c.series.key === "portalSignIns" ? (here ? t("tiles.portalSub", { signIns: here.portalSignIns }) : null) : here ? t("tiles.consentSub", { recorded: here.consentRecorded, active: here.active }) : null),
          )}
          {zaloTile}
        </div>
        <PanelGrid>
          {RATES.filter((r) => r.section === "parents").map(ratePanel)}
          {zaloPanel}
        </PanelGrid>
      </section>

      <details id="teaching-data" className="group rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="teaching-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">{t("table.show")}</summary>
        <div className="mt-3 flex flex-col gap-6">
          <FiguresTable id="all" scope={scope ? (names.get(scope) ?? "") : t("table.scopeAll")} overview={overview} pick={(m) => (scope === null ? m.total : m.byBranch[scope])} />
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

type Col = { key: string; value: (f: TeachingFigures) => number | null; unit: "count" | "percent" | "decimal" };
const COLS: Col[] = [
  { key: "sessions", value: (f) => f.sessions, unit: "count" },
  { key: "avgStudents", value: avgStudentsPerSession, unit: "decimal" },
  { key: "places", value: (f) => f.placeSum, unit: "count" },
  { key: "capacity", value: (f) => f.capacitySum, unit: "count" },
  { key: "fillRate", value: fillRate, unit: "percent" },
  { key: "roomHoursUsed", value: (f) => hours(f.roomMinutesUsed), unit: "count" },
  { key: "roomHoursOpen", value: (f) => hours(f.roomMinutesOpen), unit: "count" },
  { key: "roomUsage", value: roomUsage, unit: "percent" },
  { key: "marks", value: (f) => f.marks, unit: "count" },
  { key: "attended", value: (f) => f.attended, unit: "count" },
  { key: "attendanceRate", value: attendanceRate, unit: "percent" },
  { key: "reportDays", value: (f) => f.reportDays, unit: "count" },
  { key: "reportSameDay", value: (f) => f.reportSameDay, unit: "count" },
  { key: "sameDayReports", value: sameDayReportRate, unit: "percent" },
  { key: "cancelled", value: (f) => f.cancelled, unit: "count" },
  { key: "cancelledClosure", value: (f) => f.cancelledClosure, unit: "count" },
  { key: "substituted", value: (f) => f.substituted, unit: "count" },
  { key: "makeupOutstanding", value: (f) => f.makeupOutstanding, unit: "count" },
  { key: "makeupExpired", value: (f) => f.makeupExpired, unit: "count" },
  { key: "portalAccounts", value: (f) => f.portalAccounts, unit: "count" },
  { key: "portalSignIns", value: (f) => f.portalSignIns, unit: "count" },
  { key: "active", value: (f) => f.active, unit: "count" },
  { key: "consentRecorded", value: (f) => f.consentRecorded, unit: "count" },
  { key: "consentRate", value: consentRate, unit: "percent" },
];

function FiguresTable({ id, scope, overview, pick }: { id: string; scope: string; overview: OwnerTeachingOverview; pick: (m: TeachingMonth) => TeachingFigures | undefined }) {
  const tr = useTranslations("ownerOverview.teaching");
  const t = tr as unknown as T;
  const text = (c: Col, v: number | null) => {
    if (v === null) return t("noData");
    if (c.unit === "percent") return t("units.percentValue", { value: one.format(v) });
    if (c.unit === "decimal") return one.format(v);
    return int.format(v);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`teaching-table-${id}`}>
      <h3 className="text-sm font-semibold">{t("table.caption", { scope })}</h3>
      <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={t("table.caption", { scope })}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.month")}</TableHead>
              {COLS.map((c) => (
                <TableHead key={c.key} className="text-right">
                  {t(`table.cols.${c.key}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...overview.months].reverse().map((m) => {
              const f = pick(m);
              const label = t("panels.trend.monthLabel", { month: Number(m.month.slice(5)), year: m.month.slice(0, 4) });
              return (
                <TableRow key={m.month} data-testid={`teaching-row-${id}-${m.month}`} className={m.provisional ? "border-dashed" : undefined}>
                  <TableCell className="whitespace-nowrap">{m.provisional ? t("table.provisionalRow", { month: label, provisional: t("provisional") }) : label}</TableCell>
                  {COLS.map((c) => {
                    const v = f ? c.value(f) : null;
                    return (
                      <TableCell key={c.key} className="text-right tabular-nums" data-testid={`teaching-cell-${id}-${c.key}-${m.month}`} data-value={v ?? ""}>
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

