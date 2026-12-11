import { useTranslations } from "next-intl";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { changeText, periodChange } from "@/components/charts/figures";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { UsageSummary } from "@/features/usage/summary";
import { usageSeries } from "@/features/usage/series";
import { formatDateTime } from "@/lib/format/date";

// Settings → Usage (issue #182, docs/specs/reports.md): chart-first. A card with this month's total
// and the change against last month, a grouped bar chart of the last 12 months (one series per
// branch, the current month provisional), then the table folded away as the text alternative.
// Counts, not money: no compact money labels. Server component, no client state. The chart prints
// compact labels (month as T12, branch as its code); the full figures are in the accessible names
// and the table. Series differ by pattern and by label, never by colour alone.
const number = new Intl.NumberFormat("vi-VN");

export function UsageView({ summary, timeZone }: { summary: UsageSummary; timeZone: string }) {
  const t = useTranslations("usage");
  if (summary.lastCalculatedAt === null) {
    return <EmptyState title={t("empty.title")} description={t("empty.description")} />;
  }
  const monthText = (m: string) => t("chart.monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const series = usageSeries(summary.branches);
  const chartSeries: ChartSeries[] = series.map((s) => ({ key: s.key, label: s.name, shortLabel: s.code, color: s.color, pattern: s.pattern }));
  const open = (m: string) => m === summary.currentMonth;
  const count = new Map(summary.cells.map((c) => [`${c.month}|${c.branchId}`, c.count]));
  const groups: ChartGroup[] = summary.months.map((m, i) => ({
    key: m,
    label: monthText(m),
    shortLabel: t(i === 0 || m.endsWith("-01") ? "chart.monthTinyYear" : "chart.monthTiny", { month: Number(m.slice(5)), year: m.slice(2, 4) }),
    note: open(m) ? t("kpi.currentMonthOpen") : undefined,
    cells: series.map((s) => {
      const value = count.get(`${m}|${s.branchId}`) ?? 0;
      const args = { scope: monthText(m), series: s.name, count: number.format(value), note: t("kpi.currentMonthOpen") };
      return {
        seriesKey: s.key,
        value,
        href: null,
        ariaLabel: open(m) ? t("chart.cellLabelOpen", args) : t("chart.cellLabel", args),
        testId: `usage-bar-${s.code}-${m}`,
        provisional: open(m),
      };
    }),
  }));

  const change = changeText(periodChange(summary.current.count, summary.current.previous));
  const changeMsg = (n: string) => t(change.kind === "up" ? "kpi.changeUp" : "kpi.changeDown", { change: n, percent: change.percent });
  const changeLine =
    change.kind === "previousZero" ? (
      t("kpi.previousZero")
    ) : change.kind === "none" ? (
      t("kpi.changeNone")
    ) : (
      <>
        {change.kind === "up" ? "▲ " : "▼ "}
        {changeMsg(number.format(change.change))}
      </>
    );
  const totals = new Map(summary.totals.map((x) => [x.month, x.count]));
  const rows = [...summary.months].reverse();

  return (
    <>
      <section aria-label={t("kpi.label")} className="flex flex-col gap-3" data-testid="usage-kpi">
        <h2 className="text-lg font-semibold">{t("kpi.label")}</h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
          <div className="min-w-0 rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{t("kpi.total")}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums lg:text-2xl" data-testid="usage-kpi-value" data-value={summary.current.count}>
              {number.format(summary.current.count)}
            </dd>
            <dd className="mt-1 text-xs text-muted-foreground" data-testid="usage-kpi-change">
              {changeLine}
            </dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">
          <span data-testid="usage-current-month-note">{t("kpi.currentMonthNote")}</span>
          <span className="block" data-testid="usage-last-calculated">
            {t("kpi.lastCalculated", { time: formatDateTime(new Date(summary.lastCalculatedAt), timeZone) })}
          </span>
        </p>
      </section>

      <section aria-labelledby="usage-chart-title" className="flex flex-col gap-3" data-testid="usage-trend">
        <h2 id="usage-chart-title" className="text-lg font-semibold">
          {t("chart.caption")}
        </h2>
        <ul aria-label={t("chart.legendLabel")} className="flex flex-wrap gap-2" data-testid="usage-legend">
          {series.length > 1
            ? series.map((s) => (
                <li key={s.key} className="inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8" data-testid={`usage-legend-${s.code}`}>
                  <SeriesSwatch color={s.color} pattern={s.pattern} />
                  <span className="text-sm">
                    {s.code} · {s.name}
                  </span>
                </li>
              ))
            : null}
          <li className="inline-flex min-h-touch items-center gap-2 rounded-md border border-dashed px-3 lg:min-h-8" data-testid="usage-legend-open">
            <ProvisionalSwatch />
            <span className="text-sm">{t("kpi.currentMonthOpen")}</span>
          </li>
        </ul>
        <GroupedBars series={chartSeries} groups={groups} layout="columns-from-lg" caption={t("chart.caption")} testId="usage-chart" />
        <p className="text-xs text-muted-foreground">{t("chart.hint")}</p>
      </section>

      <details className="group" data-testid="usage-data">
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">{t("chart.showTable")}</summary>
        <div className="mt-4">
          <Table>
            <caption className="sr-only">{t("table.caption")}</caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("table.month")}</TableHead>
                {summary.branches.map((b) => (
                  <TableHead key={b.id} scope="col" className="text-right">
                    {b.name}
                  </TableHead>
                ))}
                <TableHead scope="col" className="text-right">
                  {t("table.total")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => (
                <TableRow key={m} data-testid={`usage-row-${m}`}>
                  <TableHead scope="row" className="font-medium">
                    {monthText(m)}
                    {open(m) ? <span className="block text-xs font-normal text-muted-foreground">{t("table.currentMonthOpen")}</span> : null}
                  </TableHead>
                  {summary.branches.map((b) => (
                    <TableCell key={b.id} className="text-right tabular-nums">
                      {number.format(count.get(`${m}|${b.id}`) ?? 0)}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-medium tabular-nums">{number.format(totals.get(m) ?? 0)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </>
  );
}
