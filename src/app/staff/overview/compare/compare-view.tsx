import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel } from "@/components/charts/dashboard-panel";
import { compactVnd } from "@/components/charts/figures";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CompareFigure, CompareUnit } from "@/features/owner-overview/compare-figures";
import { figureByKey } from "@/features/owner-overview/compare-figures";
import type { CompareDrills, CompareExtremes, CompareRow } from "@/features/owner-overview/compare-model";
import { sortRows } from "@/features/owner-overview/compare-model";
import { bestFirstDir, compareQuery, COMPARE_PAGE, type CompareDir } from "@/features/owner-overview/compare-params";
import { formatVnd } from "@/lib/format/money";

// Owner > Business performance > Branch comparison (issue #160) in the report dashboard pattern
// (docs/design/report-dashboards.md): a ranked bar list of the branches on the figure chosen in the selector, best and worst
// marked by pattern AND a printed word (never colour alone), every bar a link to the list behind it; the exact figures of all
// branches folded underneath as a sortable table (the accessible alternative), best and worst marked in words there too.
// This page is a breakdown-led view: no KPI tiles or trend, because the other tabs already show them. Synchronous server
// component, no client state: sorting is a plain GET link.
type T = (key: string, values?: Record<string, string | number>) => string;
const int = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const flex = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

export type CompareViewState = { branchId: string | null; month: string; figure: string; sort: string; dir: CompareDir; /** The table stays open after the user sorted it. */ sorted?: boolean };
type Props = {
  rows: CompareRow[];
  extremes: CompareExtremes;
  drills: CompareDrills;
  figures: CompareFigure[];
  view: CompareViewState;
  currentMonth: string;
  /** Link of the Excel file for the current view; null when there is nothing to export. */
  exportHref: string | null;
};

export function CompareView(props: Props) {
  const t = useTranslations("ownerOverview.compare");
  if (props.rows.length === 0) return <EmptyState title={t("empty.title")} description={t("empty.description")} />;
  return <CompareCharts {...props} />;
}

function CompareCharts({ rows, extremes, drills, figures, view, currentMonth, exportHref }: Props) {
  const tr = useTranslations("ownerOverview.compare");
  const t = tr as unknown as T;
  const provisional = view.month === currentMonth;
  const m = { month: Number(view.month.slice(5)), year: view.month.slice(0, 4) };
  const chosen = figureByKey(view.figure) ?? figures[0];
  const label = (f: CompareFigure) => t(`figures.${f.labelKey}`);

  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`compact.${c.unit}`, { value: flex.format(Math.abs(c.value)) });
  };
  const text = (unit: CompareUnit, v: number | null, full: boolean): string => {
    if (v === null) return t("noData");
    if (unit === "count") return int.format(v);
    if (unit === "percent") return t("units.percentValue", { value: one.format(v) });
    if (unit === "months") return t("units.monthsValue", { value: one.format(v) });
    return full ? formatVnd(v) : short(v);
  };
  const mark = (key: string, branchId: string): "best" | "worst" | null => (extremes[key]?.best.includes(branchId) ? "best" : extremes[key]?.worst.includes(branchId) ? "worst" : null);

  // ---- ranked bars -------------------------------------------------------------------------
  const ranked = sortRows(rows, chosen.key, bestFirstDir(chosen.key));
  const items: BarListItem[] = ranked.map((r) => {
    const v = r.values[chosen.key] ?? null;
    const k = mark(chosen.key, r.branchId);
    const href = drills[r.branchId]?.[chosen.key] ?? null;
    const shown = text(chosen.unit, v, false);
    const args = { branch: r.name, value: text(chosen.unit, v, true), mark: k ? t(k) : "" };
    return {
      key: r.branchId,
      label: r.name,
      value: Math.max(0, v ?? 0),
      valueText: k ? t("chart.valueMark", { value: shown, mark: t(k) }) : shown,
      pattern: k === "best" ? "solid" : k === "worst" ? "diagonal" : "dots",
      href,
      ariaLabel: t(k ? (href ? "chart.barMarkOpen" : "chart.barMark") : href ? "chart.barOpen" : "chart.bar", args),
      testId: `compare-bar-${r.branchId}`,
    };
  });

  // ---- folded table ------------------------------------------------------------------------
  const tableRows = sortRows(rows, view.sort, view.dir);
  const sortHref = (key: string) => `${COMPARE_PAGE}${compareQuery({ branchId: view.branchId, month: view.month, figure: view.figure, sort: key, dir: view.sort === key ? (view.dir === "asc" ? "desc" : "asc") : bestFirstDir(key) })}`;

  return (
    <>
      <DashboardPanel
        testId="compare-ranking"
        title={t("chart.title", { figure: label(chosen) })}
        subtitle={t("chart.subtitle", m)}
        helpLabel={t("chart.helpLabel")}
        help={t("chart.help")}
        actions={
          <>
            {provisional ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground" data-testid="compare-provisional">{t("provisional")}</span> : null}
            <a href="#compare-data" className="text-sm text-primary-text underline underline-offset-4">{t("table.show")}</a>
          </>
        }
      >
        <BarList framed={false} items={items} caption={t("chart.caption", { figure: label(chosen), ...m })} testId="compare-chart" />
      </DashboardPanel>

      <details id="compare-data" open={view.sorted ? true : undefined} className="group rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="compare-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">{t("table.show")}</summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("table.caption", m)}</h3>
            {exportHref ? (
              <a href={exportHref} aria-label={t("table.exportLabel")} className="inline-flex h-touch items-center rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:h-9" data-testid="compare-export">
                {t("table.export")}
              </a>
            ) : null}
          </div>
          <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={t("table.caption", m)}>
            <Table data-testid="compare-table">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("table.branch")}</TableHead>
                  {figures.map((f) => (
                    <TableHead key={f.key} className="text-right" aria-sort={view.sort === f.key ? (view.dir === "asc" ? "ascending" : "descending") : "none"}>
                      <Link href={sortHref(f.key)} aria-label={t("table.sortBy", { figure: label(f) })} className="inline-flex min-h-touch items-center gap-1 rounded-sm whitespace-normal focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8" data-testid={`compare-sort-${f.key}`}>
                        {label(f)}
                        {view.sort === f.key ? <span aria-hidden>{view.dir === "asc" ? "▲" : "▼"}</span> : null}
                      </Link>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {tableRows.map((r) => (
                  <TableRow key={r.branchId} data-testid={`compare-row-${r.branchId}`}>
                    <TableCell className="font-medium whitespace-nowrap">{r.name}</TableCell>
                    {figures.map((f) => {
                      const v = r.values[f.key] ?? null;
                      const k = mark(f.key, r.branchId);
                      return (
                        <TableCell key={f.key} className="text-right tabular-nums" data-testid={`compare-cell-${r.branchId}-${f.key}`} data-value={v ?? ""} data-mark={k ?? ""}>
                          {text(f.unit, v, true)}
                          {k ? <span className="block text-xs font-medium">{t(k)}</span> : null}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">{t("table.note")}</p>
        </div>
      </details>
    </>
  );
}
