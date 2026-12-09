// Who may see and change a teacher's pay rates (issue #141). The permission map (`teacher_pay`)
// says which roles may ever; the database checks the same again (app_can_read_pay, app_can_write_pay,
// the restricted_pay_* policies). A teacher reads their own rates only: `own` scope is decided by the
// row's owner (the teacher profile's linked login), never by `ownRows` (OWN_ROWS_FORBIDDEN).
import { authorize, type ForbiddenEntity, type PermissionAction, type PermissionContext } from "@/lib/permissions/map";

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
