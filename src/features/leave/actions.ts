"use server";

// Teacher leave (issue #104): Server Actions for the leave form and "My leave". 0007 order:
// requireStaff, then the service (zod, authorize, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction). Behind FEATURE_LEAVE_REQUESTS.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { leaveRequestsEnabled } from "./flag";
import { previewLeaveSessions, submitLeaveRequest, withdrawLeaveRequest } from "./service";
import type { LeavePreview } from "./types";

/** The sessions the leave would cover, by branch, without writing anything. */
export async function previewLeaveAction(input: unknown): Promise<Result<LeavePreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!leaveRequestsEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewLeaveSessions(tx, session, input as Parameters<typeof previewLeaveSessions>[2]));
  });
}

/** Submits the leave: one request, one part per affected branch. */
export async function submitLeaveAction(input: unknown): Promise<Result<{ leaveRequestId: string; parts: { id: string; branchId: string }[] }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!leaveRequestsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => submitLeaveRequest({ tx, request }, session, input as Parameters<typeof submitLeaveRequest>[2]));
    if (result.ok) {
      revalidatePath("/teacher/leave");
      revalidatePath("/staff/notifications");
    }
    return result;
  });
}

/** Cancels the teacher's own request (all its parts read as withdrawn). */
export async function withdrawLeaveAction(input: unknown): Promise<Result<{ version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!leaveRequestsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => withdrawLeaveRequest({ tx, request }, session, input as Parameters<typeof withdrawLeaveRequest>[2]));
    if (result.ok) {
      revalidatePath("/teacher/leave");
      revalidatePath("/staff/leave/[leaveRequestId]", "page");
      revalidatePath("/staff/notifications");
    }
    return result;
  });
}
