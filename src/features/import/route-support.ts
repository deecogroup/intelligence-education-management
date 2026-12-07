import "server-only";
import { z } from "zod";
import { withTenant, type Tx } from "@/db";
import { isSameOriginRequest, type StaffContext, type StaffSession } from "@/lib/auth";
import { errorResponse as appErrorResponse } from "@/lib/errors";
import { authorize } from "@/lib/permissions";
import { importDeps } from "./runtime";
import type { ImportDeps } from "./service";

// Shared part of the import job Route Handlers (0007 entry point order). Each handler runs
// inside handleStaffRoute(), checks the feature flag and calls requireStaffRoute() itself
// (401), then hands the session here: same-origin check for writes, role check (403,
// audited), uuid job id, then one withTenant transaction. The service re-checks role × the
// job's stored branch with authorize() (ForbiddenError, 403 and audited by handleStaffRoute).

const STATUS_ERRORS: Record<number, string> = {
  400: "badRequest",
  404: "notFound",
  409: "conflict",
  422: "invalid",
};

export function errorResponse(status: number, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: STATUS_ERRORS[status] ?? "internal", ...extra }, { status });
}

export async function importJobRoute(
  request: Request,
  session: StaffSession,
  jobId: string,
  opts: { mutating: boolean },
  fn: (deps: ImportDeps, ctx: StaffContext, tx: Tx) => Promise<Response>,
): Promise<Response> {
  // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
  if (opts.mutating && !isSameOriginRequest(request.headers)) return appErrorResponse("auth.forbidden");
  // Roles that never import get 403 before the lookup (row-level security would answer 404).
  authorize(session, opts.mutating ? "write" : "read", "import", undefined, { entity: { type: "import_job" } });
  if (!z.uuid().safeParse(jobId).success) return errorResponse(404);
  const ctx = session.ctx;
  return withTenant(ctx, (tx) => fn(importDeps(tx, request.headers), ctx, tx));
}

/** Answers a failed service result with its status, and the reason when there is one. */
export function failure(result: { status: number; reason?: string }): Response {
  return errorResponse(result.status, result.reason ? { reason: result.reason } : {});
}
