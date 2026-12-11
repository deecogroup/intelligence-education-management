import { describe, expect, it } from "vitest";
import type { CashFigures, CashRow } from "@/features/finance-reports/cash-model";
import type { EarnedTuitionReport } from "@/modules/records";
import { buildMoneyOverview, type MoneyFlows } from "./money-model";
import { moneyMonths } from "./money-params";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = moneyMonths("2026-12");

const totals = (earned: number, rne = 0, out = 0, noPrice = 0) => ({ lineCount: 1, noPriceCount: noPrice, earnedInPeriodVnd: earned, earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: rne, earnedNotPaidVnd: out });
const earnedMonth = (month: string, byBranch: Record<string, ReturnType<typeof totals>>): EarnedTuitionReport => {
  const all = Object.values(byBranch);
  return {
    month,
    from: `${month}-01`,
    to: `${month}-28`,
    rounding: "none" as never,
    lines: [],
    totals: totals(
      all.reduce((n, t) => n + t.earnedInPeriodVnd, 0),
      all.reduce((n, t) => n + t.receivedNotEarnedVnd, 0),
      all.reduce((n, t) => n + t.earnedNotPaidVnd, 0),
      all.reduce((n, t) => n + t.noPriceCount, 0),
    ),
    byBranch,
  };
};
const cashRow = (month: string, branchId: string | null, collected: number, refund: number): CashRow => ({ month, branchId, branchName: "", collectedVnd: collected, refundVnd: refund }) as unknown as CashRow;
const flows = (rows: CashRow[], cells: MoneyFlows["discounts"]["cells"] = [], overdue: MoneyFlows["overdue"] = []): MoneyFlows => ({ cash: { rows, total: {} as CashFigures }, discounts: { from: MONTHS[0], to: "2026-12", cells }, overdue });

const branches = [
  { id: A, name: "Chi nhánh A" },
  { id: B, name: "Chi nhánh B" },
];

describe("buildMoneyOverview", () => {
  const earned = MONTHS.map((m, i) => earnedMonth(m, { [A]: totals(100 + i, 10, 20), [B]: totals(200 + i, 30, 40, i === 12 ? 2 : 0) }));
  const rows = MONTHS.flatMap((m, i) => [cashRow(m, A, 1000 + i, 5), cashRow(m, B, 2000 + i, 7), cashRow(m, null, 3000 + 2 * i, 12)]);
  const cells = [
    { month: "2026-12", branchId: A, lineCount: 1, discountVnd: 50 },
    { month: "2026-12", branchId: B, lineCount: 2, discountVnd: 70 },
  ];
  const overdue = [
    { enrolmentId: "e1", studentId: "s1", branchId: A, overdueVnd: 500, daysOverdue: 3 },
    { enrolmentId: "e2", studentId: "s2", branchId: B, overdueVnd: 900, daysOverdue: 40 },
  ];
  const o = buildMoneyOverview({ month: "2026-12", currentMonth: "2026-12", branches, earned, flows: flows(rows, cells, overdue) });

  it("has 13 months oldest first, provisional only on the current month", () => {
    expect(o.months.map((m) => m.month)).toEqual(MONTHS);
    expect(o.months.filter((m) => m.provisional).map((m) => m.month)).toEqual(["2026-12"]);
  });

  it("is not provisional when the chosen month is over", () => {
    const past = buildMoneyOverview({ month: "2026-05", currentMonth: "2026-12", branches, earned: MONTHS.slice(0, 13).map((m) => earnedMonth(m, {})), flows: flows([]) });
    expect(past.months.every((m) => !m.provisional || m.month === "2026-12")).toBe(true);
  });

  it("combined figures are the functions' own totals; per branch are the branch rows", () => {
    const m = o.months[12];
    expect(m.total).toEqual({ earnedVnd: 324, collectedVnd: 3024, receivedNotEarnedVnd: 40, outstandingVnd: 60, refundVnd: 12, discountVnd: 120 });
    expect(m.byBranch[A]).toEqual({ earnedVnd: 112, collectedVnd: 1012, receivedNotEarnedVnd: 10, outstandingVnd: 20, refundVnd: 5, discountVnd: 50 });
    expect(m.byBranch[B].discountVnd).toBe(70);
  });

  it("a month without discount cells has 0 discount", () => {
    expect(o.months[11].total.discountVnd).toBe(0);
  });

  it("one branch: the branch's cash row is the total (no combined row exists)", () => {
    const one = buildMoneyOverview({ month: "2026-12", currentMonth: "2026-12", branches: [branches[0]], earned: MONTHS.map((m) => earnedMonth(m, { [A]: totals(7) })), flows: flows(MONTHS.map((m) => cashRow(m, A, 99, 1)), [cells[0]]) });
    expect(one.months[12].total).toMatchObject({ earnedVnd: 7, collectedVnd: 99, refundVnd: 1, discountVnd: 50 });
  });

  it("no branches: zeros", () => {
    const none = buildMoneyOverview({ month: "2026-12", currentMonth: "2026-12", branches: [], earned: MONTHS.map((m) => earnedMonth(m, {})), flows: flows([]) });
    expect(none.months.every((m) => Object.values(m.total).every((v) => v === 0))).toBe(true);
    expect(none.overdue.total.total.amountVnd).toBe(0);
  });

  it("overdue: total and per branch, by age bucket, as of today", () => {
    expect(o.overdue.total.total.amountVnd).toBe(1400);
    expect(o.overdue.byBranch[A].total.amountVnd).toBe(500);
    expect(o.overdue.byBranch[B].buckets.find((b) => b.bucket === "30+")!.amountVnd).toBe(900);
  });

  it("repeats the no-price count of the chosen month", () => {
    expect(o.noPriceCount).toBe(2);
  });
});
