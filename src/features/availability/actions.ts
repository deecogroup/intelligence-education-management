"use server";

// Teacher availability (issue #103): Server Actions for the editor. 0007 order: requireStaff, then
// the service (zod, authorize, withTenant transaction, audit). A refusal is `auth.forbidden` with a
// permission.denied audit entry (handleStaffAction). Behind FEATURE_TEACHER_AVAILABILITY.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { teacherAvailabilityEnabled } from "./flag";
import { previewAvailability, saveAvailabilityWeek } from "./service";
import type { AvailabilityPreview, AvailabilitySaved } from "./types";

/** What saving would do, without writing: clashes with other branches and sessions left uncovered. */
export async function previewAvailabilityAction(input: unknown): Promise<Result<AvailabilityPreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!teacherAvailabilityEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewAvailability({ tx }, session, input));
  });
}

/** Saves one teacher's week at one branch from a day. */
export async function saveAvailabilityAction(input: unknown): Promise<Result<AvailabilitySaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!teacherAvailabilityEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => saveAvailabilityWeek({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath("/teacher/availability");
      revalidatePath("/staff/teachers/availability");
      revalidatePath("/staff/teachers/[teacherId]/availability", "page");
    }
    return result;
  });
}
