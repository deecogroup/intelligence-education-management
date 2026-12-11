// Owner business performance, money section (issue #156): the overview model. Pure: turns the figures
// slice A already computes (earned tuition per month end, cash per month, discounts per month, overdue
// as of today) into one value per figure, month and branch. It never recomputes a money rule: combined
// values are the functions' own totals (earned `totals`, the cash combined row, or the only branch's row
// when there is one); discounts have no total in their function, so combined = the branches' cells summed.
import type { CashFigures, CashRow } from "@/features/finance-reports/cash-model";
import { overdueByAge, type DiscountMonths, type EarnedTuitionReport, type OverdueByAge, type OverdueFigure } from "@/modules/records";

export type MoneyFigures = {
  earnedVnd: number;
  collectedVnd: number;
  receivedNotEarnedVnd: number;
  outstandingVnd: number;
  refundVnd: number;
  discountVnd: number;
};

export type MoneyMonth = {
  month: string;
  /** The current local month: not finished, so every figure of it can still change. */
  provisional: boolean;
  total: MoneyFigures;
  byBranch: Record<string, MoneyFigures>;
};

export type OwnerMoneyOverview = {
  /** The chosen month (the last of `months`). */
  month: string;
  currentMonth: string;
  branches: { id: string; name: string }[];
  /** 13 months, oldest first: the 12-month trend plus the same month last year. */
  months: MoneyMonth[];
  /** As of today, not of the month. */
  overdue: { total: OverdueByAge; byBranch: Record<string, OverdueByAge> };
  /** Enrolments without a price in the chosen month: left out of the earned figures. */
  noPriceCount: number;
};

export type MoneyFlows = { cash: { rows: CashRow[]; total: CashFigures }; discounts: DiscountMonths; overdue: OverdueFigure[] };

export const zeroMoney = (): MoneyFigures => ({ earnedVnd: 0, collectedVnd: 0, receivedNotEarnedVnd: 0, outstandingVnd: 0, refundVnd: 0, discountVnd: 0 });

export function buildMoneyOverview(input: {
  month: string;
  currentMonth: string;
  branches: { id: string; name: string }[];
  earned: readonly EarnedTuitionReport[];
  flows: MoneyFlows;
}): OwnerMoneyOverview {
  const { branches, earned, flows } = input;
  const cashAt = new Map<string, CashRow>();
  for (const r of flows.cash.rows) cashAt.set(`${r.branchId ?? ""}|${r.month}`, r);
  const discountAt = new Map<string, number>();
  for (const c of flows.discounts.cells) discountAt.set(`${c.branchId}|${c.month}`, c.discountVnd);
  const only = branches.length === 1 ? branches[0].id : null;

  const months: MoneyMonth[] = earned.map((e) => {
    const cash = (branchId: string | null) => cashAt.get(`${branchId ?? ""}|${e.month}`);
    const figures = (t: EarnedTuitionReport["totals"] | undefined, c: CashRow | undefined, discountVnd: number): MoneyFigures => ({
      earnedVnd: t?.earnedInPeriodVnd ?? 0,
      collectedVnd: c?.collectedVnd ?? 0,
      receivedNotEarnedVnd: t?.receivedNotEarnedVnd ?? 0,
      outstandingVnd: t?.earnedNotPaidVnd ?? 0,
      refundVnd: c?.refundVnd ?? 0,
      discountVnd,
    });
    const byBranch: Record<string, MoneyFigures> = {};
    let discountTotal = 0;
    for (const b of branches) {
      const d = discountAt.get(`${b.id}|${e.month}`) ?? 0;
      discountTotal += d;
      byBranch[b.id] = figures(e.byBranch[b.id], cash(b.id), d);
    }
    // One branch: the cash report has no combined row, its only branch row is the total.
    const total = figures(branches.length ? e.totals : undefined, only ? cash(only) : cash(null), discountTotal);
    return { month: e.month, provisional: e.month === input.currentMonth, total, byBranch };
  });

  const byBranchOverdue: Record<string, OverdueByAge> = {};
  for (const b of branches) byBranchOverdue[b.id] = overdueByAge(flows.overdue.filter((f) => f.branchId === b.id));
  return {
    month: input.month,
    currentMonth: input.currentMonth,
    branches,
    months,
    overdue: { total: overdueByAge(flows.overdue), byBranch: byBranchOverdue },
    noPriceCount: earned.find((e) => e.month === input.month)?.totals.noPriceCount ?? 0,
  };
}
