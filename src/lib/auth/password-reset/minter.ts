// The `password_reset` link minter of the staff email worker (issue #179, ADR 0004 §9, ADR 0011
// §9). Runs inside the worker's delivery transaction (system actor of the tenant, the staff
// message row locked). No "server-only": the worker runs under tsx outside Next.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { env } from "@/lib/env";
import { passwordResetValidity } from "@/lib/messaging/email/template";
import { readPortalOrigin } from "@/lib/messaging/queue/portal-link";
import type { StaffLink } from "@/lib/messaging/staff-message/minters";
import { generateSessionToken, hashSessionToken } from "../token";
import { passwordResetUrl } from "./contract";

/**
 * Mints the reset link of a queued `password_reset` message: a fresh 32-byte token, only its
 * sha256 goes to the database (app_password_reset_mint, which ends the login's earlier links, so
 * a retry or an older request's email stops working). The address is the center's own host.
 * The token exists only in memory and in the returned link; never log or store it.
 */
export async function mintPasswordResetLink(
  staffMessageId: string,
  tx: Tx,
  options: { rootDomain?: string; generateToken?: () => string } = {},
): Promise<StaffLink> {
  const origin = await readPortalOrigin(tx, options.rootDomain ?? env().APP_ROOT_DOMAIN);
  // No subdomain: nothing to link to (an unexpected state; the delivery records an attempt and retries).
  if (!origin) throw new Error("the center has no subdomain");
  const token = (options.generateToken ?? generateSessionToken)();
  await tx.execute(sql`select app_password_reset_mint(${staffMessageId}, ${hashSessionToken(token)})`);
  return { link: passwordResetUrl(origin, token), validity: passwordResetValidity() };
}
