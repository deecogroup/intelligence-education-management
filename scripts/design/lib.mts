// Helpers shared by the design scripts: capture-screens.mts (screenshots for docs/design) and
// build-demo.mts (the clickable demo, ADR 0015). Everything here talks to a locally seeded app and
// shows only generated, obviously fake sample data. Not part of the test suite.
//
// Environment (all optional):
//   CAPTURE_BASE_URL         default http://localhost:3000 (root domain; centers are <slug>.<host>)
//   DEMO_BASE_PATH           path prefix the app was built with (demo build only), e.g. /my-repo
//   PLAYWRIGHT_CHROMIUM_PATH use an installed Chromium instead of Playwright's own
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";

export const BASE = new URL(process.env.CAPTURE_BASE_URL ?? "http://localhost:3000");
/** The path prefix the app was built with (`DEMO_BASE_PATH`), without a trailing slash; "" normally. */
export const BASE_PATH = (process.env.DEMO_BASE_PATH ?? "").trim().replace(/\/+$/, "");
export const CENTER = "mau-a";
export const PASSWORD = "MatKhauMau#2026"; // public fake seed password (README)
export const WIDTHS = { desktop: 1280, phone: 375 } as const;
export type Width = keyof typeof WIDTHS;

/** Values that must never appear in published output (codes, cookies): collected as we go. */
export const secretsSeen = new Set<string>();

/** Full URL of an app path (without the base path) on the center's subdomain, or on the root domain. */
export const url = (p: string, center: string | null = CENTER) => {
  const u = new URL(BASE_PATH + p, BASE);
  if (center) u.hostname = `${center}.${u.hostname}`;
  return u.toString();
};

/** Removes the base path from an href or path: "/repo/staff" becomes "/staff". Query and hash stay. */
export function stripBase(p: string): string {
  if (!BASE_PATH) return p;
  if (p === BASE_PATH) return "/";
  return p.startsWith(`${BASE_PATH}/`) || p.startsWith(`${BASE_PATH}?`) ? p.slice(BASE_PATH.length) : p;
}

export function launchBrowser(): Promise<Browser> {
  return chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
}

export async function newContext(browser: Browser, width: Width): Promise<BrowserContext> {
  // Each context gets its own fake client address (documentation range, a different /64 each), so
  // sign-in rate limits never interfere.
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16);
  return browser.newContext({
    viewport: { width: WIDTHS[width], height: width === "phone" ? 812 : 800 },
    deviceScaleFactor: 1,
    locale: "vi-VN",
    timezoneId: "Asia/Ho_Chi_Minh",
    extraHTTPHeaders: { "x-forwarded-for": `2001:db8:${hex()}:${hex()}::${hex()}` },
  });
}

export async function staffSignIn(page: Page, role: string) {
  await page.goto(url("/login"));
  await page.getByLabel("Email").fill(`${role.replace("_", ".")}@${CENTER}.example`);
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await page.waitForURL(url("/staff"));
}

/** Portal sign-in with a one-time code read from the fake dev outbox (nothing is sent anywhere). */
export async function portalSignIn(page: Page, phone: string) {
  await page.goto(url("/portal/sign-in"));
  await page.getByLabel("Số điện thoại").fill(phone);
  await page.getByRole("button", { name: "Nhận mã xác nhận" }).click();
  await page.getByTestId("portal-code-sent").waitFor();
  const outbox = await page.context().newPage();
  let code = "";
  for (let i = 0; i < 20 && !code; i++) {
    await outbox.goto(url("/dev/outbox"));
    const entry = outbox.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`).first();
    if (await entry.count()) code = ((await entry.getByTestId("outbox-code").textContent()) ?? "").trim();
    else await outbox.waitForTimeout(500);
  }
  await outbox.close();
  if (!code) throw new Error("no one-time code in the fake outbox");
  secretsSeen.add(code);
  await page.getByLabel("Mã xác nhận").fill(code);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await page.waitForURL(/\/portal(\/consent)?$/);
  // With the consent feature flag on, a parent may be sent to the consent screen first. The redirect
  // happens while the page streams, so open that page itself: it sends a parent with nothing to
  // confirm on to the portal home.
  await page.goto(url("/portal/consent"));
  const confirm = page.getByRole("button", { name: "Xác nhận" });
  const home = page.locator('[data-shell="portal"] nav a[aria-current="page"]');
  await confirm.or(home).first().waitFor();
  if (await confirm.isVisible()) {
    for (const radio of await page.getByRole("radio", { name: "Đồng ý", exact: true }).all()) await radio.check();
    await confirm.click();
    await page.waitForURL((u) => !u.pathname.endsWith("/consent"));
  }
}

/** First link on the page whose path (base path removed) matches `pattern`; returns the app path. */
export async function firstHref(page: Page, pattern: RegExp): Promise<string> {
  const hrefs = await page.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const found = hrefs.map(stripBase).find((h) => pattern.test(h));
  if (!found) throw new Error(`no link matching ${pattern} on ${page.url()}`);
  return found;
}

/**
 * Moves the next scheduled session of the seed teacher's class TN1-A to today (local fake
 * database only), so the teacher's Today screen has something to show whatever the weekday.
 */
export async function moveSessionToToday() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
    console.warn("DATABASE_URL is not a localhost database: leaving the sessions as they are.");
    return;
  }
  const { db, close } = createDb(dbUrl, { max: 1 });
  try {
    // Row-level security applies to the app role: act as the center's owner, like a signed-in request.
    const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
    const owner = tenant.users.find((u) => u.role === "owner")!;
    const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    await withTenant(ctx, async (tx) => {
      const next = await tx.execute<{ id: string; day: string }>(sql`
        select s.id, (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day
        from class_session s join class c on c.id = s.class_id
        where c.code = 'TN1-A' and s.status = 'scheduled' and (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date >= ${today}::date
        order by s.starts_at limit 1`);
      if (!next[0] || next[0].day === today) return;
      const moved = await tx.execute(sql`update class_session set
        starts_at = (${today}::date + time '18:00') at time zone 'Asia/Ho_Chi_Minh',
        ends_at = (${today}::date + time '19:30') at time zone 'Asia/Ho_Chi_Minh' where id = ${next[0].id}`);
      if (moved.count === 0) console.warn("The session could not be moved to today; the Today screen may be empty.");
    }, db);
  } catch (e) {
    console.warn("Could not move a session to today:", (e as Error).message);
  } finally {
    await close();
  }
}

/**
 * Seed guardians whose child is in a class now (so the portal has a schedule to show), in random
 * order: a phone may get only a few codes per 15 minutes, so a rerun tries the next one.
 */
export function eligibleGuardianPhones(): string[] {
  const r = SEED_TENANTS[0].records;
  const inClass = new Set(r.schedule.classEnrolments.filter((ce) => ce.leftOn === null).map((ce) => ce.studentId));
  const links = r.studentGuardians.filter((l) => inClass.has(l.studentId));
  // The seeded class test results (scripts/db/seed-lib.mts, seedStudentCare: the first rostered student of
  // each branch) belong to these students; their guardians come first so "Kết quả học tập" (#174) is not empty.
  const withResult = new Set(
    SEED_TENANTS[0].branches.flatMap((b) => {
      const ce = r.schedule.classEnrolments.find((x) => x.branchId === b.id && r.students.find((s) => s.id === x.studentId)?.branchId === b.id);
      return ce ? [ce.studentId] : [];
    }),
  );
  return r.guardians
    .filter((g) => links.some((l) => l.guardianId === g.id))
    .map((g) => ({ phone: g.phone, key: Math.random() - (links.some((l) => l.guardianId === g.id && withResult.has(l.studentId)) ? 1 : 0) }))
    .sort((a, b) => a.key - b.key)
    .map((g) => g.phone);
}

/** Signs in as the first guardian that works; returns the phone used. */
export async function portalSignInAny(page: Page, phones: string[]): Promise<string> {
  for (const candidate of phones) {
    try {
      await portalSignIn(page, candidate);
      return candidate;
    } catch {
      // Rate limit reached for this phone: try the next guardian.
    }
  }
  throw new Error("no guardian could sign in (wait 15 minutes and run again)");
}

/** Records the context's cookie values as secrets (they must never reach published output). */
export async function noteCookies(context: BrowserContext) {
  for (const c of await context.cookies()) if (c.value.length >= 8) secretsSeen.add(c.value);
}
