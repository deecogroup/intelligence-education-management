"use server";

// Manual discounts (issue #147): propose, decide, withdraw. 0007 order: handleStaffAction -> requireStaff -> flag ->
// audit request -> withTenant -> service (which authorizes first, then zod, then audits). A refusal is
// `auth.forbidden` with a permission.denied audit entry. Behind FEATURE_MANUAL_DISCOUNTS (off: not found).
// A successful write revalidates the enrolment pages and the approvals list.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { manualDiscountsEnabled } from "@/features/manual-discounts/flag";
import { decideDiscount, proposeDiscount, withdrawDiscount, type DiscountDeps } from "@/features/manual-discounts/service";
import type { DiscountRequestStatus } from "@/features/manual-discounts/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

async function run<T>(command: (deps: DiscountDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>, input: unknown): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    if (!manualDiscountsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found") {
    revalidatePath("/staff/students", "layout");
    revalidatePath("/staff/approvals");
  }
  return result;
}

export async function proposeDiscountAction(input: unknown): Promise<Result<{ id: string }>> {
  return run(proposeDiscount, input);
}

export async function decideDiscountAction(input: unknown): Promise<Result<{ status: DiscountRequestStatus; priceRevision: number | null; agreedPriceVnd: number | null }>> {
  return run(decideDiscount, input);
}

export async function withdrawDiscountAction(input: unknown): Promise<Result<void>> {
  return run(withdrawDiscount, input);
}
