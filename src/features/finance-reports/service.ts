import "server-only";
import { inArray } from "drizzle-orm";
import { branch, course, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, authorize, type PermissionContext } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import {
  getEarnedTuitionMonths,
  groupEarnedOutstanding,
  listOverdueFigures,
  overdueByAge,
  type EarnedOutstandingGroup,
  type OverdueByAge,
} from "@/modules/records";
import { earnedOutstandingFileName, earnedOutstandingSheets, type EarnedOutstandingExportLabels } from "./export";

// "Earned and outstanding" (issue #168): earned, received-not-earned and outstanding tuition at a
// month end per branch and course (getEarnedTuitionMonths, #124; the last of the six month ends is the
// chosen month) and the overdue tuition by age as of today (the overdue rule, #118).
// Owner, branch managers and accountants of their branches only: authorize(read, finance_reports) first, and
// the database refuses the same roles again.

/** The branches a request covers: the branch named (already authorised) or the switcher's scope, limited to finance branches. */
export function financeBranchIds(ctx: PermissionContext, branchParam: string | null, scopeBranchIds: readonly string[]): string[] {
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "finance_reports"));
  return (branchParam ? [branchParam] : [...scopeBranchIds]).filter((id) => allowed.has(id));
}

export type EarnedOutstandingRow = EarnedOutstandingGroup & { branchName: string; courseName: string };

/** The grand total (every branch and course of the request) at one month end, from the same rule and grouping as the table. */
export type EarnedOutstandingTrendPoint = { month: string; monthEnd: string; total: EarnedOutstandingGroup };

/** Months of the trend, ending with the chosen month (reports.md section 10: six). The month before it is the previous-month change. */
export const EARNED_TREND_MONTHS = 6;

export type EarnedOutstandingReport = {
  month: string;
  /** Last day of the month: earned, received-not-earned and outstanding are as of its end. */
  monthEnd: string;
  branchIds: string[];
  rows: EarnedOutstandingRow[];
  total: EarnedOutstandingGroup;
  /** The month ends of the trend (the six months ending with `month`, oldest first, the last equals `total`); charts only, never exported. */
  trend: EarnedOutstandingTrendPoint[];
  /** Overdue as of today (not of the month end): the overdue rule is live, like the overdue list. */
  overdue: OverdueByAge;
};

export async function getEarnedOutstandingReport(
  tx: Tx,
  ctx: StaffContext,
  q: { branchIds: string[]; month: string },
): Promise<EarnedOutstandingReport> {
  // The role first, so an empty branch list never turns a refusal into an empty report.
  authorize(ctx, "read", "finance_reports");
  for (const id of q.branchIds) authorize(ctx, "read", "finance_reports", id);
  // One query for the whole range (migration 0103), never one per month; the last element is the chosen month.
  const months = await getEarnedTuitionMonths(tx, ctx, { branchIds: q.branchIds, month: q.month, months: EARNED_TREND_MONTHS });
  const earned = months[months.length - 1];
  const { groups, total } = groupEarnedOutstanding(earned.lines);
  const trend = months.map((m) => ({ month: m.month, monthEnd: m.to, total: groupEarnedOutstanding(m.lines).total }));
  const [branches, courses, figures] = await Promise.all([
    groups.length ? tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, [...new Set(groups.map((g) => g.branchId))])) : [],
    groups.length ? tx.select({ id: course.id, name: course.name }).from(course).where(inArray(course.id, [...new Set(groups.map((g) => g.courseId))])) : [],
    listOverdueFigures(tx, q.branchIds),
  ]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const courseName = new Map(courses.map((c) => [c.id, c.name]));
  const rows = groups
    .map((g) => ({ ...g, branchName: branchName.get(g.branchId) ?? "", courseName: courseName.get(g.courseId) ?? "" }))
    .sort((a, b) => a.branchName.localeCompare(b.branchName, "vi") || a.courseName.localeCompare(b.courseName, "vi") || (a.courseId < b.courseId ? -1 : 1));
  return { month: q.month, monthEnd: earned.to, branchIds: q.branchIds, rows, total, trend, overdue: overdueByAge(figures) };
}

/**
 * Writes one `finance_report.exported` entry per exported branch (entity = the branch, `branch_id`
 * set, as the ledger export does) with `report: earned_outstanding` and the month (migration 0070,
 * issue #270). Never amounts or names.
 */
export async function recordFinanceReportExport(tx: Tx, report: EarnedOutstandingReport, request?: AuditRequest): Promise<void> {
  const branchIds = [...new Set(report.branchIds)];
  for (const branchId of branchIds) {
    await writeAudit(tx, {
      action: "finance_report.exported",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: {
        report: "earned_outstanding",
        month: report.month,
        rows: report.rows.filter((r) => r.branchId === branchId).length,
        truncated: false,
        branchCount: branchIds.length,
      },
      request,
    });
  }
}

export type EarnedOutstandingFile = { bytes: Uint8Array; fileName: string };

/** Builds the Excel file and writes the audit entries in the same transaction: no file without its entry. */
export async function buildEarnedOutstandingFile(
  tx: Tx,
  ctx: StaffContext,
  q: { branchIds: string[]; month: string },
  labels: EarnedOutstandingExportLabels,
  request?: AuditRequest,
  now: Date = new Date(),
): Promise<EarnedOutstandingFile> {
  const report = await getEarnedOutstandingReport(tx, ctx, q);
  await recordFinanceReportExport(tx, report, request);
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), now);
  return { bytes: writeXlsx(earnedOutstandingSheets(report, labels)), fileName: earnedOutstandingFileName(q.month, today) };
}
