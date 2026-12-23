import "server-only";
import type { Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { getCashMonths } from "@/features/finance-reports/cash-service";
import { getDiscountMonths, getEarnedTuitionMonths, listOverdueFigures, type EarnedTuitionReport } from "@/modules/records";
import { moneyMonths, OVERVIEW_TREND_MONTHS } from "./money-params";
import type { MoneyFlows } from "./money-model";

// Owner business performance, money section (issue #156; architecture.md §4 "Planned: owner money
// overview"). No SQL of its own: every figure is read through slice A's functions, which authorize
// (`finance_reports`) and read as the caller under row security. The page runs these two reads in one
// read-only REPEATABLE READ snapshot (withTenantSnapshot, #603), one after the other, so the figures agree.
export { OVERVIEW_TREND_MONTHS };

type Q = { branchIds: string[]; month: string };

function authorizeOverview(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  authorize(ctx, "read", "finance_reports");
  for (const id of branchIds) authorize(ctx, "read", "finance_reports", id);
}

/** Earned tuition at each of the 13 month ends ending with `month` (oldest first): one database query. */
export async function getOverviewEarned(tx: Tx, ctx: StaffContext, q: Q): Promise<EarnedTuitionReport[]> {
  authorizeOverview(ctx, q.branchIds);
  return getEarnedTuitionMonths(tx, ctx, { branchIds: q.branchIds, month: q.month, months: OVERVIEW_TREND_MONTHS + 1 });
}

/** Cash, refunds, discounts for month-12..month and overdue as of today: a fixed number of queries. */
export async function getOverviewFlows(tx: Tx, ctx: StaffContext, q: Q): Promise<MoneyFlows> {
  authorizeOverview(ctx, q.branchIds);
  const months = moneyMonths(q.month);
  const range = { branchIds: q.branchIds, from: months[0], to: q.month };
  const [cash, discounts, overdue] = await Promise.all([getCashMonths(tx, ctx, range), getDiscountMonths(tx, ctx, range), listOverdueFigures(tx, q.branchIds)]);
  return { cash, discounts, overdue };
}
