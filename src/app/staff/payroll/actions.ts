"use server";

// Payroll (issue #142, #143): open, move, approve, delete and calculate a period; add and remove adjustments; approve statements. 0007 order: handleStaffAction -> requireStaff ->
// audit request -> withTenant -> service (which authorizes first, parses, writes the audit entries in the same
// transaction). A refusal is `auth.forbidden` with a permission.denied entry.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import type { PayrollPeriodStatus } from "@/db";
import { addPayAdjustment, approvePayStatements, removePayAdjustment, type AdjustmentAdded, type AdjustmentRemoved, type ApprovedPart } from "@/features/payroll/review";
import { calculatePayrollPeriod, createPayrollPeriod, deletePayrollPeriod, setPayrollPeriodStatus, type PayrollCalculation } from "@/features/payroll/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

const PATH = "/staff/payroll";

export async function createPeriodAction(input: unknown): Promise<Result<{ periodId: string; version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => createPayrollPeriod({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}

export async function setPeriodStatusAction(input: unknown): Promise<Result<{ periodId: string; version: number; status: PayrollPeriodStatus }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => setPayrollPeriodStatus({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}

export async function deletePeriodAction(input: unknown): Promise<Result<{ periodId: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => deletePayrollPeriod({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}

export async function calculatePeriodAction(input: unknown): Promise<Result<PayrollCalculation>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => calculatePayrollPeriod({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}

export async function addAdjustmentAction(input: unknown): Promise<Result<AdjustmentAdded>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => addPayAdjustment({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}

export async function removeAdjustmentAction(input: unknown): Promise<Result<AdjustmentRemoved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => removePayAdjustment({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}

export async function approveStatementsAction(input: unknown): Promise<Result<{ approved: ApprovedPart[] }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => approvePayStatements({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH, "layout");
    return result;
  });
}
