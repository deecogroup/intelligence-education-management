import { describe, expect, it } from "vitest";
import { buildCashReport, type CashPause, type CashPaymentGroup } from "./cash-model";
import { monthsBetween } from "./cash-params";

const B1 = "b1";
const B2 = "b2";
const branches = [
  { id: B1, name: "Cơ sở 1 (mẫu)" },
  { id: B2, name: "Cơ sở 2 (mẫu)" },
];

// Independent oracle: raw events, summed cell by cell with plain filters (the model takes groups).
type Pay = { b: string; month: string; method: "cash" | "bank_transfer" | "card" | "other"; amt: number };
const pays: Pay[] = [
  { b: B1, month: "2026-01", method: "cash", amt: 1_000_000 },
  { b: B1, month: "2026-01", method: "cash", amt: 250_000 },
  { b: B1, month: "2026-01", method: "bank_transfer", amt: 3_000_000 },
  { b: B2, month: "2026-01", method: "card", amt: 500_000 },
  { b: B2, month: "2026-02", method: "other", amt: 700_001 },
  { b: B1, month: "2026-03", method: "cash", amt: 99 },
];
const group = (rows: Pay[]): CashPaymentGroup[] => {
  const m = new Map<string, CashPaymentGroup>();
  for (const r of rows) {
    const k = `${r.b}|${r.month}|${r.method}`;
    const g = m.get(k) ?? { branchId: r.b, month: r.month, method: r.method, count: 0, amountVnd: 0 };
    g.count += 1;
    g.amountVnd += r.amt;
    m.set(k, g);
  }
  return [...m.values()];
};
const pauses: CashPause[] = [
  { branchId: B1, startsOn: "2025-12-20", endsOn: "2026-01-10" },
  { branchId: B1, startsOn: "2026-01-05", endsOn: "2026-03-02" },
  { branchId: B2, startsOn: "2026-02-28", endsOn: "2026-02-28" },
  { branchId: B2, startsOn: "2026-04-01", endsOn: "2026-04-30" },
];
const refunds = [
  { branchId: B1, month: "2026-01", count: 2, amountVnd: 400_000 },
  { branchId: B2, month: "2026-03", count: 1, amountVnd: 50_000 },
];
const transfers = [
  { branchId: B1, month: "2026-02", direction: "out" as const, count: 1, amountVnd: 2_000_000 },
  { branchId: B2, month: "2026-02", direction: "in" as const, count: 1, amountVnd: 2_000_000 },
];

const report = buildCashReport({ from: "2026-01", to: "2026-03", branches, payments: group(pays), refunds, transfers, pauses });
const cell = (month: string, branchId: string | null) => report.rows.find((r) => r.month === month && r.branchId === branchId)!;

describe("cash report model", () => {
  it("has a row per month and branch plus a combined row per month, oldest month first", () => {
    expect(report.rows.map((r) => `${r.month}/${r.branchId}`)).toEqual(monthsBetween("2026-01", "2026-03").flatMap((m) => [`${m}/b1`, `${m}/b2`, `${m}/null`]));
  });
  it("sums payments by method to the dong, per branch, per month and combined", () => {
    for (const month of ["2026-01", "2026-02", "2026-03"])
      for (const b of [B1, B2]) {
        const mine = pays.filter((p) => p.month === month && p.b === b);
        const c = cell(month, b);
        expect(c.collectedVnd).toBe(mine.reduce((s, p) => s + p.amt, 0));
        expect(c.paymentCount).toBe(mine.length);
        for (const method of ["cash", "bank_transfer", "card", "other"] as const) expect(c.byMethodVnd[method]).toBe(mine.filter((p) => p.method === method).reduce((s, p) => s + p.amt, 0));
        expect(c.collectedVnd).toBe(Object.values(c.byMethodVnd).reduce((s, v) => s + v, 0));
      }
    expect(cell("2026-01", null).collectedVnd).toBe(4_750_000);
    expect(report.total.collectedVnd).toBe(pays.reduce((s, p) => s + p.amt, 0));
    expect(report.total.paymentCount).toBe(pays.length);
  });
  it("nets refunds against cash in the same month and branch, and may go negative", () => {
    expect(cell("2026-01", B1).netVnd).toBe(4_250_000 - 400_000);
    expect(cell("2026-03", B2).netVnd).toBe(-50_000);
    expect(report.total.netVnd).toBe(report.total.collectedVnd - report.total.refundVnd);
    expect(report.total.refundCount).toBe(3);
  });
  it("keeps carried money out of cash collected", () => {
    expect(cell("2026-02", B1).transferOutVnd).toBe(2_000_000);
    expect(cell("2026-02", B2).transferInVnd).toBe(2_000_000);
    expect(cell("2026-02", B1).collectedVnd).toBe(0);
    expect(cell("2026-02", null).collectedVnd).toBe(700_001);
    expect(report.total.transferOutCount + report.total.transferInCount).toBe(2);
  });
  it("counts pauses started, ended and active by month, and leaves the total's active count out", () => {
    const expected = (month: string, b: string | null) => {
      const mine = pauses.filter((p) => b === null || p.branchId === b);
      return {
        started: mine.filter((p) => p.startsOn.slice(0, 7) === month).length,
        ended: mine.filter((p) => p.endsOn.slice(0, 7) === month).length,
        active: mine.filter((p) => p.startsOn.slice(0, 7) <= month && p.endsOn.slice(0, 7) >= month).length,
      };
    };
    for (const month of ["2026-01", "2026-02", "2026-03"])
      for (const b of [B1, B2, null]) {
        const c = cell(month, b);
        expect({ started: c.pausesStarted, ended: c.pausesEnded, active: c.pausesActive }).toEqual(expected(month, b));
      }
    // The first pause started before the range: it is active in January but not "started" there.
    expect(cell("2026-01", B1).pausesStarted).toBe(1);
    expect(cell("2026-01", B1).pausesActive).toBe(2);
    expect(report.total.pausesActive).toBeNull();
    expect(report.total.pausesStarted).toBe(2);
  });
  it("has no combined rows for a single branch, and zero rows for quiet months", () => {
    const one = buildCashReport({ from: "2026-01", to: "2026-02", branches: [branches[0]], payments: [], refunds: [], transfers: [], pauses: [] });
    expect(one.rows).toHaveLength(2);
    expect(one.rows.every((r) => r.branchId === B1 && r.collectedVnd === 0 && r.pausesActive === 0)).toBe(true);
    expect(one.total.collectedVnd).toBe(0);
  });
});
