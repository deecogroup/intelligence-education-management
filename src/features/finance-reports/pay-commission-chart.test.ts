import { describe, expect, it } from "vitest";
import { branchPairs, commissionPair, compactVnd, monthlyPairs, payPair } from "./pay-commission-chart";
import { commissionCell, emptyPayCell, payCell } from "./pay-commission-model";

const pay = (approvedVnd: number, draftVnd: number, branchId: string, month: string) => ({ branchId, month, ...payCell({ ...emptyPayCell(), approvedVnd, draftVnd, draftStatementCount: draftVnd > 0 ? 1 : 0 }) });

describe("pay commission chart data", () => {
  const rows = [pay(100, 0, "b1", "2026-01"), pay(0, 50, "b2", "2026-01"), pay(70, 30, "b1", "2026-02")];
  const byMonth = { "2026-01": payCell({ ...emptyPayCell(), approvedVnd: 100, draftVnd: 50 }), "2026-02": payCell({ ...emptyPayCell(), approvedVnd: 70, draftVnd: 30 }) };
  const section = { rows, byMonth, total: emptyPayCell() };

  it("keeps approved and provisional apart per month, zeros for a missing month", () => {
    expect(monthlyPairs(["2026-01", "2026-02", "2026-03"], section, payPair)).toEqual([
      { key: "2026-01", approvedVnd: 100, provisionalVnd: 50 },
      { key: "2026-02", approvedVnd: 70, provisionalVnd: 30 },
      { key: "2026-03", approvedVnd: 0, provisionalVnd: 0 },
    ]);
  });

  it("sums the range per branch without mixing the two figures", () => {
    expect(branchPairs([{ id: "b1" }, { id: "b2" }], section, payPair)).toEqual([
      { key: "b1", approvedVnd: 170, provisionalVnd: 30 },
      { key: "b2", approvedVnd: 0, provisionalVnd: 50 },
    ]);
  });

  it("commission provisional is draft plus not yet filed", () => {
    const c = commissionCell({ approvedVnd: 10, approvedStatementCount: 1, approvedSalesCount: 1, draftVnd: 4, draftStatementCount: 1, unfiledVnd: 6, unfiledLineCount: 2 });
    expect(commissionPair("m", c)).toEqual({ key: "m", approvedVnd: 10, provisionalVnd: 10 });
  });

  it("compacts amounts", () => {
    expect(compactVnd(0)).toEqual({ unit: "unit", value: 0 });
    expect(compactVnd(850)).toEqual({ unit: "unit", value: 850 });
    expect(compactVnd(400000)).toEqual({ unit: "thousand", value: 400 });
    expect(compactVnd(1250000)).toEqual({ unit: "million", value: 1.3 });
    expect(compactVnd(2_500_000_000)).toEqual({ unit: "billion", value: 2.5 });
  });
});
