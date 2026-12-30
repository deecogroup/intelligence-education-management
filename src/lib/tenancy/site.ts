// Host -> center, shared by proxy.ts and server components. Server code only (reads the database).
import { resolveTenantBySubdomain, type ResolvedTenant } from "@/db";
import { env } from "@/lib/env";
import { parseTenantHost } from "./host";

/** What a request's host points at. */
export type Site =
  /** Root domain without a subdomain: neutral product page, no center. */
  | { kind: "apex" }
  /** The platform support host (ADR 0027): no center, only /admin/**. */
  | { kind: "admin" }
  /** An active center: the request context may be built from `tenant.tenantId`. */
  | { kind: "tenant"; tenant: ResolvedTenant }
  /** A suspended center: branded "temporarily unavailable" page only, no sign-in, no context. */
  | { kind: "suspended"; tenant: ResolvedTenant }
  /** Unknown, closed, reserved, invalid, multi-level or foreign host. Answered as "not found". */
  | { kind: "not-found" };

/** True on an instance that serves `admin.<root domain>`: the flag and ADMIN_HOST, both on. */
export function adminHostServed(): boolean {
  const e = env();
  return e.FEATURE_SUPPORT_ACCESS === "on" && e.ADMIN_HOST === "on";
}

/**
 * Resolve a Host header to a Site. Never cached across requests: a center that is suspended or
 * closed must stop resolving on its next request. Server components use getCurrentSite(),
 * which memoises this per request.
 */
export async function resolveSite(host: string | null, rootDomain = env().APP_ROOT_DOMAIN): Promise<Site> {
  const match = parseTenantHost(host, rootDomain, { admin: adminHostServed() });
  if (match.kind === "admin") return { kind: "admin" };
  if (match.kind === "apex") return { kind: "apex" };
  if (match.kind === "none") return { kind: "not-found" };
  const tenant = await resolveTenantBySubdomain(match.subdomain);
  if (!tenant) return { kind: "not-found" };
  return tenant.isActive ? { kind: "tenant", tenant } : { kind: "suspended", tenant };
}
