"use server";

// Holiday calendar (issue #35): Server Actions for the closure form and the suggested public
// holidays. 0007 order: requireStaff, then the service (zod, authorize the scope of the
// re-read row, withTenant transaction, audit). A refusal is `auth.forbidden` with a
// permission.denied audit entry (handleStaffAction).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { closureReplanEnabled } from "@/features/holidays/flag";
import { confirmClosureReplan, confirmClosureRestore, previewClosureReplan, previewClosureRestore } from "@/features/holidays/replan";
import type { ClosureReplanPreview, ClosureReplanResult, ClosureRestorePreview, ClosureRestoreResult } from "@/features/holidays/replan-types";
import { addSuggestedHolidays, createHoliday, deleteHoliday, updateHoliday } from "@/features/holidays/service";
import { PUBLIC_HOLIDAY_KEYS, type PublicHolidayKey } from "@/features/holidays/suggestions";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createHolidayAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => createHoliday({ tx, request }, session, input));
  });
}

export async function updateHolidayAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateHoliday({ tx, request }, session, input));
  });
}

export async function deleteHolidayAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => deleteHoliday({ tx, request }, session, input));
  });
}

export async function addSuggestedHolidaysAction(input: unknown): Promise<Result<{ added: number; skipped: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    // Stored names come from the i18n file, so they read the same as in the dialog.
    const t = await getTranslations("holidays.suggestions.names");
    const names = Object.fromEntries(PUBLIC_HOLIDAY_KEYS.map((k) => [k, t(k)])) as Record<PublicHolidayKey, string>;
    return withTenant(session.ctx, (tx) => addSuggestedHolidays({ tx, request }, session, input, names));
  });
}

// Closure re-plan (issue #102). Behind FEATURE_CLOSURE_REPLAN (off: not found, as if the action did
// not exist). The dialogs call the preview right after a closure is saved or removed; each confirm
// is one batch of at most 200 sessions. A confirm revalidates the lists that show the result.
function revalidateSchedule() {
  revalidatePath("/staff/holidays", "page");
  revalidatePath("/staff/classes", "page");
  revalidatePath("/staff/classes/[classId]", "page");
}

export async function previewClosureReplanAction(input: unknown): Promise<Result<ClosureReplanPreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!closureReplanEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewClosureReplan(tx, session, input));
  });
}

export async function confirmClosureReplanAction(input: unknown): Promise<Result<ClosureReplanResult>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!closureReplanEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => confirmClosureReplan({ tx, request }, session, input));
    if (result.ok) revalidateSchedule();
    return result;
  });
}

export async function previewClosureRestoreAction(input: unknown): Promise<Result<ClosureRestorePreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!closureReplanEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewClosureRestore(tx, session, input));
  });
}

export async function confirmClosureRestoreAction(input: unknown): Promise<Result<ClosureRestoreResult>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!closureReplanEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => confirmClosureRestore({ tx, request }, session, input));
    if (result.ok) revalidateSchedule();
    return result;
  });
}
