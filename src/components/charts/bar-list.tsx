import Link from "next/link";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { PATTERN_CLASS, type ChartPattern } from "./chart-style";
import { barPercent } from "./scale";

// Server-rendered single-series bar list (ADR 0014, issue #300): an ordered list of rows where every
// bar is a real link (when it has a value and a target), with label and value always printed as
// text. Below lg the label sits above its bar (a phone has no room for a label column and a bar side by side). Used for leavers by reason; multi-series charts use GroupedBars.
export type BarListItem = {
  key: string;
  label: string;
  value: number;
  /** Printed instead of the number, e.g. "5 (25%)". */
  valueText?: string;
  /** Bar pattern (default solid): a provisional row (a draft) is drawn with a pattern and carries its word as text (in `label` or `valueText`). */
  pattern?: ChartPattern;
  /** The viewer's own row (a leaderboard): drawn with a solid outline and marked aria-current; its label must also say so in words (never colour or outline alone). */
  highlight?: boolean;
  /** A muted line under the label (e.g. "Tạm tính: 3,2 triệu"), with a hatched swatch: text, never colour alone. Not part of the bar. The row is role="img" or a labelled link, so the note is not read out: callers must repeat it in `ariaLabel`. */
  note?: string;
  /** null: not a link (a bar of 0 is never linked). */
  href: string | null;
  ariaLabel: string;
  testId: string;
};

/** The own row's outline (a solid 2px line, next to the words in its label). */
export const HIGHLIGHT_CLASS = "rounded-md outline-2 outline-solid outline-foreground bg-muted/50";

/**
 * `framed={false}`: the list sits inside a DashboardPanel, which already is the card, so no own border and a visually
 * hidden caption. `share` prints a muted share (`34%`) after the value text. Bars are rounded ends on a light track.
 */
export function BarList({ items, caption, testId, framed = true, max: fixedMax }: { items: BarListItem[]; caption: string; testId: string; framed?: boolean; /** A fixed full-length value (100 for percentages); default: the largest item. */ max?: number }) {
  const max = fixedMax ?? Math.max(0, ...items.map((i) => i.value));
  return (
    <figure className={cn("min-w-0", framed && "rounded-lg border p-3")} data-testid={testId}>
      <figcaption className={framed ? "mb-2 text-sm font-semibold" : "sr-only"}>{caption}</figcaption>
      <ol className="flex flex-col gap-1">
        {items.map((item) => {
          const style = {
            "--bar": `${barPercent(item.value, max)}%`,
          } as CSSProperties;
          const inner = (
            <>
              <span className="col-span-2 min-w-0 text-sm break-words lg:col-span-1">
                {item.label}
                {item.note ? (
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid={`${item.testId}-note`}>
                    <span aria-hidden className={cn("inline-block size-3 shrink-0 rounded-sm border border-muted-foreground bg-muted-foreground", PATTERN_CLASS.light)} />
                    {item.note}
                  </span>
                ) : null}
              </span>
              <span className="flex h-4 min-w-0 items-center rounded-full bg-muted max-lg:col-start-1 max-lg:row-start-2">
                <span aria-hidden className={cn("block h-3 w-[var(--bar)] rounded-full bg-muted-foreground", PATTERN_CLASS[item.pattern ?? "solid"])} style={style} />
              </span>
              <span className="text-right text-sm font-medium tabular-nums max-lg:col-start-2 max-lg:row-start-2">{item.valueText ?? item.value}</span>
            </>
          );
          const base = "grid min-h-touch w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-md px-1 lg:min-h-8 lg:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]";
          return (
            <li key={item.key} className={cn("min-w-0", item.highlight && HIGHLIGHT_CLASS)} aria-current={item.highlight ? "true" : undefined} data-highlight={item.highlight ? "true" : undefined}>
              {item.href && item.value > 0 ? (
                <Link
                  href={item.href}
                  aria-label={item.ariaLabel}
                  data-testid={item.testId}
                  className={`${base} hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none`}
                >
                  {inner}
                </Link>
              ) : (
                <span data-testid={item.testId} role="img" aria-label={item.ariaLabel} title={item.ariaLabel} className={`${base} text-muted-foreground`}>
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
