import { describe, expect, it } from "vitest";
import { COMMISSION_SERIES, PAY_SERIES } from "@/features/finance-reports/series";
import { CASH_CHART_SERIES } from "@/features/finance-reports/cash-series";
import { EARNED_CHART_SERIES } from "@/features/finance-reports/earned-series";
import { MONEY_COMPARE_SERIES, moneyChartSeries } from "@/features/owner-overview/money-series";
import { OWN_SERIES, TEAM_SERIES } from "@/features/commission/series";
import { PAYROLL_SERIES } from "@/features/payroll/overview-series";
import { seriesOf, TREND_CHARTS } from "@/features/sales-dashboard/series";
import { STUDENT_REPORT_SERIES } from "@/features/student-reports/series";
import { PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";

// Issue #331 (docs/specs/reports.md sections 9 and 11.7): the colour tokens differ from each other by only
// 1.04-1.46 in contrast, so in greyscale the pattern carries the distinction. Two series of one chart that share a
// colour must therefore differ in pattern, and the dots must stay coarser than the stripes.
type Cfg = { color: ChartColor; pattern: ChartPattern };
const CHARTS: Record<string, readonly Cfg[]> = {
  "pay report: pay": PAY_SERIES,
  "pay report: commission": COMMISSION_SERIES,
  "cash report": CASH_CHART_SERIES,
  "earned report": EARNED_CHART_SERIES,
  "student report": STUDENT_REPORT_SERIES,
  "owner money overview: revenue": moneyChartSeries("revenue"),
  "owner money overview: refunds and discounts": moneyChartSeries("adjustments"),
  "owner money overview: balances": moneyChartSeries("balances"),
  "owner money overview: branch comparison": MONEY_COMPARE_SERIES,
  "commission overview (team)": TEAM_SERIES,
  "commission overview (own)": OWN_SERIES,
  "payroll overview": PAYROLL_SERIES,
  ...Object.fromEntries(TREND_CHARTS.map((c) => [`sales dashboard: ${c}`, seriesOf(c)])),
};

describe("series patterns", () => {
  it.each(Object.entries(CHARTS))("%s: series sharing a colour have different patterns", (_name, series) => {
    const seen = new Map<string, number>();
    for (const s of series) {
      const key = `${s.color}/${s.pattern}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect([...seen].filter(([, n]) => n > 1).map(([k]) => k)).toEqual([]);
  });

  it("dots are clearly larger than the stripe width", () => {
    const radius = Number(/circle,var\(--card\)_([\d.]+)px/.exec(PATTERN_CLASS.dots)?.[1]);
    expect(radius).toBeGreaterThanOrEqual(1.5);
  });
});
