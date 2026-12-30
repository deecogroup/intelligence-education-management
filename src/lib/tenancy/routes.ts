// Internal routing constants used by proxy.ts.

/**
 * Not a route: rewriting here makes Next.js render app/not-found.tsx with HTTP 404 before
 * anything streams. Do not create a page at this path.
 */
export const NOT_FOUND_PATH = "/__not-found";

/**
 * Pages that belong to the product, not to a center: served only on the root domain and
 * "not found" on every center subdomain. `/design-system` is the internal component showcase
 * (generated sample data only, `noindex`); it never shows tenant data. `/api/webhooks/zalo` (ADR 0028) is the one
 * address Zalo calls for every center.
 */
export const APEX_ONLY_PATHS: ReadonlySet<string> = new Set(["/design-system", "/api/webhooks/zalo"]);

/**
 * Paths served on the root domain (no center). Everything else there is "not found", including
 * the center pages (`/login`, `/staff`, `/teacher`, `/portal`), which exist only on a subdomain.
 */
export const APEX_PATHS: ReadonlySet<string> = new Set(["/", ...APEX_ONLY_PATHS]);

/**
 * Static files in `public/` that root-domain pages use (the design system's fake sample logo).
 * Served on the root domain as well; on a center they are served like any other path.
 */
export const APEX_ASSET_PREFIXES: readonly string[] = ["/sample/"];

export function isApexPath(pathname: string): boolean {
  return APEX_PATHS.has(pathname) || APEX_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Development-only pages (the fake outbox, ADR 0009 §4): answered "not found" on every host
 * unless DEPLOY_ENV is development or test. The pages check again.
 */
export const DEV_ONLY_PATH_PREFIX = "/dev";

export function isDevOnlyPath(pathname: string): boolean {
  return pathname === DEV_ONLY_PATH_PREFIX || pathname.startsWith(`${DEV_ONLY_PATH_PREFIX}/`);
}

/**
 * The one dev page that also opens on staging (ADR 0028 §7): the simulator of incoming Zalo messages, for a
 * signed-in owner. Not found in production.
 */
export const ZALO_SIMULATOR_PATH = `${DEV_ONLY_PATH_PREFIX}/zalo-inbound`;

export function isZaloSimulatorPath(pathname: string): boolean {
  return pathname === ZALO_SIMULATOR_PATH || pathname.startsWith(`${ZALO_SIMULATOR_PATH}/`);
}

/** The support host's pages (ADR 0027 §4): served on the `admin` host only, "not found" on every other host. */
export const ADMIN_PATH = "/admin";
export const ADMIN_SIGN_IN_PATH = `${ADMIN_PATH}/sign-in`;
export const ADMIN_SETUP_PATH_PREFIX = `${ADMIN_PATH}/setup/`;

export function isAdminPath(pathname: string): boolean {
  return pathname === ADMIN_PATH || pathname.startsWith(`${ADMIN_PATH}/`);
}
