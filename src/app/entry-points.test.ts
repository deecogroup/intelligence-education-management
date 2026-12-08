import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { callsAny, exportedValues, hasUseServerDirective, parse, routeHandlers } from "./entry-point-ast";

// Issue #6 / #62 / 0007: every entry point checks the session itself. Layouts do not re-render
// on client navigation and do not stop nested segments from rendering (Next.js
// guides/authentication.md, "Layouts and auth checks"), so a check in a layout is not enough.
//
// The scan reads the code with the TypeScript parser (src/app/entry-point-ast.ts), not text:
// a check counts only when it is a real call that the exported handler runs, directly, through
// a function passed to a call (handleStaffRoute(request, async () => ...)) or through a
// function of the same file that the handler calls. A string literal, a comment, or a helper
// nobody calls does not satisfy it.
//
// - Every exported action of every "use server" file under src calls requireStaff(); under
//   src/app/portal it calls requirePortal(). The exceptions are listed in PUBLIC_ACTIONS, each
//   with its reason (sign-in, sign-out, a dev-only tool, the signed portal link).
// - Every exported handler of every route.ts under src/app calls requireStaffRoute() (401
//   instead of a redirect), except the public endpoints listed in PUBLIC_ROUTES.
// - Every page.tsx under src/app/staff and src/app/teacher calls requireStaff(); under
//   src/app/portal it calls requirePortal(), except the public sign-in pages (ADR 0010).
// - Signed portal links (src/app/l, issue #79, ADR 0010 §4) are public by design: the token is
//   the credential. Their page makes no database call (a chat-app preview must not use the link
//   up), and the only code that redeems a link is the Server Action file, through
//   redeemPortalLink() (anonymous context, per-IP throttle, audit).

const SRC = path.resolve(__dirname, "..");
const APP = __dirname;
const STAFF_AREAS = ["staff", "teacher"];
const PORTAL_PUBLIC = /^portal\/sign-in\//;

/** Route Handlers that are public on purpose. Adding one needs a reviewer's agreement. */
const PUBLIC_ROUTES = new Set(["api/health/route.ts"]);

/**
 * Server Actions that are public on purpose, as `<path under src>#<export>`, with the reason.
 * Adding one needs a reviewer's agreement. A Server Action is a POST anyone can send, so each
 * entry says what protects it instead of a session.
 */
const PUBLIC_ACTIONS: Record<string, string> = {
  "lib/auth/actions.ts#signIn": "staff sign-in: password check, per-IP and per-email throttle (ADR 0004)",
  "lib/auth/actions.ts#signOut": "ends the caller's own session, whatever it is",
  "lib/auth/portal/actions.ts#requestCode": "portal sign-in step 1: one-time code, throttled (ADR 0010)",
  "lib/auth/portal/actions.ts#verifyCode": "portal sign-in step 2: one-time code, throttled (ADR 0010)",
  "lib/auth/portal/actions.ts#portalSignOut": "ends the caller's own portal session",
  "lib/auth/portal/actions.ts#portalSignInStep": "portal sign-in form action, dispatches to the two steps above",
  "app/l/[token]/actions.ts#portalLinkStep": "signed portal link: the token is the credential (ADR 0010 §4)",
  "app/dev/outbox/actions.ts#sendTestCode": "development and test only: refuses unless isDevLike()",
};

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

const relApp = (file: string) => path.relative(APP, file).split(path.sep).join("/");
const relSrc = (file: string) => path.relative(SRC, file).split(path.sep).join("/");
const read = (file: string) => parse(readFileSync(file, "utf8"), file);
const isSource = (f: string) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts");

const STAFF_CHECKS: ReadonlySet<string> = new Set(["requireStaff"]);
const PORTAL_CHECKS: ReadonlySet<string> = new Set(["requirePortal"]);
const ROUTE_CHECKS: ReadonlySet<string> = new Set(["requireStaffRoute"]);

const actionFiles = walk(SRC).filter((f) => isSource(f) && hasUseServerDirective(read(f)));
const actions = actionFiles.flatMap((file) =>
  exportedValues(read(file))
    .map((e) => ({ file, id: `${relSrc(file)}#${e.name}`, name: e.name }))
    .filter((a) => !(a.id in PUBLIC_ACTIONS)),
);
const publicActionIds = Object.keys(PUBLIC_ACTIONS);

const routeFiles = walk(path.join(APP, "api")).filter((f) => /(^|\/)route\.tsx?$/.test(relApp(f)));
const routes = routeFiles.filter((f) => !PUBLIC_ROUTES.has(relApp(f)));

const pageFiles = (dir: string) => walk(path.join(APP, dir)).filter((f) => /(^|\/)page\.tsx?$/.test(relApp(f)));
const staffPages = STAFF_AREAS.flatMap(pageFiles);
const portalPages = pageFiles("portal").filter((f) => !PORTAL_PUBLIC.test(relApp(f)));

const linkFiles = walk(path.join(APP, "l"));

/** The code without comments, for the few checks below that look for names. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

describe("the entry-point scanner (issue #62)", () => {
  const checks: ReadonlySet<string> = new Set(["requireStaff"]);
  const calls = (source: string, name = "act") => {
    const sf = parse(source);
    const fn = exportedValues(sf).find((e) => e.name === name)?.fn;
    expect(fn, `export ${name}`).toBeTruthy();
    return callsAny(sf, fn as NonNullable<typeof fn>, checks);
  };

  it("accepts a call in the handler, in a callback, and through a helper the handler calls", () => {
    expect(calls(`export async function act() { await requireStaff(); }`)).toBe(true);
    expect(calls(`export const act = async () => { await requireStaff(); };`)).toBe(true);
    expect(calls(`export const act = async () => requireStaff();`)).toBe(true);
    expect(calls(`export async function act() { return wrap(async () => { await requireStaff(); }); }`)).toBe(true);
    expect(calls(`async function guard() { await requireStaff(); }\nexport async function act() { await guard(); }`)).toBe(true);
    expect(calls(`const guard = async () => requireStaff();\nexport async function act() { await guard(); }`)).toBe(true);
    expect(calls(`const check = requireStaff;\nexport async function act() { await requireStaff(); }`)).toBe(true);
  });

  it("refuses a string literal, a comment, an import, or a name that is not called", () => {
    expect(calls(`export async function act() { return "requireStaff()"; }`)).toBe(false);
    expect(calls("export async function act() { return `requireStaff()`; }")).toBe(false);
    expect(calls(`export async function act() { /* requireStaff() */ }`)).toBe(false);
    expect(calls(`import { requireStaff } from "@/lib/auth";\nexport async function act() { return requireStaff; }`)).toBe(false);
    expect(calls(`export async function act() { const x = { requireStaff: 1 }; return x.requireStaff; }`)).toBe(false);
  });

  it("refuses a helper that nothing calls, and a function written but never run", () => {
    expect(calls(`async function guard() { await requireStaff(); }\nexport async function act() { return 1; }`)).toBe(false);
    expect(calls(`export async function act() { const unused = async () => requireStaff(); return 1; }`)).toBe(false);
    expect(calls(`export async function act() { async function unused() { await requireStaff(); } return 1; }`)).toBe(false);
    expect(calls(`const guard = async () => requireStaff();\nexport async function act() { return guard; }`)).toBe(false);
  });

  it("refuses a handler that calls itself in a cycle without a check", () => {
    expect(calls(`async function a() { return b(); }\nasync function b() { return a(); }\nexport async function act() { return a(); }`)).toBe(false);
  });

  it("does not follow another module: a re-export or a constant has no readable handler", () => {
    const sf = parse(`export { act } from "./other";\nexport const x = 1;\nexport * from "./more";`);
    expect(exportedValues(sf).map((e) => e.fn)).toEqual([null, null, null]);
  });

  it("finds every route method, and ignores config exports", () => {
    const sf = parse(`export const dynamic = "force-dynamic";\nexport async function GET() {}\nexport const POST = async () => {};\nexport { handler as DELETE };\nfunction handler() {}`);
    expect(routeHandlers(sf).map((e) => e.name)).toEqual(["GET", "POST", "DELETE"]);
  });
});

describe("signed portal link route (issue #79)", () => {
  it("finds the route", () => {
    expect(linkFiles.map(relApp)).toEqual(expect.arrayContaining(["l/[token]/page.tsx", "l/[token]/actions.ts"]));
  });

  it("is public: it never asks for a staff or portal session", () => {
    for (const f of linkFiles) expect(code(f), relApp(f)).not.toMatch(/\b(requireStaff|requirePortal|requireStaffRoute)\(\)/);
  });

  it("makes no database call on GET: the page never reaches the redeem or the database", () => {
    const page = code(path.join(APP, "l", "[token]", "page.tsx"));
    expect(page).not.toMatch(/redeemPortalLink|app_portal_link_redeem|from "@\/db"|withTenant|anonymousContext/);
  });

  it("redeems only in the Server Action file, through redeemPortalLink()", () => {
    const withRedeem = linkFiles.filter((f) => /redeemPortalLink\(|app_portal_link_redeem/.test(code(f))).map(relApp);
    expect(withRedeem).toEqual(["l/[token]/actions.ts"]);
    expect(hasUseServerDirective(read(path.join(APP, "l", "[token]", "actions.ts")))).toBe(true);
  });

  it("never logs the token", () => {
    for (const f of linkFiles) expect(code(f), relApp(f)).not.toMatch(/console\.|logger\./);
  });
});

describe("Server Actions check the session themselves", () => {
  it("finds the action files and their exports", () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(10);
    expect(actions.length).toBeGreaterThanOrEqual(20);
    expect(actionFiles.map(relSrc)).toEqual(expect.arrayContaining(["app/staff/students/actions.ts", "app/portal/(app)/consent/actions.ts"]));
  });

  it.each(actions.map((a) => [a.id, a] as const))("%s calls its session check", (_id, a) => {
    const sf = read(a.file);
    const entry = exportedValues(sf).find((e) => e.name === a.name);
    expect(entry?.fn, `${a.id} must be a function declared in this file`).toBeTruthy();
    const checks = relApp(a.file).startsWith("portal/") ? PORTAL_CHECKS : STAFF_CHECKS;
    expect(callsAny(sf, entry?.fn as NonNullable<typeof entry>["fn"] & object, checks), `${a.id} must call ${[...checks].join("/")}()`).toBe(true);
  });

  it("the public list has no stale entries", () => {
    const found = new Set(actionFiles.flatMap((f) => exportedValues(read(f)).map((e) => `${relSrc(f)}#${e.name}`)));
    for (const id of publicActionIds) expect(found, id).toContain(id);
  });

  it("public actions are only the ones listed with a reason", () => {
    for (const id of publicActionIds) expect(PUBLIC_ACTIONS[id].length, id).toBeGreaterThan(10);
  });
});

describe("Route Handlers check the session themselves", () => {
  it("finds the routes", () => {
    expect(routeFiles.length).toBeGreaterThanOrEqual(10);
    expect(routes.length).toBeGreaterThanOrEqual(3);
  });

  it.each(routes.map(relApp))("%s: every handler calls requireStaffRoute()", (file) => {
    const sf = read(path.join(APP, file));
    const handlers = routeHandlers(sf);
    expect(handlers.length, "exports at least one HTTP method").toBeGreaterThan(0);
    for (const h of handlers) {
      expect(h.fn, `${h.name} must be a function declared in this file`).toBeTruthy();
      expect(callsAny(sf, h.fn as NonNullable<typeof h.fn>, ROUTE_CHECKS), `${h.name} must call requireStaffRoute()`).toBe(true);
    }
  });

  it("public routes are only the health check", () => {
    for (const f of PUBLIC_ROUTES) expect(routeFiles.map(relApp)).toContain(f);
    expect(PUBLIC_ROUTES.size).toBe(1);
  });
});

describe("pages check the session themselves", () => {
  // Pages hand the loading to Server Components below them (inside <Suspense>), so the call is
  // not always in the default export itself; the page file is checked as text, comments
  // stripped. The parser-based check above covers the entry points that are plain functions.
  it("finds the pages", () => {
    expect(staffPages.length).toBeGreaterThanOrEqual(5);
    expect(portalPages.length).toBeGreaterThanOrEqual(2);
  });

  it.each(staffPages.map(relApp))("%s calls requireStaff()", (file) => {
    expect(code(path.join(APP, file))).toMatch(/\brequireStaff\(\)/);
  });

  it.each(portalPages.map(relApp))("%s calls requirePortal()", (file) => {
    expect(code(path.join(APP, file))).toMatch(/\brequirePortal\(\)/);
  });
});
