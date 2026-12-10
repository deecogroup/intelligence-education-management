import Link from "next/link";
import type { CSSProperties } from "react";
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
  /** null: not a link (a bar of 0 is never linked). */
  href: string | null;
  ariaLabel: string;
  testId: string;
};

export function BarList({ items, caption, testId }: { items: BarListItem[]; caption: string; testId: string }) {
  const max = Math.max(0, ...items.map((i) => i.value));
  return (
    <figure className="min-w-0 rounded-lg border p-3" data-testid={testId}>
      <figcaption className="mb-2 text-sm font-semibold">{caption}</figcaption>
      <ol className="flex flex-col gap-1">
        {items.map((item) => {
          const style = { "--bar": `${barPercent(item.value, max)}%` } as CSSProperties;
          const inner = (
            <>
              <span className="col-span-2 min-w-0 text-sm break-words lg:col-span-1">{item.label}</span>
              <span className="flex h-4 min-w-0 items-center max-lg:col-start-1 max-lg:row-start-2">
                <span aria-hidden className="block h-3 w-[var(--bar)] rounded-sm bg-muted-foreground" style={style} />
              </span>
              <span className="text-right text-sm font-medium tabular-nums max-lg:col-start-2 max-lg:row-start-2">{item.valueText ?? item.value}</span>
            </>
          );
          const base = "grid min-h-touch w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-md px-1 lg:min-h-8 lg:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]";
          return (
            <li key={item.key} className="min-w-0">
              {item.href && item.value > 0 ? (
                <Link href={item.href} aria-label={item.ariaLabel} data-testid={item.testId} className={`${base} hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none`}>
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
