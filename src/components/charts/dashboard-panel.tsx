import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The card every dashboard section sits in (docs/design/report-dashboards.md section 2): a heading (h2), an
// optional one-line subtitle, optional help folded under an "i" style <details> (no paragraph above the content),
// an actions slot on the right (legend links, "Xem bảng số liệu") and the body. Server component.
export function DashboardPanel({
  title,
  subtitle,
  helpLabel,
  help,
  actions,
  children,
  className,
  testId,
}: {
  title: string;
  subtitle?: string;
  /** Summary of the folded help ("Giải thích"); the help text is shown only when both are given. */
  helpLabel?: string;
  help?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  testId: string;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground shadow-sm lg:p-5", className)} data-testid={testId} aria-labelledby={`${testId}-title`}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h2 id={`${testId}-title`} className="text-base leading-snug font-semibold">
            {title}
          </h2>
          {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {help && helpLabel ? (
        <details className="group text-sm text-muted-foreground" data-testid={`${testId}-help`}>
          <summary className="inline-flex min-h-touch cursor-pointer items-center gap-1 rounded-md text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">
            <span aria-hidden className="inline-flex size-4 items-center justify-center rounded-full border border-current text-[10px] leading-none font-semibold">
              i
            </span>
            {helpLabel}
          </summary>
          <div className="pt-1">{help}</div>
        </details>
      ) : null}
      {children}
    </section>
  );
}

/** The panel grid: one column on a phone, two at desktop; a panel with `lg:col-span-2` (the trend) spans both. */
export function PanelGrid({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:gap-4" data-testid={testId}>
      {children}
    </div>
  );
}

/** Loading state (Suspense fallback): the same layout as the dashboard, grey blocks, so nothing jumps when the data arrives. `label` is read by screen readers. */
export function DashboardSkeleton({ label, tiles = 4, compact = false }: { label: string; tiles?: number; compact?: boolean }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label={label} aria-busy="true" data-testid="dashboard-skeleton">
      <div className="h-14 animate-pulse rounded-xl bg-muted" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: tiles }, (_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
      <div className={compact ? "h-32 animate-pulse rounded-xl bg-muted" : "h-72 animate-pulse rounded-xl bg-muted"} />
      <span className="sr-only">{label}</span>
    </div>
  );
}
