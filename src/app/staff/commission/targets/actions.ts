"use server";

// Monthly sales targets (issue #150): set and clear. 0007 order: handleStaffAction -> requireStaff ->
// audit request -> withTenant -> service (which authorizes first, parses, writes the audit entry in
// the same transaction). A refusal is `auth.forbidden` with a permission.denied entry.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { clearSalesTarget, setSalesTarget } from "@/features/sales-targets/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

const PAGE = "/staff/commission/targets";

export async function setSalesTargetAction(input: unknown): Promise<Result<{ id: string; version: number; created: boolean }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => setSalesTarget({ tx, request }, session, input));
    if (result.ok) revalidatePath(PAGE);
    return result;
  });
}

export async function clearSalesTargetAction(input: unknown): Promise<Result<{ cleared: boolean }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => clearSalesTarget({ tx, request }, session, input));
    if (result.ok) revalidatePath(PAGE);
    return result;
  });
}
