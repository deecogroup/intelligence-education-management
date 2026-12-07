import "server-only";
import { headers } from "next/headers";
import { auditRequestFromHeaders } from "@/lib/audit";
import { UnauthenticatedError } from "@/lib/auth";
import { errorResponse, type AppError } from "@/lib/errors";
import { forbiddenResponse, forbiddenResult } from "./deny";
import { isForbiddenError } from "./map";

/**
 * Wraps a Route Handler body (0007 entry point): UnauthenticatedError from
 * requireStaffRoute() becomes 401, ForbiddenError from authorize() becomes 403 with a
 * `permission.denied` audit entry in its own transaction. Anything else is a bug and is
 * rethrown (Next.js answers 500).
 *
 * ```ts
 * export function POST(request: Request) {
 *   return handleStaffRoute(request, async () => {
 *     const session = await requireStaffRoute();
 *     authorize(session, "write", "import", branchId);
 *     ...
 *   });
 * }
 * ```
 */
export async function handleStaffRoute(request: Request, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UnauthenticatedError) return errorResponse("auth.unauthenticated");
    if (isForbiddenError(e)) return forbiddenResponse(e, auditRequestFromHeaders(request.headers));
    throw e;
  }
}

/**
 * Wraps a Server Action body: ForbiddenError becomes the `auth.forbidden` Result with a
 * `permission.denied` audit entry in its own transaction. Call requireStaff() inside `fn`
 * (it redirects to /login without a session, which is right for our own forms).
 */
export async function handleStaffAction<T>(
  fn: () => Promise<T>,
): Promise<T | { ok: false; error: AppError }> {
  try {
    return await fn();
  } catch (e) {
    if (isForbiddenError(e)) return forbiddenResult(e, auditRequestFromHeaders(await headers()));
    throw e;
  }
}
