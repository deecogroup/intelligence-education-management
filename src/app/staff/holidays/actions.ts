"use server";

// Holiday calendar (issue #35): Server Actions for the closure form and the suggested public
// holidays. 0007 order: requireStaff, then the service (zod, authorize the scope of the
// re-read row, withTenant transaction, audit). A refusal is `auth.forbidden` with a
// permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { addSuggestedHolidays, createHoliday, deleteHoliday, updateHoliday } from "@/features/holidays/service";
import { PUBLIC_HOLIDAY_KEYS, type PublicHolidayKey } from "@/features/holidays/suggestions";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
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
