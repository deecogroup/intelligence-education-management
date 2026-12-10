import { useTranslations } from "next-intl";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import type { KindFigures } from "@/features/sales-dashboard/types";
import { progressPercent } from "@/features/sales-targets/form";
import { formatVnd } from "@/lib/format/money";

// Shared pieces of the sales dashboard (issue #164, #324). Server components; CSS bars, no chart library.

const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

/** Money for charts and change lines: compact (`12,5 triệu`); the full amount always goes in the accessible name. */
export function useShortVnd(): (n: number) => string {
  const t = useTranslations("salesDashboard");
  return (n) => {
    const c = compactVnd(n);
    const text = t(`charts.compact.${c.unit}`, {
      value: number.format(Math.abs(c.value)),
    });
    return n < 0 ? `−${text}` : text;
  };
}

/** The change against the previous month (reports.md section 1): a sign and both words and numbers; "Kỳ trước: 0" without a percentage when the previous figure is 0. */
export function ChangeLine({ change, short, full, testId }: { change: PeriodChange; short: (n: number) => string; full: (n: number) => string; testId: string }) {
  const t = useTranslations("salesDashboard.charts");
  const c = changeText(change);
  let line: React.ReactNode;
  if (c.kind === "previousZero") line = t("previousZero");
  else if (c.kind === "none") line = t("changeNone");
  else {
    const msg = (v: string) =>
      t(c.kind === "up" ? "changeUp" : "changeDown", {
        change: v,
        percent: c.percent,
      });
    line = (
      <>
        <span aria-hidden="true">
          {c.kind === "up" ? "▲ " : "▼ "}
          {msg(short(c.change))}
        </span>
        <span className="sr-only">{msg(full(c.change))}</span>
      </>
    );
  }
  return (
    <div className="text-xs text-muted-foreground" data-testid={testId}>
      {line}
    </div>
  );
}

export function ProgressBar({ percent, label }: { percent: number | null; label: string }) {
  const width = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.min(100, percent)}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${width}%` }} />
    </div>
  );
}

/** One figure against its target: the amount, the target, a bar and the percent. `format` shows the figure. */
export function ProgressCard({
  title,
  actual,
  target,
  format,
  testId,
  noTargetAction,
  change,
  changeShort,
}: {
  title: string;
  actual: number;
  target: number | null;
  format: (n: number) => string;
  testId: string;
  noTargetAction?: React.ReactNode;
  /** The change against last month (printed below the figure). */
  change?: PeriodChange;
  /** Compact form of the change (the full form is `format`). */
  changeShort?: (n: number) => string;
}) {
  const t = useTranslations("salesDashboard");
  const percent = progressPercent(actual, target);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4" data-testid={testId}>
      <div className="text-sm text-muted-foreground">{title}</div>
      <div className="text-2xl font-semibold break-words tabular-nums" data-testid={`${testId}-actual`}>
        {format(actual)}
      </div>
      {change ? <ChangeLine change={change} short={changeShort ?? format} full={format} testId={`${testId}-change`} /> : null}
      <ProgressBar percent={percent} label={title} />
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm text-muted-foreground">
        <span data-testid={`${testId}-target`}>{target === null ? t("cards.noTarget") : t("cards.target", { value: format(target) })}</span>
        <span data-testid={`${testId}-progress`}>{percent === null ? t("cards.progressNone") : t("cards.progress", { percent })}</span>
      </div>
      {target === null ? noTargetAction : null}
    </div>
  );
}

export function KindTiles({ byKind, testId, title, changes }: { byKind: KindFigures; testId: string; title?: string; changes?: Record<"new" | "renewal", PeriodChange> }) {
  const t = useTranslations("salesDashboard");
  return (
    <section aria-label={title ?? t("kinds.title")} className="grid grid-cols-2 gap-3" data-testid={testId}>
      {(["new", "renewal"] as const).map((k) => (
        <div key={k} className="min-w-0 rounded-lg border p-3" data-testid={`${testId}-${k}`}>
          <div className="text-sm text-muted-foreground">{t(`kinds.${k}`)}</div>
          <div className="text-lg font-semibold tabular-nums">{t("kinds.enrolments", { count: byKind[k].enrolments })}</div>
          {changes ? <ChangeLine change={changes[k]} short={(n) => String(n)} full={(n) => t("kinds.enrolments", { count: n })} testId={`${testId}-${k}-change`} /> : null}
          <div className="text-sm break-words tabular-nums">{formatVnd(byKind[k].revenueVnd)}</div>
        </div>
      ))}
    </section>
  );
}
