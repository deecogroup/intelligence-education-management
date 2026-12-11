import { describe, expect, it } from "vitest";
import { COMMISSION_SERIES, PAY_SERIES } from "@/features/finance-reports/series";
import { CASH_CHART_SERIES } from "@/features/finance-reports/cash-series";
import { EARNED_CHART_SERIES } from "@/features/finance-reports/earned-series";
import type { LineStyle, MarkerShape } from "./trend-line";
import { MONEY_COMPARE_SERIES, moneyChartSeries } from "@/features/owner-overview/money-series";
import { OWN_SERIES, TEAM_SERIES } from "@/features/commission/series";
import { PAYROLL_SERIES } from "@/features/payroll/overview-series";
import { TREND_SERIES } from "@/features/sales-dashboard/series";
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
  "student report": STUDENT_REPORT_SERIES,
  "owner money overview: revenue": moneyChartSeries("revenue"),
  "owner money overview: refunds and discounts": moneyChartSeries("adjustments"),
  "owner money overview: balances": moneyChartSeries("balances"),
  "owner money overview: branch comparison": MONEY_COMPARE_SERIES,
  "commission overview (team)": TEAM_SERIES,
  "commission overview (own)": OWN_SERIES,
  "payroll overview": PAYROLL_SERIES,
};

// Report dashboards (docs/specs/reports.md sections 6 and 9, #382 phase 2): a trend is a TrendLine, whose series differ by
// line style and marker (never by pattern) and are always solid fills; a bar chart with two or more series keeps at most
// one solid series. Converted reports move from CHARTS to LINE_CHARTS.
type LineCfg = Cfg & { line: LineStyle; marker: MarkerShape };
const LINE_CHARTS: Record<string, readonly LineCfg[]> = {
  "earned report": EARNED_CHART_SERIES,
};

// Sales dashboard (#388): columns of revenue with the target as a dashed line. Both are solid (patterns are for the second and
// later bar series and the light provisional pattern only); the target is told apart by being a dashed line.
describe("sales dashboard series", () => {
  it("are all solid, with one columns series and a dashed target line of another colour", () => {
    expect(TREND_SERIES.filter((s) => s.pattern !== "solid")).toEqual([]);
    expect(TREND_SERIES.filter((s) => s.form === "columns")).toHaveLength(1);
    const lines = TREND_SERIES.filter((s) => s.form === "dashed-line");
    expect(lines).toHaveLength(1);
    expect(lines[0].color).not.toBe(TREND_SERIES.find((s) => s.form === "columns")!.color);
  });
});

describe("trend line series", () => {
  it.each(Object.entries(LINE_CHARTS))("%s: at most three series, solid, no two share a line style or a marker", (_name, series) => {
    expect(series.length).toBeLessThanOrEqual(3);
    expect(series.filter((s) => s.pattern !== "solid")).toEqual([]);
    expect(new Set(series.map((s) => s.line)).size).toBe(series.length);
    expect(new Set(series.map((s) => s.marker)).size).toBe(series.length);
  });
});

describe("series patterns", () => {
  it.each(Object.entries(CHARTS))("%s: series sharing a colour have different patterns", (_name, series) => {
    const seen = new Map<string, number>();
    for (const s of series) {
      const key = `${s.color}/${s.pattern}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect([...seen].filter(([, n]) => n > 1).map(([k]) => k)).toEqual([]);
  });

  it.each(Object.entries(CHARTS))("%s: a chart of two or more bar series has at most one solid series", (_name, series) => {
    if (series.length > 1) expect(series.filter((s) => s.pattern === "solid").length).toBeLessThanOrEqual(1);
  });

  it("dots are clearly larger than the stripe width", () => {
    const radius = Number(/circle,var\(--card\)_([\d.]+)px/.exec(PATTERN_CLASS.dots)?.[1]);
    expect(radius).toBeGreaterThanOrEqual(1.5);
  });
});
