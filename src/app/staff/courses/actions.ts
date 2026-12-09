"use server";

// Course catalogue (issue #29) and syllabus editor (#90): Server Actions. 0007 order: requireStaff,
// then the service (zod, authorize per branch, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { createCourse, updateCourse } from "@/features/courses/service";
import { deleteRenewalRule, saveRenewalRule } from "@/features/renewals/rules";
import { syncRenewalsNow } from "@/features/renewals/sync";
import { saveSyllabus } from "@/features/syllabus/service";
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

export async function saveSyllabusAction(input: unknown): Promise<Result<{ version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => saveSyllabus({ tx, request }, session, input));
  });
}

/**
 * Renewal rule of a course (#127 AC1): one row per branch, in one transaction. After a successful
 * save the sync runs in a separate transaction so enrolments that already reached the new rule
 * appear in the renewal list at once; its failure does not undo the rule.
 */
export async function saveRenewalRuleAction(input: unknown): Promise<Result<{ versions: Record<string, number> }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => saveRenewalRule({ tx, request }, session, input));
    if (result.ok) {
      try {
        await withTenant(session.ctx, (tx) => syncRenewalsNow({ tx, request }, session));
      } catch (e) {
        // The daily job picks the enrolments up; the rule stays saved. Class name only is logged.
        console.error("renewal sync after rule save failed", e instanceof Error ? e.constructor.name : typeof e);
      }
    }
    return result;
  });
}

export async function deleteRenewalRuleAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => deleteRenewalRule({ tx, request }, session, input));
  });
}
