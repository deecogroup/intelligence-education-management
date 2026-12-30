import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import postgres from "postgres";
import { CENTER_A, centerUrl } from "./center-url";
import { clearSettings, deniedEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #162: the owner's weekly summary email, Settings → Báo cáo tuần, on the seeded fake center A at 375 px and 1280 px
// (both projects run every test). FEATURE_WEEKLY_SUMMARY is on in playwright.config.ts for the e2e server only; the default
// everywhere else stays off.
// - Owner: changes the day and time, turns the summary off and on, saves; the values survive a reload.
// - Branch manager, accountant, sales, teacher: 403 (and audited), no controls.
// - Flag off: the screen is not found. That needs a server started without the flag, so it runs only when
//   E2E_WEEKLY_SUMMARY_OFF_URL points at one (CI does not start it, so it is skipped there; run it by hand). The flag-off
//   behaviour of the renderer is covered by src/jobs/weekly-summary.test.ts.
// The email itself (no student names, one per owner per week) is covered by tests/db and src/features/weekly-summary unit tests:
// the fake email outbox lives in the web server's memory and the job runs in the worker, so a browser test cannot read it.
// The settings are tenant-wide and the phone and desktop projects run in parallel, so tests that change them take an
// exclusive advisory lock and put the defaults back.
const A = SEED.A;
const PATH = "/staff/settings/weekly-summary";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const KEYS = ["summary.weekly.enabled", "summary.weekly.weekday", "summary.weekly.minute", "summary.weekly.channel"];
const url = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, PATH);
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const row = (page: Page, key: string) => page.locator(`[data-rule="summary.weekly.${key}"]`);

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(dbUrl, { max: 1, onnotice: () => {} });
  try {
    await s`select pg_advisory_lock(162162)`;
    return await fn();
  } finally {
    await s.end();
  }
}
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
async function pick(scope: ReturnType<Page["locator"]>, name: string, option: string) {
  await scope.getByRole("combobox", { name }).click();
  await scope.page().getByRole("option", { name: option, exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole("button", { name: "Lưu" }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "Đã lưu quy định." })).toBeVisible();
}

test("owner sees the defaults: on, Monday 07:30, email", async ({ page, baseURL }, info) => {
  await withLock(async () => {
    await clearSettings(A, KEYS);
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Báo cáo tuần" })).toBeVisible();
    await expect(row(page, "enabled").getByRole("switch")).toBeChecked();
    await expect(row(page, "weekday").getByRole("combobox")).toHaveText("Thứ Hai");
    await expect(row(page, "minute").getByRole("combobox", { name: "Giờ" })).toHaveText("07");
    await expect(row(page, "minute").getByRole("combobox", { name: "Phút" })).toHaveText("30");
    await expect(row(page, "channel").getByRole("combobox")).toHaveText("Email");
    await expect(row(page, "channel")).toContainText("Zalo");
    // Only this group's rules; no raw message key.
    await expect(page.locator('[data-rule="schedule.travel_buffer_minutes"]')).toHaveCount(0);
    await expect(page.getByText(/weeklySummary\.|centerRules\./)).toHaveCount(0);
    await noOverflow(page);
    await shot(page, info, "weekly-summary-settings");
  });
});

test("owner changes the day and time, turns the summary off and on, and each save sticks after a reload", async ({ page, baseURL }, info) => {
  await withLock(async () => {
    try {
      await clearSettings(A, KEYS);
      await signIn(page, baseURL, CENTER_A.label, "owner");
      await page.goto(url(baseURL));
      await contentLoaded(page);

      await pick(row(page, "weekday"), "Ngày gửi", "Thứ Năm");
      await pick(row(page, "minute"), "Giờ", "18");
      await pick(row(page, "minute"), "Phút", "30");
      await save(page);
      await expect(row(page, "weekday").getByText("Đã thay đổi")).toBeVisible();
      await page.reload();
      await expect(row(page, "weekday").getByRole("combobox")).toHaveText("Thứ Năm");
      await expect(row(page, "minute").getByRole("combobox", { name: "Giờ" })).toHaveText("18");
      await expect(row(page, "minute").getByRole("combobox", { name: "Phút" })).toHaveText("30");
      await expect(row(page, "enabled").getByRole("switch")).toBeChecked();

      // Off.
      await row(page, "enabled").getByRole("switch").uncheck();
      await save(page);
      await page.reload();
      await expect(row(page, "enabled").getByRole("switch")).not.toBeChecked();
      await expect(row(page, "weekday").getByRole("combobox")).toHaveText("Thứ Năm");
      await noOverflow(page);
      await shot(page, info, "weekly-summary-off");

      // On again.
      await row(page, "enabled").getByRole("switch").check();
      await save(page);
      await page.reload();
      await expect(row(page, "enabled").getByRole("switch")).toBeChecked();
      await expect(row(page, "minute").getByRole("combobox", { name: "Giờ" })).toHaveText("18");
    } finally {
      await clearSettings(A, KEYS);
    }
  });
});

for (const role of ["branch_manager", "accountant", "teacher", "sales"] as const) {
  test(`${role}: 403 on Settings → Báo cáo tuần, audited, no controls`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    const since = new Date(Date.now() - 1000);
    await page.goto(url(baseURL));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.locator('[data-rule^="summary.weekly."]')).toHaveCount(0);
    await expect(page.getByRole("switch")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Lưu" })).toHaveCount(0);
    await noOverflow(page);
    if (role === "branch_manager") await shot(page, info, "weekly-summary-forbidden");
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(denied.filter((d) => d.data?.permission === "weekly_summary.write").length).toBeGreaterThanOrEqual(1);
  });
}

test("flag off: the screen is not found, even for the owner", async ({ page }, info) => {
  const off = process.env.E2E_WEEKLY_SUMMARY_OFF_URL;
  test.skip(!off, "needs a server started without FEATURE_WEEKLY_SUMMARY (E2E_WEEKLY_SUMMARY_OFF_URL)");
  await signIn(page, off, CENTER_A.label, "owner");
  await page.goto(url(off));
  // The page streams, so the status may already be sent: check the not-found page, not the code.
  await expect(page.getByText("Không tìm thấy trang").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Báo cáo tuần" })).toHaveCount(0);
  await expect(page.locator('[data-rule^="summary.weekly."]')).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "weekly-summary-flag-off");
});
