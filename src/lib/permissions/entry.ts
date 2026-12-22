import "server-only";
import { headers } from "next/headers";
import { auditRequestFromHeaders } from "@/lib/audit";
import { UnauthenticatedError } from "@/lib/auth";
import { errorResponse, type AppError } from "@/lib/errors";
import { isMergedRecordRefusal, mergedRecordFailure } from "@/lib/sql/merged-record";
import { metrics } from "@/lib/observability/metrics";
import { routePattern } from "@/lib/observability/routes";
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
  const start = performance.now();
  // Latency histogram (issue #183): the label is a route template or "other", never the URL.
  const record = (status: number) =>
    metrics().observeRequest(routePattern(new URL(request.url).pathname), request.method, status, (performance.now() - start) / 1000);
  try {
    const res = await fn();
    record(res.status);
    return res;
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      const res = errorResponse("auth.unauthenticated");
      record(res.status);
      return res;
    }
    if (isForbiddenError(e)) {
      const res = await forbiddenResponse(e, auditRequestFromHeaders(request.headers));
      record(res.status);
      return res;
    }
    // A write that named a record merged in the meantime (migration 0159): 409, the transaction is gone.
    if (isMergedRecordRefusal(e)) {
      const res = errorResponse("record_merge.record_merged");
      record(res.status);
      return res;
    }
    record(500);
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
    // A write that named a record merged in the meantime (migration 0159): the transaction rolled back.
    const merged = mergedRecordFailure(e);
    if (merged) return merged;
    throw e;
  }
}
