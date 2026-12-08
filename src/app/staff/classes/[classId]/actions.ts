"use server";

// Class roster (issue #39): Server Actions of the roster tab. 0007 order: requireStaff, then the
// service (zod, authorize on the re-read class, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import {
  addStudentsToClass,
  listRosterCandidates,
  removeStudentFromClass,
  type RosterCandidate,
  type StudentsAdded,
} from "@/features/classes/roster";
import { relinkLessonsOfClass } from "@/features/classes/lessons";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function searchRosterCandidatesAction(input: unknown): Promise<Result<{ candidates: RosterCandidate[]; more: boolean }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return withTenant(session.ctx, (tx) => listRosterCandidates(tx, session, input));
  });
}

export async function addStudentsToClassAction(input: unknown): Promise<Result<StudentsAdded>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => addStudentsToClass({ tx, request }, session, input));
  });
}

export async function removeStudentFromClassAction(input: unknown): Promise<Result<{ leftOn: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => removeStudentFromClass({ tx, request }, session, input));
  });
}

/** Issue #99 AC2: link the class's untaught sessions to the syllabus lessons again. */
export async function relinkClassLessonsAction(input: unknown): Promise<Result<{ updated: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => relinkLessonsOfClass({ tx, request }, session, input));
  });
}
