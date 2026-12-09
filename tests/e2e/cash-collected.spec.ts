import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";

// "Cash collected, refunds, transfers and pauses" report (issue #167) on the seeded fake center A,
// at 375 px and 1280 px.
// - AC1: month range picker; cash by method per month and branch, combined; totals.
// - AC2: refunds, transfers and pauses per month with the lists behind them.
// - AC3: the export downloads an .xlsx and writes finance_report.exported (report cash_collected).
// - AC5: sales, HR and teachers: not in the menu, 403 on the page.
const A = SEED.A;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const reportUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/reports/cash-collected${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`AC1, AC2: ${role} sees the totals, the tables (or cards) and the lists, without overflow`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Thu tiền và hoàn học phí" })).toBeVisible();
    await expect(page.getByTestId("cash-period")).toContainText("Từ tháng");
    for (const key of ["collected", "refund", "net", "transferOut", "transferIn", "pausesStarted"]) await expect(page.getByTestId(`cash-total-${key}`).first()).toBeVisible();
    for (const id of ["cash", "refunds", "transfers", "pauses"]) {
      if (isDesktop(info)) await expect(page.getByTestId(`cash-table-${id}`)).toBeVisible();
      else await expect(page.getByTestId(`cash-cards-${id}`)).toBeVisible();
    }
    for (const id of ["refunds", "transfers", "pauses"]) await expect(page.getByTestId(`cash-detail-${id}`)).toBeVisible();
    await noOverflow(page);
    await shot(page, info, `cash-collected-${role}`);
  });
}

test("AC1, AC4: the headline total equals the table's total row, and the method columns add up to it", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "the table is the desktop layout");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL));
  const headline = digits(await page.getByTestId("cash-total-collected").first().textContent());
  const row = page.getByTestId("cash-total-row-cash");
  const methods = await Promise.all(["cash", "bankTransfer", "card", "other"].map(async (k) => digits(await row.getByTestId(`cash-total-${k}`).textContent())));
  expect(digits(await row.getByTestId("cash-total-collected").textContent())).toBe(headline);
  expect(methods.reduce((a, b) => a + b, 0)).toBe(headline);
});

test("AC1: the range picker changes the period, a reversed or bad range is repaired", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(reportUrl(baseURL, "?from=2026-01&to=2026-03"));
  await expect(page.getByTestId("cash-period")).toContainText("Từ tháng 01/2026 đến tháng 03/2026");
  await page.goto(reportUrl(baseURL, "?from=2026-03&to=2026-01"));
  await expect(page.getByTestId("cash-period")).toContainText("Từ tháng 01/2026 đến tháng 03/2026");
  await page.goto(reportUrl(baseURL, "?from=zzz&to=zzz"));
  await expect(page.getByTestId("cash-period")).toContainText("Từ tháng");
  await expect(page.getByRole("combobox", { name: "Từ tháng" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Đến tháng" })).toBeVisible();
});

test("AC3: the export downloads an Excel file and writes finance_report.exported per exported branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const user = seedUser(A, "accountant");
  const since = new Date();
  await page.goto(reportUrl(baseURL, "?from=2026-01&to=2026-03"));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("cash-export").click()]);
  expect(download.suggestedFilename()).toMatch(/^thu-tien-2026-01-2026-03-\d{8}\.xlsx$/);
  const text = strFromU8(unzipSync(new Uint8Array(readFileSync(await download.path())))["xl/sharedStrings.xml"]);
  expect(text).toContain("Chuyển khoản");
  expect(text).toContain("Thu sau hoàn");
  const entries = (await auditEntriesOf(A, user.id, "finance_report.exported", since)).filter((e) => (e.data as { report?: string }).report === "cash_collected");
  expect(new Set(entries.map((e) => e.branch_id))).toEqual(new Set(user.branchIds));
  for (const e of entries) expect(e.data).toMatchObject({ report: "cash_collected", month: "2026-01", toMonth: "2026-03" });
});

for (const role of ["sales", "hr", "teacher"] as const) {
  test(`AC5: ${role} has no report in the menu; the page shows a refusal`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.getByRole("link", { name: "Thu tiền và hoàn học phí" })).toHaveCount(0);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("cash-totals")).toHaveCount(0);
  });
}

test("the report is in the menu for finance roles and opens from it", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Thu tiền và hoàn học phí" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Thu tiền và hoàn học phí" })).toBeVisible();
});
