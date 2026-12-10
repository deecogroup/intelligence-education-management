import { describe, expect, it } from "vitest";
import type { MyPayPeriod } from "./my-pay";
import { myPayTrend } from "./my-pay-trend";

const month = (n: number, totalVnd: number, parts = 1): MyPayPeriod => ({
  periodId: `p${n}`,
  startsOn: `2030-${String(n).padStart(2, "0")}-01`,
  endsOn: `2030-${String(n).padStart(2, "0")}-28`,
  totalVnd,
  parts: Array.from({ length: parts }, (_, i) => ({ statementId: `s${n}-${i}`, branchId: `b${i}`, branchName: `B${i}`, approvedAt: "2030-01-01T00:00:00.000Z", lineCount: 1, totalVnd: totalVnd / parts })),
});

describe("myPayTrend", () => {
  it("has no trend without an approved month", () => {
    expect(myPayTrend([])).toBeNull();
  });
  it("shows one month as one bar without a change", () => {
    const t = myPayTrend([month(5, 450_000)]);
    expect(t?.bars.map((b) => b.totalVnd)).toEqual([450_000]);
    expect(t?.change).toBeNull();
  });
  it("orders bars oldest first and compares the latest with the one before", () => {
    const t = myPayTrend([month(3, 600_000), month(2, 500_000), month(1, 400_000)]);
    expect(t?.bars.map((b) => b.periodId)).toEqual(["p1", "p2", "p3"]);
    expect(t?.change).toEqual({ current: 600_000, previous: 500_000, change: 100_000, percent: 20 });
  });
  it("keeps the last six months only", () => {
    const t = myPayTrend([8, 7, 6, 5, 4, 3, 2, 1].map((n) => month(n, n * 100_000)));
    expect(t?.bars.map((b) => b.periodId)).toEqual(["p3", "p4", "p5", "p6", "p7", "p8"]);
    expect(t?.change?.previous).toBe(700_000);
  });
  it("uses the month total across branches (the parts stay in the list)", () => {
    const t = myPayTrend([month(2, 900_000, 3), month(1, 300_000)]);
    expect(t?.bars[1].totalVnd).toBe(900_000);
    expect(t?.change?.change).toBe(600_000);
  });
  it("leaves the percentage out when the month before was 0", () => {
    expect(myPayTrend([month(2, 100_000), month(1, 0)])?.change?.percent).toBeNull();
  });
});
