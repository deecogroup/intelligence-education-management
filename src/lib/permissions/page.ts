import "server-only";
import { headers } from "next/headers";
import { auditRequestFromHeaders } from "@/lib/audit";
import { auditForbidden } from "./deny";
import { authorize, isForbiddenError, type PermissionAction, type PermissionContext, type PermissionResource } from "./map";

/**
 * For pages (Server Components): runs authorize() and, on a denial, writes the
 * `permission.denied` audit entry (own transaction) and returns false so the page renders
 * <ForbiddenState />. With Cache Components the HTTP status of a streamed page is already
 * sent, so pages show the refusal; Route Handlers and Server Actions return 403 /
 * `auth.forbidden`. Data loading must not start before this returns true.
 */
export async function checkPageAccess(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
  branchId?: string | null,
): Promise<boolean> {
  try {
    authorize(ctx, action, resource, branchId);
    return true;
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return false;
  }
}
