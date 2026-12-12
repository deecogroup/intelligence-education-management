import Link from "next/link";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { COLOR_CLASS, OUTLINE_CLASS, PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";
import { barPercent } from "./scale";
import { SeriesSwatch } from "./series-swatch";

// Server-rendered vertical bar trend of ONE series at every width (issue #327): one column per period, oldest on the left,
// the printed value (short form) above each bar and the period under it. Built for a phone: up to six columns share the
// width, each column is at least 2.75rem wide and tall (the touch target), and the list or table next to it is the text
// alternative. Every bar above 0 is a real link; the accessible name carries the full amount. Several series use GroupedBars.
// An optional target (docs/design/report-dashboards.md, sales dashboard): a dashed line across the column at the target's
// height, drawn only for periods that have one (never at zero); the bar's accessible name carries the target text. More
// than six columns scroll sideways inside the figure on a phone instead of shrinking below the touch target.
export type ColumnTrendSeries = { label: string; color: ChartColor; pattern: ChartPattern };
export type ColumnTrendTarget = { label: string; color: ChartColor };
export type ColumnTrendBar = {
  key: string;
  /** Printed under the bar. */
  shortLabel: string;
  value: number;
  /** Printed above the bar instead of the raw value (money in short form); the bar height still follows `value`. */
  valueText: string;
  /** null: not a link (a bar of 0 is never linked). */
  href: string | null;
  ariaLabel: string;
  testId: string;
  /** Target of the period (dashed line); null or missing: none, nothing is drawn. */
  target?: number | null;
  /** Test id of the dashed target line. */
  targetTestId?: string;
  /** An unfinished period: drawn with the light pattern; the legend (`provisionalLabel`) and the accessible name carry the word. */
  provisional?: boolean;
};

export function ColumnTrend({ series, bars, caption, testId, target, provisionalLabel }: { series: ColumnTrendSeries; bars: ColumnTrendBar[]; caption: string; testId: string; target?: ColumnTrendTarget; provisionalLabel?: string }) {
  const max = Math.max(0, ...bars.flatMap((b) => [b.value, b.target ?? 0]));
  return (
    <figure className="min-w-0 rounded-lg border p-3" data-testid={testId}>
      <figcaption className="mb-2 text-sm font-semibold">{caption}</figcaption>
      <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid={`${testId}-legend`}>
        <SeriesSwatch color={series.color} pattern={series.pattern} />
        {series.label}
        {target ? (
          <span className="ml-3 inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("block h-0 w-5 border-t-2 border-dashed", OUTLINE_CLASS[target.color])} />
            {target.label}
          </span>
        ) : null}
        {provisionalLabel && bars.some((b) => b.provisional) ? (
          <span className="ml-3 inline-flex items-center gap-1.5" data-testid={`${testId}-provisional`}>
            <SeriesSwatch color={series.color} pattern="light" />
            {provisionalLabel}
          </span>
        ) : null}
      </p>
      <ol className="flex gap-1 overflow-x-auto lg:mx-auto lg:max-w-3xl lg:gap-3">
        {bars.map((bar) => {
          const style = { "--bar": `${barPercent(bar.value, max)}%`, "--target": `${barPercent(bar.target ?? 0, max)}%` } as CSSProperties;
          const inner = (
            <>
              <span className="relative mt-9 block min-h-0 w-full flex-1">
                <span className="absolute inset-x-0 bottom-[var(--bar)] block pb-0.5 text-center text-xs leading-tight font-medium tabular-nums break-words">{bar.valueText}</span>
                <span aria-hidden className={cn("absolute inset-x-1 bottom-0 block h-[var(--bar)] rounded-t-sm", COLOR_CLASS[series.color], PATTERN_CLASS[bar.provisional ? "light" : series.pattern])} />
                {target && bar.target != null ? (
                  <span aria-hidden className={cn("absolute inset-x-0 bottom-[var(--target)] block border-t-2 border-dashed", OUTLINE_CLASS[target.color])} data-testid={bar.targetTestId} />
                ) : null}
              </span>
              <span className="block shrink-0 pt-1 text-center text-xs tabular-nums">{bar.shortLabel}</span>
            </>
          );
          const common = { "aria-label": bar.ariaLabel, title: bar.ariaLabel, "data-testid": bar.testId, "data-provisional": bar.provisional ? "true" : undefined, style } as const;
          const base = "flex h-56 min-w-touch w-full flex-col rounded-md";
          return (
            <li key={bar.key} className="min-w-touch flex-1">
              {bar.href && bar.value > 0 ? (
                <Link href={bar.href} {...common} className={cn(base, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")}>
                  {inner}
                </Link>
              ) : (
                <span {...common} role="img" className={cn(base, "text-muted-foreground")}>
                  {inner}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
