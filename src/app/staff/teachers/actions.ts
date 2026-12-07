"use server";

// Teacher profiles (issue #36): Server Actions for the teacher form. 0007 order: requireStaff,
// then the service (zod, authorize per branch, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { createTeacher, updateTeacher } from "@/features/teachers/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createTeacherAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => createTeacher({ tx, request }, session, input));
  });
}

export async function updateTeacherAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateTeacher({ tx, request }, session, input));
  });
}
