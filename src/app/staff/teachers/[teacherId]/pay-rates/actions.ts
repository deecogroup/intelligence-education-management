"use server";

// Teacher profile → Pay rates (issue #141): add, correct and delete a rate, and the preview. 0007 order:
// handleStaffAction → requireStaff → audit request → withTenant → service (which authorizes first: write
// roles, zod, audit). A refusal is `auth.forbidden` with a permission.denied audit entry.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { createPayRates, deletePayRate, previewPayRate, updatePayRate, type RatePreview, type RatesCreated } from "@/features/pay-rates/service";

const PATH = "/staff/teachers/[teacherId]/pay-rates";

export async function createPayRatesAction(input: unknown): Promise<Result<RatesCreated>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => createPayRates({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "page");
    return result;
  });
}

export async function updatePayRateAction(input: unknown): Promise<Result<{ rateId: string; version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => updatePayRate({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "page");
    return result;
  });
}

export async function deletePayRateAction(input: unknown): Promise<Result<{ rateId: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => deletePayRate({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "page");
    return result;
  });
}

/** The preview keeps nothing (a draft is rolled back), so nothing is revalidated. */
export async function previewPayRateAction(input: unknown): Promise<Result<RatePreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => previewPayRate({ tx, request }, session, input));
  });
}
