"use server";

// Settings → Commission rules (issue #151): add, end and delete a rule, and the preview. 0007 order:
// handleStaffAction → requireStaff → audit request → withTenant → service (which authorizes first:
// owner writes, setting for sales reads, zod, audit). A refusal is `auth.forbidden` with a
// permission.denied audit entry.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import {
  createCommissionRules,
  deleteCommissionRule,
  endCommissionRule,
  previewCommission,
  type PreviewLine,
  type RulesCreated,
} from "@/features/commission-rules/service";

const PATH = "/staff/settings/commission-rules";

export async function createCommissionRulesAction(input: unknown): Promise<Result<RulesCreated>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => createCommissionRules({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function endCommissionRuleAction(input: unknown): Promise<Result<{ ruleId: string; version: number; toMonth: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => endCommissionRule({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function deleteCommissionRuleAction(input: unknown): Promise<Result<{ ruleId: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => deleteCommissionRule({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

/** The preview writes nothing that is kept (a draft is rolled back), so nothing is revalidated. */
export async function previewCommissionAction(input: unknown): Promise<Result<{ lines: PreviewLine[] }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => previewCommission({ tx, request }, session, input));
  });
}
