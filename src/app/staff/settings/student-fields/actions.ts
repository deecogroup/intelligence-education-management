"use server";

// Settings > student fields (issue #172, ADR 0025, behind FEATURE_STUDENT_FIELDS; the screen is student-fields-view.tsx): the owner adds,
// changes, orders, removes and restores the center's own student fields. 0007 order: handleStaffAction, requireStaff,
// audit request, withTenant, service (which authorizes first: owner only, zod, audit). A refusal is `auth.forbidden`
// with a permission.denied audit entry. While the flag is off every action answers `not_found`.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import {
  archiveStudentField,
  createStudentField,
  listStudentFields,
  reorderStudentFields,
  restoreStudentField,
  updateStudentField,
  type StudentFieldDeps,
} from "@/features/student-fields/service";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import type { StudentFieldDefinition } from "@/features/student-fields/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import type { PermissionContext } from "@/lib/permissions";

const PATH = "/staff/settings/student-fields";

type Command<T> = (deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>;

async function run<T>(command: Command<T>, input: unknown): Promise<Result<T>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!studentFieldsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function createStudentFieldAction(input: unknown) {
  return run(createStudentField, input);
}
export async function updateStudentFieldAction(input: unknown) {
  return run(updateStudentField, input);
}
export async function reorderStudentFieldsAction(input: unknown) {
  return run(reorderStudentFields, input);
}
export async function archiveStudentFieldAction(input: unknown) {
  return run(archiveStudentField, input);
}
export async function restoreStudentFieldAction(input: unknown) {
  return run(restoreStudentField, input);
}

/** The settings list (owner only), for a screen that reloads it after a change. */
export async function listStudentFieldsAction(): Promise<Result<StudentFieldDefinition[]>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!studentFieldsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const fields = await withTenant(session.ctx, (tx) => listStudentFields({ tx, request }, session));
    return { ok: true as const, data: fields };
  });
}
