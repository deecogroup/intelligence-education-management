import { describe, expect, it } from "vitest";
import { TREND_SERIES as PAY_TREND_SERIES } from "@/features/finance-reports/series";
import { CASH_CHART_SERIES, CASH_SERIES } from "@/features/finance-reports/cash-series";
import { EARNED_CHART_SERIES } from "@/features/finance-reports/earned-series";
import type { LineStyle, MarkerShape } from "./trend-line";
import { MONEY_COMPARE_SERIES, moneyChartSeries } from "@/features/owner-overview/money-series";
import { OWN_SERIES, TEAM_CHART_SERIES } from "@/features/commission/series";
import { PAYROLL_SERIES } from "@/features/payroll/overview-series";
import { TREND_SERIES as SALES_TREND_SERIES } from "@/features/sales-dashboard/series";
import { DISCOUNT_TYPE_SERIES, REFERRAL_SERIES } from "@/features/promotion-reports/series";
import { STUDENT_CHART_SERIES } from "@/features/student-reports/series";
import { STUDENTS_COMPARE_SERIES, STUDENTS_TREND_SERIES } from "@/features/owner-overview/students-series";
import { COMPARE_RATE_SERIES } from "@/features/owner-overview/teaching-chart";
import { TEACHING_TREND_SERIES } from "@/features/owner-overview/teaching-series";
import { PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";

// Issue #331 (docs/specs/reports.md sections 9 and 11.7): the colour tokens differ from each other by only
// 1.04-1.46 in contrast, so in greyscale the pattern carries the distinction. Two series of one chart that share a
// colour must therefore differ in pattern, and the dots must stay coarser than the stripes.
type Cfg = { color: ChartColor; pattern: ChartPattern };
const CHARTS: Record<string, readonly Cfg[]> = {
  "cash report": CASH_CHART_SERIES,
  "owner money overview: revenue": moneyChartSeries("revenue"),
  "owner money overview: refunds and discounts": moneyChartSeries("adjustments"),
  "owner money overview: balances": moneyChartSeries("balances"),
  "owner money overview: branch comparison": MONEY_COMPARE_SERIES,
  "owner students overview: branch comparison": STUDENTS_COMPARE_SERIES,
  "owner teaching overview: sessions trend": TEACHING_TREND_SERIES("sessions"),
  "owner teaching overview: make-up credits trend": TEACHING_TREND_SERIES("makeup"),
  "owner teaching overview: branch comparison": COMPARE_RATE_SERIES,
  "promotion report: discounts by type": DISCOUNT_TYPE_SERIES,
  "promotion report: referral steps": REFERRAL_SERIES,
};

// Report dashboards (docs/specs/reports.md sections 6 and 9, #382 phase 2): a trend is a TrendLine, whose series differ by
// line style and marker (never by pattern) and are always solid fills; a bar chart with two or more series keeps at most
// one solid series. Converted reports move from CHARTS to LINE_CHARTS.
type LineCfg = Cfg & { line: LineStyle; marker: MarkerShape };
const LINE_CHARTS: Record<string, readonly LineCfg[]> = {
  "earned report": EARNED_CHART_SERIES,
  "commission overview and statements (team)": TEAM_CHART_SERIES,
  "commission overview (own)": OWN_SERIES,
  "pay report": PAY_TREND_SERIES,
  "student report": STUDENT_CHART_SERIES,
  // The trend lines of the students overview (#157) are lines: their bar patterns (used in the branch comparison) do not apply here.
  "owner students overview: trend": STUDENTS_TREND_SERIES.map((s) => ({ color: s.color, pattern: "solid" as const, line: s.line, marker: s.marker })),
};

// Sales dashboard (#388): columns of revenue with the target as a dashed line. Both are solid (patterns are for the second and
// later bar series and the light provisional pattern only); the target is told apart by being a dashed line.
describe("sales dashboard series", () => {
  it("are all solid, with one columns series and a dashed target line of another colour", () => {
    expect(SALES_TREND_SERIES.filter((s) => s.pattern !== "solid")).toEqual([]);
    expect(SALES_TREND_SERIES.filter((s) => s.form === "columns")).toHaveLength(1);
    const lines = SALES_TREND_SERIES.filter((s) => s.form === "dashed-line");
    expect(lines).toHaveLength(1);
    expect(lines[0].color).not.toBe(SALES_TREND_SERIES.find((s) => s.form === "columns")!.color);
  });
});

// Column dashboards (#390): the first bar series is always solid; a pattern is only for the second and later series of a chart
// or the light hatch of a provisional bar (set on the bar, never on the series). Payroll is one measure: one solid series.
const SOLID_BAR_CHARTS: Record<string, readonly Cfg[]> = {
  "payroll overview": PAYROLL_SERIES,
};

describe("solid column series", () => {
  it.each(Object.entries(SOLID_BAR_CHARTS))("%s: the first series is solid, any later one is not the same colour and pattern", (_name, series) => {
    expect(series[0].pattern).toBe("solid");
    expect(new Set(series.map((s) => `${s.color}/${s.pattern}`)).size).toBe(series.length);
  });
  it("payroll has one series, so no pattern is needed to tell series apart", () => {
    expect(PAYROLL_SERIES).toHaveLength(1);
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

// Dashboard bar charts (reports.md section 6, #382 phase 2): fills are solid; only a second or later bar series of a chart
// carries a pattern (and the light provisional pattern, which is not a series). The first series, and every tile-only series
// (no bar of its own), is solid.
const DASHBOARD_BAR_CHARTS: Record<string, readonly Cfg[]> = {
  "cash report": CASH_CHART_SERIES,
  "promotion report: discounts by type": DISCOUNT_TYPE_SERIES,
  "promotion report: referral steps": REFERRAL_SERIES,
  "owner students overview: branch comparison": STUDENTS_COMPARE_SERIES,
  "owner teaching overview: sessions trend": TEACHING_TREND_SERIES("sessions"),
  "owner teaching overview: make-up credits trend": TEACHING_TREND_SERIES("makeup"),
  "owner teaching overview: branch comparison": COMPARE_RATE_SERIES,
};
describe("dashboard bar series", () => {
  it.each(Object.entries(DASHBOARD_BAR_CHARTS))("%s: the first series is solid, a later one carries a pattern", (_name, series) => {
    expect(series[0].pattern).toBe("solid");
    expect(series.slice(1).filter((s) => s.pattern === "solid")).toEqual([]);
  });
  it("cash report: series without a bar are solid", () => {
    expect(CASH_SERIES.filter((s) => !s.chart).filter((s) => s.pattern !== "solid")).toEqual([]);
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
