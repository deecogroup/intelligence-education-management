import { z } from "zod";
import { SESSION_TOKEN_HASH_PATTERN, STAFF_ROLES, type StaffRole } from "./schema";

/**
 * Who is asking (the actor), for which center, and where they may look. Built once per
 * request by the auth layer (issue #5) from the subdomain and the session, or by a job worker
 * (`withSystemActor`); passed to withTenant(). See architecture.md §2 and ADR 0006 §4.
 *
 * Actor types (`app.actor_type`, SQL `app_current_actor_type()`):
 * - `user`: a signed-in staff member. `userId` and `role` set. `actorType` may be omitted for
 *   this shape only, so `{ tenantId, userId, role, branchIds }` still means a staff user.
 * - `anonymous`: nobody signed in yet (subdomain login page, sign-in lookup, invite and reset
 *   flows). The ONLY actor that reaches credentials, sessions of other users, one-time codes
 *   and portal accounts without a staff role. No branches.
 * - `system`: a background job acting for one center (pg-boss, ADR 0006 §4). No user, no role,
 *   every branch of the tenant. It does NOT reach credentials, sessions, codes or portal
 *   accounts. Build it with `withSystemActor()` (checks the tenant is active, loads branches).
 * - `platform`: support staff reading one view of one center (ADR 0027 §6). The database knows this
 *   actor on the `iem_support` login only (drizzle/0194). withTenant() runs it on that login, in a
 *   READ ONLY transaction; the snapshot variants and audit() refuse it.
 *
 * There is no "no user" shape without an explicit actor type: a context with `userId: null`
 * must say whether it is `anonymous` or `system`, so a job can never run as a sign-in lookup.
 */
export const ACTOR_TYPES = ["user", "anonymous", "system", "platform"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

type Base = { tenantId: string; branchIds: string[] };
export type UserContext = Base & { actorType?: "user"; userId: string; role: StaffRole };
export type AnonymousContext = Base & { actorType: "anonymous"; userId: null; role: null };
export type SystemContext = Base & { actorType: "system"; userId: null; role: null };
/**
 * One view of an open support visit (ADR 0027 §11). The ids come from app_support_view_open(), in a transaction that
 * is already committed. The database takes the branches from the visit's center and checks everything again.
 */
export type PlatformContext = Base & {
  /** `branchIds` is always empty here. */
  actorType: "platform";
  userId: null;
  role: null;
  /** The support account's id (`platform_admin`), not an app_user. */
  platformAdminId: string;
  supportAccessId: string;
  supportViewId: string;
  /** SHA-256 of the cookie token (64 hex characters), never the token. Never logged. */
  adminSessionHash: string;
};
export type RequestContext = UserContext | AnonymousContext | SystemContext | PlatformContext;

const base = { tenantId: z.uuid(), branchIds: z.array(z.uuid()) };
const variants = z.discriminatedUnion("actorType", [
  // Not strict: a signed-in staff session (requireStaff()) carries display fields such as
  // fullName and expiresAt; zod strips unknown keys, so only the five context fields reach
  // contextSettings(). The other actors stay strict so they can never carry a user, role or
  // other identity by accident.
  z.object({ ...base, actorType: z.literal("user"), userId: z.uuid(), role: z.enum(STAFF_ROLES) }),
  z
    .object({
      ...base,
      actorType: z.literal("anonymous"),
      userId: z.null(),
      role: z.null(),
      // Before sign-in nobody has branches; branch-scoped tables stay closed.
      branchIds: z.array(z.uuid()).max(0, "an anonymous context has no branches"),
    })
    .strict(),
  z.object({ ...base, actorType: z.literal("system"), userId: z.null(), role: z.null() }).strict(),
  z
    .object({
      ...base,
      actorType: z.literal("platform"),
      userId: z.null(),
      role: z.null(),
      branchIds: z.array(z.uuid()).max(0, "a platform context has no branches"),
      platformAdminId: z.uuid(),
      supportAccessId: z.uuid(),
      supportViewId: z.uuid(),
      adminSessionHash: z.string().regex(new RegExp(SESSION_TOKEN_HASH_PATTERN)),
    })
    .strict(),
]);

/** Validates a context: uuids only, known roles, the user/role/actor combination is consistent. */
export const requestContextSchema = z.preprocess(
  (v) =>
    v !== null && typeof v === "object" && (v as { actorType?: unknown }).actorType === undefined
      ? { ...v, actorType: "user" }
      : v,
  variants,
);

/** The actor type of a context (`user` when omitted). */
export function actorTypeOf(ctx: RequestContext): ActorType {
  return ctx.actorType ?? "user";
}

/** Pre-sign-in context of a center (login page, sign-in lookup, invite and reset flows). */
export function anonymousContext(tenantId: string): AnonymousContext {
  return { actorType: "anonymous", tenantId, userId: null, role: null, branchIds: [] };
}

/**
 * Transaction-local Postgres settings read by the RLS helper functions (drizzle/0001, 0194).
 * Throws for a malformed context. A `platform` context also sets the visit, the view and the session
 * hash, which the support read functions check again.
 */
export function contextSettings(ctx: RequestContext): Record<string, string> {
  const c = requestContextSchema.parse(ctx);
  if (c.actorType === "platform") {
    return {
      "app.tenant_id": c.tenantId,
      "app.actor_type": c.actorType,
      "app.user_id": "",
      "app.role": "",
      "app.branch_ids": "",
      "app.platform_admin_id": c.platformAdminId,
      "app.support_access_id": c.supportAccessId,
      "app.support_view_id": c.supportViewId,
      "app.admin_session_hash": c.adminSessionHash,
    };
  }
  return {
    "app.tenant_id": c.tenantId,
    "app.actor_type": c.actorType,
    "app.user_id": c.userId ?? "",
    "app.role": c.role ?? "",
    "app.branch_ids": [...new Set(c.branchIds)].join(","),
  };
}
