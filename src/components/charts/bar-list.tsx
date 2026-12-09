import Link from "next/link";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { barPercent } from "./scale";

// Server-rendered bar chart (ADR 0014, issue #300): an ordered list where every bar is a real link
// (when it has a value and a target), with label and value always printed as text. Below lg every
// chart is a list of rows; "columns-from-lg" turns the same list into vertical columns from lg up.
export type BarListItem = {
  key: string;
  label: string;
  /** Short label under a column (lg and up); defaults to `label`. */
  shortLabel?: string;
  value: number;
  /** Printed instead of the number, e.g. "5 (25%)". */
  valueText?: string;
  /** null: not a link (a bar of 0 is never linked). */
  href: string | null;
  ariaLabel: string;
  testId: string;
};

export function BarList({
  items,
  layout,
  tone,
  caption,
  testId,
}: {
  items: BarListItem[];
  layout: "rows" | "columns-from-lg";
  tone: "primary" | "neutral";
  caption: string;
  testId: string;
}) {
  const max = Math.max(0, ...items.map((i) => i.value));
  const columns = layout === "columns-from-lg";
  const barColor = tone === "primary" ? "bg-primary-text" : "bg-muted-foreground";
  return (
    <figure className="min-w-0 rounded-lg border p-3" data-testid={testId}>
      <figcaption className="mb-2 text-sm font-semibold">{caption}</figcaption>
      <ol className={cn("flex flex-col gap-1", columns && "lg:h-52 lg:flex-row lg:items-stretch lg:gap-1")}>
        {items.map((item) => {
          const style = { "--bar": `${barPercent(item.value, max)}%` } as CSSProperties;
          const inner = (
            <>
              <span className={cn("min-w-0 text-sm break-words", columns && "lg:order-3 lg:w-full lg:text-center lg:text-xs")}>
                <span className={cn(columns && "lg:hidden")}>{item.label}</span>
                {columns ? <span className="hidden lg:inline">{item.shortLabel ?? item.label}</span> : null}
              </span>
              <span className={cn("flex h-4 min-w-0 items-center", columns && "lg:order-2 lg:h-auto lg:w-full lg:flex-1 lg:items-end lg:justify-center")}>
                <span
                  aria-hidden
                  className={cn("block h-3 w-[var(--bar)] rounded-sm", barColor, columns && "lg:h-[var(--bar)] lg:w-5")}
                  style={style}
                />
              </span>
              <span className={cn("text-right text-sm font-medium tabular-nums", columns && "lg:order-1 lg:w-full lg:text-center lg:text-xs")}>
                {item.valueText ?? item.value}
              </span>
            </>
          );
          const base = cn(
            "grid min-h-touch grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1 lg:min-h-8",
            columns && "lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:items-center lg:justify-end lg:gap-1 lg:px-0",
          );
          return (
            <li key={item.key} className={cn("min-w-0", columns && "lg:flex lg:flex-1")}>
              {item.href && item.value > 0 ? (
                <Link
                  href={item.href}
                  aria-label={item.ariaLabel}
                  data-testid={item.testId}
                  className={cn(base, "w-full hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")}
                >
                  {inner}
                </Link>
              ) : (
                <span data-testid={item.testId} className={cn(base, "w-full text-muted-foreground")}>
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
