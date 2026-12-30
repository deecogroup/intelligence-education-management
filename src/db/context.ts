import { z } from "zod";
import { STAFF_ROLES, type StaffRole } from "./schema";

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
 * - `platform`: support staff acting inside one center (ADR 0006 §5). Placeholder: the type
 *   exists so code can name it, but withTenant() refuses it and the database resolves it to no
 *   actor (drizzle/0185) until the support feature is built (ADR 0027).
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
export type PlatformContext = Base & {
  actorType: "platform";
  userId: null;
  role: null;
  /** Support person's id (not an app_user). Not stored anywhere yet (platform-admin issue). */
  platformAdminId: string;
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
      platformAdminId: z.uuid(),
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
 * Transaction-local Postgres settings read by the RLS helper functions (drizzle/0001, 0185).
 * Throws for a malformed context and for the `platform` placeholder.
 */
export function contextSettings(ctx: RequestContext): Record<string, string> {
  const c = requestContextSchema.parse(ctx);
  if (c.actorType === "platform") {
    throw new Error("platform support contexts are not available yet (ADR 0006 §5)");
  }
  return {
    "app.tenant_id": c.tenantId,
    "app.actor_type": c.actorType,
    "app.user_id": c.userId ?? "",
    "app.role": c.role ?? "",
    "app.branch_ids": [...new Set(c.branchIds)].join(","),
  };
}
