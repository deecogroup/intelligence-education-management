"use server";

// Make-up scheduling (issue #126): Server Actions of the student profile's schedule dialog. 0007
// order: requireStaff, then the service (zod, authorize on the re-read credit, one withTenant
// transaction, audit). A refusal is `auth.forbidden` with a permission.denied audit entry
// (handleStaffAction). Behind FEATURE_MAKEUP_SCHEDULING (off: not found). A successful write
// revalidates the student pages, so the open profile renders again inside the action's response.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { makeupSchedulingEnabled } from "@/features/makeup-credits/scheduling-flag";
import { getMakeupOptions, getSeparateMakeupOptions, scheduleMakeup, unscheduleMakeup } from "@/features/makeup-credits/scheduling";
import type { MakeupOptions, MakeupScheduled, SeparateOptions } from "@/features/makeup-credits/scheduling-types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

/** The dialog's lists: sessions of the same course and the booking now (read only). */
export async function getMakeupOptionsAction(input: unknown): Promise<Result<MakeupOptions>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!makeupSchedulingEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => getMakeupOptions(tx, session, input));
  });
}

/** The "separate lesson" tab: free rooms and the branch's teachers for a time (read only). */
export async function getSeparateMakeupOptionsAction(input: unknown): Promise<Result<SeparateOptions>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!makeupSchedulingEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => getSeparateMakeupOptions(tx, session, input));
  });
}

/** AC2, AC3, AC5: book or move a credit. */
export async function scheduleMakeupAction(input: unknown): Promise<Result<MakeupScheduled>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!makeupSchedulingEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => scheduleMakeup({ tx, request }, session, input));
    if (result.ok || result.error.code === "conflict.stale") revalidatePath("/staff/students", "layout");
    return result;
  });
}

/** Unbook a credit that has not started ("Hủy lịch"). */
export async function unscheduleMakeupAction(input: unknown): Promise<Result<{ creditId: string; version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!makeupSchedulingEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => unscheduleMakeup({ tx, request }, session, input));
    if (result.ok || result.error.code === "conflict.stale") revalidatePath("/staff/students", "layout");
    return result;
  });
}
