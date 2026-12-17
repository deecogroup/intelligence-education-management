"use server";

// Merging duplicate records (issue #171): merge two students, merge two parents. The side-by-side view is
// loaded by the merge page itself. 0007 order: handleStaffAction -> requireStaff -> flag -> audit request ->
// withTenant -> service (which authorizes first, then zod, then audits). A refusal is `auth.forbidden` with a
// permission.denied audit entry. Behind FEATURE_RECORD_MERGE (off: not found). A merge revalidates the profiles.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { recordMergeEnabled } from "@/features/record-merge/flag";
import { mergeGuardians, mergeStudents, type MergeDeps } from "@/features/record-merge/service";
import type { GuardianMergeResult, StudentMergeResult } from "@/features/record-merge/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

async function run<T>(command: (deps: MergeDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>, input: unknown): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    if (!recordMergeEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "record_merge.already_merged" || result.error.code === "record_merge.record_merged") {
    revalidatePath("/staff/students", "layout");
  }
  return result;
}

export async function mergeStudentsAction(input: unknown): Promise<Result<StudentMergeResult>> {
  return run(mergeStudents, input);
}

export async function mergeGuardiansAction(input: unknown): Promise<Result<GuardianMergeResult>> {
  return run(mergeGuardians, input);
}
