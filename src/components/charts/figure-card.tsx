import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// Figure card of the chart-first screens (docs/specs/reports.md sections 1 and 4, issue #156: the second
// screen to need it, after the cash report). A label, one figure (the short form on screen, the full amount
// for screen readers), the figure as a real link when it has a list behind it (never a dead link), then any
// number of change lines (against last month, against the same month last year, ...). A provisional card
// carries its word as text (`badge`) next to a dashed outline: never colour alone. Server component, no state.
export type FigureCardChange = { testId: string; content: ReactNode };

export type FigureCardProps = {
  label: string;
  /** The figure as printed (short form). */
  text: string;
  /** The full amount, read by screen readers instead of `text`. */
  fullText: string;
  /** The raw value, for tests (`data-value`). */
  value: number;
  href: string | null;
  testId: string;
  valueTestId: string;
  changes?: FigureCardChange[];
  /** The word that marks an unfinished figure (for example "Tạm tính"); the card also gets a dashed outline. */
  badge?: string;
  /** Printed under the figure (a note such as the date an as-of figure refers to). */
  note?: ReactNode;
};

const LINK_CLASS = "rounded-md underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";

export function FigureCard({ label, text, fullText, value, href, testId, valueTestId, changes = [], badge, note }: FigureCardProps) {
  const figure = (
    <>
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{fullText}</span>
    </>
  );
  return (
    <div className={cn("min-w-0 rounded-lg border p-3", badge && "border-dashed border-foreground/60")} data-testid={testId} data-provisional={badge ? "true" : undefined}>
      <dt className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <span>{label}</span>
        {badge ? <span className="whitespace-nowrap rounded border border-dashed px-1 text-xs font-medium text-foreground">{badge}</span> : null}
      </dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums break-words lg:text-2xl" data-testid={valueTestId} data-value={value}>
        {href ? (
          <Link href={href} className={cn("inline-flex min-h-touch items-center lg:min-h-8", LINK_CLASS)}>
            {figure}
          </Link>
        ) : (
          figure
        )}
      </dd>
      {changes.map((c) => (
        <dd key={c.testId} className="mt-1 text-xs text-muted-foreground" data-testid={c.testId}>
          {c.content}
        </dd>
      ))}
      {note ? <dd className="mt-1 text-xs text-muted-foreground">{note}</dd> : null}
    </div>
  );
}
