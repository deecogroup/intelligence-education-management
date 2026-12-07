import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { anonymousContext, withTenant } from "@/db";
import { getCurrentSite } from "@/lib/tenancy/current";
import { PORTAL_SIGN_IN_PATH } from "../config";
import { isWellFormedToken } from "../token";
import { readPortalCookie } from "./cookie";
import { validatePortalSessionToken, type PortalSession } from "./service";

/**
 * The signed-in parent or student for this request, or null: the center from the host, the
 * portal cookie, the session checked in the database (ADR 0010). Memoised per request; never
 * wrap it in 'use cache'. A staff session is never a portal session (separate cookie, and the
 * row must name a portal account).
 */
export const getPortalSession = cache(async (): Promise<PortalSession | null> => {
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return null;
  const token = await readPortalCookie();
  if (!isWellFormedToken(token)) return null;
  const tenantId = site.tenant.tenantId;
  return withTenant(anonymousContext(tenantId), (tx) => validatePortalSessionToken(tx, tenantId, token));
});

/**
 * Like getPortalSession(), but sends anyone without a valid portal session to the portal
 * sign-in page. Call it first in every portal page, Server Action and Route Handler.
 *
 * The returned ids are not a database context: until the portal request context exists
 * (architecture.md §5), portal code must not read family data with them.
 */
export const requirePortal = cache(async (): Promise<PortalSession> => {
  const session = await getPortalSession();
  if (!session) redirect(PORTAL_SIGN_IN_PATH);
  return session;
});
