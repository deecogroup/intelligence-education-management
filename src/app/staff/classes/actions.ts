"use server";

// Classes (issue #37): Server Actions for the class form. 0007 order: requireStaff, then the
// service (zod, authorize per branch on the re-read row, withTenant transaction, audit). A
// refusal is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { createClass, previewClassClashes, updateClass, type ClassSaved } from "@/features/classes/service";
import type { ClassClashPreview } from "@/features/clashes/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { waitingListsEnabled } from "@/features/waiting-list/flag";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createClassAction(input: unknown): Promise<Result<ClassSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    // "Xếp lịch sau" (#145) is behind FEATURE_WAITING_LISTS (off: not found, as if the option did not exist).
    if (!waitingListsEnabled() && typeof input === "object" && input !== null && "scheduleLater" in input && input.scheduleLater === true) return fail("not_found");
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

/** Issue #100 AC2: the clashes the class form would save with (read only; the form calls it, debounced). */
export async function previewClassClashesAction(input: unknown): Promise<Result<ClassClashPreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return withTenant(session.ctx, (tx) => previewClassClashes(tx, session, input));
  });
}
