// Recalculating a month's active-student counts (issue #182, architecture.md §4 "Migrated:
// active-student usage counts", defaults rows 261-262). Calls app_usage_recalculate_month() (the
// only writer of active_student_count; system actor only) and writes `usage.recalculated`. No
// "server-only" marker: the daily job (src/jobs/usage-count.ts, run by tsx outside Next) and the
// platform script's manual job share this file, like src/features/renewals/sync.ts.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { writeAudit } from "@/lib/audit/write";

export type UsageTrigger = "schedule" | "manual";
export type UsageMonthRow = { branchId: string; previousCount: number | null; studentCount: number };
export type UsageRecalculation = { month: string; rows: UsageMonthRow[]; changedBranchCount: number };

/** `YYYY-MM`. */
export const USAGE_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Recalculates one month inside the caller's `withSystemActor` transaction. Audit rule: one
 * `usage.recalculated` entry (never a count) when a stored count of a month that has already ended
 * changed, and for every manual run, changed or not. The daily refresh of the current month is not
 * audited. The database refuses a month that has not started (22023) and a caller that is not the
 * system actor (42501); the error is the caller's to handle.
 */
export async function recalculateUsageMonth(tx: Tx, month: string, trigger: UsageTrigger): Promise<UsageRecalculation> {
  if (!USAGE_MONTH.test(month)) throw new RangeError("month must be YYYY-MM");
  const first = `${month}-01`;
  const rows = (await tx.execute(
    sql`select branch_id, previous_count, student_count from app_usage_recalculate_month(${first}::date)`,
  )) as unknown as { branch_id: string; previous_count: number | null; student_count: number }[];
  const result: UsageMonthRow[] = rows.map((r) => ({ branchId: r.branch_id, previousCount: r.previous_count, studentCount: r.student_count }));
  const changedBranchCount = result.filter((r) => r.previousCount !== r.studentCount).length;

  const [current] = (await tx.execute(
    sql`select to_char(date_trunc('month', app_tenant_today()), 'YYYY-MM') as month, app_current_tenant_id() as tenant_id`,
  )) as unknown as { month: string; tenant_id: string }[];
  const ended = month < current!.month;
  if (trigger === "manual" || (ended && changedBranchCount > 0)) {
    await writeAudit(tx, {
      action: "usage.recalculated",
      entityType: "tenant",
      entityId: current!.tenant_id,
      branchId: null,
      metadata: { month, trigger, changedBranchCount },
      actor: { type: "system" },
    });
  }
  return { month, rows: result, changedBranchCount };
}

/** The center's current month (`offset` 0) or an earlier one (-1 = the previous month), as `YYYY-MM`, in its own time zone. */
export async function tenantUsageMonth(tx: Tx, offset: 0 | -1): Promise<string> {
  const [r] = (await tx.execute(
    sql`select to_char(date_trunc('month', app_tenant_today()) + make_interval(months => ${offset}), 'YYYY-MM') as month`,
  )) as unknown as { month: string }[];
  return r!.month;
}
