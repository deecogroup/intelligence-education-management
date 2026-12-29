import "server-only";
import { connection } from "next/server";
import { headers } from "next/headers";
import { auditRequestFromHeaders } from "@/lib/audit";
import { auditForbidden } from "./deny";
import { authorize, isForbiddenError, type ForbiddenError, type PermissionAction, type PermissionContext, type PermissionResource, type PermissionTarget } from "./map";

/**
 * For pages (Server Components): runs authorize() and, on a denial, writes the
 * `permission.denied` audit entry (own transaction) and returns false so the page renders
 * <ForbiddenState />. With Cache Components the HTTP status of a streamed page is already
 * sent, so pages show the refusal; Route Handlers and Server Actions return 403 /
 * `auth.forbidden`. Data loading must not start before this returns true.
 *
 * Exactly one entry per refused visit (issue #70): with Partial Prefetching, Next renders a
 * page request twice, the response and an embedded runtime prefetch of the same page (a
 * runtime prerender with the same cookies and headers). React cache() does not span the two
 * renders, so the write waits for connection(), which never resolves in a prerender or a
 * prefetch: only the render that answers the real request writes the entry, and prefetching
 * a refused page (e.g. `<Link prefetch>`) writes none.
 */
export async function checkPageAccess(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
  branchId?: string | null,
  options: PermissionTarget = {},
): Promise<boolean> {
  try {
    authorize(ctx, action, resource, branchId, options);
    return true;
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditPageRefusal(e);
    return false;
  }
}

/**
 * Audits a refusal the page itself decided (a tenant setting that leaves the role out, after the permission map said yes):
 * the same single `permission.denied` entry per real visit as checkPageAccess() writes.
 */
export async function auditPageRefusal(err: ForbiddenError): Promise<void> {
  await connection();
  await auditForbidden(err, auditRequestFromHeaders(await headers()));
}
