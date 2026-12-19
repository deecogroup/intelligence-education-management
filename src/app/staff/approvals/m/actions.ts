"use server";

// The owner's approvals inbox (issue #163): one decision action for the five kinds of waiting work. 0007 order:
// handleStaffAction -> requireStaff -> flag -> audit request -> withTenant -> service, which checks the owner first
// (every other role: `auth.forbidden` and a permission.denied audit entry) and then calls the module's own decision
// function. Behind FEATURE_OWNER_APPROVALS (off: not found).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { ownerApprovalsEnabled } from "@/features/owner-approvals/flag";
import { decideOwnerApproval } from "@/features/owner-approvals/service";
import type { OwnerApprovalDecided } from "@/features/owner-approvals/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function decideApprovalAction(input: unknown): Promise<Result<OwnerApprovalDecided>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    if (!ownerApprovalsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => decideOwnerApproval({ tx, request }, session, input));
  });
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found") {
    revalidatePath("/staff/approvals", "layout");
    revalidatePath("/staff/students", "layout");
    revalidatePath("/staff/payroll", "layout");
    revalidatePath("/staff/commission", "layout");
    revalidatePath("/staff/promotions", "layout");
  }
  return result;
}
