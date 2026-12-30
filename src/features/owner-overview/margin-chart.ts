// Known costs and teaching margin (issue #159, ADR 0024): chart data for the costs page. Pure. Turns the margin
// model into the tile figures, the change chips, the two trend charts, the branch ranking and the counts of the
// notes panel. No money is formatted here. In the trend lines a negative margin is drawn at its real value (the axis
// runs below zero, #642); in the bar lists it is drawn as a bar of length 0 (`drawn`) and its signed value stays in the text.
import type { ChartColor } from "@/components/charts/chart-style";
import type { LineStyle, MarkerShape } from "@/components/charts/trend-line";
import type { MarginFigures, MarginFlows, OwnerMarginOverview } from "./margin-model";
import { lastMonthOf } from "./money-params";

export const COSTS_PAGE = "/staff/overview/costs";

export type CostsSeriesKey = "earned" | "margin" | "pay" | "commission";
export type CostsSeries = { key: CostsSeriesKey; color: ChartColor; line: LineStyle; marker: MarkerShape; value: (f: MarginFigures) => number };

export const COSTS_SERIES: Record<CostsSeriesKey, CostsSeries> = {
  earned: { key: "earned", color: "chart-1", line: "solid", marker: "circle", value: (f) => f.earnedVnd },
  margin: { key: "margin", color: "chart-2", line: "dashed", marker: "square", value: (f) => f.marginVnd },
  pay: { key: "pay", color: "chart-1", line: "solid", marker: "circle", value: (f) => f.payVnd },
  commission: { key: "commission", color: "chart-3", line: "dashed", marker: "square", value: (f) => f.commissionVnd },
};
/** The two trend charts: what was earned and what is left of it; and the two costs of similar size (messages are too small to draw). */
export const COSTS_TREND_CHARTS = { main: ["earned", "margin"], costs: ["pay", "commission"] } as const satisfies Record<string, readonly CostsSeriesKey[]>;

export const drawn = (n: number): number => (n > 0 ? n : 0);

const figuresAt = (o: OwnerMarginOverview, month: string, branchId: string | null): MarginFigures | undefined => {
  const m = o.months.find((x) => x.month === month);
  return branchId === null ? m?.total : m?.byBranch[branchId];
};
export const marginFigures = figuresAt;

/** The 12 trend months (the 13th, the oldest, is not drawn), oldest first, for the combined scope of the request. */
export function costsTrendGroups(o: OwnerMarginOverview, keys: readonly CostsSeriesKey[]): { key: string; provisional: boolean; values: Record<string, number>; real: Record<string, number> }[] {
  return o.months.slice(1).map((m) => ({
    key: m.month,
    provisional: m.total.provisional,
    values: Object.fromEntries(keys.map((k) => [k, COSTS_SERIES[k].value(m.total)])),
    real: Object.fromEntries(keys.map((k) => [k, COSTS_SERIES[k].value(m.total)])),
  }));
}

export type MarginChange =
  | { kind: "flat" }
  | { kind: "previousZero" }
  /** The previous month was above zero: a percentage of it. */
  | { kind: "percent"; direction: "up" | "down"; percent: number; change: number }
  /** The previous month was negative: a percentage of a negative figure means nothing, so the signed amount is shown. */
  | { kind: "amount"; direction: "up" | "down"; change: number };

/** Change against the previous month: a percentage only when that month was above zero, "Tháng trước: 0" when it was 0, a signed amount when it was negative. */
export function marginChange(current: number, previous: number): MarginChange {
  if (current === previous) return { kind: "flat" };
  const direction = current > previous ? "up" : "down";
  const change = Math.abs(current - previous);
  if (previous === 0) return { kind: "previousZero" };
  if (previous < 0) return { kind: "amount", direction, change };
  const percent = Math.round((change * 1000) / previous) / 10;
  // A change under 0,05% prints as "0%": it is no change worth a chip.
  return percent === 0 ? { kind: "flat" } : { kind: "percent", direction, percent, change };
}

/** Margin as a rounded share of revenue; null without revenue and when the margin is negative (a share of revenue below zero is not shown; the signed amount is). */
export const shareOfRevenue = (marginVnd: number, earnedVnd: number): number | null => (earnedVnd > 0 && marginVnd >= 0 ? Math.round((marginVnd * 100) / earnedVnd) : null);

export type CostsSpark = (f: MarginFigures) => number;
/** Sparkline of a tile: the last `count` closed months up to the chosen month, the open month left out (it is not final). */
export function costsSpark(o: OwnerMarginOverview, value: CostsSpark, branchId: string | null, count = 6): number[] {
  const closed = o.months.filter((m) => m.month <= o.month && m.month !== o.currentMonth);
  return closed.slice(-count).map((m) => {
    const f = branchId === null ? m.total : m.byBranch[branchId];
    return f ? value(f) : 0;
  });
}

export type BranchMargin = { id: string; name: string; figures: MarginFigures };
/** Branches of the chosen month, largest margin first (name breaks a tie). */
export function branchRanking(o: OwnerMarginOverview): BranchMargin[] {
  return o.branches
    .map((b) => ({ id: b.id, name: b.name, figures: figuresAt(o, o.month, b.id) }))
    .filter((b): b is BranchMargin => b.figures !== undefined)
    .sort((a, b) => b.figures.marginVnd - a.figures.marginVnd || a.name.localeCompare(b.name, "vi"));
}

export type CostsExtras = { discountCount: number; rewardCount: number; messageCount: number };
/** Counts printed under the reference figures and the message tile, for the chosen month and branches. */
export function costsExtras(flows: Pick<MarginFlows, "discounts" | "rewards" | "messages">, month: string, branchIds: readonly string[]): CostsExtras {
  const inScope = (b: string) => branchIds.includes(b);
  return {
    discountCount: flows.discounts.cells.filter((c) => c.month === month && inScope(c.branchId)).reduce((n, c) => n + c.lineCount, 0),
    rewardCount: flows.rewards.cells.filter((c) => c.month === month && inScope(c.branchId)).reduce((n, c) => n + c.rewardCount, 0),
    messageCount: flows.messages.filter((m) => m.month === month && inScope(m.branchId)).reduce((n, m) => n + m.messageCount, 0),
  };
}

/** True when nothing at all happened in the 13 months: no revenue, no cost, nothing waiting. */
export function costsIsEmpty(o: OwnerMarginOverview): boolean {
  return o.months.every((m) => m.total.earnedVnd === 0 && m.total.payVnd === 0 && m.total.commissionVnd === 0 && m.total.messageVnd === 0 && m.total.pendingPayVnd === 0 && m.total.pendingCommissionVnd === 0) && o.courses.length === 0;
}

export const previousMonth = lastMonthOf;
