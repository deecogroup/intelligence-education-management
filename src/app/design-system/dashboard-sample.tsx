import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, DashboardSkeleton, PanelGrid } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { changeText, compactVnd, periodChange } from "@/components/charts/figures";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatVnd } from "@/lib/format/money";

// Sample of the analytics dashboard pattern (docs/design/report-dashboards.md) on obviously fake numbers, built only
// from the shared primitives in src/components/charts/. Served on the root domain's design-system page; links go to
// the folded table of this same page, as a real report's figures go to the rows behind them.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TABLE_ID = "sample-dashboard-table";
// Six months, oldest first (July to December 2026). December is the current, unfinished month.
const COLLECTED = [38_200_000, 41_500_000, 36_900_000, 44_800_000, 47_300_000, 31_600_000];
const REFUND = [1_200_000, 0, 2_500_000, 900_000, 1_800_000, 600_000];
const MONTHS = [7, 8, 9, 10, 11, 12];
const OUTSTANDING = [16_100_000, 17_400_000, 16_900_000, 18_200_000, 17_600_000, 16_500_000];
// Earned revenue: same unit and similar size as cash, so the two share the trend chart. Refunds (about 1/30 of cash)
// do not: they are a tile with a sparkline (report-dashboards.md section 4, "series of similar size").
const EARNED = [35_600_000, 37_900_000, 39_100_000, 40_200_000, 41_800_000, 27_400_000];
// The previous period (January to June 2026): flows as totals, the balance at its end (reports.md section 1 item 2).
const PREVIOUS = { collected: 228_400_000, refund: 5_100_000, outstanding: 15_300_000 };
const sum = (v: readonly number[]) => v.reduce((a, x) => a + x, 0);

export function DashboardSample() {
  const t = useTranslations("designSystem.dashboard");
  const r = useTranslations("reportDashboard");
  const short = (n: number) => {
    const c = compactVnd(n);
    return t(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const delta = (cur: number, prev: number, moreIsBetter: boolean | null): KpiDelta => {
    const c = periodChange(cur, prev);
    const x = changeText(c);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const dir = x.kind;
    const sign = dir === "up" ? "+" : "−";
    return {
      direction: dir,
      text: r("deltaPercent", { sign, percent: number.format(x.percent) }),
      srText: r(dir === "up" ? "srUp" : "srDown", { amount: formatVnd(x.change), percent: number.format(x.percent) }),
      tone: deltaTone(dir, moreIsBetter),
    };
  };
  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: short(v[0]), to: short(v[v.length - 1]) });
  const last = COLLECTED.length - 1;
  const net = COLLECTED.map((v, i) => v - REFUND[i]);
  const tableHref = `#${TABLE_ID}`;
  // A tile shows the figure of the selected period against the period before: a flow is the total of its months, a
  // balance its value at the end. The sparkline is the period's months.
  const tile = (key: string, label: string, v: number[], figure: number, previous: number, moreIsBetter: boolean | null, provisional = false) => (
    <KpiTile
      key={key}
      testId={`sample-kpi-${key}`}
      label={label}
      value={short(figure)}
      valueFull={formatVnd(figure)}
      delta={delta(figure, previous, moreIsBetter)}
      spark={v}
      sparkLabel={sparkLabel(v)}
      provisionalLabel={provisional ? r("provisional") : undefined}
      href={tableHref}
    />
  );

  const series: TrendLineSeries[] = [
    { key: "collected", label: t("series.collected"), color: "chart-1", line: "solid", marker: "circle", area: true },
    { key: "earned", label: t("series.earned"), color: "chart-3", line: "dashed", marker: "square" },
  ];
  const groups: TrendLineGroup[] = MONTHS.map((m, i) => {
    const current = i === last;
    const month = t("monthLabel", { month: m, year: 2026 });
    const vals = [
      { seriesKey: "collected", value: COLLECTED[i], valueText: short(COLLECTED[i]), provisional: current },
      { seriesKey: "earned", value: EARNED[i], valueText: short(EARNED[i]), provisional: current },
    ];
    return {
      key: String(m),
      shortLabel: t("monthShort", { month: m }),
      current,
      note: current ? r("currentMonthOpen") : undefined,
      href: tableHref,
      ariaLabel: `${month}: ${vals.map((v, k) => t("pointLabel", { series: series[k].label, amount: formatVnd(v.value) })).join("; ")}${current ? `. ${r("currentMonthOpen")}` : ""}`,
      testId: `sample-trend-${m}`,
      points: vals,
    };
  });

  const share = (rows: { key: string; label: string; value: number }[]): BarListItem[] => {
    const total = rows.reduce((a, x) => a + x.value, 0);
    return rows
      .toSorted((a, b) => b.value - a.value)
      .map((x) => {
        const percent = Math.round((x.value * 100) / total);
        return {
          key: x.key,
          label: x.label,
          value: x.value,
          valueText: t("valueWithShare", { value: short(x.value), percent }),
          href: tableHref,
          ariaLabel: `${t("rowLabel", { label: x.label, amount: formatVnd(x.value) })} (${r("share", { percent })})`,
          testId: `sample-row-${x.key}`,
        };
      });
  };
  const methods = share([
    { key: "transfer", label: t("methods.transfer"), value: 21_400_000 },
    { key: "cash", label: t("methods.cash"), value: 7_900_000 },
    { key: "card", label: t("methods.card"), value: 1_800_000 },
    { key: "wallet", label: t("methods.wallet"), value: 500_000 },
  ]);
  const courses = share([
    { key: "a", label: t("courses.a"), value: 12_300_000 },
    { key: "b", label: t("courses.b"), value: 9_700_000 },
    { key: "c", label: t("courses.c"), value: 6_100_000 },
    { key: "d", label: t("courses.d"), value: 3_500_000 },
  ]);

  const presets = periodPresets("/design-system", {}, 6, { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") });

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-muted/40 p-3 lg:gap-4 lg:p-5" data-testid="sample-dashboard">
      <DashboardHeader title={t("title")} subtitle={t("subtitle")} asOf={t("asOf")} />
      <FilterBar
        action="/design-system"
        label={r("filterLabel")}
        presets={presets}
        presetsLabel={r("presetsLabel")}
        branch={{ label: r("branch"), allLabel: r("allBranches"), value: null, options: [{ id: "a", name: t("branches.a") }, { id: "b", name: t("branches.b") }] }}
        applyLabel={r("apply")}
        actions={<Button variant="outline" type="button">{t("export")}</Button>}
        testId="sample-filters"
      />
      <KpiRow testId="sample-kpis">
        {tile("collected", t("kpi.collected"), COLLECTED, sum(COLLECTED), PREVIOUS.collected, true, true)}
        {tile("refund", t("kpi.refund"), REFUND, sum(REFUND), PREVIOUS.refund, false, true)}
        {tile("net", t("kpi.net"), net, sum(net), PREVIOUS.collected - PREVIOUS.refund, true, true)}
        {tile("outstanding", t("kpi.outstanding"), OUTSTANDING, OUTSTANDING[last], PREVIOUS.outstanding, false)}
      </KpiRow>
      <DashboardPanel testId="sample-trend-panel" title={t("trendTitle")} subtitle={t("trendSubtitle")} helpLabel={r("help")} help={t("helpBody")}>
        <TrendLine series={series} groups={groups} axisText={short} caption={t("trendTitle")} testId="sample-trend" />
      </DashboardPanel>
      <PanelGrid>
        <DashboardPanel testId="sample-methods" title={t("methodTitle")}>
          <BarList framed={false} items={methods} caption={t("methodTitle")} testId="sample-methods-list" />
        </DashboardPanel>
        <DashboardPanel testId="sample-courses" title={t("courseTitle")}>
          <BarList framed={false} items={courses} caption={t("courseTitle")} testId="sample-courses-list" />
        </DashboardPanel>
      </PanelGrid>
      <details id={TABLE_ID} className="rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="sample-table">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{r("showTable")}</summary>
        <div className="pt-2">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("tableMonth")}</TableHead>
                <TableHead className="text-right">{t("tableCollected")}</TableHead>
                <TableHead className="text-right">{t("tableRefund")}</TableHead>
                <TableHead className="text-right">{t("tableNet")}</TableHead>
                <TableHead className="text-right">{t("tableEarned")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {MONTHS.map((m, i) => (
                <TableRow key={m}>
                  <TableCell>{t("monthLabel", { month: m, year: 2026 })}{i === last ? ` (${r("provisional")})` : ""}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatVnd(COLLECTED[i])}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatVnd(REFUND[i])}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatVnd(net[i])}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatVnd(EARNED[i])}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
      <PanelGrid>
        <div>
          <p className="mb-1 text-xs text-muted-foreground">{t("emptyTitle")}</p>
          <EmptyState title={r("emptyTitle")} description={r("emptyDescription")} />
        </div>
        <div>
          <p className="mb-1 text-xs text-muted-foreground">{t("loadingTitle")}</p>
          <DashboardSkeleton label={r("loading")} tiles={2} compact />
        </div>
      </PanelGrid>
    </div>
  );
}
