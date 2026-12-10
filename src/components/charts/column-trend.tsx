import Link from "next/link";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { COLOR_CLASS, PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";
import { barPercent } from "./scale";
import { SeriesSwatch } from "./series-swatch";

// Server-rendered vertical bar trend of ONE series at every width (issue #327): one column per period, oldest on the left,
// the printed value (short form) above each bar and the period under it. Built for a phone: up to six columns share the
// width, each column is at least 2.75rem wide and tall (the touch target), and the list or table next to it is the text
// alternative. Every bar above 0 is a real link; the accessible name carries the full amount. Several series use GroupedBars.
export type ColumnTrendSeries = { label: string; color: ChartColor; pattern: ChartPattern };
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
};

export function ColumnTrend({ series, bars, caption, testId }: { series: ColumnTrendSeries; bars: ColumnTrendBar[]; caption: string; testId: string }) {
  const max = Math.max(0, ...bars.map((b) => b.value));
  return (
    <figure className="min-w-0 rounded-lg border p-3" data-testid={testId}>
      <figcaption className="mb-2 text-sm font-semibold">{caption}</figcaption>
      <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid={`${testId}-legend`}>
        <SeriesSwatch color={series.color} pattern={series.pattern} />
        {series.label}
      </p>
      <ol className="flex gap-1 lg:mx-auto lg:max-w-xl lg:gap-3">
        {bars.map((bar) => {
          const style = { "--bar": `${barPercent(bar.value, max)}%` } as CSSProperties;
          const inner = (
            <>
              <span className="relative mt-9 block min-h-0 w-full flex-1">
                <span className="absolute inset-x-0 bottom-[var(--bar)] block pb-0.5 text-center text-[11px] leading-tight font-medium tabular-nums break-words">{bar.valueText}</span>
                <span aria-hidden className={cn("absolute inset-x-1 bottom-0 block h-[var(--bar)] rounded-t-sm", COLOR_CLASS[series.color], PATTERN_CLASS[series.pattern])} />
              </span>
              <span className="block shrink-0 pt-1 text-center text-xs tabular-nums">{bar.shortLabel}</span>
            </>
          );
          const common = { "aria-label": bar.ariaLabel, title: bar.ariaLabel, "data-testid": bar.testId, style } as const;
          const base = "flex h-56 min-w-touch w-full flex-col rounded-md";
          return (
            <li key={bar.key} className="min-w-0 flex-1">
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
