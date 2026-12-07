import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { sectionSegments, type ShellKind } from "../../src/components/shells/nav-config";
import { can, type PermissionContext } from "../../src/lib/permissions/map";
import { staffSectionPermission, type SectionPermission } from "../../src/lib/permissions/sections";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { deniedEntriesOf, SEED, seedUser } from "./db";
import { SESSION_COOKIE, signIn } from "./sign-in";

// Tenant-isolation and permission suite for staff and teacher pages (issue #7 AC3, AC4).
// Pages are discovered from src/app/staff and src/app/teacher; `[section]` is expanded from the
// navigation config. A new static staff page must declare its permission in PAGE_PERMISSIONS
// (null = open to all staff), otherwise the discovery test fails.

const APP_DIR = path.join(__dirname, "..", "..", "src", "app");
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const BRANCH_COOKIE = "__Host-iem_branch";

/** The permission each staff page checks with checkPageAccess(); "[section]" pages use sections.ts. */
const PAGE_PERMISSIONS: Record<string, SectionPermission | "per-section"> = {
  "/staff": null,
  "/staff/[section]": "per-section",
  "/staff/students/import": { action: "write", resource: "import" },
};

type StaffPage = { path: string; permission: SectionPermission; shell: ShellKind };

function pagePatterns(dir: string, segments: string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue;
      const next = /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name];
      found.push(...pagePatterns(path.join(dir, entry.name), next));
    } else if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name)) {
      found.push(`/${segments.join("/")}`);
    }
  }
  return found.sort();
}

/** Every concrete page URL of a shell, with the permission it needs. */
function discoverPages(shell: "staff" | "teacher"): { patterns: string[]; pages: StaffPage[] } {
  const patterns = pagePatterns(path.join(APP_DIR, shell), [shell]);
  const pages: StaffPage[] = [];
  for (const pattern of patterns) {
    const declared = shell === "staff" ? PAGE_PERMISSIONS[pattern] : null;
    if (pattern.endsWith("/[section]")) {
      for (const section of sectionSegments(shell)) {
        const p = pattern.replace("[section]", section);
        // A static page with the same path wins over the dynamic one.
        if (patterns.includes(p)) continue;
        pages.push({ path: p, permission: shell === "staff" ? staffSectionPermission(section) : null, shell });
      }
    } else if (!pattern.includes("[")) {
      pages.push({ path: pattern, permission: declared === "per-section" || declared === undefined ? null : declared, shell });
    }
  }
  return { patterns, pages };
}

const STAFF = discoverPages("staff");
const TEACHER = discoverPages("teacher");
const desktopOnly = (info: TestInfo) => test.skip(info.project.name !== "desktop", "runs once (desktop project)");

const ctxOf = (role: string): PermissionContext => {
  const u = seedUser(SEED.A, role);
  return {
    tenantId: SEED.A.id,
    userId: u.id,
    role: u.role,
    branchIds: u.role === "owner" ? SEED.A.branches.map((b) => b.id) : u.branchIds,
  };
};

/** Waits until the page's own content (heading or refusal) is rendered. */
async function settled(page: Page) {
  await expect(page.locator("main").getByRole("heading", { level: 1 }).or(page.getByText(FORBIDDEN_TEXT)).first()).toBeVisible();
}

test("discovery: every staff page declares its permission, and the dynamic sections expand", ({}, info) => {
  desktopOnly(info);
  for (const pattern of STAFF.patterns) {
    if (pattern.includes("[") && !pattern.endsWith("/[section]")) {
      throw new Error(`${pattern}: teach isolation-pages.spec.ts how to fill this segment`);
    }
    expect(Object.hasOwn(PAGE_PERMISSIONS, pattern), `${pattern}: add it to PAGE_PERMISSIONS`).toBe(true);
  }
  for (const pattern of Object.keys(PAGE_PERMISSIONS)) expect(STAFF.patterns, "stale PAGE_PERMISSIONS entry").toContain(pattern);
  expect(STAFF.pages.map((p) => p.path)).toEqual(expect.arrayContaining(["/staff", "/staff/tuition", "/staff/students/import"]));
  expect(TEACHER.pages.length).toBeGreaterThan(1);
});

test("center A's session replayed on center B's subdomain opens no staff or teacher page", async ({ page, baseURL, context }, info) => {
  desktopOnly(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const session = (await context.cookies()).find((c) => c.name === SESSION_COOKIE)!;
  await context.addCookies([{ ...session, domain: new URL(centerUrl(baseURL, CENTER_B.label)).hostname }]);
  for (const p of [...STAFF.pages, ...TEACHER.pages]) {
    await page.goto(centerUrl(baseURL, CENTER_B.label, p.path));
    await expect(page, p.path).toHaveURL(centerUrl(baseURL, CENTER_B.label, "/login"));
    await expect(page.getByText(CENTER_A.name)).toHaveCount(0);
  }
});

// Permission matrix for pages: each seeded role of center A against every staff page that
// checks a permission. The refusal is shown in the page and audited (`permission.denied`).
for (const role of ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"]) {
  test(`${role}: staff pages open or refuse exactly as the permission map says, and refusals are audited`, async ({ page, baseURL }) => {
    const since = new Date(Date.now() - 1000);
    const ctx = ctxOf(role);
    await signIn(page, baseURL, CENTER_A.label, role);
    const denied: string[] = [];
    for (const p of STAFF.pages) {
      const allowed = p.permission === null || can(ctx, p.permission.action, p.permission.resource);
      await page.goto(centerUrl(baseURL, CENTER_A.label, p.path));
      await settled(page);
      await expect(page.getByText(FORBIDDEN_TEXT), `${role} ${p.path}`).toHaveCount(allowed ? 0 : 1);
      if (!allowed && p.permission) denied.push(`${p.permission.resource}.${p.permission.action}`);
    }
    // Not vacuous: settings is owner-only, so every other role meets at least one refusal.
    if (role === "owner") expect(denied).toEqual([]);
    else expect(denied.length, `${role} should be refused somewhere`).toBeGreaterThan(0);
    const entries = await deniedEntriesOf(SEED.A, ctx.userId, since);
    const keys = entries.map((e) => e.data?.permission);
    for (const key of denied) expect(keys, `${role}: audit entry for ${key}`).toContain(key);
    for (const e of entries) expect(e.data?.role).toBe(role);
  });
}

test("a branch-1 user with the branch cookie set to branch 2 (or another center's branch) sees only branch 1", async ({ page, baseURL, context }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const [branch1, branch2] = SEED.A.branches;
  const host = new URL(centerUrl(baseURL, CENTER_A.label)).hostname;
  for (const value of [branch2.id, SEED.B.branches[0].id]) {
    await context.addCookies([{ name: BRANCH_COOKIE, value, domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    // The import page offers the user's branches and starts on the cookie's branch if allowed.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    const picker = page.getByRole("combobox", { name: "Chi nhánh" }).last();
    await expect(picker).toHaveText(branch1.name);
    await picker.click();
    await expect(page.getByRole("option")).toHaveText([branch1.name]);
    await page.keyboard.press("Escape");
    for (const p of STAFF.pages) {
      await page.goto(centerUrl(baseURL, CENTER_A.label, p.path));
      await settled(page);
      await expect(page.getByText(branch2.name), `${p.path} with cookie ${value}`).toHaveCount(0);
      await expect(page.getByText(SEED.B.branches[0].name)).toHaveCount(0);
    }
  }
});
