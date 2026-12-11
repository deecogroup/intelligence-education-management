import "server-only";
import { getCurrentTenant } from "@/lib/tenancy/current";
import { resolveTheme, type ResolvedTheme } from "./tenant-theme";

/**
 * Theme for the current request. The single place that reads tenant branding:
 * the center resolved from the subdomain (name, logo, primary color), or the
 * neutral default on the root domain.
 *
 * Reads the Host header, so the caller is dynamic: render it inside <Suspense>
 * (cacheComponents). Not cached across requests on purpose: branding is a
 * tenant row already read per request by the host lookup (memoised with React
 * cache() for the rest of the render), and a cross-request cache keyed wrongly
 * would show one center's branding on another.
 */
export async function getTenantTheme(): Promise<ResolvedTheme> {
  const tenant = await getCurrentTenant();
  return resolveTheme(
    tenant && { name: tenant.name, logoUrl: tenant.logoUrl, primaryColor: tenant.primaryColor },
  );
}
