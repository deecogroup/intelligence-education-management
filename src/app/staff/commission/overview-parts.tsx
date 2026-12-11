import { useTranslations } from "next-intl";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import { deltaTone, type KpiDelta } from "@/components/charts/kpi-tile";
import { formatVnd } from "@/lib/format/money";

// Shared pieces of the commission overview and the statements header (issues #325, #389): the compact money form, the
// tile helpers (change chip, sparkline text) and the folded tables. Server components, no client state.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

/** Money for charts and change lines: compact (`12,5 triệu`); the full amount always goes in the accessible name or the table. */
export function useShortVnd(): (n: number) => string {
  const t = useTranslations("commission.charts");
  return (n) => {
    const c = compactVnd(n);
    const text = t(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
    return n < 0 ? `−${text}` : text;
  };
}

/** Tile helpers shared by the overview and the statements header: the compact money form, the change chip and the sparkline summary. */
export function useKpiText() {
  const t = useTranslations("commission.charts");
  const r = useTranslations("reportDashboard");
  const short = useShortVnd();
  const sparkLabel = (v: readonly number[], text: (n: number) => string = short) => r("sparkSummary", { count: v.length, from: text(v[0]), to: text(v[v.length - 1]) });
  /** The change chip against the previous period; `full` is the unabbreviated form for the screen reader. */
  const delta = (change: PeriodChange, moreIsBetter: boolean | null, full: (n: number) => string = formatVnd): KpiDelta => {
    const x = changeText(change);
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
  return { short, delta, sparkLabel, count: (n: number) => t("statementCount", { count: n }) };
}

const CELL = "px-3 py-2 text-left align-top tabular-nums";

export function DataTable({ caption, head, children, testId }: { caption: string; head: string[]; children: React.ReactNode; testId: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border" data-testid={testId}>
      <table className="w-full text-sm">
        <caption className="px-3 py-2 text-left font-semibold">{caption}</caption>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className={`${CELL} font-medium`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}
export const TABLE_CELL = CELL;

/** The folded tables: in the page (not loaded on demand), closed, keyboard reachable. Same card as the overview's. */
export function Folded({ id, testId, children }: { id: string; testId: string; children: React.ReactNode }) {
  const t = useTranslations("reportDashboard");
  return (
    <details id={id} className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid={testId}>
      <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{t("showTable")}</summary>
      <div className="flex flex-col gap-6 pt-2">{children}</div>
    </details>
  );
}
