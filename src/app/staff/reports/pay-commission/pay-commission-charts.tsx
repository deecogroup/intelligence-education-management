import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { filterHref } from "@/components/charts/filter-bar";
import { changeText, compactVnd, periodChange } from "@/components/charts/figures";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { branchGroups, hasProvisional, panelShare, rankBranches, trendSections } from "@/features/finance-reports/pay-commission-chart";
import type { PayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import { TREND_SERIES, type DrillKind } from "@/features/finance-reports/series";
import { formatVnd } from "@/lib/format/money";

// Reports > Finance > Pay and commission as an analytics dashboard (issues #170, #328, #387, docs/design/report-dashboards.md):
// tiles with a change chip and a sparkline over the selected months (approved pay, approved commission, provisional pay,
// commission drafts, commission not yet on a statement), a trend line of the two approved measures when they are of similar
// size (else the smaller is tile-only), a ranked branch list per measure, then the data tables folded away as the text
// alternative. Server components, no client state. Approved = solid; drafts and not-yet-filed amounts are never added into an
// approved figure: they have their own tiles, carry their word ("Tạm tính", "Bản nháp") and mark a month on the trend with a
// hollow dashed point. A section the caller may not read is never rendered (HR: no commission anywhere in the HTML).
// The data is the same two service calls as before (the range and the previous period), so no extra queries.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TOP_BRANCHES = 6;
const PATH = "/staff/reports/pay-commission";
const SECTION_LINK = "inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8";

export type DrillHref = (kind: NonNullable<DrillKind>, month: string, branchId: string | null) => string | null;
export type PayCommissionView = { branchId: string | null; from: string; to: string; months: number | null };
type Props = { report: PayCommissionReport; previous: PayCommissionReport; showBranch: boolean; view: PayCommissionView; hrefOf: DrillHref; currentMonth: string; tableOpen: boolean; people: ReactNode; tables: ReactNode };

type Totals = { approvedVnd: number; draftVnd: number };

export function PayCommissionDashboard({ report, previous, showBranch, view, hrefOf, currentMonth, tableOpen, people, tables }: Props) {
  const t = useTranslations("payCommissionReport");
  const r = useTranslations("reportDashboard");
  const { pay, commission } = report;
  const before = previous.commission;
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return t(`charts.compact.${c.unit}`, { value: number.format(c.value) });
  };
  const singleMonth = view.from === view.to;
  const includesOpenMonth = view.to === currentMonth;
  const range = { from: shortMonth(view.from), to: shortMonth(view.to) };
  const tableHref = `${filterHref(PATH, { branch: view.branchId, ...(view.months ? { months: view.months } : { from: view.from, to: view.to }), table: 1 })}#pc-data`;

  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: short(v[0]), to: short(v[v.length - 1]) });
  const delta = (current: number, prior: number): KpiDelta => {
    const x = changeText(periodChange(current, prior));
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const sign = x.kind === "up" ? "+" : "−";
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign, percent: number.format(x.percent) }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", { amount: formatVnd(x.change), percent: number.format(x.percent) }),
      // Pay and commission are costs: neither a rise nor a fall is good or bad news by itself.
      tone: deltaTone(x.kind, null),
    };
  };

  type Tile = { key: string; label: string; note?: ReactNode; value: number; prior: number; spark: number[]; provisional?: string; drill: DrillKind };
  const monthly = (pick: (m: string) => number) => report.months.map(pick);
  const payUnpriced = pay.total.unpricedLineCount;
  const tiles: Tile[] = [
    { key: "pay-approved", label: t("tiles.payApproved"), value: pay.total.approvedVnd, prior: previous.pay.total.approvedVnd, spark: monthly((m) => pay.byMonth[m]?.approvedVnd ?? 0), provisional: includesOpenMonth ? r("provisional") : undefined, drill: "payroll-periods" },
    ...(commission && before
      ? [{ key: "commission-approved", label: t("tiles.commissionApproved"), value: commission.total.approvedVnd, prior: before.total.approvedVnd, spark: monthly((m) => commission.byMonth[m]?.approvedVnd ?? 0), provisional: includesOpenMonth ? r("provisional") : undefined, drill: "commission-statements" as const }]
      : []),
    {
      key: "pay-draft",
      label: t("tiles.payDraft"),
      note: (
        <>
          {t("tiles.payDraftNote")}
          {payUnpriced > 0 ? (
            <span className="block" data-testid="pc-kpi-pay-unpriced">
              {t("tiles.unpriced", { count: payUnpriced })}
            </span>
          ) : null}
        </>
      ),
      value: pay.total.draftVnd,
      prior: previous.pay.total.draftVnd,
      spark: monthly((m) => pay.byMonth[m]?.draftVnd ?? 0),
      provisional: r("provisional"),
      drill: "payroll-periods",
    },
    ...(commission && before
      ? [
          { key: "commission-draft", label: t("tiles.commissionDraft"), note: t("tiles.commissionDraftNote"), value: commission.total.draftVnd, prior: before.total.draftVnd, spark: monthly((m) => commission.byMonth[m]?.draftVnd ?? 0), provisional: t("tiles.draftWord"), drill: "commission-statements" as const },
          { key: "commission-unfiled", label: t("tiles.commissionUnfiled"), note: t("tiles.commissionUnfiledNote"), value: commission.total.unfiledVnd, prior: before.total.unfiledVnd, spark: monthly((m) => commission.byMonth[m]?.unfiledVnd ?? 0), provisional: r("provisional"), drill: "commission-lines" as const },
        ]
      : []),
  ];

  // Trend: approved pay and approved commission, only the ones of similar size (the smaller is a tile). Size is a series'
  // largest monthly value (docs/specs/reports.md section 2), not its total.
  const peak = (pick: (m: string) => number) => Math.max(0, ...report.months.map(pick));
  const sections = trendSections(
    peak((m) => pay.byMonth[m]?.approvedVnd ?? 0),
    commission ? peak((m) => commission.byMonth[m]?.approvedVnd ?? 0) : null,
  );
  const trendDefs = TREND_SERIES.filter((s) => sections.includes(s.section));
  const trendSeries: TrendLineSeries[] = trendDefs.map((s, i) => ({
    key: s.key,
    label: t(`trend.series.${s.i18nKey}`),
    color: s.color,
    line: s.line,
    marker: s.marker,
    area: i === 0,
  }));
  const approvedOf = (section: "pay" | "commission", m: string) => (section === "pay" ? pay.byMonth[m]?.approvedVnd : commission?.byMonth[m]?.approvedVnd) ?? 0;
  const trendGroups: TrendLineGroup[] = report.months.map((m, i) => {
    const current = m === currentMonth;
    const note = current ? t("charts.currentMonthOpen") : undefined;
    const pc = pay.byMonth[m];
    const cc = commission?.byMonth[m];
    const provisionalOf = (section: "pay" | "commission") => (section === "pay" ? !!pc?.provisional : !!cc?.provisional);
    const parts = [
      ...trendSeries.map((s, k) => t("trend.pointLabel", { series: s.label, amount: formatVnd(approvedOf(trendDefs[k].section, m)) })),
      ...(pc && hasProvisional(pc.draftVnd) ? [t("trend.provisionalPay", { amount: formatVnd(pc.draftVnd) })] : []),
      ...(cc && hasProvisional(cc.draftVnd) ? [t("trend.provisionalDraft", { amount: formatVnd(cc.draftVnd) })] : []),
      ...(cc && hasProvisional(cc.unfiledVnd) ? [t("trend.provisionalUnfiled", { amount: formatVnd(cc.unfiledVnd) })] : []),
    ];
    const href = sections
      .map((s) => (approvedOf(s, m) !== 0 || provisionalOf(s) ? hrefOf(s === "pay" ? "payroll-periods" : "commission-statements", m, view.branchId) : null))
      .find((h) => h !== null) ?? null;
    return {
      key: m,
      shortLabel: t(i === 0 || m.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(m.slice(5)), year: m.slice(2, 4) }),
      current,
      note,
      href,
      ariaLabel: `${monthText(m)}: ${parts.join("; ")}${sections.some(provisionalOf) ? `. ${t("trend.provisionalMonth")}` : ""}${note ? `. ${note}` : ""}`,
      testId: `pc-month-${m}`,
      points: trendDefs.map((s) => ({ seriesKey: s.key, value: approvedOf(s.section, m), valueText: short(approvedOf(s.section, m)), provisional: provisionalOf(s.section) })),
    };
  });
  const dropped = commission && sections.length === 1 ? (sections[0] === "pay" ? "commission" : "pay") : null;
  const subtitleKey = sections.length === 2 ? "subtitleBoth" : sections[0] === "pay" ? "subtitlePay" : "subtitleCommission";

  // Branch panels: approved amount per branch, largest first, with its share of the approved total; the provisional part is in
  // the accessible name, never in the bar.
  const compare = showBranch && report.branches.length > 1;
  const branchPanel = <C extends Totals>(section: "pay" | "commission", data: { rows: ({ branchId: string; month: string } & C)[]; byMonth: Record<string, C> } | null) => {
    if (!data) return null;
    const measures = [
      { key: "approved", value: (c: C) => c.approvedVnd },
      { key: "draft", value: (c: C) => c.draftVnd },
    ];
    const groups = new Map(branchGroups(report.branches, data, measures).map((g) => [g.key, g.values]));
    const ranked = rankBranches(report.branches, new Map([...groups].map(([k, v]) => [k, v.approved])), TOP_BRANCHES);
    const seriesName = t(`trend.series.${section}`);
    const row = (key: string, name: string, approved: number, provisional: number, href: string | null, testId: string): BarListItem => {
      const percent = panelShare(approved, ranked.total, ranked.anyNegative);
      return {
        key,
        label: name,
        value: approved,
        valueText: percent === null ? short(approved) : t("branches.valueShare", { amount: short(approved), percent }),
        href: href && approved !== 0 || hasProvisional(provisional) ? href : null,
        ariaLabel: t(hasProvisional(provisional) ? "branches.labelProvisional" : "branches.label", { branch: name, series: seriesName, amount: formatVnd(approved), provisional: formatVnd(provisional) }),
        testId,
      };
    };
    const drill = section === "pay" ? "payroll-periods" : "commission-statements";
    const items: BarListItem[] = [
      ...ranked.top.map((b) => row(b.id, b.name, b.value, groups.get(b.id)?.draft ?? 0, singleMonth ? hrefOf(drill, view.from, b.id) : null, `pc-bar-branch-${section}-approved-${b.id}`)),
      ...(ranked.rest ? [row("rest", t("branches.rest", { count: ranked.rest.count }), ranked.rest.value, 0, tableHref, `pc-bar-branch-${section}-rest`)] : []),
    ];
    return (
      <DashboardPanel key={section} testId={`pc-branches-${section}`} title={t(section === "pay" ? "branches.payTitle" : "branches.commissionTitle")} subtitle={t("branches.subtitle", range)}>
        <BarList framed={false} items={items} caption={t(section === "pay" ? "branches.payCaption" : "branches.commissionCaption")} testId={`pc-chart-${section}-branches`} />
      </DashboardPanel>
    );
  };

  return (
    <>
      <KpiRow testId="pc-totals">
        {tiles.map((x) => {
          const href = x.value !== 0 && singleMonth ? hrefOf(x.drill as NonNullable<DrillKind>, view.from, view.branchId) : null;
          return (
            <KpiTile
              key={x.key}
              testId={`pc-kpi-${x.key}`}
              label={x.label}
              note={x.note}
              value={short(x.value)}
              valueFull={formatVnd(x.value)}
              delta={delta(x.value, x.prior)}
              spark={singleMonth ? undefined : x.spark}
              sparkLabel={singleMonth ? undefined : sparkLabel(x.spark)}
              provisionalLabel={x.provisional}
              href={href}
            />
          );
        })}
      </KpiRow>

      <DashboardPanel
        testId="pc-trend"
        title={t("trend.title")}
        subtitle={t(`trend.${subtitleKey}`, range)}
        helpLabel={t("help")}
        help={
          <div className="flex flex-col gap-2">
            <p>{commission !== null ? t("intro") : t("introPayOnly")}</p>
            <p>{t(commission !== null ? "trend.hint" : "trend.hintPay")}</p>
            {dropped ? <p data-testid="pc-trend-tile-only">{t("trend.tileOnly", { series: t(`trend.series.${dropped}`), other: t(`trend.series.${dropped === "pay" ? "commission" : "pay"}`) })}</p> : null}
            <p data-testid="pc-previous-period">{t("charts.previousPeriod", { from: shortMonth(previous.from), to: shortMonth(previous.to) })}</p>
          </div>
        }
        actions={
          <Link href={tableHref} className={SECTION_LINK}>
            {t("charts.showTable")}
          </Link>
        }
      >
        <TrendLine series={trendSeries} groups={trendGroups} axisText={short} caption={t("trend.caption")} testId="pc-chart" />
      </DashboardPanel>

      {people}

      {compare ? <PanelGrid>
          {branchPanel("pay", pay)}
          {branchPanel("commission", commission)}
        </PanelGrid> : null}

      <details id="pc-data" className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" open={tableOpen} data-testid="pc-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{t("charts.showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
