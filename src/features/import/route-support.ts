import "server-only";
import { z } from "zod";
import { withTenant, type Tx } from "@/db";
import { getSession, isSameOriginRequest } from "@/lib/auth";
import type { StaffContext } from "./access";
import { importDeps, importWizardEnabled } from "./runtime";
import type { ImportDeps } from "./service";

// Shared start of every import Route Handler (0007 entry point order): feature flag, origin
// check for writes, signed-in staff, uuid job id, then one withTenant transaction.

const STATUS_ERRORS: Record<number, string> = {
  400: "badRequest",
  403: "forbidden",
  404: "notFound",
  409: "conflict",
  422: "invalid",
};

export function errorResponse(status: number, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: STATUS_ERRORS[status] ?? "internal", ...extra }, { status });
}

export async function importRoute(
  request: Request,
  jobId: string,
  opts: { mutating: boolean },
  fn: (deps: ImportDeps, ctx: StaffContext, tx: Tx) => Promise<Response>,
): Promise<Response> {
  if (!importWizardEnabled()) return new Response(null, { status: 404 });
  if (opts.mutating && !isSameOriginRequest(request.headers)) return errorResponse(403);
  const session = await getSession();
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (!z.uuid().safeParse(jobId).success) return errorResponse(404);
  const ctx = session.ctx;
  return withTenant(ctx, (tx) => fn(importDeps(tx, request.headers), ctx, tx));
}

/** Answers a failed service result with its status, and the reason when there is one. */
export function failure(result: { status: number; reason?: string }): Response {
  return errorResponse(result.status, result.reason ? { reason: result.reason } : {});
}
