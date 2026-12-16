"use server";

// Gifts on an enrolment (issue #148 AC3): record, mark given, remove. 0007 order: requireStaff, then the
// service (permission check, zod, audit) in one withTenant transaction. A refusal is `auth.forbidden`
// with a permission.denied audit entry. Behind FEATURE_VOUCHERS (off: not found). A successful write
// revalidates the enrolment pages, so Next renders the open page again inside the action response.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { markGiftGiven, recordGift, removeGift, type GiftDeps } from "@/features/vouchers/gifts";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

async function run<T>(command: (deps: GiftDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>, input: unknown): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    if (!vouchersEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found") revalidatePath("/staff/students", "layout");
  return result;
}

export async function recordGiftAction(input: unknown): Promise<Result<{ giftId: string }>> {
  return run(recordGift, input);
}

export async function markGiftGivenAction(input: unknown): Promise<Result<{ giftId: string }>> {
  return run(markGiftGiven, input);
}

export async function removeGiftAction(input: unknown): Promise<Result<{ giftId: string }>> {
  return run(removeGift, input);
}
