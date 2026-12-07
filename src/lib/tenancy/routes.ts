// Internal routing constants used by proxy.ts.

/**
 * Not a route: rewriting here makes Next.js render app/not-found.tsx with HTTP 404 before
 * anything streams. Do not create a page at this path.
 */
export const NOT_FOUND_PATH = "/__not-found";

/**
 * Pages that belong to the product, not to a center: served only on the root domain and
 * "not found" on every center subdomain. `/design-system` is the internal component showcase
 * (generated sample data only, `noindex`); it never shows tenant data.
 */
export const APEX_ONLY_PATHS: ReadonlySet<string> = new Set(["/design-system"]);

/**
 * Paths served on the root domain (no center). Everything else there is "not found", including
 * the center pages (`/login`, `/staff`, `/teacher`, `/portal`), which exist only on a subdomain.
 */
export const APEX_PATHS: ReadonlySet<string> = new Set(["/", ...APEX_ONLY_PATHS]);
