"use server";

// Class roster (issue #39): Server Actions of the roster tab. 0007 order: requireStaff, then the
// service (zod, authorize on the re-read class, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import {
  addStudentsToClass,
  listRosterCandidates,
  previewRosterClashes,
  removeStudentFromClass,
  type RosterCandidate,
  type RosterClashPreview,
  type StudentsAdded,
} from "@/features/classes/roster";
import { listMoveTargets, moveStudentToClass, previewStudentMove, type MovePreview, type MoveTarget, type StudentMoved } from "@/features/classes/move";
import { studentMoveEnabled } from "@/features/classes/move-flag";
import { relinkLessonsOfClass } from "@/features/classes/lessons";
import { addSession, cancelSession, moveSession, previewSessionChange, type SessionChangePreview, type SessionChangeSaved, type SessionRef } from "@/features/classes/session-changes";
import { sessionChangesEnabled } from "@/features/classes/session-changes-flag";
import { closureReplanEnabled } from "@/features/holidays/flag";
import { clearSessionFlag } from "@/features/holidays/replan";
import { nextLevelEnabled } from "@/features/next-level/flag";
import { confirmMoreNextLevelStudents, confirmNextLevel, previewNextLevel } from "@/features/next-level/service";
import type { NextLevelConfirmed, NextLevelMoreConfirmed } from "@/features/next-level/types";
import type { ClassClashPreview } from "@/features/clashes/types";
import { waitingListsEnabled } from "@/features/waiting-list/flag";
import {
  addToWaitingList,
  confirmClassOpening,
  searchWaitingCandidates,
  setWaitingOffer,
  withdrawFromWaitingList,
  type ClassOpened,
} from "@/features/waiting-list/service";
import type { WaitingAdded, WaitingCandidate } from "@/features/waiting-list/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function searchRosterCandidatesAction(input: unknown): Promise<Result<{ candidates: RosterCandidate[]; more: boolean }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return withTenant(session.ctx, (tx) => listRosterCandidates(tx, session, input));
  });
}

/** The add dialog's clash check (read only, #604): what the add would find for the chosen students. */
export async function previewRosterClashesAction(input: unknown): Promise<Result<RosterClashPreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return withTenant(session.ctx, (tx) => previewRosterClashes(tx, session, input));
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

// Moving a student to another class of the same course (issue #144). Behind FEATURE_STUDENT_MOVE
// (off: not found). After a save the class detail and the list are revalidated.

/** The dialog's target list (read only). */
export async function listMoveTargetsAction(
  input: unknown,
): Promise<Result<{ targets: MoveTarget[]; defaultMovedOn: string; movedOnMin: string; movedOnMax: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!studentMoveEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => listMoveTargets(tx, session, input));
  });
}

/** The dialog's preview: the same checks as the save, nothing written. */
export async function previewStudentMoveAction(input: unknown): Promise<Result<MovePreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!studentMoveEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewStudentMove(tx, session, input));
  });
}

export async function moveStudentToClassAction(input: unknown): Promise<Result<StudentMoved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!studentMoveEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => moveStudentToClass({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/classes", "page");
    }
    return result;
  });
}

// Waiting list of a planned class and the class opening (issue #145). Behind FEATURE_WAITING_LISTS
// (off: not found). After a save the class detail and the list are revalidated, so the page shows
// the change without a client refresh.

/** The add dialog's search (read only). */
export async function searchWaitingCandidatesAction(input: unknown): Promise<Result<{ candidates: WaitingCandidate[]; more: boolean }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!waitingListsEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => searchWaitingCandidates(tx, session, input));
  });
}

export async function addToWaitingListAction(input: unknown): Promise<Result<WaitingAdded>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!waitingListsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => addToWaitingList({ tx, request }, session, input));
    if (result.ok) revalidatePath(CLASS_PAGE, "page");
    return result;
  });
}

export async function withdrawFromWaitingListAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!waitingListsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => withdrawFromWaitingList({ tx, request }, session, input));
    if (result.ok) revalidatePath(CLASS_PAGE, "page");
    return result;
  });
}

export async function setWaitingOfferAction(input: unknown): Promise<Result<{ changed: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!waitingListsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => setWaitingOffer({ tx, request }, session, input));
    if (result.ok) revalidatePath(CLASS_PAGE, "page");
    return result;
  });
}

/** "Xác nhận mở lớp": start date, teacher and room; the sessions are generated and the chosen entries offered. */
export async function confirmClassOpeningAction(input: unknown): Promise<Result<ClassOpened>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!waitingListsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => confirmClassOpening({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/classes", "page");
      revalidatePath("/staff/schedule", "page");
    }
    return result;
  });
}

// Next-level proposal (issue #146). Behind FEATURE_NEXT_LEVEL (effective with FEATURE_WAITING_LISTS; off:
// not found). After a save the class page and the list are revalidated.

/** The proposal form's clash check (read only; the form calls it, debounced). */
export async function previewNextLevelAction(input: unknown): Promise<Result<ClassClashPreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!nextLevelEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewNextLevel(tx, session, input));
  });
}

/** "Xác nhận đề xuất": the next-level class, its waiting list and the early renewals (owner, branch manager). */
export async function confirmNextLevelAction(input: unknown): Promise<Result<NextLevelConfirmed>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!nextLevelEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => confirmNextLevel({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/classes", "page");
      revalidatePath("/staff/schedule", "page");
      revalidatePath("/staff/renewals", "page");
    }
    return result;
  });
}

/** "Xác nhận thêm học viên": more students for the confirmed next-level class. */
export async function confirmMoreNextLevelStudentsAction(input: unknown): Promise<Result<NextLevelMoreConfirmed>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!nextLevelEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => confirmMoreNextLevelStudents({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/renewals", "page");
    }
    return result;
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

// One-off session changes (issue #101). Behind FEATURE_SESSION_CHANGES (off: not found, as if the
// action did not exist). After a save the class detail is revalidated, so the page shows the
// change without a client refresh.
const CLASS_PAGE = "/staff/classes/[classId]";

/** The editor's clash check (read only; the editor calls it, debounced). */
export async function previewSessionChangeAction(input: unknown): Promise<Result<SessionChangePreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!sessionChangesEnabled()) return fail("not_found");
    return withTenant(session.ctx, (tx) => previewSessionChange(tx, session, input));
  });
}

export async function moveSessionAction(input: unknown): Promise<Result<SessionChangeSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!sessionChangesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => moveSession({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/schedule", "page");
    }
    return result;
  });
}

export async function cancelSessionAction(input: unknown): Promise<Result<SessionChangeSaved & { replacement: SessionRef | null }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!sessionChangesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => cancelSession({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/schedule", "page");
    }
    return result;
  });
}

export async function addSessionAction(input: unknown): Promise<Result<SessionChangeSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!sessionChangesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => addSession({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/schedule", "page");
    }
    return result;
  });
}

/** Issue #102 AC3: "Đã xử lý" on a session a closure re-plan flagged (re-checked; a teacher or student clash needs an override). */
export async function clearSessionFlagAction(input: unknown): Promise<Result<{ id: string; version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!closureReplanEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => clearSessionFlag({ tx, request }, session, input));
    if (result.ok) {
      revalidatePath(CLASS_PAGE, "page");
      revalidatePath("/staff/classes", "page");
    }
    return result;
  });
}
