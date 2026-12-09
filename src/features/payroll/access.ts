// Who may see and change payroll periods and statements (issue #142). The permission map (`teacher_pay`) says
// which roles may ever; the database checks the same again (app_can_read_pay, app_can_write_pay,
// app_can_write_payroll_period, the restricted_pay_* policies and app_pay_build_statements). Teachers never reach
// these staff screens: `own` scope without a row owner is refused (OWN_ROWS_FORBIDDEN); their view is #143's.
import { authorize, type ForbiddenEntity, type PermissionAction, type PermissionContext } from "@/lib/permissions/map";

const entityOf = (branchId?: string | null, teacherId?: string): ForbiddenEntity =>
  teacherId ? { type: "teacher", id: teacherId } : branchId ? { type: "branch", id: branchId } : { type: "tenant", id: null };

/** Throws ForbiddenError (audited by the entry point) unless the role may do `action` on pay (at the branch). */
export function authorizePayroll(ctx: PermissionContext, action: PermissionAction, branchId?: string | null, teacherId?: string): void {
  authorize(ctx, action, "teacher_pay", branchId ?? null, { entity: entityOf(branchId, teacherId) });
}

/**
 * A teacher's own pay (#143): `own` scope decided by the row's owner, the caller (`subjectUserId`), never by "own
 * rows" (OWN_ROWS_FORBIDDEN). Which teacher profile that login is, and that only approved statements are shown, is
 * decided by the database (app_my_pay_statements and app_my_pay_statement_lines).
 */
export function authorizeOwnPay(ctx: PermissionContext): void {
  authorize(ctx, "read", "teacher_pay", null, { subjectUserId: ctx.userId, entity: { type: "tenant", id: null } });
}
