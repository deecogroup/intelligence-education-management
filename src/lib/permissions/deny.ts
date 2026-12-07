import "server-only";
import { auditPermissionDenied, type AuditRequest } from "@/lib/audit";
import { errorResponse, fail, type AppError } from "@/lib/errors";
import type { ForbiddenError } from "./map";

// Turning a ForbiddenError into the answer (issue #6, review of #52): the denial is written to
// the audit log with auditPermissionDenied() in its OWN transaction (no tx argument), so the
// entry is kept although the request fails and any transaction around authorize() rolls back.

/**
 * Writes `permission.denied` for `err`. Never throws: if the audit write fails the request is
 * still refused, and only the permission key and the error class are logged (no ids, no
 * personal data).
 */
export async function auditForbidden(err: ForbiddenError, request: AuditRequest): Promise<void> {
  try {
    const { tenantId, userId, role, branchIds } = err.ctx;
    await auditPermissionDenied({ tenantId, userId, role, branchIds: [...branchIds] }, {
      permission: err.permission,
      entityType: err.entity.type,
      entityId: err.entity.id ?? null,
      branchId: err.branchId,
      request,
    });
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "audit write failed for permission denial",
        permission: err.permission,
        tenantId: err.ctx.tenantId,
        userId: err.ctx.userId,
        error: e instanceof Error ? e.name : "unknown",
      }),
    );
  }
}

/** Route Handlers: audit, then `403 { error: { code: "auth.forbidden" } }`. */
export async function forbiddenResponse(err: ForbiddenError, request: AuditRequest): Promise<Response> {
  await auditForbidden(err, request);
  return errorResponse("auth.forbidden");
}

/** Server Actions: audit, then the `auth.forbidden` Result (0007). */
export async function forbiddenResult(
  err: ForbiddenError,
  request: AuditRequest,
): Promise<{ ok: false; error: AppError }> {
  await auditForbidden(err, request);
  return fail("auth.forbidden");
}
