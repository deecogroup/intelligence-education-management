import "server-only";
import { and, asc, gte, lte } from "drizzle-orm";
import { activeStudentCount, branch, type Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { addMonths } from "@/features/finance-reports/cash-params";

// Active-student usage for the owner (issue #182, architecture.md §4 "Migrated: active-student usage
// counts"). Runs inside the owner's withTenant(): authorize(read, usage) first (a refusal is a 403,
// audited, before any query); the table's policy returns the rows to the owner (and the system
// actor) only. A month with no row counts 0. The center's total is the sum of its branches, so the
// total never differs from the rows shown (a student at two branches counts at both).

export const USAGE_MONTHS = 12;

export type UsageBranch = { id: string; code: string; name: string };
export type UsageSummary = {
  /** The center's current month, `YYYY-MM` (provisional: it has not ended). */
  currentMonth: string;
  /** The 12 months up to and including the current one, oldest first. */
  months: string[];
  branches: UsageBranch[];
  cells: { month: string; branchId: string; count: number }[];
  /** Per month: the sum of the branch counts. */
  totals: { month: string; count: number }[];
  /** The current month's total against the previous month's. `percent` is null when the previous month is 0. */
  current: { count: number; previous: number; change: number; percent: number | null };
  /** When the figures were last recalculated (ISO 8601, UTC), null while nothing has been counted. */
  lastCalculatedAt: string | null;
};

/** The 12 months ending at `currentMonth`, oldest first. */
export function usageMonths(currentMonth: string, count: number = USAGE_MONTHS): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(currentMonth, i - (count - 1)));
}

type Stored = { month: string; branchId: string; count: number };

/** Pure shaping of stored rows into the screen's summary (a missing row is 0; rows of other branches or months are ignored). */
export function shapeUsage(input: { currentMonth: string; branches: UsageBranch[]; stored: Stored[]; lastCalculatedAt: Date | null; months?: number }): UsageSummary {
  const months = usageMonths(input.currentMonth, input.months);
  const known = new Set(input.branches.map((b) => b.id));
  const counts = new Map<string, number>();
  for (const r of input.stored) if (known.has(r.branchId)) counts.set(`${r.month}|${r.branchId}`, r.count);
  const cells = months.flatMap((month) => input.branches.map((b) => ({ month, branchId: b.id, count: counts.get(`${month}|${b.id}`) ?? 0 })));
  const totals = months.map((month) => ({ month, count: cells.filter((c) => c.month === month).reduce((n, c) => n + c.count, 0) }));
  const count = totals[totals.length - 1]?.count ?? 0;
  const previous = totals[totals.length - 2]?.count ?? 0;
  return {
    currentMonth: input.currentMonth,
    months,
    branches: input.branches,
    cells,
    totals,
    current: { count, previous, change: count - previous, percent: previous === 0 ? null : Math.round(((count - previous) * 100) / previous) },
    lastCalculatedAt: input.lastCalculatedAt ? input.lastCalculatedAt.toISOString() : null,
  };
}

export async function getUsageSummary(tx: Tx, ctx: StaffContext, opts: { months?: number } = {}): Promise<UsageSummary> {
  authorize(ctx, "read", "usage");
  const { today } = await tenantToday({ tx }, ctx.tenantId);
  const currentMonth = today.slice(0, 7);
  const months = usageMonths(currentMonth, opts.months);
  const branches = await tx.select({ id: branch.id, code: branch.code, name: branch.name }).from(branch).orderBy(asc(branch.name), asc(branch.id));
  const rows = await tx
    .select({ month: activeStudentCount.month, branchId: activeStudentCount.branchId, count: activeStudentCount.studentCount, calculatedAt: activeStudentCount.calculatedAt })
    .from(activeStudentCount)
    .where(and(gte(activeStudentCount.month, `${months[0]}-01`), lte(activeStudentCount.month, `${currentMonth}-01`)));
  const last = rows.reduce<Date | null>((m, r) => (m === null || r.calculatedAt > m ? r.calculatedAt : m), null);
  const summary = shapeUsage({ currentMonth, branches, stored: rows.map((r) => ({ month: r.month.slice(0, 7), branchId: r.branchId, count: r.count })), lastCalculatedAt: last, months: opts.months });
  return summary;
}
