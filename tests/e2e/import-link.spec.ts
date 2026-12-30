import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { signIn } from "./sign-in";

// Where staff find the import wizard (#646). Runs with FEATURE_IMPORT_WIZARD=on (playwright.config.ts) on the seeded fake
// center A. One menu entry "Nhập từ Excel", placed by role, and a button on the matching list that preselects the kind.
// Sharper screenshots for the PR only.
test.use({ deviceScaleFactor: process.env.SHOTS_DIR ? 2 : 1 });

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const IMPORT = /\/staff\/students\/import(\?kind=\w+)?$/;

/** Screenshots for the PR: written only when SHOTS_DIR is set (docs/design/previews/646-link/). */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // Let the page finish loading, and bring the new menu entry into view (the sidebar and the phone menu scroll).
  await expect(page.locator("#main h1").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.locator('[role="dialog"] a, [data-testid="staff-sidebar"] a').filter({ hasText: /^Nhập từ Excel$/ }).first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: false });
}

/** The menu area: the sidebar on a desktop, the opened menu sheet on a phone. */
async function menu(page: Page, info: TestInfo) {
  if (isDesktop(info)) return page.getByTestId("staff-sidebar");
  await page.getByRole("button", { name: "Mở menu" }).click();
  return page.getByRole("dialog");
}

/** Labels of the menu links, in order. */
async function menuLabels(area: ReturnType<Page["locator"]>) {
  await expect(area.getByRole("link", { name: "Tổng quan", exact: true })).toBeVisible();
  return (await area.getByRole("link").allTextContents()).map((s) => s.trim());
}

const kindShown = (page: Page, label: string) => expect(page.getByLabel("Loại dữ liệu")).toContainText(label);

test("owner: the entry sits under Học viên and opens the wizard", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const area = await menu(page, info);
  const labels = await menuLabels(area);
  expect(labels.filter((l) => l === "Nhập từ Excel")).toHaveLength(1);
  expect(labels[labels.indexOf("Học viên") + 1]).toBe("Nhập từ Excel");
  await shot(page, info, "menu-owner");
  await area.getByRole("link", { name: "Nhập từ Excel", exact: true }).click();
  await expect(page).toHaveURL(IMPORT);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nhập dữ liệu từ file");
});

test("HR: the entry sits under Giáo viên; the teacher list button preselects Giáo viên", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  const area = await menu(page, info);
  const labels = await menuLabels(area);
  expect(labels.filter((l) => l === "Nhập từ Excel")).toHaveLength(1);
  expect(labels[labels.indexOf("Giáo viên") + 1]).toBe("Nhập từ Excel");
  await shot(page, info, "menu-hr");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  await shot(page, info, "teachers-hr");
  await page.locator("#main").getByRole("link", { name: "Nhập từ Excel" }).click();
  await expect(page).toHaveURL(/\/staff\/students\/import\?kind=teachers$/);
  await kindShown(page, "Giáo viên");
});

test("sales: the entry sits under Học viên; the class list button preselects Lớp học; no Giáo viên kind", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const area = await menu(page, info);
  const labels = await menuLabels(area);
  expect(labels[labels.indexOf("Học viên") + 1]).toBe("Nhập từ Excel");
  await shot(page, info, "menu-sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await shot(page, info, "classes-sales");
  await page.locator("#main").getByRole("link", { name: "Nhập từ Excel" }).click();
  await expect(page).toHaveURL(/\/staff\/students\/import\?kind=classes$/);
  await kindShown(page, "Lớp học và danh sách lớp");
});

test("accountant: the entry sits next to Học phí and the wizard offers payment history only", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const area = await menu(page, info);
  const labels = await menuLabels(area);
  expect(labels.filter((l) => l === "Nhập từ Excel")).toHaveLength(1);
  expect(labels[labels.indexOf("Học phí") + 1]).toBe("Nhập từ Excel");
  await shot(page, info, "menu-accountant");
  await area.getByRole("link", { name: "Nhập từ Excel", exact: true }).click();
  await expect(page).toHaveURL(IMPORT);
  await kindShown(page, "Lịch sử thanh toán");
});

test("?kind= only preselects: a kind the role may not import is ignored", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import?kind=payments"));
  await kindShown(page, "Giáo viên");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import?kind=unknown"));
  await kindShown(page, "Giáo viên");
});

test("teacher: no entry in the menu", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await expect(page.locator("#main").getByRole("link", { name: "Nhập từ Excel" })).toHaveCount(0);
  const area = await menu(page, info);
  await expect(area.getByRole("link", { name: "Nhập từ Excel" })).toHaveCount(0);
});
