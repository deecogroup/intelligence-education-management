import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { withTenant } from "@/db";
import { getCurrentSite } from "@/lib/tenancy/current";
import { LOGIN_PATH } from "./config";
import { readSessionCookie } from "./cookie";
import { preSignInContext, validateSessionToken, type StaffSession } from "./session";
import { isWellFormedToken } from "./token";

/**
 * The signed-in staff member for this request, or null. Resolves the center from the Host
 * header, reads the session cookie and checks the session in the database inside that
 * center's context (0004 §1, §6). Memoised for one request with React cache(); never wrap it
 * (or anything that returns session data) in 'use cache'.
 *
 * Reads headers and cookies, so callers are dynamic: render them inside <Suspense>.
 */
export const getSession = cache(async (): Promise<StaffSession | null> => {
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return null;
  const token = await readSessionCookie();
  if (!isWellFormedToken(token)) return null;
  const tenantId = site.tenant.tenantId;
  return withTenant(preSignInContext(tenantId), (tx) => validateSessionToken(tx, tenantId, token));
});

/**
 * Like getSession(), but sends anyone without a valid session to /login. Call it first in
 * every page, Server Action and Route Handler that needs a staff member (0007 step 1).
 */
export const requireStaff = cache(async (): Promise<StaffSession> => {
  const session = await getSession();
  if (!session) redirect(LOGIN_PATH);
  return session;
});

/** Thrown by requireStaffRoute() when no staff member is signed in; answered with 401. */
export class UnauthenticatedError extends Error {
  readonly code = "auth.unauthenticated" as const;
  constructor() {
    super("unauthenticated");
    this.name = "UnauthenticatedError";
  }
}

/**
 * requireStaff() for Route Handlers: an API answers 401 (`auth.unauthenticated`) instead of
 * redirecting to the login page. Throws UnauthenticatedError; handleStaffRoute()
 * (`@/lib/permissions`) turns it into the response. Call it first in every Route Handler
 * under src/app/api except the health check (tests/unit check: src/app/entry-points.test.ts).
 */
export async function requireStaffRoute(): Promise<StaffSession> {
  const session = await getSession();
  if (!session) throw new UnauthenticatedError();
  return session;
}
