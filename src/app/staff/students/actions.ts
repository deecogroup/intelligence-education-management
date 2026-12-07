"use server";

// Student form, parents and consent (issue #33): Server Actions. 0007 order: requireStaff, then
// the service (zod, authorize on the re-read row, one withTenant transaction, audit). A refusal
// is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import {
  addGuardian,
  createStudent,
  recordConsent,
  removeGuardian,
  updateGuardian,
  updateGuardianLink,
  updateStudent,
  type StudentDeps,
} from "@/features/students/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions";
import { handleStaffAction } from "@/lib/permissions";

type Command<T> = (deps: StudentDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>;

async function run<T>(command: Command<T>, input: unknown): Promise<Result<T>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
}

export async function createStudentAction(input: unknown) {
  return run(createStudent, input);
}
export async function updateStudentAction(input: unknown) {
  return run(updateStudent, input);
}
export async function addGuardianAction(input: unknown) {
  return run(addGuardian, input);
}
export async function removeGuardianAction(input: unknown) {
  return run(removeGuardian, input);
}
export async function updateGuardianLinkAction(input: unknown) {
  return run(updateGuardianLink, input);
}
export async function updateGuardianAction(input: unknown) {
  return run(updateGuardian, input);
}
export async function recordConsentAction(input: unknown) {
  return run(recordConsent, input);
}
