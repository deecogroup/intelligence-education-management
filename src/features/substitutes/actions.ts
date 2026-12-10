"use server";

// Substitutes (issue #106): Server Actions of the picker. 0007 order: requireStaff, then the service
// (zod, authorize, withTenant transaction, audit). A refusal is `auth.forbidden` with a
// permission.denied audit entry (handleStaffAction). Behind FEATURE_SUBSTITUTES (off: not found).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { substitutesEnabled } from "./flag";
import { assignSubstitute, getSubstitutePicker, removeSubstitute } from "./service";
import type { SubstitutePicker, SubstituteSaved } from "./types";

/** The cover list, the class detail and the teachers' timetables show who teaches a lesson. */
function revalidateSchedule() {
  revalidatePath("/staff/leave/cover");
  revalidatePath("/staff/leave/cover/[sessionId]", "page");
  revalidatePath("/staff/classes/[classId]", "page");
  revalidatePath("/staff/teachers/[teacherId]/timetable", "page");
  revalidatePath("/teacher/timetable");
}

/** The picker's data again (after a refusal that changes it, e.g. a stale version). */
export async function loadSubstitutePickerAction(input: unknown): Promise<Result<SubstitutePicker>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!substitutesEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => getSubstitutePicker(tx, session, input));
  });
}

/** Sets or changes the substitute of a lesson. */
export async function assignSubstituteAction(input: unknown): Promise<Result<SubstituteSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!substitutesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => assignSubstitute({ tx, request }, session, input));
    if (result.ok) revalidateSchedule();
    return result;
  });
}

/** Removes the substitute of a lesson. */
export async function removeSubstituteAction(input: unknown): Promise<Result<SubstituteSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!substitutesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => removeSubstitute({ tx, request }, session, input));
    if (result.ok) revalidateSchedule();
    return result;
  });
}
