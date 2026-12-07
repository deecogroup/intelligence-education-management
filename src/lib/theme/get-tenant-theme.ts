import { resolveTheme, type ResolvedTheme } from "./tenant-theme";

/**
 * Theme for the current request. The single place that reads tenant branding.
 *
 * TODO(#3, #4): read the host outside the cache, then load the tenant's
 * branding in a `'use cache'` function keyed by tenant id (with a cache tag),
 * and wrap layouts that await this in <Suspense> as cacheComponents requires.
 * Until then every page uses the neutral default.
 */
export async function getTenantTheme(): Promise<ResolvedTheme> {
  return resolveTheme(null);
}
