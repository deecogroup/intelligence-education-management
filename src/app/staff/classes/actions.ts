"use server";

// Classes (issue #37): Server Actions for the class form. 0007 order: requireStaff, then the
// service (zod, authorize per branch on the re-read row, withTenant transaction, audit). A
// refusal is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { createClass, updateClass, type ClassSaved } from "@/features/classes/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createClassAction(input: unknown): Promise<Result<ClassSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => createClass({ tx, request }, session, input));
  });
}

export async function updateClassAction(input: unknown): Promise<Result<ClassSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateClass({ tx, request }, session, input));
  });
}
