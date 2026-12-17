"use server";

// Referrals (issue #149): search a referrer, record, change the guardian, remove. 0007 order: handleStaffAction ->
// requireStaff -> audit request -> withTenant -> service (which authorizes first, then zod, then audits). A refusal
// is `auth.forbidden` with a permission.denied audit entry. Behind FEATURE_REFERRALS (off: not found).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { referralsEnabled } from "@/features/referrals/flag";
import { changeReferringGuardian, recordReferral, removeReferral, searchReferrers, type ReferralDeps } from "@/features/referrals/service";
import type { ReferrerOption } from "@/features/referrals/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

async function run<T>(command: (deps: ReferralDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>, input: unknown, write: boolean): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    if (!referralsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  if (write && (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found")) {
    revalidatePath("/staff/students", "layout");
    revalidatePath("/staff/promotions/referrals");
  }
  return result;
}

export async function searchReferrersAction(input: unknown): Promise<Result<ReferrerOption[]>> {
  return run(searchReferrers, input, false);
}

export async function recordReferralAction(input: unknown): Promise<Result<{ id: string }>> {
  return run(recordReferral, input, true);
}

export async function changeReferringGuardianAction(input: unknown): Promise<Result<{ id: string; version: number }>> {
  return run(changeReferringGuardian, input, true);
}

export async function removeReferralAction(input: unknown): Promise<Result<{ id: string }>> {
  return run(removeReferral, input, true);
}
