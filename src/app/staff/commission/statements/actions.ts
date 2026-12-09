"use server";

// Commission statements (issue #153): build, discard and approve. 0007 order: handleStaffAction ->
// requireStaff -> audit request -> withTenant -> service (which authorizes first, parses, writes the
// audit entry in the same transaction). A refusal is `auth.forbidden` with a permission.denied entry.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import {
  approveCommissionStatement,
  buildCommissionStatements,
  discardCommissionStatement,
  type BuiltStatement,
  type CommissionStatementSummary,
} from "@/features/commission-statements/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

const LIST = "/staff/commission/statements";
const APPROVALS = "/staff/commission/approvals";

export async function buildStatementsAction(input: unknown): Promise<Result<{ month: string; branchId: string; statements: BuiltStatement[] }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => buildCommissionStatements({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(LIST);
      revalidatePath(APPROVALS);
    }
    return result;
  });
}

export async function discardStatementAction(input: unknown): Promise<Result<{ releasedLineCount: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => discardCommissionStatement({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(LIST);
      revalidatePath(APPROVALS);
    }
    return result;
  });
}

export async function approveStatementAction(input: unknown): Promise<Result<CommissionStatementSummary>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => approveCommissionStatement({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(LIST);
      revalidatePath(APPROVALS);
      revalidatePath(`${LIST}/${result.data.id}`);
    }
    return result;
  });
}
