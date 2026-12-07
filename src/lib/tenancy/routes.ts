// Internal routing constants used by proxy.ts.

/**
 * Not a route: rewriting here makes Next.js render app/not-found.tsx with HTTP 404 before
 * anything streams. Do not create a page at this path.
 */
export const NOT_FOUND_PATH = "/__not-found";

/** Paths served on the root domain (no center). Everything else there is "not found". */
export const APEX_PATHS: ReadonlySet<string> = new Set(["/"]);
