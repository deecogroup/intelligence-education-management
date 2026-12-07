import { resolveTheme, type ResolvedTheme, type TenantBranding } from "./tenant-theme";

/**
 * Theme for the current request.
 *
 * TODO(#3, #4): look up the tenant from the subdomain and read its branding
 * from `tenant_setting`. Until then every page uses the neutral default.
 */
export async function getTenantTheme(branding?: TenantBranding | null): Promise<ResolvedTheme> {
  return resolveTheme(branding ?? null);
}
