import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Issue #6 / 0007: every entry point checks the session itself. Layouts do not re-render on
// client navigation and do not stop nested segments from rendering (Next.js
// guides/authentication.md, "Layouts and auth checks"), so a check in a layout is not enough.
//
// - Every page.tsx and Server Action file ("use server") under src/app/staff and
//   src/app/teacher calls requireStaff(); under src/app/portal it calls requirePortal(), except
//   the public sign-in pages in src/app/portal/sign-in (ADR 0010).
// - Signed portal links (src/app/l, issue #79, ADR 0010 §4) are public by design: the token is
//   the credential. Their page makes no database call (a chat-app preview must not use the link
//   up), and the only code that redeems a link is the Server Action file, through
//   redeemPortalLink() (anonymous context, per-IP throttle, audit).
// - Every route.ts under src/app/api calls requireStaffRoute() (401 instead of a redirect),
//   except the public endpoints listed below.
// Comments are stripped first, so mentioning the function in a comment does not count.

const APP = path.join(__dirname);
const STAFF_AREAS = ["staff", "teacher"];
const PORTAL_PUBLIC = /^portal\/sign-in\//;
/** Route Handlers that are public on purpose. Adding one needs a reviewer's agreement. */
const PUBLIC_ROUTES = new Set(["api/health/route.ts"]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const rel = (file: string) => path.relative(APP, file).split(path.sep).join("/");
const isServerActionFile = (file: string) => /^\s*["']use server["'];?/m.test(code(file));

const isEntry = (f: string) =>
  /(^|\/)page\.tsx?$/.test(rel(f)) || (/\.tsx?$/.test(f) && !f.endsWith(".test.ts") && isServerActionFile(f));
const pages = STAFF_AREAS.flatMap((area) => walk(path.join(APP, area))).filter(isEntry);
const portalPages = walk(path.join(APP, "portal")).filter((f) => isEntry(f) && !PORTAL_PUBLIC.test(rel(f)));
const routes = walk(path.join(APP, "api")).filter((f) => /(^|\/)route\.tsx?$/.test(rel(f)));

const linkFiles = walk(path.join(APP, "l"));

describe("signed portal link route (issue #79)", () => {
  it("finds the route", () => {
    expect(linkFiles.map(rel)).toEqual(expect.arrayContaining(["l/[token]/page.tsx", "l/[token]/actions.ts"]));
  });

  it("is public: it never asks for a staff or portal session", () => {
    for (const f of linkFiles) expect(code(f), rel(f)).not.toMatch(/\b(requireStaff|requirePortal|requireStaffRoute)\(\)/);
  });

  it("makes no database call on GET: the page never reaches the redeem or the database", () => {
    const page = code(path.join(APP, "l", "[token]", "page.tsx"));
    expect(page).not.toMatch(/redeemPortalLink|app_portal_link_redeem|from "@\/db"|withTenant|anonymousContext/);
  });

  it("redeems only in the Server Action file, through redeemPortalLink()", () => {
    const withRedeem = linkFiles.filter((f) => /redeemPortalLink\(|app_portal_link_redeem/.test(code(f))).map(rel);
    expect(withRedeem).toEqual(["l/[token]/actions.ts"]);
    expect(isServerActionFile(path.join(APP, "l", "[token]", "actions.ts"))).toBe(true);
  });

  it("never logs the token", () => {
    for (const f of linkFiles) expect(code(f), rel(f)).not.toMatch(/console\.|logger\./);
  });
});

describe("entry points check the session themselves", () => {
  it("finds the entry points", () => {
    expect(pages.length).toBeGreaterThanOrEqual(5);
    expect(portalPages.length).toBeGreaterThanOrEqual(2);
    expect(routes.length).toBeGreaterThanOrEqual(3);
  });

  it.each(pages.map(rel))("%s calls requireStaff()", (file) => {
    expect(code(path.join(APP, file))).toMatch(/\brequireStaff\(\)/);
  });

  it.each(portalPages.map(rel))("%s calls requirePortal()", (file) => {
    expect(code(path.join(APP, file))).toMatch(/\brequirePortal\(\)/);
  });

  it.each(routes.map(rel).filter((f) => !PUBLIC_ROUTES.has(f)))("%s calls requireStaffRoute()", (file) => {
    expect(code(path.join(APP, file))).toMatch(/\brequireStaffRoute\(\)/);
  });

  it("public routes are only the health check", () => {
    for (const f of PUBLIC_ROUTES) expect(routes.map(rel)).toContain(f);
  });
});
