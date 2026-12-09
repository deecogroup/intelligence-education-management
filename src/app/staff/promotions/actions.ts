"use server";

// Promotions (issue #110): create, edit, activate, withdraw and delete. 0007 order: handleStaffAction ->
// requireStaff -> audit request -> withTenant -> service (which authorizes first, then zod, then audits).
// A refusal is `auth.forbidden` with a permission.denied audit entry.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { activatePromotion, createPromotion, deletePromotion, updatePromotion, withdrawPromotion, type PromotionSaved } from "@/features/promotions/service";

const PATH = "/staff/promotions";

async function run<T>(fn: (deps: { tx: Parameters<Parameters<typeof withTenant>[1]>[0]; request: ReturnType<typeof auditRequestFromHeaders> }, session: Awaited<ReturnType<typeof requireStaff>>) => Promise<Result<T>>): Promise<Result<T>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => fn({ tx, request }, session));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function createPromotionAction(input: unknown): Promise<Result<PromotionSaved>> {
  return run((deps, session) => createPromotion(deps, session, input));
}

export async function updatePromotionAction(input: unknown): Promise<Result<PromotionSaved>> {
  return run((deps, session) => updatePromotion(deps, session, input));
}

export async function activatePromotionAction(input: unknown): Promise<Result<PromotionSaved>> {
  return run((deps, session) => activatePromotion(deps, session, input));
}

export async function withdrawPromotionAction(input: unknown): Promise<Result<PromotionSaved>> {
  return run((deps, session) => withdrawPromotion(deps, session, input));
}

export async function deletePromotionAction(input: unknown): Promise<Result<{ promotionId: string }>> {
  return run((deps, session) => deletePromotion(deps, session, input));
}
