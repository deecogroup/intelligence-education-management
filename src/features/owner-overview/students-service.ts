import "server-only";
import type { Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { getLeadSourceMonths } from "@/features/leads/source-months";
import { getRenewalOutcomeMonths } from "@/features/renewals/outcomes";
import { getSalesTrend } from "@/features/sales-dashboard/trend-service";
import { monthlyFigures } from "@/features/sales-dashboard/trend";
import { getStudentActivityMonths, getStudentReport } from "@/features/student-reports/service";
import { getTenantSetting } from "@/lib/settings/read";
import { getOverviewEarned } from "./money-service";
import { overviewMonths } from "./params";
import type { GrowthFlows, StudentFlows } from "./students-model";

// Owner business performance, students and growth section (issue #157; architecture.md §4 "Planned: owner students and
// growth overview"). No SQL of its own: every figure is read through the owning slice's function, which authorizes its own
// resource (student_reports, renewals, leads, sales_dashboard) and reads as the caller under row security. This service
// authorizes `finance_reports` (the role, then each branch) first, as the money section does, so the page is open to the
// owner, branch managers and accountants of their branches and refused (403) to sales, HR and teachers before anything
// is looked up. The page runs `getOverviewEarned` (money-service), `getOverviewStudents` and `getOverviewGrowth` in three
// parallel withTenant calls. A fixed number of grouped queries whatever the months or branches.
export { getOverviewEarned };

type Q = { branchIds: string[]; month: string };

function authorizeOverview(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  authorize(ctx, "read", "finance_reports");
  for (const id of branchIds) authorize(ctx, "read", "finance_reports", id);
}

/** New, renewal, returning and leaving students, active students and stay, and renewal outcomes for month-12..month. */
export async function getOverviewStudents(tx: Tx, ctx: StaffContext, q: Q): Promise<StudentFlows> {
  authorizeOverview(ctx, q.branchIds);
  const months = overviewMonths(q.month);
  const range = { branchIds: q.branchIds, from: months[0], to: q.month };
  const [report, activity, renewals] = await Promise.all([getStudentReport(tx, ctx, range), getStudentActivityMonths(tx, ctx, range), getRenewalOutcomeMonths(tx, ctx, range)]);
  return { report, activity, renewals: renewals.cells };
}

/** Leads by source and sales against target per branch for month-12..month. */
export async function getOverviewGrowth(tx: Tx, ctx: StaffContext, q: Q): Promise<GrowthFlows> {
  authorizeOverview(ctx, q.branchIds);
  const months = overviewMonths(q.month);
  const range = { branchIds: q.branchIds, from: months[0], to: q.month };
  const trendRead = await getSalesTrend({ tx }, ctx, { month: q.month, span: months.length, ...(q.branchIds.length === 1 ? { branchId: q.branchIds[0] } : {}) });
  if (!trendRead.ok) throw new Error(`sales trend refused: ${trendRead.error.code}`);
  const [leads, mode] = await Promise.all([getLeadSourceMonths(tx, ctx, range), getTenantSetting(tx, "sales.enrolment_target_counts")]);
  const sales = q.branchIds.map((branchId) => ({ branchId, months: monthlyFigures(trendRead.data, { branchId, salesUserId: null }, mode) }));
  return { leads: leads.cells, sales };
}
