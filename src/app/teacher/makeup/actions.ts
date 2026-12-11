"use server";

// A separate make-up lesson's marks (issue #126 AC4): the booking's teacher (inside the attendance
// window), or the owner and a branch manager. 0007 order: requireStaff, then the service. Behind
// FEATURE_MAKEUP_SCHEDULING (off: not found).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { markMakeupBooking } from "@/features/makeup-credits/scheduling";
import { makeupSchedulingEnabled } from "@/features/makeup-credits/scheduling-flag";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function markMakeupBookingAction(input: unknown): Promise<Result<{ outcome: "used" | "unchanged" | "released" }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!makeupSchedulingEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => markMakeupBooking({ tx, request }, session, input));
    if (result.ok) revalidatePath("/teacher/makeup", "layout");
    return result;
  });
}
