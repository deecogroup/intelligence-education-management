// Captures the screenshots of the visual guide (docs/design/README.md) from a locally seeded app.
// Not part of the test suite. Everything it shows is generated, obviously fake sample data.
//
// Prerequisites (see docs/design/README.md): `pnpm db:migrate && pnpm db:seed`, then a production
// build running at http://localhost:3000 with these variables (all local, fake, public values):
//   PORT=3000 APP_ROOT_DOMAIN=localhost:3000 TRUSTED_PROXY_HOPS=1 DEPLOY_ENV=test OTP_CHANNEL=fake
//   AUTH_EMAIL_HMAC_KEY=<any 32+ characters> FILE_STORAGE_DIR=<any directory>
//   FEATURE_IMPORT_WIZARD=on FEATURE_PORTAL_CONSENT=on FEATURE_SESSION_CHANGES=on FEATURE_STUDENT_MOVE=on FEATURE_WAITING_LISTS=on FEATURE_TEACHER_AVAILABILITY=on FEATURE_LEAVE_REQUESTS=on FEATURE_SUBSTITUTES=on FEATURE_CLOSURE_REPLAN=on FEATURE_WEEKLY_CALENDAR=on FEATURE_ZALO_LINKING=on
//   FEATURE_ABSENCE_MESSAGES=on (the absences group also needs scripts/design/demo-absence-review.mts run first)
// Run: pnpm exec tsx --env-file-if-exists=.env.local scripts/design/capture-screens.mts [--only=<name>]
// Optional: CAPTURE_BASE_URL (default http://localhost:3000), PLAYWRIGHT_CHROMIUM_PATH.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  WIDTHS,
  eligibleGuardianPhones,
  firstHref,
  launchBrowser,
  moveSessionToToday,
  newContext,
  portalSignInAny,
  staffSignIn,
  url,
  type Width,
} from "./lib.mts";

const OUT = path.resolve(import.meta.dirname, "../../docs/design/screens");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
/** Pages taller than this are clipped, so images stay small. */
const MAX_HEIGHT = { desktop: 1500, phone: 2200 } as const;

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

// The same guardian for both widths, so the phone and desktop images show the same family. Eligible
// guardians come in random order (a phone may get only a few codes per 15 minutes); the first that
// works is used for both widths.
const guardians = eligibleGuardianPhones();
let portalPhone: string | null = null;

/** The substitute picker (#106, FEATURE_SUBSTITUTES): the first row of the cover list opens it. */
async function openPicker(page: Page, shot: (name: string) => Promise<void>) {
  await page.getByTestId("cover-pick").first().click();
  await page.waitForURL(/\/staff\/leave\/cover\/[0-9a-f-]{36}$/);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await shot("staff-leave-picker");
}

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
    names: ["staff-leads", "staff-students", "staff-student-profile", "staff-classes", "staff-class-detail", "staff-tuition-ledger", "report-earned-outstanding", "owner-overview-money", "owner-overview-students", "owner-overview-costs", "settings-usage"],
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
      // Hiệu quả kinh doanh > Tiền và doanh thu (#156): the cards and charts of the current month.
      await page.goto(url("/staff/overview/money"));
      await page.getByTestId("money-cards").waitFor();
      await shot("owner-overview-money");
      // Hiệu quả kinh doanh > Học viên và tăng trưởng (#157): the tiles and charts of the current month (the demo workflow adds a year of history first, scripts/design/demo-owner-overview.mts).
      await page.goto(url("/staff/overview/students"));
      await page.getByTestId("students-cards").waitFor();
      await shot("owner-overview-students");
      // Hiệu quả kinh doanh > Giảng dạy và phụ huynh (#158): the tiles, rate bars and trends of the current month.
      await page.goto(url("/staff/overview/teaching"));
      await page.getByTestId("teaching-cards").waitFor();
      await shot("owner-overview-teaching");
      // Hiệu quả kinh doanh > Chi phí và lãi gộp (#159): needs the demo pay statements (scripts/design/demo-costs-margin-data.mts) to show costs.
      await page.goto(url("/staff/overview/costs"));
      await page.getByTestId("costs-filters").waitFor();
      await shot("owner-overview-costs");
      // Settings → Học viên hoạt động theo tháng (#182); needs the usage job to have run (`pnpm usage:recalculate`, see the README).
      await page.goto(url("/staff/settings/usage"));
      await page.getByTestId("usage-chart").waitFor();
      await shot("settings-usage");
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
    names: ["teacher-today", "teacher-timetable", "teacher-attendance", "teacher-availability"],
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
      await page.goto(url("/teacher/availability"));
      await page.getByRole("heading", { level: 1 }).waitFor();
      await shot("teacher-availability");
    },
  },
  {
    // Leave decisions (#105) and the substitute picker (#106). The inbox shows the seeded pending requests. For the cover list the
    // flow, in the local fake database only, has the seed teacher request leave for next week and the
    // owner approve the branch 1 part (the seed's own leave is in January, beyond the 28-day window).
    name: "leave",
    names: ["staff-leave-inbox", "staff-leave-cover", "staff-leave-picker"],
    async run({ page, width, shot }) {
      await staffSignIn(page, "owner");
      await page.goto(url("/staff/leave"));
      await page.getByRole("heading", { level: 1 }).waitFor();
      await shot("staff-leave-inbox");
      if (width === "phone") {
        // The desktop run (first) already requested and approved the leave; the cover list is as it left it.
        await page.goto(url("/staff/leave/cover"));
        await page.getByRole("heading", { level: 1 }).waitFor();
        await shot("staff-leave-cover");
        await openPicker(page, shot);
        return;
      }
      const day = (n: number) => new Date(Date.now() + 7 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
      const label = `${day(7).slice(8)}/${day(7).slice(5, 7)}`;
      const browser = page.context().browser()!;
      const tctx = await newContext(browser, width);
      try {
        const t = await tctx.newPage();
        await staffSignIn(t, "teacher");
        await t.goto(url("/teacher/leave/new"));
        // Wait until the form is interactive: a date typed before the page hydrates is lost on a slow runner, and the
        // request would then be filed for the wrong days.
        await t.waitForLoadState("networkidle").catch(() => {});
        const from = t.getByLabel("Từ ngày");
        const to = t.getByLabel("Đến ngày");
        await from.fill(day(7));
        await to.fill(day(13));
        await t.getByLabel("Lý do (không bắt buộc)").fill("Việc gia đình (mẫu)");
        for (const [box, v] of [[from, day(7)], [to, day(13)]] as const) {
          if ((await box.inputValue()) !== v) throw new Error(`the leave form lost the date ${v}`);
        }
        await t.getByTestId("leave-preview-button").click();
        await t.getByTestId("leave-preview").waitFor();
        await t.getByTestId("leave-submit").click();
        // The list also has the seed's own request: wait for the one just filed (its range starts on `label`).
        await t.getByTestId("leave-request").filter({ hasText: label }).first().waitFor();
      } finally {
        await tctx.close();
      }
      await page.goto(url("/staff/leave"));
      const mine = page.getByTestId("leave-inbox-item").filter({ hasText: "Chi nhánh 1" }).filter({ hasText: label }).filter({ hasText: /[1-9]\d* buổi dạy bị ảnh hưởng/ }).first();
      await mine.waitFor().catch(async () => {
        const rows = await page.getByTestId("leave-inbox-item").allInnerTexts();
        throw new Error(`no pending branch 1 request for ${label}; the inbox has: ${JSON.stringify(rows.map((r) => r.replace(/\s+/g, " ")))}`);
      });
      await mine.getByTestId("leave-inbox-open").click();
      await page.waitForURL(/\/staff\/leave\/parts\//);
      await page.getByRole("button", { name: "Duyệt", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Duyệt đơn" }).click();
      await page.getByText("Đã duyệt").first().waitFor();
      await page.goto(url("/staff/leave/cover"));
      await page.getByRole("heading", { level: 1 }).waitFor();
      await shot("staff-leave-cover");
      await openPicker(page, shot);
    },
  },
  {
    // Closure re-plan (#102). The desktop run (first) adds one closure over the turn of the year, sees the preview and leaves
    // the move for later, so the calendar shows "n buổi cần dời"; the phone run reuses it (each run adds one closure; reseed
    // to start over). Local fake database only. Needs FEATURE_CLOSURE_REPLAN=on.
    name: "closure",
    names: ["staff-holidays", "staff-holiday-impact"],
    async run({ page, width, shot }) {
      await staffSignIn(page, "owner");
      const name = "Nghỉ cuối năm (Mẫu)";
      const year = new Date().getFullYear();
      const holidayRow = (width === "phone" ? page.locator(`[data-holiday-card="${name}"]`) : page.locator(`[data-holiday="${name}"]`));
      await page.goto(url(`/staff/holidays?year=${year}`));
      await page.getByRole("heading", { level: 1 }).waitFor();
      if (width === "desktop") {
        await page.waitForLoadState("networkidle").catch(() => {});
        await page.getByRole("button", { name: "Thêm ngày nghỉ" }).first().click();
        const form = page.getByRole("dialog");
        await form.getByLabel("Tên ngày nghỉ").fill(name);
        await form.getByLabel("Từ ngày").fill(`${year}-12-28`);
        await form.getByLabel("Đến ngày").fill(`${year + 1}-01-01`);
        await form.getByRole("button", { name: "Lưu" }).click();
        await page.getByTestId("replan-dialog").locator("[data-replan-session]").first().waitFor();
        await page.getByRole("button", { name: "Để sau" }).click();
        await page.goto(url(`/staff/holidays?year=${year}`)); // reload: the "saved" toast would sit on top of the image
      }
      await holidayRow.waitFor();
      await shot("staff-holidays");
      await page.getByRole("button", { name: `Dời các buổi học trùng ngày nghỉ ${name}` }).first().click();
      await page.getByTestId("replan-dialog").locator("[data-replan-session]").first().waitFor();
      await shot("staff-holiday-impact");
    },
  },
  {
    // Weekly calendar (#140, FEATURE_WEEKLY_CALENDAR=on): the teacher view of next week at the first branch, the week the
    // "leave" flow above filed and approved a leave for, so the "Nghỉ" blocks of #375 show (run `--only=leave` first; without
    // it the same screen shows no "Nghỉ" block).
    name: "calendar",
    names: ["staff-weekly-calendar"],
    async run({ page, shot }) {
      await staffSignIn(page, "owner");
      const nextWeek = new Date(Date.now() + 7 * 3600_000 + 7 * 86400_000).toISOString().slice(0, 10);
      await page.goto(url(`/staff/schedule?view=teacher&week=${nextWeek}`));
      await page.getByTestId("calendar-views").waitFor();
      await shot("staff-weekly-calendar");
    },
  },
  {
    // The review queue of parents' absence messages (#134, FEATURE_ABSENCE_MESSAGES=on). Its rows come from
    // scripts/design/demo-absence-review.mts (local fake database only): run it after the seed.
    name: "absences",
    names: ["staff-absence-queue"],
    async run({ page, width, shot }) {
      await staffSignIn(page, "owner");
      await page.goto(url("/staff/absences/review"));
      await page.getByTestId(width === "phone" ? "review-card" : "review-row").first().waitFor();
      await shot("staff-absence-queue");
    },
  },
  {
    name: "portal",
    names: ["portal-home", "portal-schedule", "portal-more", "portal-attendance", "portal-learning", "portal-results", "portal-payments"],
    async run({ page, shot }) {
      const order = portalPhone ? [portalPhone, ...guardians.filter((g) => g !== portalPhone)] : guardians;
      portalPhone = await portalSignInAny(page, order);
      await shot("portal-home");
      await page.goto(url("/portal/schedule"));
      await shot("portal-schedule");
      await page.goto(url("/portal/more"));
      await shot("portal-more");
      await page.goto(url("/portal/attendance"));
      await shot("portal-attendance");
      await page.goto(url("/portal/learning"));
      await shot("portal-learning");
      await page.goto(url("/portal/learning/results"));
      await shot("portal-results");
      await page.goto(url("/portal/payments"));
      await shot("portal-payments");
    },
  },
];

mkdirSync(OUT, { recursive: true });
if (!only || only === "teacher") await moveSessionToToday();
const browser = await launchBrowser();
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
