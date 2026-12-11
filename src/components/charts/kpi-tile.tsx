import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Sparkline } from "./sparkline";

// Headline figure of a report dashboard (docs/design/report-dashboards.md section 3): a short label, the big
// number, a change chip against the previous period and an optional sparkline of the last N months. With `href`
// the whole tile is one real link to the rows behind the figure (docs/specs/reports.md section 3); without it
// the tile is plain text, never a dead link. Server component, no client JavaScript.
export type DeltaDirection = "up" | "down" | "flat" | "previousZero";
/** good: an increase is welcome (cash, revenue); bad: an increase is unwelcome (outstanding, overdue); neutral: no judgement. */
export type DeltaTone = "good" | "bad" | "neutral";
export type KpiDelta = {
  direction: DeltaDirection;
  /** Visible text with its sign, e.g. "+12%" or "+1,3 triệu" or "Kỳ trước: 0". */
  text: string;
  /** Accessible sentence with the full amount, e.g. "Tăng 1.300.000 ₫ (12%) so với kỳ trước". */
  srText: string;
  /** Whether the change is good or bad news (colour); the arrow and the signed text always carry the meaning too. */
  tone: DeltaTone;
};

const ARROW: Record<DeltaDirection, string> = { up: "▲", down: "▼", flat: "＝", previousZero: "" };

/** Colour of a change from its direction and whether more is better: a rise in outstanding tuition is red, a rise in cash is green, flat and unknown stay grey. */
export function deltaTone(direction: DeltaDirection, moreIsBetter: boolean | null): DeltaTone {
  if (moreIsBetter === null || direction === "flat" || direction === "previousZero") return "neutral";
  return (direction === "up") === moreIsBetter ? "good" : "bad";
}

const TONE_CLASS: Record<DeltaTone, string> = {
  good: "bg-success/10 text-success",
  bad: "bg-destructive/10 text-destructive",
  neutral: "bg-muted text-muted-foreground",
};

export function DeltaChip({ delta, testId }: { delta: KpiDelta; testId?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums", TONE_CLASS[delta.tone])} data-testid={testId} data-direction={delta.direction}>
      {ARROW[delta.direction] ? <span aria-hidden>{ARROW[delta.direction]}</span> : null}
      <span aria-hidden>{delta.text}</span>
      <span className="sr-only">{delta.srText}</span>
    </span>
  );
}

export type KpiTileProps = {
  label: string;
  /** Printed big, in the short form (`12,5 triệu`). */
  value: string;
  /** Full value for assistive technology (`12.500.000 ₫`); defaults to `value`. */
  valueFull?: string;
  delta?: KpiDelta;
  /** Last N values, oldest first; drawn as a sparkline when there are at least two. */
  spark?: readonly number[];
  sparkLabel?: string;
  /** Provisional figure (a draft, an unfinished month): the word is printed on the tile; pair it with a pattern wherever the figure is a bar. */
  provisionalLabel?: string;
  /** Short note beside the chip (e.g. "Đến 31/12/2026", or a second comparison with its own screen-reader text). */
  note?: ReactNode;
  /** Drill-down; the whole tile becomes the link. null or missing: plain text. */
  href?: string | null;
  testId: string;
};

export function KpiTile({ label, value, valueFull, delta, spark, sparkLabel, provisionalLabel, note, href, testId }: KpiTileProps) {
  const hasSpark = !!spark && spark.length >= 2;
  const body: ReactNode = (
    <>
      <span className="flex min-w-0 flex-col items-start gap-1">
        <span className="min-w-0 text-sm leading-snug text-muted-foreground">{label}</span>
        {provisionalLabel ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground">{provisionalLabel}</span> : null}
      </span>
      {/* aria-label is not allowed on a generic span (ARIA 1.2) and is dropped by some screen readers: the short form is
          hidden from them and the full amount is read from visually hidden text instead. */}
      {/* The big size needs about 11rem of tile content (a container query): in a row of five tiles at 1280 px a value such
          as "262,5 nghìn" would otherwise wrap onto two lines (#387). */}
      <span className="min-w-0 text-2xl leading-none font-semibold tracking-tight tabular-nums lg:@min-[11rem]:text-3xl" data-testid={`${testId}-value`}>
        <span aria-hidden>{value}</span>
        <span className="sr-only">{valueFull ?? value}</span>
      </span>
      {delta || note || hasSpark ? (
        <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {delta ? <DeltaChip delta={delta} testId={`${testId}-delta`} /> : null}
            {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
          </span>
          {hasSpark && spark ? <Sparkline values={spark} ariaLabel={sparkLabel} className="h-[21px] w-[72px] sm:h-7 sm:w-24" testId={`${testId}-spark`} /> : null}
        </span>
      ) : null}
    </>
  );
  const base = "@container flex min-h-touch min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 text-card-foreground shadow-sm lg:p-4";
  return href ? (
    <Link href={href} className={cn(base, "transition-colors hover:border-primary-text/40 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")} data-testid={testId}>
      {body}
    </Link>
  ) : (
    <div className={base} data-testid={testId}>
      {body}
    </div>
  );
}

/** The tile row: two columns on a phone, up to four or five across on desktop. */
export function KpiRow({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]" data-testid={testId}>
      {children}
    </div>
  );
}
