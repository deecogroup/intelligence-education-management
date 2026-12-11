// Who may see and change a teacher's pay rates (issue #141). The permission map (`teacher_pay`)
// says which roles may ever; the database checks the same again (app_can_read_pay, app_can_write_pay,
// the restricted_pay_* policies). A teacher reads their own rates only: `own` scope is decided by the
// row's owner (the teacher profile's linked login), never by `ownRows` (OWN_ROWS_FORBIDDEN).
import { authorize, can, permissionScope, type ForbiddenEntity, type PermissionAction, type PermissionContext } from "@/lib/permissions/map";

const entityOf = (branchId?: string | null, teacherId?: string): ForbiddenEntity =>
  teacherId ? { type: "teacher", id: teacherId } : branchId ? { type: "branch", id: branchId } : { type: "tenant", id: null };

/** Throws ForbiddenError (audited by the entry point) unless the role may do `action` on pay rates (at the branch). */
export function authorizePayRates(
  ctx: PermissionContext,
  action: PermissionAction,
  branchId?: string | null,
  target: { teacherId?: string; subjectUserId?: string | null } = {},
): void {
  authorize(ctx, action, "teacher_pay", branchId ?? null, {
    entity: entityOf(branchId, target.teacherId),
    ...(target.subjectUserId !== undefined ? { subjectUserId: target.subjectUserId } : {}),
  });
}

/** The branches of a teacher (home and taught at) where the caller may read pay: the ones the pay screen can show. */
export function payReadableBranches(ctx: PermissionContext, teacherBranchIds: readonly string[]): string[] {
  return [...new Set(teacherBranchIds)].filter((b) => can(ctx, "read", "teacher_pay", b));
}

/**
 * Whether the pay-rates button is shown for a teacher: the caller reads teacher pay at one of the
 * teacher's branches. A teacher login (`own` scope) never gets the office button; they have their own screen.
 */
export function canOpenPayRates(ctx: PermissionContext, teacherBranchIds: readonly string[]): boolean {
  if (permissionScope(ctx, "read", "teacher_pay") === "own") return false;
  return payReadableBranches(ctx, teacherBranchIds).length > 0;
}
