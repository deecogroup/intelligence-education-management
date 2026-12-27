import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel } from "@/components/charts/dashboard-panel";
import { compactVnd } from "@/components/charts/figures";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CompareColumn, CompareUnit } from "@/features/owner-overview/compare-figures";
import type { CompareBy } from "@/features/owner-overview/compare-group-figures";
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
/** Course and level views list at most this many bars, then "Xem tất cả" opens the table (report-dashboards.md section 6). */
export const COMPARE_BAR_LIMIT = 6;
const flex = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

export type CompareViewState = { by: CompareBy; /** The view when `by` is not in the address (kept out of the links). */ defaultBy: CompareBy; branchId: string | null; month: string; figure: string; sort: string; dir: CompareDir; /** The table stays open after the user sorted it. */ sorted?: boolean };
type Props = {
  rows: CompareRow[];
  extremes: CompareExtremes;
  drills: CompareDrills;
  figures: CompareColumn[];
  view: CompareViewState;
  currentMonth: string;
  /** Link of the Excel file for the current view; null when there is nothing to export. */
  exportHref: string | null;
  /** Course and level views: leavers of the month in no row (defaults row 450). */
  leftWithoutCourse?: number;
};

export function CompareView(props: Props) {
  const t = useTranslations("ownerOverview.compare");
  if (props.rows.length === 0) {
    const by = props.view.by;
    return by === "branch" ? <EmptyState title={t("empty.title")} description={t("empty.description")} /> : <EmptyState title={t(`group.${by}.emptyTitle`)} description={t(`group.${by}.emptyDescription`)} />;
  }
  return <CompareCharts {...props} />;
}

function CompareCharts({ rows, extremes, drills, figures, view, currentMonth, exportHref, leftWithoutCourse = 0 }: Props) {
  const tr = useTranslations("ownerOverview.compare");
  const t = tr as unknown as T;
  const provisional = view.month === currentMonth;
  const m = { month: Number(view.month.slice(5)), year: view.month.slice(0, 4) };
  const chosen = figures.find((f) => f.key === view.figure) ?? figures[0];
  const by = view.by;
  // The words of the view: branches keep their own strings, courses and levels use the `group` ones (issue #505).
  const w = (branchKey: string, groupKey: string, values?: Record<string, string | number>) => (by === "branch" ? t(branchKey, values) : t(`group.${by}.${groupKey}`, values));
  const label = (f: CompareColumn) => t(`figures.${f.labelKey}`);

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
  const mark = (key: string, rowId: string): "best" | "worst" | null => (extremes[key]?.best.includes(rowId) ? "best" : extremes[key]?.worst.includes(rowId) ? "worst" : null);

  // ---- ranked bars -------------------------------------------------------------------------
  const ranked = sortRows(rows, chosen.key, bestFirstDir(chosen.key, by));
  const limited = by !== "branch" && ranked.length > COMPARE_BAR_LIMIT;
  const items: BarListItem[] = (limited ? ranked.slice(0, COMPARE_BAR_LIMIT) : ranked).map((r) => {
    const v = r.values[chosen.key] ?? null;
    const k = mark(chosen.key, r.id);
    const href = drills[r.id]?.[chosen.key] ?? null;
    const shown = text(chosen.unit, v, false);
    const args = { branch: r.name, value: text(chosen.unit, v, true), mark: k ? t(k) : "" };
    return {
      key: r.id,
      label: r.name,
      value: Math.max(0, v ?? 0),
      valueText: k ? t("chart.valueMark", { value: shown, mark: t(k) }) : shown,
      pattern: k === "best" ? "solid" : k === "worst" ? "diagonal" : "dots",
      href,
      ariaLabel: t(k ? (href ? "chart.barMarkOpen" : "chart.barMark") : href ? "chart.barOpen" : "chart.bar", args),
      testId: `compare-bar-${r.id}`,
    };
  });

  // ---- folded table ------------------------------------------------------------------------
  const tableRows = sortRows(rows, view.sort, view.dir);
  const sortHref = (key: string) => `${COMPARE_PAGE}${compareQuery({ by: view.by, defaultBy: view.defaultBy, branchId: view.branchId, month: view.month, figure: view.figure, sort: key, dir: view.sort === key ? (view.dir === "asc" ? "desc" : "asc") : bestFirstDir(key, by) })}`;

  return (
    <>
      <DashboardPanel
        testId="compare-ranking"
        title={w("chart.title", "chartTitle", { figure: label(chosen) })}
        subtitle={t(by === "level" ? "chart.subtitleLevel" : "chart.subtitle", m)}
        helpLabel={t("chart.helpLabel")}
        help={w("chart.help", "chartHelp")}
        actions={
          <>
            {provisional ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground" data-testid="compare-provisional">{t("provisional")}</span> : null}
            <a href="#compare-data" className="text-sm text-primary-text underline underline-offset-4">{t("table.show")}</a>
          </>
        }
      >
        <BarList framed={false} items={items} caption={w("chart.caption", "chartCaption", { figure: label(chosen), ...m })} testId="compare-chart" />
        {limited ? (
          <Link
            href={`${COMPARE_PAGE}${compareQuery({ by: view.by, defaultBy: view.defaultBy, branchId: view.branchId, month: view.month, figure: view.figure, sort: view.sort, dir: view.dir })}#compare-data`}
            aria-label={t("chart.viewAllLabel", { count: ranked.length })}
            data-testid="compare-view-all"
            className="inline-flex min-h-touch items-center self-start rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8"
          >
            {t("chart.viewAll")}
          </Link>
        ) : null}
      </DashboardPanel>

      <details id="compare-data" open={view.sorted ? true : undefined} className="group rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="compare-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">{t("table.show")}</summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{w("table.caption", "tableCaption", m)}</h3>
            {exportHref ? (
              <a href={exportHref} aria-label={w("table.exportLabel", "exportLabel")} className="inline-flex h-touch items-center rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:h-9" data-testid="compare-export">
                {t("table.export")}
              </a>
            ) : null}
          </div>
          <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={w("table.caption", "tableCaption", m)}>
            <Table data-testid="compare-table">
              <TableHeader>
                <TableRow>
                  <TableHead>{w("table.branch", "first")}</TableHead>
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
                  <TableRow key={r.id} data-testid={`compare-row-${r.id}`}>
                    <TableCell className="font-medium whitespace-nowrap">{r.name}</TableCell>
                    {figures.map((f) => {
                      const v = r.values[f.key] ?? null;
                      const k = mark(f.key, r.id);
                      return (
                        <TableCell key={f.key} className="text-right tabular-nums" data-testid={`compare-cell-${r.id}-${f.key}`} data-value={v ?? ""} data-mark={k ?? ""}>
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
          {by !== "branch" ? (
            <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground" data-testid="compare-group-notes">
              <li>{t("notes.totals")}</li>
              {by === "level" ? <li>{t("notes.levelSource")}</li> : null}
              {leftWithoutCourse > 0 ? <li data-testid="compare-left-without-course">{t("notes.leftWithoutCourse", { count: leftWithoutCourse })}</li> : null}
              <li>{t("notes.earnedOpens")}</li>
            </ul>
          ) : null}
        </div>
      </details>
    </>
  );
}
