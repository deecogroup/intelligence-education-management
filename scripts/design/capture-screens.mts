// Captures the screenshots of the visual guide (docs/design/README.md) from a locally seeded app.
// Not part of the test suite. Everything it shows is generated, obviously fake sample data.
//
// Prerequisites (see docs/design/README.md): `pnpm db:migrate && pnpm db:seed`, then a production
// build running at http://localhost:3000 with these variables (all local, fake, public values):
//   PORT=3000 APP_ROOT_DOMAIN=localhost:3000 TRUSTED_PROXY_HOPS=1 DEPLOY_ENV=test OTP_CHANNEL=fake
//   AUTH_EMAIL_HMAC_KEY=<any 32+ characters> FILE_STORAGE_DIR=<any directory>
//   FEATURE_IMPORT_WIZARD=on FEATURE_PORTAL_CONSENT=on FEATURE_SESSION_CHANGES=on
// Run: pnpm exec tsx --env-file-if-exists=.env.local scripts/design/capture-screens.mts [--only=<name>]
// Optional: CAPTURE_BASE_URL (default http://localhost:3000), PLAYWRIGHT_CHROMIUM_PATH.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";

const BASE = new URL(process.env.CAPTURE_BASE_URL ?? "http://localhost:3000");
const CENTER = "mau-a";
const PASSWORD = "MatKhauMau#2026"; // public fake seed password (README)
const OUT = path.resolve(import.meta.dirname, "../../docs/design/screens");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
/** Pages taller than this are clipped, so images stay small. */
const MAX_HEIGHT = { desktop: 1500, phone: 2200 } as const;
const WIDTHS = { desktop: 1280, phone: 375 } as const;
type Width = keyof typeof WIDTHS;

const url = (p: string, center: string | null = CENTER) => {
  const u = new URL(p, BASE);
  if (center) u.hostname = `${center}.${u.hostname}`;
  return u.toString();
};

async function newContext(browser: Browser, width: Width): Promise<BrowserContext> {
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

async function staffSignIn(page: Page, role: string) {
  await page.goto(url("/login"));
  await page.getByLabel("Email").fill(`${role.replace("_", ".")}@${CENTER}.example`);
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await page.waitForURL(url("/staff"));
}

/** Portal sign-in with a one-time code read from the fake dev outbox (nothing is sent anywhere). */
async function portalSignIn(page: Page, phone: string) {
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

/** First link on the page whose path matches `pattern`. */
async function firstHref(page: Page, pattern: RegExp): Promise<string> {
  const hrefs = await page.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const found = hrefs.find((h) => pattern.test(h));
  if (!found) throw new Error(`no link matching ${pattern} on ${page.url()}`);
  return found;
}

async function shoot(page: Page, name: string, width: Width) {
  const w = WIDTHS[width];
  const base = width === "phone" ? 812 : 800;
  await page.setViewportSize({ width: w, height: base });
  await page.waitForLoadState("networkidle").catch(() => {});
  // Charts and fonts settle after the first paint.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  const content = await page.evaluate(() => document.documentElement.scrollHeight);
  // The viewport is as tall as the content (up to MAX_HEIGHT), so the sticky sidebar and the bottom
  // navigation sit at the edges of the image and long pages are clipped instead of stretched.
  const height = Math.min(Math.max(content, base), MAX_HEIGHT[width]);
  await page.setViewportSize({ width: w, height });
  await page.evaluate(() => window.scrollTo(0, 0)); // some pages scroll to the next session on load
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}-${width}.png`) });
  console.log(`${name}-${width}: ${height}px`);
  await page.setViewportSize({ width: w, height: base });
}

/**
 * Moves the next scheduled session of the seed teacher's class TN1-A to today (local fake
 * database only), so the teacher's Today screen has something to show whatever the weekday.
 */
async function moveSessionToToday() {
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

// The same guardian for both widths, so the phone and desktop images show the same family.
const r = SEED_TENANTS[0].records;
// Students who are in a class now, so the portal has a schedule to show.
const inClass = new Set(r.schedule.classEnrolments.filter((ce) => ce.leftOn === null).map((ce) => ce.studentId));
const links = r.studentGuardians.filter((l) => inClass.has(l.studentId));
// Eligible guardians in random order: a phone may get only a few codes per 15 minutes, so a rerun
// tries the next one when a phone is used up. The first that works is used for both widths.
const guardians = r.guardians
  .filter((g) => links.some((l) => l.guardianId === g.id))
  .map((g) => ({ phone: g.phone, key: Math.random() }))
  .sort((a, b) => a.key - b.key)
  .map((g) => g.phone);
let portalPhone: string | null = null;

type Ctx = { page: Page; width: Width; shot: (name: string) => Promise<void> };
type Flow = { name: string; names: string[]; run: (c: Ctx) => Promise<void> };

const flows: Flow[] = [
  {
    name: "public",
    names: ["design-system", "sign-in"],
    async run({ page, shot }) {
      // The design system page is on the root domain (no center, no sign-in).
      await page.goto(url("/design-system", null));
      await page.getByRole("heading", { level: 1 }).waitFor();
      await shot("design-system");
      await page.goto(url("/login"));
      await page.getByLabel("Email").waitFor();
      await shot("sign-in");
    },
  },
  {
    name: "owner",
    names: ["staff-leads", "staff-students", "staff-student-profile", "staff-classes", "staff-class-detail", "staff-tuition-ledger", "report-earned-outstanding"],
    async run({ page, shot }) {
      await staffSignIn(page, "owner");
      await page.goto(url("/staff/leads"));
      await shot("staff-leads");
      await page.goto(url("/staff/students"));
      await shot("staff-students");
      await page.goto(url(await firstHref(page, /^\/staff\/students\/[0-9a-f-]{36}$/)));
      await shot("staff-student-profile");
      await page.goto(url("/staff/classes"));
      await shot("staff-classes");
      await page.goto(url(await firstHref(page, /^\/staff\/classes\/[0-9a-f-]{36}$/)));
      await shot("staff-class-detail");
      await page.goto(url("/staff/tuition/ledger"));
      await shot("staff-tuition-ledger");
      await page.goto(url("/staff/reports/earned-outstanding"));
      await shot("report-earned-outstanding");
    },
  },
  {
    name: "sales-dashboard",
    names: ["report-sales-dashboard"],
    async run({ page, shot }) {
      await staffSignIn(page, "owner");
      await page.goto(url("/staff/commission/dashboard"));
      await shot("report-sales-dashboard");
    },
  },
  {
    name: "teacher",
    names: ["teacher-today", "teacher-timetable", "teacher-attendance"],
    async run({ page, shot }) {
      await staffSignIn(page, "teacher");
      await page.goto(url("/teacher"));
      // Today's session (the capture moves one to today first), for the attendance screen below.
      const session = await firstHref(page, /^\/teacher\/sessions\/[0-9a-f-]{36}$/);
      await shot("teacher-today");
      await page.goto(url("/teacher/timetable"));
      await shot("teacher-timetable");
      await page.goto(url(`${session}/attendance`));
      await shot("teacher-attendance");
    },
  },
  {
    name: "portal",
    names: ["portal-home", "portal-attendance", "portal-learning"],
    async run({ page, shot }) {
      const order = portalPhone ? [portalPhone, ...guardians.filter((g) => g !== portalPhone)] : guardians;
      portalPhone = null;
      for (const candidate of order) {
        try {
          await portalSignIn(page, candidate);
          portalPhone = candidate;
          break;
        } catch {
          // Rate limit reached for this phone: try the next guardian.
        }
      }
      if (!portalPhone) throw new Error("no guardian could sign in (wait 15 minutes and run again)");
      await shot("portal-home");
      await page.goto(url("/portal/attendance"));
      await shot("portal-attendance");
      await page.goto(url("/portal/learning"));
      await shot("portal-learning");
    },
  },
];

mkdirSync(OUT, { recursive: true });
if (!only || only === "teacher") await moveSessionToToday();
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
try {
  for (const width of Object.keys(WIDTHS) as Width[]) {
    for (const flow of flows) {
      if (only && only !== flow.name) continue;
      const context = await newContext(browser, width);
      const page = await context.newPage();
      try {
        await flow.run({ page, width, shot: (name) => shoot(page, name, width) });
      } catch (e) {
        console.error(`FAILED ${flow.name} at ${width}:`, (e as Error).message);
        process.exitCode = 1;
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
