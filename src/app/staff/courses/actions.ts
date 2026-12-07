"use server";

// Course catalogue (issue #29): Server Actions for the course form. 0007 order: requireStaff,
// then the service (zod, authorize per branch, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { createCourse, updateCourse } from "@/features/courses/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createCourseAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => createCourse({ tx, request }, session, input));
  });
}

export async function updateCourseAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateCourse({ tx, request }, session, input));
  });
}
