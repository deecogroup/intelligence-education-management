import "server-only";
import { asc, inArray } from "drizzle-orm";
import { appUser, course, enrolment, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, type PermissionContext } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import { exportTuitionLedger, recordLedgerExport } from "@/modules/records/ledger";
import type { TuitionLedgerFilter } from "@/modules/records/ledger-params";
import { ledgerFileName, ledgerSheet, type LedgerExportLabels } from "./export";

// Tuition ledger entry-point helpers (issue #89). The caller already ran requireStaff() and
// authorize(read, tuition) (403 for HR and teachers before anything is looked up).

/**
 * The branches a ledger request covers: the branch named in the URL (already authorised by the
 * caller) or the switcher's scope ("all branches" = only the user's), limited to branches where
 * the role reads tuition. The database limits rows to the context's branches again.
 */
export function ledgerBranchIds(ctx: PermissionContext, branchParam: string | null, scopeBranchIds: readonly string[]): string[] {
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "tuition"));
  return (branchParam ? [branchParam] : [...scopeBranchIds]).filter((id) => allowed.has(id));
}

export type LedgerFilterOptions = {
  courses: { id: string; name: string }[];
  salespeople: { id: string; name: string }[];
};

/** Choices for the course and salesperson filters: courses of the center, salespeople with enrolments the user can see. */
export async function listLedgerFilterOptions(tx: Tx): Promise<LedgerFilterOptions> {
  const courses = await tx.select({ id: course.id, name: course.name }).from(course).orderBy(asc(course.name));
  const used = await tx.selectDistinct({ id: enrolment.salespersonUserId }).from(enrolment);
  const ids = used.map((r) => r.id).filter((id): id is string => id !== null);
  const salespeople = ids.length
    ? await tx.select({ id: appUser.id, name: appUser.fullName }).from(appUser).where(inArray(appUser.id, ids)).orderBy(asc(appUser.fullName))
    : [];
  return { courses, salespeople };
}

export type LedgerExportFile = { bytes: Uint8Array; fileName: string; rows: number; truncated: boolean };

/**
 * Builds the Excel file and writes `ledger.exported` in the same transaction (AC4): a failure in
 * either rolls both back, so there is never a file without its audit entry.
 */
export async function buildLedgerExportFile(
  tx: Tx,
  tenantId: string,
  filter: TuitionLedgerFilter,
  labels: LedgerExportLabels,
  request?: AuditRequest,
  now: Date = new Date(),
): Promise<LedgerExportFile> {
  const data = await exportTuitionLedger(tx, filter);
  await recordLedgerExport(tx, filter, { rows: data.items.length, truncated: data.truncated }, request);
  const today = todayIn(await tenantTimeZone(tx, tenantId), now);
  return {
    bytes: writeXlsx([ledgerSheet(data, labels)]),
    fileName: ledgerFileName(today),
    rows: data.items.length,
    truncated: data.truncated,
  };
}
