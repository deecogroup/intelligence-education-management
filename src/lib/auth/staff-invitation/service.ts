import "server-only";
import { sql } from "drizzle-orm";
import { anonymousContext, withTenant, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { PASSWORD_MAX_LENGTH } from "../config";
import { hashPassword, isAcceptablePassword } from "../password";
import { hashSessionToken, isWellFormedToken } from "../token";
import type { InvitationState } from "./contract";

// Accepting a staff invitation (issue #77, ADR 0004 §10). Every database rule lives in the
// app_staff_invitation_* functions (migration 0118); this file calls them as the anonymous actor
// of the center from the host and writes the audit entry in the same transaction. Never log the
// token or the password.

type DbOption = Parameters<typeof withTenant>[2];

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

/**
 * Whether a link may be used, for the set-password page (read-only: opening a link, or a mail
 * scanner fetching it, uses nothing up). A token of the wrong shape is `invalid` without a query.
 */
export async function checkInvitationToken(
  input: { tenantId: string; token: string },
  options: { db?: DbOption } = {},
): Promise<InvitationState> {
  if (!isWellFormedToken(input.token)) return "invalid";
  const [r] = await withTenant(
    anonymousContext(input.tenantId),
    (tx) => rows<{ o: InvitationState }>(tx, sql`select app_staff_invitation_check(${hashSessionToken(input.token)}) as o`),
    options.db,
  );
  return r?.o ?? "invalid";
}

export type AcceptResult =
  | { outcome: "accepted"; devicesSignedOut: number }
  | { outcome: "invalid" | "used" | "expired" | "too_short" | "too_long" };

/**
 * Sets the password with an invitation link (single use). The password is checked and hashed
 * before any database call; the function then re-checks the link, ends it, sets the credential,
 * activates the login and ends any session of it; the audit entry commits with it. Nothing
 * signs the person in: the page sends them to the sign-in page.
 */
export async function acceptInvitation(
  input: { tenantId: string; token: string; password: string; request: AuditRequest },
  options: { db?: DbOption } = {},
): Promise<AcceptResult> {
  if (!isWellFormedToken(input.token)) return { outcome: "invalid" };
  // Over-long is its own answer (code points, before any hashing or query); the link is not used up.
  if ([...input.password].length > PASSWORD_MAX_LENGTH) return { outcome: "too_long" };
  if (!isAcceptablePassword(input.password)) return { outcome: "too_short" };
  const passwordHash = await hashPassword(input.password);
  return withTenant(
    anonymousContext(input.tenantId),
    async (tx): Promise<AcceptResult> => {
      const [r] = await rows<{ outcome: "accepted" | "invalid" | "used" | "expired"; user_id: string | null; sessions_ended: number }>(
        tx,
        sql`select * from app_staff_invitation_redeem(${hashSessionToken(input.token)}, ${passwordHash})`,
      );
      if (!r || r.outcome !== "accepted" || !r.user_id) return { outcome: r && r.outcome !== "accepted" ? r.outcome : "invalid" };
      await writeAudit(tx, {
        action: "user.invitation_accepted",
        entityType: "app_user",
        entityId: r.user_id,
        actor: { type: "user", userId: r.user_id },
        metadata: { devicesSignedOut: Number(r.sessions_ended) },
        request: input.request,
      });
      return { outcome: "accepted", devicesSignedOut: Number(r.sessions_ended) };
    },
    options.db,
  );
}
