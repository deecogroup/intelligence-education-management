import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type ts from "typescript";
import { describe, expect, it } from "vitest";
import { callsAny, exportedValues, fileCallsCheck, hasUseServerDirective, inlineServerFunctions, parse, refusesForeignOrigin, routeHandlers } from "./entry-point-ast";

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
// - Under src/app/admin (the platform support host, ADR 0027) every action and page calls
//   requireAdmin(), which checks the host and the admin session; the public ones (sign-in, setup)
//   are listed and call requireAdminHost(), so they are "not found" on every other host.
// - Every exported handler of every route.ts anywhere under src/app calls requireStaffRoute() (401
//   instead of a redirect), except the public endpoints listed in PUBLIC_ROUTES.
// - Every page.tsx anywhere under src/app is either listed in PUBLIC_PAGES with a reason, or calls
//   requireStaff() (under staff/ and teacher/) or requirePortal() (under portal/, except the public
//   sign-in pages, ADR 0010). A page in any other place and not listed fails the test.
// - Signed portal links (src/app/l, issue #79, ADR 0010 §4) are public by design: the token is
//   the credential. Their page makes no database call (a chat-app preview must not use the link
//   up), and the only code that redeems a link is the Server Action file, through
//   redeemPortalLink() (anonymous context, per-IP throttle, audit).

const SRC = path.resolve(__dirname, "..");
const APP = __dirname;
const STAFF_AREAS = ["staff", "teacher"];
const PORTAL_PUBLIC = /^portal\/sign-in\//;

/** Route Handlers that are public on purpose (api/metrics is guarded by a bearer token instead of a session). Adding one needs a reviewer's agreement. */
const PUBLIC_ROUTES = new Set(["api/health/route.ts", "api/health/ready/route.ts", "api/health/worker/route.ts", "api/metrics/route.ts", "api/webhooks/zalo/route.ts"]);

/**
 * Route Handlers whose mutating methods (POST, PUT, PATCH, DELETE) are called by something other
 * than a browser page of this center, and so do not check the Origin (issue #255, ADR 0007
 * "Security around the edges"): `<path under src/app>` with what protects it instead (a
 * provider signature for a webhook, a bearer token). Adding one needs a reviewer's agreement.
 * Every other mutating Route Handler refuses a request without a same-origin `Origin`.
 */
const NON_BROWSER_MUTATING_ROUTES: Record<string, string> = {
  "api/webhooks/zalo/route.ts": "called by Zalo, not a browser: the event signature protects it (ADR 0028 §2)",
};
const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Server Actions that are public on purpose, as `<path under src>#<export>`, with the reason.
 * Adding one needs a reviewer's agreement. A Server Action is a POST anyone can send, so each
 * entry says what protects it instead of a session.
 */
const PUBLIC_ACTIONS: Record<string, string> = {
  "lib/auth/actions.ts#signIn": "staff sign-in: password check, per-IP and per-email throttle (ADR 0004)",
  "app/admin/sign-in/actions.ts#adminSignIn": "support sign-in: admin host only, password and code, attempts counted per email and IP (ADR 0027 §3)",
  "app/admin/setup/[token]/actions.ts#completeAdminSetup": "support account setup: admin host only, the one-time link's token is the credential (ADR 0027 §2)",
  "lib/auth/actions.ts#signOut": "ends the caller's own session, whatever it is",
  "app/login/forgot/actions.ts#requestPasswordResetAction": "staff password reset request: same answer for every email, throttled (ADR 0004 §9, #179)",
  "app/login/reset/[token]/actions.ts#resetPasswordAction": "sets the password with a reset link: the token is the credential, single use (ADR 0004 §9, #179)",
  "app/login/invite/[token]/actions.ts#acceptInvitationAction": "sets the password with a staff invitation link: the token is the credential, single use (ADR 0004 §10, #77)",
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
const ADMIN_CHECKS: ReadonlySet<string> = new Set(["requireAdmin"]);
const ADMIN_HOST_CHECKS: ReadonlySet<string> = new Set(["requireAdminHost"]);

const actionFiles = walk(SRC).filter((f) => isSource(f) && hasUseServerDirective(read(f)));
const actions = actionFiles.flatMap((file) =>
  exportedValues(read(file))
    .map((e) => ({ file, id: `${relSrc(file)}#${e.name}`, name: e.name }))
    .filter((a) => !(a.id in PUBLIC_ACTIONS)),
);
const publicActionIds = Object.keys(PUBLIC_ACTIONS);

const routeFiles = walk(APP).filter((f) => /(^|\/)route\.tsx?$/.test(relApp(f)));
const routes = routeFiles.filter((f) => !PUBLIC_ROUTES.has(relApp(f)));

/** Pages that are public on purpose, as `<path under src/app>`, with the reason. Adding one needs a reviewer's agreement. */
const PUBLIC_PAGES: Record<string, string> = {
  "page.tsx": "home: the center's branded landing page or the neutral product page, no tenant data",
  "login/page.tsx": "staff sign-in page",
  "login/forgot/page.tsx": "staff forgot-password page: asks for an email, answers every address alike (ADR 0004 §9)",
  "login/reset/[token]/page.tsx": "staff password reset landing: the token is the credential; GET only reads the link's state (ADR 0004 §9)",
  "login/invite/[token]/page.tsx": "staff invitation landing: the token is the credential; GET only reads the link's state (ADR 0004 §10)",
  "portal/sign-in/page.tsx": "portal sign-in page (ADR 0010)",
  "admin/sign-in/page.tsx": "support sign-in page: admin host only (requireAdminHost())",
  "admin/setup/[token]/page.tsx": "support account setup: admin host only, the link's token is the credential; GET changes nothing",
  "zalo/page.tsx": "page of a Zalo link code (ADR 0029): the code is behind `#` and never reaches the server; it names no parent or child",
  "design-system/page.tsx": "static component gallery, no data",
  "dev/outbox/page.tsx": "development and test only: notFound() unless isDevLike()",
  "dev/zalo-inbound/page.tsx": "owner session, not in production: the page calls requireStaff() (ADR 0028 §7)",
  "l/[token]/page.tsx": "signed portal link landing: the token is the credential, no database call (ADR 0010 §4)",
};

const allPages = walk(APP)
  .filter((f) => /(^|\/)page\.tsx?$/.test(relApp(f)))
  .map(relApp);
const area = (p: string) => p.split("/")[0];
const staffPages = allPages.filter((p) => !(p in PUBLIC_PAGES) && STAFF_AREAS.includes(area(p)));
const portalPages = allPages.filter((p) => !(p in PUBLIC_PAGES) && area(p) === "portal" && !PORTAL_PUBLIC.test(p));
const adminPages = allPages.filter((p) => !(p in PUBLIC_PAGES) && area(p) === "admin");
const unclassifiedPages = allPages.filter((p) => !(p in PUBLIC_PAGES) && !STAFF_AREAS.includes(area(p)) && !["portal", "admin"].includes(area(p)));

const linkFiles = walk(path.join(APP, "l"));

/** The code without comments, for the few checks below that look for names. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

describe("the entry-point scanner (issue #62)", () => {
  const checks: ReadonlySet<string> = new Set(["requireStaff"]);
  const IMPORT = `import { requireStaff } from "@/lib/auth";\nimport { handleStaffAction, handleStaffRoute } from "@/lib/permissions";\n`;
  const calls = (source: string, { imports = IMPORT, name = "act" } = {}) => {
    const sf = parse(imports + source);
    const fn = exportedValues(sf).find((e) => e.name === name)?.fn;
    expect(fn, `export ${name}`).toBeTruthy();
    return callsAny(sf, fn as NonNullable<typeof fn>, checks);
  };

  it("accepts a call that runs first: in the handler, in a known wrapper's callback, in a helper", () => {
    expect(calls(`export async function act() { await requireStaff(); }`)).toBe(true);
    expect(calls(`export const act = async () => { const s = await requireStaff(); return s; };`)).toBe(true);
    expect(calls(`export const act = async () => requireStaff();`)).toBe(true);
    expect(calls(`export async function act() { "use server"; await requireStaff(); }`)).toBe(true);
    expect(calls(`export function act(r: Request) { return handleStaffRoute(r, async () => { await requireStaff(); }); }`)).toBe(true);
    expect(calls(`export async function act() { return handleStaffAction(async () => { const s = await requireStaff(); return s; }); }`)).toBe(true);
    expect(calls(`export async function act(r: Request) { const a = await handleStaffRoute(r, async () => { await requireStaff(); }); return noStore(a); }`)).toBe(true);
    expect(calls(`async function guard() { await requireStaff(); }\nexport async function act() { await guard(); }`)).toBe(true);
    expect(calls(`const guard = async () => requireStaff();\nexport async function act() { await guard(); }`)).toBe(true);
    expect(calls(`export async function act() { const id = parse(1); if (!id) throw new Error("x"); await requireStaff(); }`)).toBe(true);
  });

  it("accepts an alias or a namespace import of the real module, and a relative path to it", () => {
    expect(calls(`export async function act() { await rs(); }`, { imports: `import { requireStaff as rs } from "@/lib/auth";\n` })).toBe(true);
    expect(calls(`export async function act() { await auth.requireStaff(); }`, { imports: `import * as auth from "@/lib/auth";\n` })).toBe(true);
    expect(calls(`export async function act() { await requireStaff(); }`, { imports: `import { requireStaff } from "@/lib/auth/current";\n` })).toBe(true);
    const sf = parse(`import { requireStaff } from "./current";\nexport async function act() { await requireStaff(); }`, "/x/src/lib/auth/other.ts");
    expect(callsAny(sf, exportedValues(sf)[0].fn as ts.Node, checks)).toBe(true);
  });

  it("refuses a string literal, a comment, an import, or a name that is not called", () => {
    expect(calls(`export async function act() { return "requireStaff()"; }`)).toBe(false);
    expect(calls("export async function act() { return `requireStaff()`; }")).toBe(false);
    expect(calls(`export async function act() { /* requireStaff() */ }`)).toBe(false);
    expect(calls(`export async function act() { return requireStaff; }`)).toBe(false);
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

  // Bypasses the reviewer listed: every one must fail.
  it("refuses a check that does not run unconditionally and first", () => {
    expect(calls(`export async function act(x: boolean) { if (x) { await requireStaff(); } }`), "conditional").toBe(false);
    expect(calls(`export async function act(x: boolean) { if (x) return 1; await requireStaff(); }`), "early return").toBe(false);
    expect(calls(`export async function act() { try { await requireStaff(); } catch {} }`), "try/catch swallow").toBe(false);
    expect(calls(`export async function act() { try { await requireStaff(); } finally { } }`), "try").toBe(false);
    expect(calls(`export async function act() { await db.insert(); await requireStaff(); }`), "after side effect").toBe(false);
    expect(calls(`export async function act() { await fetch("x"); const s = await requireStaff(); return s; }`), "after await").toBe(false);
    expect(calls(`export async function act(x: boolean) { x && (await requireStaff()); }`), "&&").toBe(false);
    expect(calls(`export async function act() { false && requireStaff(); }`), "false &&").toBe(false);
    expect(calls(`export async function act(x: boolean) { x ? await requireStaff() : 0; }`), "?:").toBe(false);
    expect(calls(`export async function act() { await requireStaff().catch(() => null); }`), ".catch").toBe(false);
    expect(calls(`export async function act() { await requireStaff().then(() => 1); }`), ".then").toBe(false);
    expect(calls(`export async function act() { noop(() => requireStaff()); }`), "callback never run").toBe(false);
    expect(calls(`export async function act() { return noop(async () => { await requireStaff(); }); }`), "unknown wrapper").toBe(false);
    expect(calls(`export function act(r: Request) { return handleStaffRoute(r, async () => { if (r) return 1; await requireStaff(); }); }`), "wrapper early return").toBe(false);
    expect(calls(`export function act(r: Request) { return handleStaffRoute(r, async () => { try { await requireStaff(); } catch {} }); }`), "wrapper try/catch").toBe(false);
    expect(calls(`async function guard(x: boolean) { if (x) await requireStaff(); }\nexport async function act() { await guard(false); }`), "conditional helper").toBe(false);
  });

  // Review round 2: an async check that is not awaited, and effects before the check.
  it("refuses a check that is not awaited or returned", () => {
    expect(calls(`export async function act() { requireStaff(); await db.delete(); }`), "not awaited").toBe(false);
    expect(calls(`export async function act() { const p = requireStaff(); await db.delete(); await p; }`), "stored promise").toBe(false);
    expect(calls(`export async function act(r: Request) { handleStaffRoute(r, async () => { await requireStaff(); }); }`), "wrapper not awaited").toBe(false);
    expect(calls(`export function act(r: Request) { return handleStaffRoute(r, async () => { requireStaff(); await db.delete(); }); }`), "not awaited in wrapper callback").toBe(false);
    expect(calls(`async function guard() { requireStaff(); }\nexport async function act() { await guard(); }`), "not awaited in helper").toBe(false);
    expect(calls(`async function guard() { await requireStaff(); }\nexport async function act() { guard(); await db.delete(); }`), "helper not awaited").toBe(false);
    expect(calls(`export const act = () => { requireStaff(); };`), "arrow block").toBe(false);
    expect(calls(`export async function act() { await ignore(requireStaff()); }`), "swallowing helper").toBe(false);
    expect(calls(`export async function act() { await requireStaff().catch(() => null); }`), "swallowed").toBe(false);
  });

  it("refuses any effect before the check, wherever it sits", () => {
    const refused: Record<string, string> = {
      "call statement": `db.delete(x); await requireStaff();`,
      "writeFileSync": `writeFileSync("f", "x"); await requireStaff();`,
      "variable initializer": `const x = db.delete(); await requireStaff();`,
      "loop": `for (const r of rows) db.delete(r); await requireStaff();`,
      "new": `new Deleter(); await requireStaff();`,
      "tagged template": "sql`delete from t`; await requireStaff();",
      "setTimeout": `setTimeout(() => db.delete(), 0); await requireStaff();`,
      "earlier argument": `f(db.delete(), await requireStaff());`,
      "callee": `db.delete().run(await requireStaff());`,
      "argument of the check": `await requireStaff(db.delete());`,
      "inside a condition": `if (db.delete()) { } await requireStaff();`,
      "in a ternary": `const x = y ? db.delete() : 1; await requireStaff();`,
      "member call chain": `a.b.c(); await requireStaff();`,
      "iife": `(() => db.delete())(); await requireStaff();`,
    };
    for (const [why, body] of Object.entries(refused)) {
      expect(calls(`export async function act() { ${body} }`), why).toBe(false);
      expect(calls(`export function act(r: Request) { return handleStaffRoute(r, async () => { ${body} }); }`), `wrapper callback: ${why}`).toBe(false);
      expect(calls(`async function guard() { ${body} }\nexport async function act() { await guard(); }`), `helper: ${why}`).toBe(false);
    }
    expect(calls(`export function act(r: Request) { db.delete(); return handleStaffRoute(r, async () => { await requireStaff(); }); }`), "before return of wrapper").toBe(false);
    expect(calls(`export function act(r: Request) { return handleStaffRoute(db.delete(), async () => { await requireStaff(); }); }`), "wrapper argument").toBe(false);
  });

  it("allows pure input parsing and a thrown error before the check", () => {
    expect(calls(`export async function act(id: string) { const n = Number(id); if (!n) throw new Error("bad"); await requireStaff(); }`)).toBe(true);
  });

  it("refuses an await in the check's own arguments (the check would not run first)", () => {
    expect(calls(`export async function act() { await requireStaff(await Promise.resolve(1)); }`), "await in argument runs the check last").toBe(false);
  });

  it("sees destructuring and loop reassignment of a function", () => {
    const unreadable = (src: string) => exportedValues(parse(IMPORT + src)).find((e) => e.name === "act")?.fn;
    expect(unreadable(`async function act() { await requireStaff(); }\n[act] = [async () => 1];\nexport { act };`), "array").toBeNull();
    expect(unreadable(`async function act() { await requireStaff(); }\n({ act } = { act: async () => 1 });\nexport { act };`), "object").toBeNull();
    expect(unreadable(`async function act() { await requireStaff(); }\n({ x: act } = { x: async () => 1 });\nexport { act };`), "object renamed").toBeNull();
    expect(unreadable(`async function act() { await requireStaff(); }\nfor (act of []) {}\nexport { act };`), "for-of").toBeNull();
    expect(calls(`let guard = async () => { await requireStaff(); };\n[guard] = [async () => {}];\nexport async function act() { await guard(); }`), "helper").toBe(false);
  });

  it("refuses a check name that is declared or imported from somewhere else", () => {
    const own = `export async function act() { const requireStaff = async () => 1; await requireStaff(); }`;
    expect(calls(own, { imports: "" }), "local shadow").toBe(false);
    expect(calls(own), "local shadow of the import").toBe(false);
    expect(calls(`export async function act(requireStaff: () => void) { await requireStaff(); }`), "parameter shadow").toBe(false);
    expect(calls(`export async function act() { { function requireStaff() {} await requireStaff(); } }`), "block shadow").toBe(false);
    expect(calls(`async function requireStaff() {}\nexport async function act() { await requireStaff(); }`, { imports: "" }), "declared in the file").toBe(false);
    expect(calls(`export async function act() { await requireStaff(); }`, { imports: "" }), "not imported").toBe(false);
    expect(calls(`export async function act() { await requireStaff(); }`, { imports: `import { requireStaff } from "./fake";\n` }), "fake module").toBe(false);
    expect(calls(`export async function act() { await requireStaff(); }`, { imports: `import { requireStaff } from "@/lib/fake";\n` }), "fake alias module").toBe(false);
    expect(calls(`export async function act() { await rs(); }`, { imports: `import { requireStaff as rs } from "./fake";\n` }), "alias from fake module").toBe(false);
    expect(calls(`export async function act() { await requireStaff(); }`, { imports: `import { somethingElse as requireStaff } from "@/lib/auth";\n` }), "other name aliased").toBe(false);
    expect(calls(`export async function act() { await auth.requireStaff(); }`, { imports: `import * as auth from "./fake";\n` }), "namespace from fake module").toBe(false);
    expect(calls(`export async function act() { await requireStaff(); }`, { imports: `import type { requireStaff } from "@/lib/auth";\n` }), "type-only import").toBe(false);
    expect(calls(`export async function act(r: Request) { return handleStaffRoute(r, async () => { await requireStaff(); }); }`, { imports: `import { requireStaff } from "@/lib/auth";\nimport { handleStaffRoute } from "./fake";\n` }), "fake wrapper").toBe(false);
  });

  it("does not take a nested function for a top-level one (name collision)", () => {
    expect(
      calls(`function guard() {}\nfunction other() { function guard() { return requireStaff(); } return guard; }\nexport async function act() { await guard(); }`),
      "nested guard declared last",
    ).toBe(false);
    expect(calls(`function other() { const guard = () => requireStaff(); return guard; }\nfunction guard() {}\nexport async function act() { await guard(); }`)).toBe(false);
  });

  it("refuses an exported function that is reassigned", () => {
    const unreadable = (src: string) => exportedValues(parse(IMPORT + src)).find((e) => e.name === "act")?.fn;
    expect(unreadable(`export let act = async () => { await requireStaff(); };\nact = async () => 1;`), "export let reassigned").toBeNull();
    expect(unreadable(`export let act = async () => { await requireStaff(); };`), "export let").toBeNull();
    expect(unreadable(`export var act = async () => { await requireStaff(); };`), "export var").toBeNull();
    expect(unreadable(`export async function act() { await requireStaff(); }\nact = async () => 1 as never;`), "function reassigned").toBeNull();
    expect(calls(`let guard = async () => { await requireStaff(); };\nguard = async () => {};\nexport async function act() { await guard(); }`), "helper let reassigned").toBe(false);
    expect(calls(`const guard = async () => requireStaff();\nexport async function act() { await guard(); }\nlet n = 0; n++;`)).toBe(true);
  });

  it("finds inline Server Actions with a function-level directive", () => {
    const sf = parse(`export default function Page() { async function a() { "use server"; await x(); }\n const b = async () => { "use server"; };\n async function c() { await y(); } }`);
    expect(inlineServerFunctions(sf)).toHaveLength(2);
    const ok = parse(IMPORT + `export default function Page() { async function a() { "use server"; await requireStaff(); } }`);
    expect(inlineServerFunctions(ok).map((f) => callsAny(ok, f, checks))).toEqual([true]);
    const bad = parse(IMPORT + `export default function Page() { async function a() { "use server"; await db.write(); } }`);
    expect(inlineServerFunctions(bad).map((f) => callsAny(bad, f, checks))).toEqual([false]);
  });

  it("checks pages over the whole file: any function calling the imported check; strings do not count", () => {
    const f = (src: string) => fileCallsCheck(parse(IMPORT + src), checks);
    expect(f(`async function Data() { await requireStaff(); }\nexport default function Page() { return null; }`)).toBe(true);
    expect(f(`export default function Page() { return "requireStaff()"; }`)).toBe(false);
    expect(f("export default function Page() { return `requireStaff()`; } // requireStaff()")).toBe(false);
    expect(f(`export default function Page() { const requireStaff = () => 1; requireStaff(); return null; }`)).toBe(false);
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

describe("Zalo simulator (issue #135, ADR 0028 §7)", () => {
  const dir = path.join(APP, "dev", "zalo-inbound");

  it("checks the staff session, the owner and the deployment in the page and in the actions", () => {
    for (const f of ["page.tsx", "actions.ts"]) {
      const file = path.join(dir, f);
      expect(fileCallsCheck(read(file), STAFF_CHECKS), f).toBe(true);
      expect(code(file), f).toMatch(/simulatorOpen\(\)/);
      expect(code(file), f).toMatch(/"write", "settings"/);
    }
  });
});

const resetFiles = walk(path.join(APP, "login")).filter(isSource);

describe("password reset pages (issue #179, ADR 0004 §9)", () => {
  it("finds the pages and actions", () => {
    expect(resetFiles.map(relApp)).toEqual(
      expect.arrayContaining(["login/forgot/page.tsx", "login/forgot/actions.ts", "login/reset/[token]/page.tsx", "login/reset/[token]/actions.ts"]),
    );
  });

  it("are public: they never ask for a staff or portal session", () => {
    for (const f of resetFiles) expect(code(f), relApp(f)).not.toMatch(/\b(requireStaff|requirePortal|requireStaffRoute)\(\)/);
  });

  it("the reset page only reads the link's state on GET: it never redeems, and asks for no Referer", () => {
    const file = path.join(APP, "login", "reset", "[token]", "page.tsx");
    const page = code(file);
    expect(page).not.toMatch(/redeemPasswordReset|app_password_reset_redeem|withTenant/);
    expect(readFileSync(file, "utf8")).toMatch(/referrer:\s*"no-referrer"/);
  });

  it("only the Server Action redeems a link, and both actions check the Origin", () => {
    const withRedeem = resetFiles.filter((f) => /redeemPasswordReset\(/.test(code(f))).map(relApp);
    expect(withRedeem).toEqual(["login/reset/[token]/actions.ts"]);
    for (const f of ["forgot/actions.ts", "reset/[token]/actions.ts"]) {
      const file = path.join(APP, "login", f);
      expect(hasUseServerDirective(read(file)), f).toBe(true);
      expect(code(file), f).toMatch(/isSameOriginRequest\(/);
    }
  });

  it("never log the token, the email or the password", () => {
    for (const f of resetFiles) {
      const calls = code(f).match(/console\.\w+\([^)]*\)/g) ?? [];
      for (const c of calls) expect(c, relApp(f)).toMatch(/^console\.\w+\("[^"$]*"\)$/);
    }
  });
});

describe("staff invitation page (issue #77, ADR 0004 §10)", () => {
  const dir = path.join(APP, "login", "invite", "[token]");
  const files = walk(dir).filter(isSource);

  it("finds the page and the action", () => {
    expect(files.map(relApp)).toEqual(expect.arrayContaining(["login/invite/[token]/page.tsx", "login/invite/[token]/actions.ts"]));
  });

  it("is public: it never asks for a staff or portal session", () => {
    for (const f of files) expect(code(f), relApp(f)).not.toMatch(/\b(requireStaff|requirePortal|requireStaffRoute)\(\)/);
  });

  it("only reads the link's state on GET: it never accepts, and asks for no Referer", () => {
    const file = path.join(dir, "page.tsx");
    expect(code(file)).not.toMatch(/acceptInvitation|app_staff_invitation_redeem|withTenant/);
    expect(readFileSync(file, "utf8")).toMatch(/referrer:\s*"no-referrer"/);
    expect(readFileSync(file, "utf8")).toMatch(/robots:\s*\{\s*index:\s*false/);
  });

  it("only the Server Action accepts a link, and it checks the Origin", () => {
    expect(files.filter((f) => /acceptInvitation\(/.test(code(f))).map(relApp)).toEqual(["login/invite/[token]/actions.ts"]);
    const file = path.join(dir, "actions.ts");
    expect(hasUseServerDirective(read(file))).toBe(true);
    expect(code(file)).toMatch(/isSameOriginRequest\(/);
  });

  it("never logs the token, the email or the password", () => {
    for (const f of files) {
      const calls = code(f).match(/console\.\w+\([^)]*\)/g) ?? [];
      for (const c of calls) expect(c, relApp(f)).toMatch(/^console\.\w+\("[^"$]*"\)$/);
    }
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
    const rel = relApp(a.file);
    const checks = rel.startsWith("portal/") ? PORTAL_CHECKS : rel.startsWith("admin/") ? ADMIN_CHECKS : STAFF_CHECKS;
    expect(callsAny(sf, entry?.fn as NonNullable<typeof entry>["fn"] & object, checks), `${a.id} must call ${[...checks].join("/")}()`).toBe(true);
  });

  it("inline Server Actions (function-level directive) in other files check the session too", () => {
    const inline = walk(SRC)
      .filter((f) => isSource(f) && /["']use server["']/.test(readFileSync(f, "utf8")))
      .map((f) => ({ f, sf: read(f) }))
      .filter(({ sf }) => !hasUseServerDirective(sf))
      .flatMap(({ f, sf }) => inlineServerFunctions(sf).map((fn) => ({ f, sf, fn })));
    for (const { f, sf, fn } of inline) {
      const checks = relSrc(f).startsWith("app/portal/") ? PORTAL_CHECKS : STAFF_CHECKS;
      expect(callsAny(sf, fn, checks), `${relSrc(f)}: inline action must call ${[...checks].join("/")}() first`).toBe(true);
    }
  });

  it("the public list has no stale entries", () => {
    const found = new Set(actionFiles.flatMap((f) => exportedValues(read(f)).map((e) => `${relSrc(f)}#${e.name}`)));
    for (const id of publicActionIds) expect(found, id).toContain(id);
  });

  it("public actions are only the ones listed with a reason", () => {
    for (const id of publicActionIds) expect(PUBLIC_ACTIONS[id].length, id).toBeGreaterThan(10);
  });
});

describe("platform support host (issue #185, ADR 0027)", () => {
  const dir = path.join(APP, "admin");
  const files = walk(dir).filter(isSource);
  const publicActions = ["sign-in/actions.ts", "setup/[token]/actions.ts"];

  it("finds the pages and actions", () => {
    expect(files.map(relApp)).toEqual(expect.arrayContaining(["admin/page.tsx", "admin/actions.ts", ...publicActions.map((f) => `admin/${f}`)]));
    expect(adminPages).toContain("admin/page.tsx");
  });

  it("public actions check the host first and the Origin", () => {
    for (const f of publicActions) {
      const sf = read(path.join(dir, f));
      for (const e of exportedValues(sf)) expect(callsAny(sf, e.fn as ts.Node, ADMIN_HOST_CHECKS), `${f}#${e.name}`).toBe(true);
      expect(code(path.join(dir, f)), f).toMatch(/isSameOriginRequest\(/);
    }
  });

  it("public pages check the host", () => {
    for (const p of ["sign-in/page.tsx", "setup/[token]/page.tsx"]) expect(fileCallsCheck(read(path.join(dir, p)), ADMIN_HOST_CHECKS), p).toBe(true);
  });

  it("every signed-in action checks the Origin, and every screen of a visit is opened through VisitScreen", () => {
    const actions = path.join(dir, "actions.ts");
    const names = exportedValues(read(actions)).map((e) => e.name).sort();
    expect(names).toEqual(["adminSignOut", "endSupportVisit", "findSupportCenter", "openSupportVisit", "requestSupportAccess", "withdrawSupportRequest"]);
    expect(code(actions).match(/isSameOriginRequest\(/g)).toHaveLength(names.length);
    for (const p of ["visits/[id]/page.tsx", "visits/[id]/delivery/page.tsx", "visits/[id]/imports/page.tsx"]) {
      expect(code(path.join(dir, p)), p).toMatch(/requireAdmin\(\)[\s\S]*<VisitScreen /);
    }
    // No prefetch: a screen load is one entry in the center's log.
    const screen = code(path.join(dir, "_components", "visit-screen.tsx"));
    expect(screen).toMatch(/beginPageView\(\)[\s\S]*readView\(/);
    expect(screen).not.toMatch(/next\/link/);
  });

  it("never touches center sessions, and center code never reads the admin cookie", () => {
    for (const f of files) expect(code(f), relApp(f)).not.toMatch(/\b(requireStaff|requirePortal|requireStaffRoute|getSession)\b/);
    const adminOnly = /^(app\/admin|lib\/auth\/admin|features\/support-access\/admin)\/|^proxy\.ts$/;
    const readers = walk(SRC)
      .filter((f) => isSource(f) && !adminOnly.test(relSrc(f)))
      .filter((f) => /readAdminCookie|adminCookieOptions|iem_admin_session/.test(code(f)));
    expect(readers.map(relSrc)).toEqual([]);
  });

  it("uses no cache and logs nothing it was given", () => {
    for (const f of [...files, ...walk(path.join(SRC, "features", "support-access", "admin")).filter(isSource)]) {
      expect(code(f), relSrc(f)).not.toMatch(/use cache/);
      for (const c of code(f).match(/console\.\w+\([^)]*\)/g) ?? []) expect(c, relSrc(f)).toMatch(/^console\.\w+\("[^"$]*"\)$/);
    }
  });
});

describe("platform support access, the center owner's side (issue #185)", () => {
  const actions = path.join(SRC, "features", "support-access", "center", "actions.ts");
  const page = path.join(APP, "staff", "settings", "support-access", "page.tsx");

  it("the page and every action check the staff session, the feature flag and the owner", () => {
    expect(exportedValues(read(actions)).map((e) => e.name).sort()).toEqual(["cancelSupportApprovalAction", "decideSupportAccessAction", "endSupportAccessAction"]);
    for (const e of exportedValues(read(actions))) expect(callsAny(read(actions), e.fn as ts.Node, STAFF_CHECKS), e.name).toBe(true);
    expect(code(actions)).toMatch(/supportAccessEnabled\(\)[\s\S]*authorize\(session, "write", "settings"\)[\s\S]*withTenant/);
    expect(code(page)).toMatch(/supportAccessEnabled\(\)\) notFound\(\)[\s\S]*checkPageAccess\(session, "read", "settings"\)[\s\S]*withTenant/);
  });

  it("never reaches the support login's side", () => {
    for (const f of [actions, page, path.join(SRC, "features", "support-access", "center", "service.ts")]) expect(code(f), relSrc(f)).not.toMatch(/@\/db\/support|support-access\/admin|requireAdmin/);
  });
});

describe("Route Handlers check the session themselves", () => {
  it("finds the routes", () => {
    expect(routeFiles.length).toBeGreaterThanOrEqual(10);
    expect(routes.length).toBeGreaterThanOrEqual(3);
  });

  it.each(routes.map(relApp))("%s: every handler calls its session check (requireStaffRoute(), requirePortal() under portal/)", (file) => {
    const sf = read(path.join(APP, file));
    const handlers = routeHandlers(sf);
    expect(handlers.length, "exports at least one HTTP method").toBeGreaterThan(0);
    for (const h of handlers) {
      expect(h.fn, `${h.name} must be a function declared in this file`).toBeTruthy();
      // Portal routes (the receipt PDF, issue #132) check the portal session, never a staff one.
      const checks = file.startsWith("portal/") ? PORTAL_CHECKS : ROUTE_CHECKS;
      expect(callsAny(sf, h.fn as NonNullable<typeof h.fn>, checks), `${h.name} must call ${[...checks].join("/")}()`).toBe(true);
    }
  });

  it.each(routeFiles.map(relApp).filter((f) => !(f in NON_BROWSER_MUTATING_ROUTES)))(
    "%s: every mutating handler checks the Origin (isSameOriginRequest(), or importJobRoute with mutating: true)",
    (file) => {
      const sf = read(path.join(APP, file));
      for (const h of routeHandlers(sf).filter((x) => MUTATING_METHODS.has(x.name))) {
        expect(h.fn, `${h.name} must be a function declared in this file`).toBeTruthy();
        expect(refusesForeignOrigin(h.fn as NonNullable<typeof h.fn>), `${h.name} must refuse a missing or foreign Origin`).toBe(true);
      }
    },
  );

  it("the Origin guard scanner counts only a real refusing guard", () => {
    const fn = (src: string) => parse(`export async function POST(request: Request) {\n${src}\n}`, "x.ts").statements[0];
    expect(refusesForeignOrigin(fn("if (!isSameOriginRequest(request.headers)) return errorResponse('x');"))).toBe(true);
    expect(refusesForeignOrigin(fn("if (!s || !isSameOriginRequest(request.headers)) { throw new Error('x'); }"))).toBe(true);
    expect(refusesForeignOrigin(fn("return importJobRoute(request, s, id, { mutating: true, write: true }, async () => 1);"))).toBe(true);
    expect(refusesForeignOrigin(fn("return importJobRoute(request, s, id, { write: true, mutating: true }, async () => 1);"))).toBe(true);
    expect(refusesForeignOrigin(fn("// isSameOriginRequest(\nconst t = 'isSameOriginRequest(';"))).toBe(false);
    expect(refusesForeignOrigin(fn("isSameOriginRequest(request.headers);"))).toBe(false);
    expect(refusesForeignOrigin(fn("if (isSameOriginRequest(request.headers)) return 1;"))).toBe(false);
    expect(refusesForeignOrigin(fn("if (!isSameOriginRequest(request.headers)) { log(); }"))).toBe(false);
    expect(refusesForeignOrigin(fn("return importJobRoute(request, s, id, { mutating: false }, async () => 1);"))).toBe(false);
  });

  it("importJobRoute checks the Origin for mutating calls", () => {
    expect(code(path.join(SRC, "features", "import", "route-support.ts"))).toMatch(/opts\.mutating && !isSameOriginRequest\(request\.headers\)/);
  });

  it("the non-browser mutating route list has no stale entries, and each says what protects it", () => {
    for (const [f, reason] of Object.entries(NON_BROWSER_MUTATING_ROUTES)) {
      expect(routeFiles.map(relApp)).toContain(f);
      expect(reason.length).toBeGreaterThan(10);
    }
  });

  it("public routes are only the health checks, the token-protected metrics and the signed Zalo webhook", () => {
    for (const f of PUBLIC_ROUTES) expect(routeFiles.map(relApp)).toContain(f);
    expect(PUBLIC_ROUTES.size).toBe(5);
  });
});

describe("pages check the session themselves", () => {
  // Pages hand the loading to Server Components below them (inside <Suspense>), so the call is
  // not always in the default export itself: the page file must contain a real call of the
  // imported check in any of its functions (strings and comments do not count).
  it("finds the pages", () => {
    expect(staffPages.length).toBeGreaterThanOrEqual(5);
    expect(portalPages.length).toBeGreaterThanOrEqual(2);
  });

  it.each(adminPages)("%s calls requireAdmin()", (file) => {
    expect(fileCallsCheck(read(path.join(APP, file)), ADMIN_CHECKS)).toBe(true);
  });

  it("every page outside staff/, teacher/ and portal/ is listed as public with a reason", () => {
    expect(unclassifiedPages, "a new page in a new area needs a session check or a PUBLIC_PAGES entry").toEqual([]);
  });

  it("the public page list has no stale entries", () => {
    for (const [p, why] of Object.entries(PUBLIC_PAGES)) {
      expect(allPages, p).toContain(p);
      expect(why.length, p).toBeGreaterThan(10);
    }
  });

  it.each(staffPages)("%s calls requireStaff()", (file) => {
    expect(fileCallsCheck(read(path.join(APP, file)), STAFF_CHECKS)).toBe(true);
  });

  it.each(portalPages)("%s calls requirePortal()", (file) => {
    expect(fileCallsCheck(read(path.join(APP, file)), PORTAL_CHECKS)).toBe(true);
  });
});
