import "server-only";
import { sql } from "drizzle-orm";
import { anonymousContext, withTenant, type Tx } from "@/db";
import { audit, type AuditRequest } from "@/lib/audit";
import { env } from "@/lib/env";
import { normalizeIp } from "@/lib/request/client-ip";
import { PORTAL_HOME } from "../config";
import { ipRateLimitBucket } from "../rate-limit";
import { admitSignedOutRequest, type SignedOutIpLimits } from "../signed-out-limit";
import { isWellFormedToken } from "../token";
import {
  hashPortalLinkToken,
  isPortalLinkTargetPath,
  isWellFormedPortalLinkToken,
  type PortalLinkRedeemRow,
} from "./link-contract";
import { deletePortalSession, insertPortalSession } from "./service";

// Signed portal links (issue #79, ADR 0010 §4): the route's one database call. The rules live in
// app_portal_link_redeem (migration 0040); this adds the session, the audit entries and the
// shape the pages need. The link token is hashed here and never stored, logged or audited.

type DbOption = Parameters<typeof withTenant>[2];

/** What the page may know. `phone` is for the server-side action only and must never reach the page or the client. */
export type PortalLinkResult =
  | { outcome: "signed_in"; token: string; expiresAt: Date; targetPath: string }
  /** Used or expired link of an account that still has access; `phone` is server-side only. */
  | {
      outcome: "used" | "expired";
      targetPath: string;
      phoneMasked: string | null;
      phone: string | null;
    }
  | { outcome: "refused"; reason: "not_eligible" | "account_disabled" }
  | { outcome: "not_found" }
  | { outcome: "rate_limited" }
  /** The database call failed; nothing is known about the link. The cause is not logged (it holds the hash). */
  | { outcome: "unavailable" };

/** A path the link may send the browser to: re-checked here, whatever the database returned. */
function safeTarget(path: string | null): string {
  return isPortalLinkTargetPath(path) ? path : PORTAL_HOME;
}

/**
 * Redeems a link in the anonymous context of the center. Opens a portal session on
 * `signed_in` (ending `previousSessionToken`, the browser's earlier portal session, if any) and
 * audits `portal.link_sign_in`; audits `portal.sign_in_failed` (method `portal_link`) when the
 * account lost access. A malformed token is answered `not_found` without a query.
 */
export async function redeemPortalLink(
  input: {
    tenantId: string;
    linkToken: string | null | undefined;
    request: AuditRequest;
    previousSessionToken?: string | null;
  },
  options: { db?: DbOption; signedOutLimits?: SignedOutIpLimits } = {},
): Promise<PortalLinkResult> {
  if (!isWellFormedPortalLinkToken(input.linkToken)) return { outcome: "not_found" };
  const hash = hashPortalLinkToken(input.linkToken);
  const ip = normalizeIp(input.request.ip);
  const bucket = ipRateLimitBucket(ip);
  const request: AuditRequest = { ...input.request, ip };
  const { tenantId } = input;
  const e = env();

  // A failed query's error carries its parameters (the token hash, the IP bucket) and Next logs
  // an uncaught Server Action error: catch here, log a fixed line, keep the cause out (ADR 0010 §4).
  try {
    // Per-IP limit across every center (#361, ADR 0017): own transaction, before the link is read.
    const admitted = await admitSignedOutRequest(
      { tenantId, endpoint: "portal_link", ip },
      { db: options.db, limits: options.signedOutLimits },
    );
    if (!admitted) return { outcome: "rate_limited" };
    return await redeem();
  } catch {
    console.error("portal link redeem failed");
    return { outcome: "unavailable" };
  }

  function redeem(): Promise<PortalLinkResult> {
    return withTenant(
      anonymousContext(tenantId),
      async (tx: Tx) => {
        const [r] = (await tx.execute(
          sql`select outcome, portal_account_id::text, kind, student_ids::text[] as student_ids, target_path, phone, phone_masked
              from public.app_portal_link_redeem(${hash}, ${bucket}, ${e.OTP_MAX_CHECK_FAILURES_PER_IP}::int, ${e.OTP_WINDOW_MINUTES}::int)`,
        )) as unknown as PortalLinkRedeemRow[];
        switch (r.outcome) {
          case "signed_in": {
            if (!r.portal_account_id) return { outcome: "not_found" as const };
            if (isWellFormedToken(input.previousSessionToken)) {
              const previous = await deletePortalSession(tx, input.previousSessionToken);
              if (previous) {
                await audit(anonymousContext(tenantId), "portal.sign_out", "portal_account", previous, undefined, {
                  tx,
                  request,
                  actor: { type: "anonymous" },
                });
              }
            }
            const session = await insertPortalSession(tx, {
              tenantId,
              portalAccountId: r.portal_account_id,
              method: "portal_link",
              ip,
              userAgent: request.userAgent,
            });
            await audit(
              anonymousContext(tenantId),
              "portal.link_sign_in",
              "portal_account",
              r.portal_account_id,
              {
                method: "portal_link",
                recipientMasked: r.phone_masked ?? undefined,
              },
              { tx, request, actor: { type: "anonymous" } },
            );
            return {
              outcome: "signed_in" as const,
              ...session,
              targetPath: safeTarget(r.target_path),
            };
          }
          case "used":
          case "expired":
            return {
              outcome: r.outcome,
              targetPath: safeTarget(r.target_path),
              phoneMasked: r.phone ? r.phone_masked : null,
              phone: r.phone,
            };
          case "not_eligible":
          case "account_disabled":
            await audit(
              anonymousContext(tenantId),
              "portal.sign_in_failed",
              "portal_account",
              r.portal_account_id,
              {
                reason: r.outcome,
                method: "portal_link",
                recipientMasked: r.phone_masked ?? undefined,
              },
              { tx, request, actor: { type: "anonymous" } },
            );
            return { outcome: "refused" as const, reason: r.outcome };
          case "rate_limited":
            return { outcome: "rate_limited" as const };
          default:
            return { outcome: "not_found" as const };
        }
      },
      options.db,
    );
  }
}
