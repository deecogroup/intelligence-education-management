import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePaymentFixture,
  insertScheduleFixture,
  recordPaymentFixture,
  runCommissionAccrual,
  SEED,
  seedUser,
  voidPaymentFixture,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Commission read side (issue #152) on the seeded fake center A, at 375 px and 1280 px (both projects
// run the visible tests). Each test makes its own fake student, enrolment and payment (removed
// afterwards with the commission lines and requests). The accrual job runs through a helper that calls
// app_commission_accrue_pending as the system actor, so there is no wait for the schedule. The phone and
// desktop projects share the database, so assertions look for the fixture's own student, never for a
// total or a count of everything.
// - AC1, AC5: a salesperson sees the running total of the month, the month picker and their own lines.
// - AC4: the owner sees a payment on an enrolment with no salesperson on the unassigned list, and it
//   leaves the list once voided.
// - AC5: owner, branch manager and accountant see the team view and drill down; sales cannot open
//   another salesperson's lines or the unassigned list; HR and teachers get a refusal and no menu entry.
const A = SEED.A;
const [A1, A2] = A.branches;
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const url = (baseURL: string | undefined, path = "") => centerUrl(baseURL, CENTER_A.label, `/staff/commission${path}`);
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));
const prevMonth = () => {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(new Date()).split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};
const SALES = seedUser(A, "sales");

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
/** The former team table is folded under "Xem bảng số liệu" (#325): open it (retry: a client navigation may still be swapping the page). */
async function openData(page: Page) {
  const details = page.getByTestId("cm-data");
  await expect(async () => {
    if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
    expect(await details.getAttribute("open")).not.toBeNull();
  }).toPass({ timeout: 10_000 });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const fixtures: ScheduleFixture[] = [];
test.afterEach(async () => {
  for (const f of fixtures.splice(0)) await deletePaymentFixture(A, f);
});

/** A fake student with an enrolment at `branchId`, credited to `salesUserId` (or nobody), paid `amountVnd` once. */
async function paidFixture(info: TestInfo, label: string, o: { branchId: string; salesUserId: string | null; amountVnd: number }) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Hoa Hồng ${tag} (mẫu)`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-CM-${tag}`.slice(0, 40),
    fullName: name,
    branchId: o.branchId,
    courseId: courseAt(o.branchId).id,
    startDate: "2027-01-04",
    priceVnd: 6_000_000,
    salespersonUserId: o.salesUserId,
  });
  fixtures.push(f);
  const receipt = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: o.amountVnd });
  return { f, name, receipt };
}

test("AC1, AC5: sales see the running total, the picker and their own line once the job ran", async ({ page, baseURL }, info) => {
  const { name, receipt } = await paidFixture(info, "S", { branchId: A2.id, salesUserId: SALES.id, amountVnd: 4_000_000 });
  await runCommissionAccrual(A);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng của tôi" })).toBeVisible();
  await expect(page.getByTestId("cm-kpi-earned")).toBeVisible();
  // The period presets (no month picker any more, #389); a salesperson has no branch picker.
  await expect(page.getByTestId("commission-filters-preset-6")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("commission-filters").getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  const line = page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: name });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText("Thu tiền");
  await expect(line).toContainText("4.000.000");
  await expect(line).toContainText(receipt.number);
  const lineAmount = digits(await (isDesktop(info) ? line.getByTestId("commission-line-amount") : line.locator("dd").last()).textContent());
  expect(lineAmount).toBeGreaterThan(0);
  // The tile's full amount is its visually hidden text (the short form is aria-hidden).
  expect(digits(await page.getByTestId("cm-kpi-earned-value").locator(".sr-only").textContent())).toBeGreaterThanOrEqual(lineAmount);
  // The rate and the fixed amount are the commission rules: hidden from sales while the center hides them.
  await expect(page.getByText("Tỷ lệ", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("commission-team-table")).toHaveCount(0);
  await expect(page.getByTestId("commission-unassigned-link")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "commission-sales");
});

test("AC1: the month picker moves to another month and a bad month is ignored with a notice", async ({ page, baseURL }, info) => {
  const { name } = await paidFixture(info, "M", { branchId: A2.id, salesUserId: SALES.id, amountVnd: 1_000_000 });
  await runCommissionAccrual(A);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL));
  const lineOf = page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: name });
  await expect(lineOf).toHaveCount(1);
  // "Tháng này" is a plain link; the lines are those of the whole period, so an older last month (an old link) has none.
  await page.getByTestId("commission-filters-preset-1").click();
  await expect(page).toHaveURL(/months=1/);
  await expect(page.getByTestId("commission-filters-preset-1")).toHaveAttribute("aria-current", "true");
  await expect(lineOf).toHaveCount(1);
  await page.goto(url(baseURL, `?month=${prevMonth()}&months=1`));
  await contentLoaded(page);
  await expect(lineOf).toHaveCount(0);
  await page.goto(url(baseURL, "?month=zzz"));
  await expect(page.getByTestId("commission-month-problem")).toBeVisible();
  await expect(lineOf).toHaveCount(1);
});

test("AC5: sales cannot open another salesperson's lines or the unassigned list", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?salesUserId=${seedUser(A, "owner").id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("commission-totals")).toHaveCount(0);
  await page.goto(url(baseURL, "/unassigned"));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  // Their own id is fine.
  await page.goto(url(baseURL, `?salesUserId=${SALES.id}`));
  await expect(page.getByTestId("commission-totals")).toBeVisible();
});

test("AC2: a voided payment shows as a negative line with the void badge (minus sign, no overflow)", async ({ page, baseURL }, info) => {
  const { name, receipt } = await paidFixture(info, "V", { branchId: A2.id, salesUserId: SALES.id, amountVnd: 4_000_000 });
  await runCommissionAccrual(A);
  await voidPaymentFixture(A, receipt.paymentId, "Nhập sai (mẫu)");
  await runCommissionAccrual(A);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL));
  const lines = page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: name });
  await expect(lines).toHaveCount(2);
  const reversal = lines.filter({ hasText: "Hủy thanh toán" });
  await expect(reversal).toHaveCount(1);
  await expect(lines.filter({ hasText: "Thu tiền" })).toHaveCount(1);
  const amount = isDesktop(info) ? reversal.getByTestId("commission-line-amount") : reversal.locator("dd").last();
  await expect(amount).toHaveText(/^[-\u2212]\s?[\d.]+\s?₫$/);
  expect(digits(await amount.textContent())).toBeLessThan(0);
  await noOverflow(page);
  await shot(page, info, "commission-void-line");
});

test("AC4: the owner sees a payment with no salesperson on the unassigned list, and it leaves once voided", async ({ page, baseURL }, info) => {
  const { f, name, receipt } = await paidFixture(info, "U", { branchId: A1.id, salesUserId: null, amountVnd: 2_500_000 });
  await runCommissionAccrual(A);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "/unassigned"));
  await expect(page.getByRole("heading", { level: 1, name: "Khoản thu chưa có tư vấn viên" })).toBeVisible();
  // The filter shows its Vietnamese labels, not raw message keys (issue #442).
  const filters = page.getByTestId("commission-filters");
  await expect(filters.getByLabel("Tháng")).toBeVisible();
  await expect(filters.getByRole("button", { name: "Xem" })).toBeVisible();
  await expect(filters).not.toContainText("commission.filters");
  const row = page.getByTestId(isDesktop(info) ? "unassigned-row" : "unassigned-card").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("2.500.000");
  await expect(row).toContainText(receipt.number);
  await expect(row.getByRole("link", { name })).toHaveAttribute("href", /\/staff\/students\//);
  await noOverflow(page);
  await shot(page, info, "commission-unassigned");
  // It earned nothing: no line for this student in the team drill-down of the credited salesperson.
  await voidPaymentFixture(A, receipt.paymentId, "Nhập sai (mẫu)");
  await runCommissionAccrual(A);
  await page.reload();
  await contentLoaded(page);
  await expect(page.getByTestId(isDesktop(info) ? "unassigned-row" : "unassigned-card").filter({ hasText: name })).toHaveCount(0);
  expect(f.enrolmentId).toBeTruthy();
});

for (const role of ["owner", "branch_manager", "accountant"] as const) {
  test(`AC5: ${role} sees commission per salesperson, drills down and finds the unassigned list`, async ({ page, baseURL }, info) => {
    // The branch manager works at branch 1, the salesperson at branch 2, so they get the fixture at branch 1.
    const branchId = role === "branch_manager" ? A1.id : A2.id;
    const { name } = await paidFixture(info, `T${role[0]}`, { branchId, salesUserId: SALES.id, amountVnd: 3_000_000 });
    await runCommissionAccrual(A);
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng" })).toBeVisible();
    await openData(page);
    await expect(page.getByTestId(isDesktop(info) ? "commission-team-table" : "commission-team-cards")).toBeVisible();
    const rows = page.getByTestId(isDesktop(info) ? "commission-team-row" : "commission-team-card").filter({ hasText: SALES.fullName });
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(page.getByTestId("commission-unassigned-link")).toBeVisible();
    if (role !== "branch_manager") await expect(page.getByTestId("commission-filters").getByLabel("Chi nhánh")).toBeVisible();
    await noOverflow(page);
    await shot(page, info, `commission-team-${role}`);
    // The seeded salesperson works at branch 2 only; a branch manager of branch 1 still drills in (the line is at their branch).
    await rows.first().getByRole("link", { name: "Xem chi tiết" }).click();
    await expect(page).toHaveURL(/salesUserId=/);
    await expect(page.getByTestId("commission-drilldown")).toBeVisible();
    await expect(page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: name })).toHaveCount(1);
    await expect(page.getByText("Tỷ lệ", { exact: true }).locator("visible=true").first()).toBeVisible();
    await noOverflow(page);
    await page.getByTestId("commission-unassigned-link").click();
    await expect(page.getByRole("heading", { level: 1, name: "Khoản thu chưa có tư vấn viên" })).toBeVisible();
  });
}

test("AC5: a branch manager can drill into a salesperson with a line at their branch, but is refused another branch", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  await paidFixture(info, "Tm", { branchId: A1.id, salesUserId: SALES.id, amountVnd: 1_000_000 });
  await runCommissionAccrual(A);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, `?salesUserId=${SALES.id}`));
  await expect(page.getByTestId("commission-drilldown")).toBeVisible();
  await expect(page.getByTestId("commission-sales-problem")).toHaveCount(0);
  await page.goto(url(baseURL, `?branch=${A2.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC5: ${role} has no commission in the menu; both pages show a refusal`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    if (role === "hr" && !isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.locator('a[href="/staff/commission"]')).toHaveCount(0);
    await expect(page.locator('a[href="/staff/commission/unassigned"]')).toHaveCount(0);
    for (const path of ["", "/unassigned"]) {
      await page.goto(url(baseURL, path));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(page.getByTestId("commission-totals")).toHaveCount(0);
      await expect(page.getByTestId("unassigned-count")).toHaveCount(0);
    }
  });
}

test("commission is in the menu for sales and finance roles", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Hoa hồng", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng" })).toBeVisible();
});
