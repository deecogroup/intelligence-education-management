import { describe, expect, it } from "vitest";
import type { MyPayPeriod } from "./my-pay";
import { myPayBarLabels, myPayBranchTotals, myPayTrend } from "./my-pay-trend";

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

describe("myPayBarLabels", () => {
  const bar = (startsOn: string) => ({ startsOn });
  it("prints dd/MM when all bars are in one year", () => {
    expect(myPayBarLabels([bar("2030-03-01"), bar("2030-08-01")])).toEqual(["01/03", "01/08"]);
  });
  it("prints dd/MM/yy on every bar when the first and last are in different years", () => {
    expect(myPayBarLabels([bar("2029-11-01"), bar("2029-12-01"), bar("2030-01-01")])).toEqual(["01/11/29", "01/12/29", "01/01/30"]);
  });
  it("has no labels without bars", () => {
    expect(myPayBarLabels([])).toEqual([]);
  });
});

describe("myPayBranchTotals", () => {
  it("sums each branch over the trend window, largest first, linking to the latest month at that branch", () => {
    const rows = myPayBranchTotals([month(3, 600_000, 2), month(2, 500_000), month(1, 400_000, 2)]);
    expect(rows).toEqual([
      { branchId: "b0", branchName: "B0", totalVnd: 300_000 + 500_000 + 200_000, periodId: "p3" },
      { branchId: "b1", branchName: "B1", totalVnd: 300_000 + 200_000, periodId: "p3" },
    ]);
  });
  it("ignores months outside the six-month window", () => {
    const rows = myPayBranchTotals([7, 6, 5, 4, 3, 2, 1].map((n) => month(n, 100_000)));
    expect(rows).toEqual([{ branchId: "b0", branchName: "B0", totalVnd: 600_000, periodId: "p7" }]);
  });
  it("has no rows without an approved month", () => {
    expect(myPayBranchTotals([])).toEqual([]);
  });
});
