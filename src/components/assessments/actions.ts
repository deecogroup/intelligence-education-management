"use server";

// Class test sheets and scores (issue #173): the Server Actions of the staff class tab and the
// teacher's phone screens. 0007 order: requireStaff, then the service (authorize, zod, re-read
// under RLS, authorize on the class's branch, savepoint with the audit entry). A refusal is
// `auth.forbidden` with a permission.denied entry (handleStaffAction).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import {
  createSheet,
  deleteSheet,
  saveResults,
  updateSheet,
  type ResultsSaved,
  type SheetSaved,
} from "@/features/assessments/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

/**
 * After a write, the cached screens that show tests: the class's lists, the score entries and the
 * student profile (results). Without it a Link to the list would show the cached, older page.
 */
function revalidateAssessmentPages() {
  for (const path of [
    "/staff/classes/[classId]/assessments",
    "/staff/classes/[classId]/assessments/[assessmentId]",
    "/teacher/classes/[classId]/assessments",
    "/teacher/classes/[classId]/assessments/[assessmentId]",
    "/staff/students/[studentId]",
  ]) {
    revalidatePath(path, "page");
  }
}

export async function createSheetAction(input: unknown): Promise<Result<SheetSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => createSheet({ tx, request }, session, input));
    if (result.ok) revalidateAssessmentPages();
    return result;
  });
}

export async function updateSheetAction(input: unknown): Promise<Result<SheetSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => updateSheet({ tx, request }, session, input));
    if (result.ok) revalidateAssessmentPages();
    return result;
  });
}

export async function deleteSheetAction(input: unknown): Promise<Result<{ classId: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => deleteSheet({ tx, request }, session, input));
    if (result.ok) revalidateAssessmentPages();
    return result;
  });
}

export async function saveResultsAction(input: unknown): Promise<Result<ResultsSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => saveResults({ tx, request }, session, input));
    if (result.ok) revalidateAssessmentPages();
    return result;
  });
}
