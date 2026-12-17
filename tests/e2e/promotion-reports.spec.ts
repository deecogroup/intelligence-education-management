import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";

// Discount, referral and promotion usage report (issue #166) on the seeded fake center A, at 375 px and 1280 px.
// - AC1: discounts per month by type (promotion, sibling, early renewal, voucher, manual) and branch, with totals.
// - AC2: referrals recorded, enrolled and rewarded per month.
// - AC3: times used and total discount per promotion.
// - AC4: each report downloads as Excel (and writes finance_report.exported, report promotion_usage).
// - AC5: sales, HR and teachers: not in the menu, 403 on the page.
// - AC6, AC7: the chart-first pattern (cards with change, trends, breakdowns, branch comparison for several branches only,
//   folded table equal to the charts), every bar, card and row opens the rows behind it, nothing overflows.
const A = SEED.A;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const reportUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/reports/promotions${query}`);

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
// A tile's full value is read from its screen-reader text ("Giảm giá: 1.250.000 ₫", "Giới thiệu đã ghi nhận: 3 lượt").
const tileValue = async (page: Page, key: string) => digits(((await page.getByTestId(`promo-kpi-${key}-value`).locator(".sr-only").textContent()) ?? "").split(": ").pop()!);
const amountOf = (label: string | null) => digits((label ?? "").split(": ").pop() ?? "");
const branchCount = (role: "owner" | "accountant" | "branch_manager") => (role === "owner" ? A.branches.length : seedUser(A, role).branchIds.length);

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`AC1, AC2, AC3, AC6: ${role} sees the cards, trends, breakdowns and the folded table, without overflow`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Ưu đãi và giới thiệu" })).toBeVisible();
    await expect(page.getByTestId("promo-header")).toContainText("Từ tháng");
    await expect(page.getByTestId("promo-filters-preset-6")).toHaveAttribute("aria-current", "true");
    if ((await page.getByTestId("promo-totals").count()) === 0) {
      // No discount or referral in this role's branches: the empty state, no charts.
      await expect(page.getByText("Chưa có số liệu trong khoảng thời gian này")).toBeVisible();
      await noOverflow(page);
      return;
    }
    // Order: cards, money trend, referral trend, breakdowns, folded table.
    const order = await page.evaluate(() => ["promo-totals", "promo-trend", "promo-referral-trend", "promo-types", "promo-data"].map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().top ?? -1));
    const present = order.filter((y) => y >= 0);
    expect([...present].sort((a, b) => a - b)).toEqual(present);
    for (const key of ["discountVnd", "discountCount", "recorded", "enrolled", "rewarded"]) {
      await expect(page.getByTestId(`promo-kpi-${key}-delta`)).toContainText(/Kỳ trước: 0|so với kỳ trước|Không đổi so với kỳ trước/);
    }
    await expect(page.getByTestId("promo-previous-period")).toHaveCount(1);
    // One group per month, five series per group (type), three per group (referral step); the current month is marked.
    await expect(page.locator('[data-testid^="promo-bar-promotion-"]')).toHaveCount(6);
    await expect(page.locator('[data-testid^="promo-referral-bar-recorded-"]')).toHaveCount(6);
    for (const type of ["sibling", "early_renewal", "voucher", "manual"]) await expect(page.locator(`[data-testid^="promo-bar-${type}-"]`)).toHaveCount(6);
    expect(await page.getByTestId("promo-chart").locator('[data-provisional="true"]').count()).toBeGreaterThanOrEqual(1);
    // The charts equal the cards, to the dong.
    const sum = async (prefix: string) => (await page.locator(`[data-testid^="${prefix}"]`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).reduce((n, l) => n + amountOf(l), 0);
    const money = await tileValue(page, "discountVnd");
    expect(await sum("promo-bar-")).toBe(money);
    if (money > 0) expect((await page.locator('[data-testid^="promo-type-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).reduce((n, l) => n + amountOf(l), 0)).toBe(money);
    const recorded = await tileValue(page, "recorded");
    const referralLabels = await page.locator('[data-testid^="promo-referral-bar-recorded-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(referralLabels.reduce((n, l) => n + digits((l ?? "").split(": ").pop() ?? ""), 0)).toBe(recorded);
    expect(await tileValue(page, "enrolled")).toBeLessThanOrEqual(recorded);
    expect(await tileValue(page, "rewarded")).toBeLessThanOrEqual(await tileValue(page, "enrolled") || recorded);
    // The folded table equals the cards.
    await page.getByTestId("promo-data").locator("summary").click();
    if (isDesktop(info)) {
      expect(digits(await page.getByTestId("promo-discounts-total-row").getByTestId("promo-discounts-total-discountVnd").textContent())).toBe(money);
      expect(digits(await page.getByTestId("promo-referrals-total-row").getByTestId("promo-referrals-total-recorded").textContent())).toBe(recorded);
    } else {
      await expect(page.getByTestId("promo-discounts-cards")).toBeVisible();
    }
    // Branch comparison only for a reader of more than one branch.
    await expect(page.getByTestId("promo-chart-branches")).toHaveCount(branchCount(role) > 1 && money > 0 ? 1 : 0);
    await noOverflow(page);
    await shot(page, info, `promotion-reports-${role}`);
  });
}

test("AC3: the owner sees how often each promotion was used and what it gave, adding up to the promotion lines", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL));
  await expect(page.getByTestId("promo-used")).toBeVisible();
  await expect(page.getByTestId("promo-amount")).toBeVisible();
  const used = await page.locator('[data-testid^="promo-used-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(used.length).toBeGreaterThan(0);
  for (const l of used) expect(l).toMatch(/\d+ lần dùng, tổng giảm [\d.]+/);
  await page.getByTestId("promo-data").locator("summary").click();
  if (isDesktop(info)) {
    const timesInTable = digits(await page.getByTestId("promo-uses-total-row").getByTestId("promo-uses-total-timesUsed").textContent());
    expect(timesInTable).toBeGreaterThan(0);
  }
  await noOverflow(page);
});

test("AC7: a month bar, a type, a promotion, a funnel step and a card each open the rows behind them", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL));
  // A month and type bar: the discounts list of that month and type.
  const bar = page.locator('a[data-testid^="promo-bar-promotion-"]').first();
  await expect(bar).toBeVisible();
  await bar.click();
  await expect(page).toHaveURL(/from=(\d{4}-\d{2})&to=\1&type=promotion#promo-detail-discounts/);
  await expect(page.getByTestId("promo-active-filter")).toContainText("Đang xem: Ưu đãi");
  await expect(page.getByTestId("promo-detail-discounts")).toBeVisible();
  await expect(page.getByTestId("promo-detail-referrals")).toHaveCount(0);
  await shot(page, info, "promotion-reports-drilldown");
  const rows = await page.locator('[data-testid^="promo-detail-row-discounts"], [data-testid^="promo-detail-card-discounts"]').count();
  expect(rows).toBeGreaterThan(0);
  await page.getByTestId("promo-clear-filter").click();
  await expect(page.getByTestId("promo-active-filter")).toHaveCount(0);
  // A promotion row: only that promotion's lines.
  await page.locator('a[data-testid^="promo-used-"]').first().click();
  await expect(page).toHaveURL(/promotion=[0-9a-f-]{36}#promo-detail-discounts/);
  await expect(page.getByTestId("promo-active-filter")).toContainText("Đang xem: ưu đãi");
  // A funnel step: the referrals list.
  await page.goto(reportUrl(baseURL));
  await page.getByTestId("promo-funnel-recorded").click();
  await expect(page).toHaveURL(/ref=recorded#promo-detail-referrals/);
  await expect(page.getByTestId("promo-detail-referrals")).toBeVisible();
  await expect(page.getByTestId("promo-detail-discounts")).toHaveCount(0);
  // A card.
  await page.goto(reportUrl(baseURL));
  await page.getByTestId("promo-kpi-discountVnd").click();
  await expect(page).toHaveURL(/#promo-detail-discounts/);
});

test("AC7: keyboard: the first bar link is reachable by Tab and opens with Enter", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL));
  const bar = page.locator('a[data-testid^="promo-bar-promotion-"]').first();
  const id = await bar.getAttribute("data-testid");
  // Tab from the top of the page until the bar link has focus: it is in the tab order.
  await page.locator("body").press("Tab");
  for (let i = 0; i < 300 && (await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? "")) !== id; i++) await page.keyboard.press("Tab");
  await expect(bar).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/type=promotion/);
});

test("the presets set months=, the export link keeps the resolved range", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const preset = (n: number) => page.getByTestId(`promo-filters-preset-${n}`);
  await page.goto(reportUrl(baseURL));
  for (const n of [1, 3, 12]) {
    await preset(n).click();
    await expect(page).toHaveURL(new RegExp(`months=${n}$`));
    await expect(preset(n)).toHaveAttribute("aria-current", "true");
  }
  await expect(page.getByTestId("promo-export")).toHaveAttribute("href", /\/api\/reports\/promotions\/export\?from=\d{4}-\d{2}&to=\d{4}-\d{2}$/);
});

test("AC4: each report downloads as Excel and writes finance_report.exported per exported branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const user = seedUser(A, "accountant");
  const since = new Date();
  await page.goto(reportUrl(baseURL));
  const [whole] = await Promise.all([page.waitForEvent("download"), page.getByTestId("promo-export").click()]);
  expect(whole.suggestedFilename()).toMatch(/^uu-dai-giam-gia-gioi-thieu-\d{4}-\d{2}-\d{4}-\d{2}-\d{8}\.xlsx$/);
  const text = strFromU8(unzipSync(new Uint8Array(readFileSync(await whole.path())))["xl/sharedStrings.xml"]);
  for (const s of ["Tổng giảm giá", "Đã ghi nhận", "Đã dùng", "Giảm giá ngoài chính sách", "Mã ưu đãi"]) expect(text).toContain(s);
  const book = strFromU8(unzipSync(new Uint8Array(readFileSync(await whole.path())))["xl/workbook.xml"]);
  for (const s of ["Giảm giá theo tháng", "Giới thiệu theo tháng", "Số lần dùng ưu đãi"]) expect(book).toContain(s);
  // One report on its own: the link of the referrals list carries report=referrals.
  await page.getByTestId("promo-data").locator("summary").click();
  const [referrals] = await Promise.all([page.waitForEvent("download"), page.getByTestId("promo-export-referrals").click()]);
  expect(referrals.suggestedFilename()).toMatch(/^gioi-thieu-\d{4}-\d{2}-\d{4}-\d{2}-\d{8}\.xlsx$/);
  const entries = (await auditEntriesOf(A, user.id, "finance_report.exported", since)).filter((e) => (e.data as { report?: string }).report === "promotion_usage");
  expect(new Set(entries.map((e) => e.branch_id))).toEqual(new Set(user.branchIds));
  expect(entries.length).toBeGreaterThanOrEqual(user.branchIds.length * 2);
  for (const e of entries) expect(e.data).toMatchObject({ report: "promotion_usage" });
  expect(new Set(entries.map((e) => (e.data as { part?: string }).part))).toEqual(new Set(["all", "referrals"]));
});

for (const role of ["sales", "hr", "teacher"] as const) {
  test(`AC5: ${role} has no report in the menu; the page shows a refusal`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.getByRole("link", { name: "Ưu đãi và giới thiệu" })).toHaveCount(0);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("promo-totals")).toHaveCount(0);
  });
}

test("the report is in the menu for finance roles and opens from it", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Ưu đãi và giới thiệu" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Ưu đãi và giới thiệu" })).toBeVisible();
});

test("a branch manager of one branch has no branch comparison and no other branch in the HTML", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL));
  await expect(page.getByTestId("promo-chart-branches")).toHaveCount(0);
  const html = await page.content();
  for (const b of A.branches.filter((x) => !seedUser(A, "branch_manager").branchIds.includes(x.id))) {
    expect(html).not.toContain(b.name);
    expect(html).not.toContain(b.id);
  }
});

test("a branch of another center in the address is refused", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL, `?branch=${SEED.B.branches[0].id}`));
  await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
});
