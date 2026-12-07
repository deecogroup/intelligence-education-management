import "server-only";
import { and, eq, lte, or } from "drizzle-orm";
import {
  appUser,
  authSession as session,
  branch,
  SESSION_USER_AGENT_MAX,
  userBranch,
  type RequestContext,
  type StaffRole,
  type Tx,
} from "@/db";
import { normalizeIp } from "@/lib/request/client-ip";
import { SESSION_ABSOLUTE_MS, SESSION_EXTEND_INTERVAL_MS, SESSION_IDLE_MS } from "./config";
import { generateSessionToken, hashSessionToken } from "./token";

// Server-side sessions (0004 §1-2). Every function takes the caller's transaction, which runs
// in the center's context (withTenant). RLS on `session` lets the pre-sign-in context of the
// center from the host (no user) reach the center's sessions; a session of another center is
// never found. Only staff sessions (user_id set) are handled here; portal sessions come later.

/** A signed-in staff member's request context: what withTenant() needs, with both ids set. */
export type StaffContext = {
  tenantId: string;
  userId: string;
  role: StaffRole;
  /** Branches the user may access: every branch of the center for an owner. */
  branchIds: string[];
};

/**
 * What getSession() / requireStaff() return. The fields of StaffContext are on the object
 * itself and also under `ctx` (0007: `withTenant(session.ctx, ...)`). Never contains the token.
 */
export type StaffSession = StaffContext & {
  ctx: StaffContext;
  fullName: string;
  /** Absolute end of the session (the cookie's expiry). */
  expiresAt: Date;
};

/** The context sign-in and the session lookup run in: the center from the host, no user yet. */
export function preSignInContext(tenantId: string): RequestContext {
  return { tenantId, userId: null, role: null, branchIds: [] };
}

function cleanUserAgent(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.replace(/[^\x20-\x7e]/g, "").trim().slice(0, SESSION_USER_AGENT_MAX);
  return v.length > 0 ? v : null;
}

/**
 * Creates a session for a user who has just proved who they are. Returns the token for the
 * cookie; only its sha256 is stored. A new token at every sign-in (no session fixation).
 */
export async function createSession(
  tx: Tx,
  input: {
    tenantId: string;
    userId: string;
    ip?: string | null;
    userAgent?: string | null;
    now?: Date;
  },
): Promise<{ token: string; expiresAt: Date }> {
  const now = input.now ?? new Date();
  const token = generateSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
  await tx.insert(session).values({
    tokenHash: hashSessionToken(token),
    tenantId: input.tenantId,
    userId: input.userId,
    createdAt: now,
    lastSeenAt: now,
    idleExpiresAt: new Date(now.getTime() + SESSION_IDLE_MS),
    expiresAt,
    ip: normalizeIp(input.ip),
    userAgent: cleanUserAgent(input.userAgent),
    authMethod: "password",
  });
  return { token, expiresAt };
}

/**
 * Looks up the session for `token` in center `tenantId` and returns the user's current
 * context, or null. Side effects, all in the caller's transaction:
 * - an expired session (idle or absolute) is deleted;
 * - a session whose user is disabled (or no longer active) is refused, and every session of a
 *   disabled user is deleted;
 * - the idle window is extended when the last extension is at least an hour old, never past
 *   the absolute expiry.
 * Role and branches are read fresh on every call, so changes apply on the next request.
 */
export async function validateSessionToken(
  tx: Tx,
  tenantId: string,
  token: string,
  now: Date = new Date(),
): Promise<StaffSession | null> {
  const tokenHash = hashSessionToken(token);
  const [row] = await tx
    .select({
      tenantId: session.tenantId,
      userId: session.userId,
      lastSeenAt: session.lastSeenAt,
      idleExpiresAt: session.idleExpiresAt,
      expiresAt: session.expiresAt,
      role: appUser.role,
      status: appUser.status,
      fullName: appUser.fullName,
    })
    .from(session)
    .innerJoin(appUser, and(eq(appUser.tenantId, session.tenantId), eq(appUser.id, session.userId)))
    .where(eq(session.tokenHash, tokenHash))
    .limit(1);
  if (!row || row.userId === null) return null;
  // RLS already limits the lookup to the transaction's center; check the host's center
  // explicitly as well, so a session can never be used on another center's subdomain.
  if (row.tenantId !== tenantId) return null;

  if (now >= row.idleExpiresAt || now >= row.expiresAt) {
    await tx.delete(session).where(eq(session.tokenHash, tokenHash));
    return null;
  }
  if (row.status === "disabled") {
    await deleteUserSessions(tx, row.userId);
    return null;
  }
  if (row.status !== "active") {
    await tx.delete(session).where(eq(session.tokenHash, tokenHash));
    return null;
  }

  if (now.getTime() - row.lastSeenAt.getTime() >= SESSION_EXTEND_INTERVAL_MS) {
    const idle = Math.min(now.getTime() + SESSION_IDLE_MS, row.expiresAt.getTime());
    await tx
      .update(session)
      .set({ lastSeenAt: now, idleExpiresAt: new Date(idle) })
      .where(eq(session.tokenHash, tokenHash));
  }

  const branchIds = await allowedBranchIds(tx, row.userId, row.role);
  const ctx: StaffContext = { tenantId: row.tenantId, userId: row.userId, role: row.role, branchIds };
  return { ...ctx, ctx: { ...ctx, branchIds: [...branchIds] }, fullName: row.fullName, expiresAt: row.expiresAt };
}

/** Branches a user may access: every branch of the center for an owner, else user_branch rows. */
export async function allowedBranchIds(tx: Tx, userId: string, role: StaffRole): Promise<string[]> {
  const rows =
    role === "owner"
      ? await tx.select({ id: branch.id }).from(branch).orderBy(branch.code)
      : await tx
          .select({ id: userBranch.branchId })
          .from(userBranch)
          .where(eq(userBranch.userId, userId))
          .orderBy(userBranch.branchId);
  return rows.map((r) => r.id);
}

/** Sign-out: deletes the session row. Returns the user id it belonged to, or null. */
export async function deleteSessionByToken(tx: Tx, token: string): Promise<string | null> {
  const [row] = await tx
    .delete(session)
    .where(eq(session.tokenHash, hashSessionToken(token)))
    .returning({ userId: session.userId });
  return row?.userId ?? null;
}

/** Ends every session of a user (deactivation, password change). Returns how many. */
export async function deleteUserSessions(tx: Tx, userId: string): Promise<number> {
  const rows = await tx
    .delete(session)
    .where(eq(session.userId, userId))
    .returning({ userId: session.userId });
  return rows.length;
}

/** Deletes the center's sessions that have expired (idle or absolute). Returns how many. */
export async function deleteExpiredSessions(tx: Tx, now: Date = new Date()): Promise<number> {
  const rows = await tx
    .delete(session)
    .where(or(lte(session.idleExpiresAt, now), lte(session.expiresAt, now)))
    .returning({ userId: session.userId });
  return rows.length;
}
