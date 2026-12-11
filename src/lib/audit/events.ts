import "server-only";
import { z } from "zod";
import type { RequestContext, Tx } from "@/db";
import { clientIpFromHeaders } from "@/lib/request/client-ip";
import type { AuditEntityType, SignInFailureReason, SignInMethod } from "./actions";
import { PERMISSION_KEY } from "./metadata";
import { audit, type AuditRequest } from "./write";

// Audit calls for sign-in, sign-out and permission denials. Sign-in and sign-out (#5) and the
// permission layer (#6) call these; they are the only way those events are written, so the
// entries look the same everywhere.

/** IP (per TRUSTED_PROXY_HOPS) and user agent of a request, for audit entries. */
export function auditRequestFromHeaders(headers: Pick<Headers, "get">): AuditRequest {
  return { ip: clientIpFromHeaders(headers), userAgent: headers.get("user-agent") };
}

type Options = { tx?: Tx };

/**
 * Successful sign-in. `ctx` is the pre-sign-in context of the center (sign-in runs inside
 * `withTenant(tenantFromHost)` with no user yet, 0004); the actor is the signed-in user.
 */
export function auditSignIn(
  ctx: RequestContext,
  input: { userId: string; method: SignInMethod; request: AuditRequest },
  { tx }: Options = {},
): Promise<void> {
  return audit(ctx, "auth.sign_in", "app_user", input.userId, { method: input.method }, {
    tx,
    request: input.request,
    actor: { type: "user", userId: input.userId },
  });
}

/** Sign-out; `ctx` is the signed-in user's context. */
export function auditSignOut(
  ctx: RequestContext & { userId: string },
  input: { request: AuditRequest },
  { tx }: Options = {},
): Promise<void> {
  return audit(ctx, "auth.sign_out", "app_user", ctx.userId, undefined, { tx, request: input.request });
}

/**
 * Failed sign-in. `userId` is the account the email matched, or null for an unknown account.
 * Never pass the email, phone, password or code: only the reason.
 */
export function auditSignInFailed(
  ctx: RequestContext,
  input: {
    userId: string | null;
    reason: SignInFailureReason;
    method: SignInMethod;
    request: AuditRequest;
    /** Refused by the per-IP limit across centers (#361). */
    allCenters?: true;
  },
  { tx }: Options = {},
): Promise<void> {
  const metadata = { reason: input.reason, method: input.method, ...(input.allCenters ? { allCenters: true as const } : {}) };
  return audit(ctx, "auth.sign_in_failed", "app_user", input.userId, metadata, {
    tx,
    request: input.request,
    // Unknown account: no one to name, so the actor is anonymous (audit_log_actor_user_check).
    actor: input.userId === null ? { type: "anonymous" } : { type: "user", userId: input.userId },
  });
}

const isUuid = (v: string | null | undefined): v is string => !!v && z.uuid().safeParse(v).success;

/**
 * A request refused with 403 (`auth.forbidden`). `permission` is the `can()` key, e.g.
 * `import.upload`. `entityId` and `branchId` may come from the client: anything that is not a
 * uuid is ignored, and a branch outside this center is stored as null (the `branch_id`
 * column, looked up under RLS by the writer). The requested branch is not copied into the
 * metadata, so another center's branch id is never stored.
 *
 * Without `tx` the entry gets its own transaction, so it is kept even though the request
 * fails; that is the recommended use.
 */
export function auditPermissionDenied(
  ctx: RequestContext,
  input: {
    permission: string;
    entityType: AuditEntityType;
    entityId?: string | null;
    branchId?: string | null;
    request: AuditRequest;
  },
  { tx }: Options = {},
): Promise<void> {
  if (!PERMISSION_KEY.test(input.permission)) throw new Error("invalid permission key");
  const branchId = isUuid(input.branchId) ? input.branchId : null;
  return audit(
    ctx,
    "permission.denied",
    input.entityType,
    isUuid(input.entityId) ? input.entityId : null,
    { permission: input.permission, role: ctx.role },
    { tx, request: input.request, branchId },
  );
}
