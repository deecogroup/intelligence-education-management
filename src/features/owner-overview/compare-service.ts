import "server-only";
import { inArray } from "drizzle-orm";
import { branch, course, type Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { todayIn } from "@/lib/format/date";
import { authorize, can } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import { writeXlsx } from "@/lib/xlsx/write";
import { getCashMonths } from "@/features/finance-reports/cash-service";
import { getLeadSourceMonths } from "@/features/leads/source-months";
import { getRenewalOutcomeMonths } from "@/features/renewals/outcomes";
import { monthlyFigures } from "@/features/sales-dashboard/trend";
import { getSalesTrend } from "@/features/sales-dashboard/trend-service";
import { getStudentActivityMonths, getStudentGroupMonth, getStudentReport, type StudentGroupMonth } from "@/features/student-reports/service";
import { monthOf } from "@/features/finance-reports/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { getDiscountMonths, getEarnedTuitionMonths, listOverdueFigures, type EarnedTuitionReport } from "@/modules/records";
import { comparisonFileName, comparisonSheets, type CompareExportLabels } from "./compare-export";
import { figuresOn, visibleFigures, type CompareColumn, type CompareFigure } from "./compare-figures";
import { GROUP_FIGURES, type CompareBy } from "./compare-group-figures";
import { buildGroupComparison, groupsOf, type GroupCourse } from "./compare-group-model";
import { buildComparison, sortRows, type CompareDrills, type CompareExtremes, type CompareRow } from "./compare-model";
import { buildMoneyOverview, type MoneyFlows } from "./money-model";
import { buildStudentsOverview, type GrowthFlows, type StudentFlows } from "./students-model";
import { buildTeachingOverview, type ParentFlows, type TeachingFlows } from "./teaching-model";
import { getCareMonths } from "@/features/attendance/care-months";
import { getTeachingMonths } from "@/features/classes/teaching-months";
import { getPortalSignInMonths } from "@/features/portal-home/sign-in-months";
import { getConsentCoverageMonths, getZaloLinkCoverage } from "@/features/student-reports/service";
import { zaloFigureEnabled } from "./flag";
import type { CompareDir } from "./compare-params";

// Owner branch comparison (issue #160; architecture.md "Planned: owner branch comparison"). No SQL of its own and no
// migration: every figure is read through the owning slice's function for ONE month, which authorizes itself and reads
// as the caller under row security. This service authorizes `finance_reports` (the role, then each branch) first, so the
// page and the file are open to the owner, branch managers and accountants of their branches and refused (403) to sales,
// HR and teachers before anything is looked up. A fixed number of grouped queries whatever the number of branches.

type Q = { branchIds: string[]; month: string };

function authorizeOverview(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  authorize(ctx, "read", "finance_reports");
  for (const id of branchIds) authorize(ctx, "read", "finance_reports", id);
}

export type ComparisonFlows = { earned: EarnedTuitionReport[]; money: MoneyFlows; students: StudentFlows; growth: GrowthFlows; teaching: TeachingFlows; parents: ParentFlows; branches: { id: string; name: string }[] };

/** Every figure of the comparison for `month` (one month end; overdue as of today). */
export async function getComparisonFlows(tx: Tx, ctx: StaffContext, q: Q): Promise<ComparisonFlows> {
  authorizeOverview(ctx, q.branchIds);
  const range = { branchIds: q.branchIds, from: q.month, to: q.month };
  const trendRead = await getSalesTrend({ tx }, ctx, { month: q.month, span: 1, ...(q.branchIds.length === 1 ? { branchId: q.branchIds[0] } : {}) });
  if (!trendRead.ok) throw new Error(`sales trend refused: ${trendRead.error.code}`);
  const [earned, cash, discounts, overdue, report, activity, renewals, leads, mode, branches, teachingMonths, careMonths, portal, consent, roomOpenHoursPerWeek, zalo] = await Promise.all([
    getEarnedTuitionMonths(tx, ctx, { branchIds: q.branchIds, month: q.month, months: 1 }),
    getCashMonths(tx, ctx, range),
    getDiscountMonths(tx, ctx, range),
    listOverdueFigures(tx, q.branchIds),
    getStudentReport(tx, ctx, range),
    getStudentActivityMonths(tx, ctx, range),
    getRenewalOutcomeMonths(tx, ctx, range),
    getLeadSourceMonths(tx, ctx, range),
    getTenantSetting(tx, "sales.enrolment_target_counts"),
    q.branchIds.length ? tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, q.branchIds)) : Promise.resolve([]),
    getTeachingMonths(tx, ctx, range),
    getCareMonths(tx, ctx, range),
    getPortalSignInMonths(tx, ctx, range),
    getConsentCoverageMonths(tx, ctx, range),
    getTenantSetting(tx, "schedule.room_open_hours_per_week"),
    // As of now, whatever the month; no query at all while FEATURE_ZALO_LINKING is off.
    zaloFigureEnabled() ? getZaloLinkCoverage(tx, ctx, q) : null,
  ]);
  const sales = q.branchIds.map((branchId) => ({ branchId, months: monthlyFigures(trendRead.data, { branchId, salesUserId: null }, mode) }));
  return {
    earned,
    money: { cash, discounts, overdue },
    students: { report, activity, renewals: renewals.cells },
    growth: { leads: leads.cells, sales },
    teaching: { teaching: teachingMonths, care: careMonths, roomOpenHoursPerWeek },
    parents: { portal, consent, zalo },
    branches: [...branches].sort((a, b) => a.name.localeCompare(b.name, "vi") || a.id.localeCompare(b.id)),
  };
}

export type GroupComparisonFlows = { earnedLines: { courseId: string; earnedInPeriodVnd: number | null }[]; courses: GroupCourse[]; students: StudentGroupMonth };

/**
 * The four figures of the course and level views for `month` (issue #505): revenue earned from the earned-tuition read (every line
 * has its course), the courses (tenant-level, readable by staff), and the students studying, new and left per course or level. Only
 * these three reads run (not the branch flows); the same authorization first, before any read.
 */
export async function getGroupComparisonFlows(tx: Tx, ctx: StaffContext, q: Q & { by: "course" | "level" }): Promise<GroupComparisonFlows> {
  authorizeOverview(ctx, q.branchIds);
  const [earned, courses] = await Promise.all([
    getEarnedTuitionMonths(tx, ctx, { branchIds: q.branchIds, month: q.month, months: 1 }),
    tx.select({ id: course.id, name: course.name, level: course.level }).from(course),
  ]);
  const month = earned.find((m) => m.month === q.month) ?? earned[earned.length - 1];
  const students = await getStudentGroupMonth(tx, ctx, { branchIds: q.branchIds, month: q.month, groups: groupsOf(q.by, courses) });
  return { earnedLines: month?.lines ?? [], courses, students };
}

/** The group flows turned into rows (one per course or level with a figure that is not 0), extremes and drills. */
export function groupComparisonOf(flows: GroupComparisonFlows, q: { by: "course" | "level"; month: string; branchId: string | null; noLevelLabel: string }) {
  return buildGroupComparison({ by: q.by, month: q.month, branchId: q.branchId, courses: flows.courses, earnedLines: flows.earnedLines, cells: flows.students.cells, noLevelLabel: q.noLevelLabel });
}

export type Comparison = { rows: CompareRow[]; extremes: CompareExtremes; drills: CompareDrills; currentMonth: string };

/** The flows turned into rows (one per branch, in the order of `branches`) and extremes, for the figures given. */
export function comparisonOf(flows: ComparisonFlows, q: { month: string; currentMonth: string; branches?: { id: string; name: string }[]; figures?: readonly CompareFigure[] }): Comparison {
  const branches = q.branches ?? flows.branches;
  const money = buildMoneyOverview({ month: q.month, currentMonth: q.currentMonth, branches, earned: flows.earned, flows: flows.money });
  const students = buildStudentsOverview({ month: q.month, currentMonth: q.currentMonth, months: [q.month], branches, students: flows.students, growth: flows.growth, earned: flows.earned });
  const teaching = buildTeachingOverview({ month: q.month, currentMonth: q.currentMonth, months: [q.month], branches, teaching: flows.teaching, parents: flows.parents });
  return { ...buildComparison({ branches, money, students, teaching, figures: q.figures ?? figuresOn({ zaloLinking: flows.parents.zalo !== null }) }), currentMonth: q.currentMonth };
}

export type ComparisonFile = { bytes: Uint8Array; fileName: string };

/**
 * Builds the Excel file (the rows in the table's order, the figures the user may see) and writes one `finance_report.exported`
 * per branch (`report: owner_comparison`, month, rows, branch count; never amounts) in the same transaction: no file without its
 * entry. `by` (issue #505): branches (default), courses or levels; for the last two `rows` is the file's row count.
 */
export async function buildComparisonFile(
  tx: Tx,
  ctx: StaffContext,
  q: Q & { sort: string; dir: CompareDir; by?: CompareBy; branchId?: string | null },
  labels: CompareExportLabels,
  request?: AuditRequest,
  now: Date = new Date(),
): Promise<ComparisonFile> {
  const by = q.by ?? "branch";
  // The role and the branches first, before the time zone or any figure is read.
  authorizeOverview(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  let rows: CompareRow[];
  let figures: readonly CompareColumn[];
  let extremes: CompareExtremes;
  if (by === "branch") {
    const flows = await getComparisonFlows(tx, ctx, q);
    figures = visibleFigures((resource) => can(ctx, "read", resource), { zaloLinking: flows.parents.zalo !== null });
    const c = comparisonOf(flows, { month: q.month, currentMonth: monthOf(todayIn(zone, now)), figures: figures as CompareFigure[] });
    rows = sortRows(c.rows, q.sort, q.dir);
    extremes = c.extremes;
  } else {
    const flows = await getGroupComparisonFlows(tx, ctx, { ...q, by });
    figures = GROUP_FIGURES.filter((f) => can(ctx, "read", f.resource));
    const c = groupComparisonOf(flows, { by, month: q.month, branchId: q.branchId ?? null, noLevelLabel: labels.noLevel });
    rows = sortRows(c.rows, q.sort, q.dir);
    extremes = c.extremes;
  }
  const branchIds = [...new Set(q.branchIds)];
  for (const branchId of branchIds) {
    await writeAudit(tx, {
      action: "finance_report.exported",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: { report: "owner_comparison", month: q.month, ...(by === "branch" ? { rows: 1 } : { by, rows: rows.length }), truncated: false, branchCount: branchIds.length },
      request,
    });
  }
  return { bytes: writeXlsx(comparisonSheets({ month: q.month, by, rows, figures, extremes }, labels)), fileName: comparisonFileName(q.month, todayIn(zone, now), by) };
}
