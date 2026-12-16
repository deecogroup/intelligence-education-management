"use server";

// Vouchers (issue #148): create one or many codes, withdraw, delete. 0007 order: handleStaffAction ->
// requireStaff -> audit request -> withTenant -> service (which authorizes first, then zod, then audits).
// A refusal is `auth.forbidden` with a permission.denied audit entry. Behind FEATURE_VOUCHERS (off: not found).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { createVouchers, deleteVoucher, withdrawVoucher, type VoucherDeps, type VouchersCreated } from "@/features/vouchers/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

const PATH = "/staff/promotions/vouchers";

async function run<T>(command: (deps: VoucherDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>, input: unknown): Promise<Result<T>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!vouchersEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function createVouchersAction(input: unknown): Promise<Result<VouchersCreated>> {
  return run(createVouchers, input);
}

export async function withdrawVoucherAction(input: unknown): Promise<Result<{ voucherId: string; version: number }>> {
  return run(withdrawVoucher, input);
}

export async function deleteVoucherAction(input: unknown): Promise<Result<{ voucherId: string }>> {
  return run(deleteVoucher, input);
}
