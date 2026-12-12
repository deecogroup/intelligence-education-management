import { useTranslations } from "next-intl";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import { deltaTone, type KpiDelta } from "@/components/charts/kpi-tile";

// Shared pieces of the sales dashboard (issues #164, #324, #388). Server components; CSS bars, no chart library.

const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

/** Money for tiles and chart labels: compact (`12,5 triệu`); the full amount always goes in the accessible name. */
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

/** The change chip of a tile against the previous period (reports.md section 1): sign, arrow and percent; the full signed amount goes to screen readers; "Kỳ trước: 0" without a percentage when the previous figure is 0. */
export function useDelta(full: (n: number) => string): (change: PeriodChange, moreIsBetter: boolean | null) => KpiDelta {
  const r = useTranslations("reportDashboard");
  return (c, moreIsBetter) => {
    const x = changeText(c);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const sign = x.kind === "up" ? "+" : "−";
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign, percent: number.format(x.percent) }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", { amount: full(x.change), percent: number.format(x.percent) }),
      tone: deltaTone(x.kind, moreIsBetter),
    };
  };
}

/** The progress bar of the target tile (a span, so it can sit in the tile's note). */
export function ProgressBar({ percent, label }: { percent: number | null; label: string }) {
  const width = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.min(100, percent)}
      className="block h-2 w-full min-w-24 overflow-hidden rounded-full bg-muted"
    >
      <span className="block h-full rounded-full bg-primary" style={{ width: `${width}%` }} />
    </span>
  );
}
