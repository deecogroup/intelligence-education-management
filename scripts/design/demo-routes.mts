// Which screens the clickable demo (ADR 0015) captures, per role. The crawl is an allow-list of
// route prefixes with caps, never an open spider. To add a screen to the demo, make sure a link
// reaches it from a seed page (or add its path to `seeds`) and that it is not in `EXCLUDE`.
// Everything captured is generated, obviously fake seed data.

export type Role = "owner" | "teacher" | "parent";

export type RoleRoutes = {
  /** Start pages, tried in order; their links are followed. App paths (no base path). */
  seeds: string[];
  /** Only paths under one of these prefixes are crawled for this role. */
  prefixes: string[];
};

export const ROLES: Record<Role, RoleRoutes> = {
  // The audit log (issue #180) is owner-only and shows only generated seed activity: listed as a seed so it is captured.
  owner: { seeds: ["/staff", "/staff/settings/audit-log"], prefixes: ["/staff"] },
  teacher: { seeds: ["/teacher"], prefixes: ["/teacher"] },
  parent: { seeds: ["/portal"], prefixes: ["/portal"] },
};

/** Pages shown without signing in: the sign-in screens (pictures, the form is blocked) and the component page. */
export const PUBLIC_PAGES: { path: string; center: boolean }[] = [
  { path: "/login", center: true },
  { path: "/login/forgot", center: true }, // "Quên mật khẩu" (#179): the form is blocked in the demo, no email is sent
  { path: "/portal/sign-in", center: true },
  { path: "/design-system", center: false }, // root domain, no center
];

/**
 * Never fetched, never linked to a captured page: dev tools (fake outbox), API and downloads,
 * signed links, security and account screens, sign-in and sign-out actions, exports.
 * Matched against the app path (no base path, no query).
 */
export const EXCLUDE: RegExp[] = [
  /^\/dev(\/|$)/,
  /^\/api(\/|$)/,
  /^\/l(\/|$)/,
  /^\/login\/reset(\/|$)/, // password reset links (#179): the token is the credential
  /\/audit(\/|$)/,
  /\/(security|account|password|sessions-and-devices)(\/|$)/,
  /\/(sign-out|logout|signout)(\/|$)/,
  /\/(export|download|pdf)(\/|$)/,
  /\/import(\/|$)/, // the import wizard uploads files: out of scope for a picture
];

/** At most this many pages per route shape (ids replaced by `:id`), so lists do not explode. */
export const PER_PATTERN_CAP = 3;
/** Hard cap on captured pages overall. */
export const PAGE_CAP = 220;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** "/staff/students/<uuid>/edit" becomes "/staff/students/:id/edit". */
export const patternOf = (p: string) => p.replace(UUID, ":id");

export const isExcluded = (p: string) => EXCLUDE.some((re) => re.test(p));

/** App path without query, hash or trailing slash ("/" stays "/"); null when not an internal path. */
export function normalise(p: string): string | null {
  if (!p.startsWith("/") || p.startsWith("//")) return null;
  const clean = p.split("#")[0].split("?")[0];
  return clean.length > 1 ? clean.replace(/\/+$/, "") : clean;
}

export const inRole = (role: Role, p: string) => ROLES[role].prefixes.some((x) => p === x || p.startsWith(`${x}/`));
