import Link from "next/link";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { COLOR_CLASS, PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";
import { barPercent } from "./scale";
import { ProvisionalSwatch, SeriesSwatch } from "./series-swatch";

// Server-rendered grouped bar chart (ADR 0014 amendment 1, issue #300): groups (months or branches)
// each holding one bar per visible series. Every non-zero bar is a real link; label and value are
// always text, so colour is never the only cue (patterns and a direct label on phones; an unfinished bar adds a dashed outline to its pattern). Below lg both
// layouts are a list of groups with a labelled mini bar per series; from lg up "columns-from-lg"
// draws vertical columns per group and "rows" one thin horizontal bar per series.
export type { ChartColor, ChartPattern };
export { ProvisionalSwatch, SeriesSwatch };

export type ChartSeries = { key: string; label: string; shortLabel: string; color: ChartColor; pattern: ChartPattern };
export type ChartCell = { seriesKey: string; value: number; /** Printed instead of the raw value (money in short form); the bar length still follows `value`. */ valueText?: string; href: string | null; ariaLabel: string; testId: string;
  /** Provisional bar (for example an unfinished month): keeps its series colour (a solid series gets the light hatch, docs/design/report-dashboards.md section 5) and gains a dashed outline (when its value is above 0); the group's `note` and the legend item say why. */
  provisional?: boolean };
export type ChartGroup = { key: string; label: string; shortLabel?: string; /** Printed under the group's label on every width (the word that goes with a provisional bar). */ note?: string; cells: ChartCell[] };

/** Marks an unfinished (provisional) bar on top of its own series colour and pattern: a dashed outline, drawn only when the bar has length (a zero bar stays a zero-height bar). */
export const PROVISIONAL_CLASS = "outline-1 outline-dashed outline-foreground";

/** Desktop: each value sits just above its own column (absolute, at the column's top edge), only while the chart stays sparse. */
const MAX_PRINTED_VALUES = 48;

export function GroupedBars({
  series,
  groups,
  layout,
  caption,
  testId,
  framed = true,
}: {
  series: ChartSeries[];
  groups: ChartGroup[];
  layout: "columns-from-lg" | "rows";
  caption: string;
  testId: string;
  /** false inside a DashboardPanel: no own border, caption visually hidden. */
  framed?: boolean;
}) {
  const max = Math.max(0, ...groups.flatMap((g) => g.cells.map((c) => c.value)));
  const columns = layout === "columns-from-lg";
  const printValues = !columns || groups.length * series.length <= MAX_PRINTED_VALUES;
  const bySeries = new Map(series.map((s) => [s.key, s]));
  return (
    <figure className={cn("min-w-0", framed && "rounded-lg border p-3")} data-testid={testId}>
      <figcaption className={framed ? "mb-2 text-sm font-semibold" : "sr-only"}>{caption}</figcaption>
      <ol className={cn("flex flex-col gap-3", columns ? "lg:h-64 lg:flex-row lg:gap-2 lg:pt-4" : "lg:gap-2")}>
        {groups.map((group) => (
          <li key={group.key} className={cn("flex min-w-0 flex-col gap-1", columns ? "lg:h-full lg:flex-1" : "lg:grid lg:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] lg:items-center lg:gap-3")}>
            <span className={cn("text-sm font-medium break-words", columns && "lg:order-2 lg:text-center lg:text-xs lg:font-normal")}>
              <span className={cn(columns && "lg:hidden")}>{group.label}</span>
              {columns ? <span className="hidden lg:inline">{group.shortLabel ?? group.label}</span> : null}
              {group.note ? (
                <span className={cn("block text-xs font-normal text-muted-foreground", columns && "lg:text-[10px] lg:leading-tight")} data-testid={`${testId}-note-${group.key}`}>
                  {group.note}
                </span>
              ) : null}
            </span>
            <div
              className={cn(
                "grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-1",
                columns ? "lg:flex lg:min-h-0 lg:flex-1 lg:items-stretch lg:gap-px" : "lg:flex lg:flex-col lg:gap-0.5",
              )}
            >
              {group.cells.map((cell) => {
                const s = bySeries.get(cell.seriesKey);
                if (!s) return null;
                const style = { "--bar": `${barPercent(cell.value, max)}%` } as CSSProperties;
                const inner = (
                  <>
                    <span className={cn("col-span-2 flex min-w-0 items-center gap-1 text-xs lg:col-span-1", columns ? "lg:hidden" : "lg:order-1 lg:text-sm")}>
                      <span className="flex shrink-0 items-center">
                        <SeriesSwatch color={s.color} pattern={s.pattern} />
                      </span>
                      <span className="min-w-0 leading-tight break-words">{s.shortLabel}</span>
                    </span>
                    <span
                      className={cn(
                        "max-lg:col-start-2 max-lg:row-start-2 text-right text-sm font-medium tabular-nums",
                        columns ? (printValues ? "lg:absolute lg:inset-x-0 lg:bottom-[var(--bar)] lg:pb-0.5 lg:text-center lg:text-[10px] lg:leading-none" : "lg:hidden") : "lg:order-3 lg:w-24 lg:whitespace-nowrap",
                      )}
                    >
                      {cell.valueText ?? cell.value}
                    </span>
                    <span className={cn("max-lg:col-start-1 max-lg:row-start-2 flex h-2 min-w-0 items-center", columns ? "lg:order-2 lg:h-auto lg:min-h-0 lg:flex-1 lg:items-end" : "lg:order-2 lg:h-3")}>
                      <span
                        aria-hidden
                        className={cn("block h-2 w-[var(--bar)] rounded-full", COLOR_CLASS[s.color], PATTERN_CLASS[cell.provisional && cell.value > 0 && s.pattern === "solid" ? "light" : s.pattern], cell.provisional && cell.value > 0 && PROVISIONAL_CLASS, columns ? "lg:h-[var(--bar)] lg:w-full lg:rounded-b-none lg:rounded-t-md" : "lg:h-3")}
                      />
                    </span>
                  </>
                );
                const base = cn(
                  "grid min-h-touch min-w-0 grid-cols-[minmax(0,1fr)_auto] content-center max-lg:items-center gap-x-1 gap-y-0.5 rounded-md px-1",
                  columns ? "lg:relative lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:justify-end lg:gap-0.5 lg:px-0" : "lg:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] lg:items-center lg:gap-x-2 lg:min-h-8",
                );
                const common = { "aria-label": cell.ariaLabel, title: cell.ariaLabel, "data-testid": cell.testId, "data-series": cell.seriesKey, "data-provisional": cell.provisional ? "true" : undefined, style } as const;
                return cell.href && cell.value > 0 ? (
                  <Link key={cell.seriesKey} href={cell.href} {...common} className={cn(base, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")}>
                    {inner}
                  </Link>
                ) : (
                  <span key={cell.seriesKey} {...common} role="img" className={cn(base, "text-muted-foreground")}>
                    {inner}
                  </span>
                );
              })}
            </div>
          </li>
        ))}
      </ol>
    </figure>
  );
}
