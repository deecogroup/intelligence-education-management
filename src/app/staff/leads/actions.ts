"use server";

// Lead pipeline (issue #108): Server Actions. 0007 order: requireStaff, then the service (zod,
// authorize on the re-read row, one withTenant transaction, audit). A refusal is `auth.forbidden`
// with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { assignLead, createLead, moveLead, type LeadDeps } from "@/features/leads/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

type Command<T> = (deps: LeadDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>;

async function run<T>(command: Command<T>, input: unknown): Promise<Result<T>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
}

/** AC1: add a lead (student, parent and the first pipeline row). */
export async function createLeadAction(input: unknown) {
  return run(createLead, input);
}

/** AC3: move a lead to another stage (a reason is required for "lost"). */
export async function moveLeadAction(input: unknown) {
  return run(moveLead, input);
}

/** #109: give a lead to a salesperson, unassign it, share it out in turn, or (sales) take it. */
export async function assignLeadAction(input: unknown) {
  return run(assignLead, input);
}
