import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";

// "Earned and outstanding" report (issue #168) on the seeded fake center A, at 375 px and 1280 px.
// - AC1: month picker, earned / received-not-earned / outstanding per branch and course.
// - AC2: overdue by age (0-7, 8-30, 30+) with amounts and student counts; each bucket opens the
//   overdue list filtered to it.
// - AC3: the export downloads an .xlsx and writes finance_report.exported (report earned_outstanding).
// - AC4: sales, HR and teachers: not in the menu, 403 on the page.
const A = SEED.A;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const reportUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/reports/earned-outstanding${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`AC1, AC2: ${role} sees the report with totals, a row per course and the overdue buckets, without overflow`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Doanh thu và công nợ" })).toBeVisible();
    await expect(page.getByTestId("earned-as-of")).toContainText("tính đến hết ngày");
    for (const key of ["earnedInPeriod", "earnedToDate", "paid", "receivedNotEarned", "outstanding"])
      await expect(page.getByTestId(`earned-total-${key}`)).toBeVisible();
    // Desktop shows the table, phones the cards.
    if (isDesktop(info)) await expect(page.getByTestId("earned-table")).toBeVisible();
    else await expect(page.getByTestId("earned-cards")).toBeVisible();
    for (const b of ["0-7", "8-30", "30+"]) {
      await expect(page.getByTestId(`earned-overdue-${b}`)).toBeVisible();
      await expect(page.getByTestId(`earned-overdue-students-${b}`)).toContainText("học viên");
    }
    await noOverflow(page);
    await shot(page, info, `earned-outstanding-${role}`);
  });
}

test("AC1: the month picker changes the month end shown, and a bad month falls back to the current one", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(reportUrl(baseURL, "?month=2026-01"));
  await expect(page.getByTestId("earned-as-of")).toContainText("31/01/2026");
  await page.goto(reportUrl(baseURL, "?month=zzz"));
  await expect(page.getByTestId("earned-as-of")).not.toContainText("31/01/2026");
  await expect(page.getByRole("combobox", { name: "Tháng" })).toBeVisible();
});

test("AC2: a bucket opens the overdue list filtered to that age", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL));
  await page.getByTestId("earned-overdue-30+").click();
  await expect(page).toHaveURL(/\/staff\/tuition\/overdue\?age=30%2B/);
  await expect(page.getByRole("heading", { level: 1, name: "Danh sách quá hạn" })).toBeVisible();
  await expect(page.getByLabel("Số ngày quá hạn")).toHaveValue("30+");
});

test("AC3: the export downloads an Excel file and writes finance_report.exported per exported branch", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const user = seedUser(A, "accountant");
  const since = new Date();
  await page.goto(reportUrl(baseURL, "?month=2026-01"));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("earned-export").click()]);
  expect(download.suggestedFilename()).toMatch(/^doanh-thu-cong-no-2026-01-\d{8}\.xlsx$/);
  const text = strFromU8(unzipSync(new Uint8Array(readFileSync(await download.path())))["xl/sharedStrings.xml"]);
  expect(text).toContain("Học phí thu trước");
  expect(text).toContain("Trên 30 ngày");
  // The phone and desktop runs may both export: every branch has at least one entry, never an amount.
  const entries = (await auditEntriesOf(A, user.id, "finance_report.exported", since)).filter((e) => (e.data as { report?: string }).report === "earned_outstanding");
  expect(new Set(entries.map((e) => e.branch_id))).toEqual(new Set(user.branchIds));
  for (const e of entries) expect(e.data).toMatchObject({ report: "earned_outstanding", month: "2026-01" });
  void info;
});

for (const role of ["sales", "hr", "teacher"] as const) {
  test(`AC4: ${role} has no report in the menu; the page shows a refusal`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.getByRole("link", { name: "Doanh thu và công nợ" })).toHaveCount(0);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("earned-totals")).toHaveCount(0);
  });
}

test("the report is in the menu for finance roles and opens from it", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Doanh thu và công nợ" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Doanh thu và công nợ" })).toBeVisible();
});
