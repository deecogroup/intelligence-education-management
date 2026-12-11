// The `staff_invitation` link minter of the staff email worker (issue #77, ADR 0004 §10, ADR 0011
// §9). Runs inside the worker's delivery transaction (system actor of the tenant, the staff
// message row locked). No "server-only": the worker runs under tsx outside Next.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { env } from "@/lib/env";
import { staffInvitationValidity } from "@/lib/messaging/email/template";
import { readPortalOrigin } from "@/lib/messaging/queue/portal-link";
import type { StaffLink } from "@/lib/messaging/staff-message/minters";
import { generateSessionToken, hashSessionToken } from "../token";
import { staffInvitationUrl } from "./contract";

/**
 * Mints the set-password link of a queued `staff_invitation` message: a fresh 32-byte token, only
 * its sha256 goes to the database (app_staff_invitation_mint, which ends the login's earlier link
 * as `replaced`, so a retry never leaves two live links). The address is the center's own host.
 * The token exists only in memory and in the returned link; never log or store it.
 */
export async function mintInvitationLink(
  staffMessageId: string,
  tx: Tx,
  options: { rootDomain?: string; generateToken?: () => string } = {},
): Promise<StaffLink> {
  const origin = await readPortalOrigin(tx, options.rootDomain ?? env().APP_ROOT_DOMAIN);
  // No subdomain: nothing to link to (an unexpected state; the delivery records an attempt and retries).
  if (!origin) throw new Error("the center has no subdomain");
  const token = (options.generateToken ?? generateSessionToken)();
  await tx.execute(sql`select app_staff_invitation_mint(${staffMessageId}, ${hashSessionToken(token)})`);
  return { link: staffInvitationUrl(origin, token), validity: staffInvitationValidity() };
}
