import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { clearOwnerAlertFixture, clearSettings, deniedEntriesOf, openOwnerAlertFixture, putSetting, setOpenAlertsAccountantVisible, SEED, seedUser, withOwnerAlertsLock } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #161: owner alerts, on the seeded fake center A at 375 px and 1280 px (both projects run every test).
// The seed opens a "class under minimum" alert at each branch and an "approvals waiting" alert for the whole center
// (as the daily job would; the job itself is covered in tests/db/owner-alerts-service.test.ts). FEATURE_OWNER_ALERTS is on
// in playwright.config.ts.
// - Owner: alert panel on the overview section pages (money, students, teaching), the bell item, Settings → Cảnh báo; turning an alert off removes it at once.
// - Branch manager: only their branch's alerts, never the center-wide one, no other branch name.
// - Accountant: nothing and no bell item until `alerts.accountant_access` is on; the settings page is the owner's, 403 either way.
// - HR, sales, teachers: 403 on the pages, no panel, no bell item.
// Phone and desktop run in parallel on one database: a test that opens an alert uses a kind the seed does not open, a different
// one per project, and tests that change tenant-wide alert state take the alerts lock.
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const PAGES = ["/staff/overview/money", "/staff/overview/students", "/staff/overview/teaching"] as const;
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);
/** This project's own fixture kind, its settings switch label and its bell text (the kinds the seed leaves closed). */
const mine = (info: TestInfo) =>
  isDesktop(info)
    ? { kind: "leavers_spike", key: "alerts.leavers_spike.enabled", label: "Cảnh báo học viên ngừng học tăng", title: "Học viên ngừng học tháng trước tăng từ", bell: "Số học viên ngừng học tháng trước của" }
    : { kind: "overdue_high", key: "alerts.overdue_high.enabled", label: "Cảnh báo học phí quá hạn cao", title: "Học phí quá hạn trên", bell: "Học phí quá hạn của" };

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
const panel = (page: Page) => page.getByTestId("owner-alert-panel");
const items = (page: Page, kind?: string) => page.locator(kind ? `[data-testid="owner-alert"][data-kind="${kind}"]` : '[data-testid="owner-alert"]');

const fixtures: string[] = [];
test.afterEach(async () => {
  for (const id of fixtures.splice(0)) await clearOwnerAlertFixture(A, id);
});

test("owner: the alert panel on the overview section pages lists the seeded alerts, per branch and for the whole center", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  for (const path of PAGES) {
    await page.goto(url(baseURL, path));
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole("heading", { level: 2, name: "Cảnh báo cần chú ý" })).toBeVisible();
    // One class-under-minimum alert per branch and the center-wide approvals alert, each with its threshold text.
    await expect(items(page, "class_under_minimum")).toHaveCount(2);
    await expect(items(page, "class_under_minimum").filter({ hasText: B1.name })).toHaveCount(1);
    await expect(items(page, "class_under_minimum").filter({ hasText: B2.name })).toHaveCount(1);
    await expect(items(page, "class_under_minimum").first()).toContainText("Có lớp chưa đủ sĩ số tối thiểu");
    await expect(items(page, "approvals_waiting")).toHaveCount(1);
    await expect(items(page, "approvals_waiting")).toContainText("Toàn trung tâm");
    await expect(items(page, "approvals_waiting")).toContainText("Có việc chờ duyệt từ 48 giờ trở lên");
    await expect(items(page, "approvals_waiting")).toContainText("Từ ");
    await expect(page.getByTestId("owner-alert-count")).toContainText("cảnh báo");
    // No raw message key and no figure in the panel.
    await expect(panel(page).getByText(/ownerAlerts\./)).toHaveCount(0);
    await expect(panel(page).getByText(/\d[\d.]*\s*₫/)).toHaveCount(0);
    await noOverflow(page);
    await shot(page, info, `owner-alerts-panel-${path.split("/").pop()}`);
  }
  // A line opens the page that shows the figure.
  await page.goto(url(baseURL, PAGES[0]));
  await items(page, "approvals_waiting").click();
  await expect(page).toHaveURL(/\/staff\/approvals\/m$/);
});

test("owner: a newly opened alert appears on the panel and as one bell item, and the item says when it has ended", async ({ page, baseURL }, info) => {
  const m = mine(info);
  const id = await openOwnerAlertFixture(A, m.kind, B1.id);
  fixtures.push(id);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, PAGES[0]));
  await expect(items(page, m.kind)).toHaveCount(1);
  await expect(items(page, m.kind)).toContainText(m.title);
  await expect(items(page, m.kind)).toContainText(B1.name);

  await expect(page.getByTestId("notification-bell")).toBeVisible();
  await page.getByTestId("notification-bell").click();
  await expect(page).toHaveURL(url(baseURL, "/staff/notifications"));
  const item = page.getByTestId("notification").filter({ hasText: m.bell }).filter({ hasText: B1.name }).first();
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute("data-kind", "owner_alert.opened");
  await expect(item.getByTestId("notification-alert-state")).toContainText("Từ ");
  await expect(item.getByTestId("notification-alert-state")).not.toContainText("đã hết");
  await noOverflow(page);
  await shot(page, info, "owner-alerts-bell");
  await item.getByTestId("notification-open").click();
  await expect(page).toHaveURL(/\/staff\/overview\/money/);

  // The condition ends: the alert leaves the panel, the bell item stays and says so.
  await clearOwnerAlertFixture(A, id);
  fixtures.pop();
  await page.goto(url(baseURL, PAGES[0]));
  await contentLoaded(page);
  await expect(items(page, m.kind)).toHaveCount(0);
  await page.goto(url(baseURL, "/staff/notifications"));
  const ended = page.getByTestId("notification").filter({ hasText: m.bell }).filter({ hasText: B1.name }).first();
  await expect(ended.getByTestId("notification-alert-state")).toContainText("Cảnh báo này đã hết.");
});

test("owner turns an alert off in Settings → Cảnh báo and it disappears from the overview section pages; turning it on brings it back", async ({ page, baseURL }, info) => {
  const m = mine(info);
  await withOwnerAlertsLock(async () => {
    const id = await openOwnerAlertFixture(A, m.kind, B1.id);
    fixtures.push(id);
    try {
      await signIn(page, baseURL, CENTER_A.label, "owner");
      await page.goto(url(baseURL, PAGES[1]));
      await expect(items(page, m.kind)).toHaveCount(1);

      await page.goto(url(baseURL, "/staff/settings/alerts"));
      await expect(page.getByRole("heading", { level: 1, name: "Cảnh báo" })).toBeVisible();
      for (const label of ["Cảnh báo học phí quá hạn cao", "Cảnh báo lớp chưa đủ sĩ số", "Cảnh báo học viên ngừng học tăng", "Kế toán xem được cảnh báo"]) {
        await expect(page.getByLabel(label, { exact: true })).toBeVisible();
      }
      // Alert settings only: no other group's rule on this screen.
      await expect(page.locator('[data-rule="schedule.travel_buffer_minutes"]')).toHaveCount(0);
      const row = page.locator(`[data-rule="${m.key}"]`);
      const toggle = row.getByRole("switch");
      await expect(toggle).toBeChecked();
      await noOverflow(page);
      await shot(page, info, "owner-alerts-settings");
      await toggle.uncheck();
      await page.getByRole("button", { name: "Lưu" }).first().click();
      await expect(page.getByRole("status").filter({ hasText: "Đã lưu quy định." })).toBeVisible();
      await expect(row.getByText("Đã thay đổi")).toBeVisible();

      // Gone at once, on every section page and with no job run; the other alerts stay.
      for (const path of PAGES) {
        await page.goto(url(baseURL, path));
        await expect(panel(page)).toBeVisible();
        await expect(items(page, m.kind)).toHaveCount(0);
        await expect(items(page, "approvals_waiting")).toHaveCount(1);
      }
      await page.goto(url(baseURL, "/staff/settings/alerts"));
      await page.locator(`[data-rule="${m.key}"]`).getByRole("switch").check();
      await page.getByRole("button", { name: "Lưu" }).first().click();
      await expect(page.getByRole("status").filter({ hasText: "Đã lưu quy định." })).toBeVisible();
      await page.goto(url(baseURL, PAGES[0]));
      await expect(items(page, m.kind)).toHaveCount(1);
    } finally {
      await clearSettings(A, [m.key]);
    }
  });
});

test("owner: the settings screen offers 'Kế toán xem được cảnh báo' off by default", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "/staff/settings/alerts"));
  await contentLoaded(page);
  await expect(page.locator('[data-rule="alerts.accountant_access"]').getByRole("switch")).not.toBeChecked();
});

test("branch manager sees only their own branch's alerts, never the center-wide one, in the panel and in the bell", async ({ page, baseURL }, info) => {
  const m = mine(info);
  fixtures.push(await openOwnerAlertFixture(A, m.kind, B1.id));
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  for (const path of PAGES) {
    await page.goto(url(baseURL, path));
    await expect(panel(page)).toBeVisible();
    await expect(items(page, "class_under_minimum")).toHaveCount(1);
    await expect(items(page, "class_under_minimum")).toContainText(B1.name);
    await expect(items(page, m.kind)).toHaveCount(1);
    await expect(items(page, "approvals_waiting")).toHaveCount(0);
    await expect(panel(page)).not.toContainText(B2.name);
    await expect(panel(page)).not.toContainText("Toàn trung tâm");
    await noOverflow(page);
  }
  await shot(page, info, "owner-alerts-panel-branch-manager");
  await page.goto(url(baseURL, "/staff/notifications"));
  const alertItems = page.getByTestId("notification").filter({ has: page.getByTestId("notification-alert-state") });
  await expect(alertItems.first()).toBeVisible();
  await expect(alertItems.filter({ hasText: B2.name })).toHaveCount(0);
  await expect(alertItems.filter({ hasText: "toàn trung tâm" })).toHaveCount(0);
  await expect(alertItems.filter({ hasText: B1.name }).first()).toBeVisible();
  // Changing the alerts is the owner's.
  const since = new Date(Date.now() - 1000);
  await page.goto(url(baseURL, "/staff/settings/alerts"));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.locator('[data-rule="alerts.accountant_access"]')).toHaveCount(0);
  const denied = await deniedEntriesOf(A, seedUser(A, "branch_manager").id, since);
  expect(denied.filter((d) => d.data?.permission === "owner_alerts.write").length).toBeGreaterThanOrEqual(1);
});

test("accountant: no panel and no bell item while alerts.accountant_access is off; Settings → Cảnh báo is 403 and audited", async ({ page, baseURL }, info) => {
  await withOwnerAlertsLock(async () => {
    await clearSettings(A, ["alerts.accountant_access"]);
    await setOpenAlertsAccountantVisible(A, false);
    await signIn(page, baseURL, CENTER_A.label, "accountant");
    for (const path of PAGES.slice(0, 1)) {
      await page.goto(url(baseURL, path));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(panel(page)).toHaveCount(0);
      await expect(items(page)).toHaveCount(0);
    }
    await page.goto(url(baseURL, "/staff/notifications"));
    await contentLoaded(page);
    await expect(page.getByTestId("notification").filter({ has: page.getByTestId("notification-alert-state") })).toHaveCount(0);
    const since = new Date(Date.now() - 1000);
    await page.goto(url(baseURL, "/staff/settings/alerts"));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByRole("switch")).toHaveCount(0);
    await noOverflow(page);
    await shot(page, info, "owner-alerts-settings-forbidden");
    const denied = await deniedEntriesOf(A, seedUser(A, "accountant").id, since);
    expect(denied.filter((d) => d.data?.permission === "owner_alerts.write")).toHaveLength(1);
  });
});

test("accountant sees their branches' alerts once the owner allows it (never the approvals alert); the settings stay the owner's", async ({ page, baseURL }, info) => {
  await withOwnerAlertsLock(async () => {
    try {
      // What the job does on its next run after the owner switched the setting on.
      await putSetting(A, "alerts.accountant_access", true);
      await setOpenAlertsAccountantVisible(A, true);
      await signIn(page, baseURL, CENTER_A.label, "accountant");
      await page.goto(url(baseURL, PAGES[0]));
      await expect(panel(page)).toBeVisible();
      await expect(items(page, "class_under_minimum")).toHaveCount(2);
      await expect(items(page, "approvals_waiting")).toHaveCount(0);
      await expect(panel(page)).not.toContainText("Toàn trung tâm");
      await noOverflow(page);
      await shot(page, info, "owner-alerts-panel-accountant");
      // Changing the alerts stays the owner's, whatever the accountant may see.
      await page.goto(url(baseURL, "/staff/settings/alerts"));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
    } finally {
      await clearSettings(A, ["alerts.accountant_access"]);
      await setOpenAlertsAccountantVisible(A, false);
    }
  });
});

for (const role of ["hr", "sales", "teacher"] as const) {
  test(`${role}: 403 on Settings → Cảnh báo (audited) and the overview, no panel, no bell item`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    const since = new Date(Date.now() - 1000);
    await page.goto(url(baseURL, "/staff/settings/alerts"));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByRole("switch")).toHaveCount(0);
    for (const path of PAGES) {
      await page.goto(url(baseURL, path));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(panel(page)).toHaveCount(0);
      await expect(items(page)).toHaveCount(0);
    }
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(denied.filter((d) => d.data?.permission === "owner_alerts.write").length).toBeGreaterThanOrEqual(1);
    await page.goto(url(baseURL, "/staff/notifications"));
    await contentLoaded(page);
    await expect(page.getByTestId("notification").filter({ has: page.getByTestId("notification-alert-state") })).toHaveCount(0);
  });
}
