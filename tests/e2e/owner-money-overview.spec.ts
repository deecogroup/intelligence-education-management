import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditMarker, deniedEntriesTagged, newEntries, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { todayIn } from "../../src/lib/format/date";

// Owner business performance, money section (issue #156), on the seeded fake center A at 375 px and 1280 px.
// Report dashboard pattern (docs/design/report-dashboards.md): header, filter bar (month and branch selects), five tiles
// with change chips, the trend panel, overdue by age, refunds and discounts rows, the branch comparison, the folded table.
// - Owner: seven figures, the trend, overdue by age, the branch comparison and the folded table whose numbers equal the figures.
// - A tile, a row and a bar open the earned, cash or overdue report with the same month and branch.
// - A branch manager sees only their branch: no other branch name in the page, no comparison, figures equal the owner's
//   view of that branch, and naming the other branch is a 403.
// - HR, sales and teachers: not in the menu, 403 on the page and on the hub, audited once per visit.
// - The current month is provisional (word and pattern); an earlier month is not.
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const CURRENT = todayIn("Asia/Ho_Chi_Minh").slice(0, 7);
const KEYS = ["earned", "collected", "receivedNotEarned", "outstanding", "refund", "discount", "overdue"] as const;
const MONEY_KEYS = KEYS.filter((k) => k !== "overdue");
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/overview/money${query}`);
const prevMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  const i = y * 12 + mo - 2;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
// The figure of a tile or row from its full amount for screen readers ("Doanh thu đã ghi nhận: 12.500.000 ₫").
const value = async (page: Page, key: string) => {
  const text = (await page.getByTestId(`money-kpi-${key}-value`).locator(".sr-only").textContent())!;
  return Number(text.split(": ").pop()!.replace(/[^\d−-]/g, "").replace("−", "-"));
};

test("owner: seven figures with chips, the trend, overdue by age, branch comparison, no overflow", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
  for (const k of KEYS) await expect(page.getByTestId(`money-kpi-${k}`)).toBeVisible();
  // Every month figure carries the change against last month (chip) and the same month last year (note); overdue (today) has neither.
  for (const k of MONEY_KEYS) {
    await expect(page.getByTestId(`money-kpi-${k}-delta`)).toBeVisible();
    await expect(page.getByTestId(`money-kpi-${k}-yoy`)).toContainText("Cùng kỳ");
  }
  await expect(page.getByTestId("money-kpi-overdue-delta")).toHaveCount(0);
  await expect(page.getByTestId("money-kpi-overdue-yoy")).toHaveCount(0);
  await expect(page.getByTestId("money-chart-trend")).toBeVisible();
  await expect(page.getByTestId("money-overdue")).toBeVisible();
  await expect(page.getByTestId("money-adjustments")).toBeVisible();
  await expect(page.getByTestId("money-chart-branches")).toBeVisible();
  // One subtitle line and no explanatory paragraph: the explanations are folded into panels.
  await expect(page.getByTestId("money-trend-help")).not.toHaveAttribute("open", "");
  await noOverflow(page);
  await shot(page, info, "owner-money-overview");
});

test("owner: the folded table equals the figures, and the branch tables add up to the combined one", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await page.getByTestId("money-data").locator("summary").click();
  await shot(page, info, "owner-money-overview-table");
  const cell = async (id: string, key: string, month: string) => Number(await page.getByTestId(`money-cell-${id}-${key}-${month}`).getAttribute("data-value"));
  for (const k of MONEY_KEYS) expect(await cell("all", k, CURRENT), k).toBe(await value(page, k));
  for (const k of MONEY_KEYS) expect(await cell(B1.id, k, CURRENT) + (await cell(B2.id, k, CURRENT)), k).toBe(await cell("all", k, CURRENT));
  await expect(page.getByTestId(`money-row-all-${CURRENT}`)).toContainText("Tạm tính");
});

test("a tile, a row, a trend month and a bar open the report behind them with the same month and branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  // A tile of the earned report (the seed's branch 1 has nothing earned this month, but has outstanding): same month and branch.
  const outstanding = page.getByTestId("money-kpi-outstanding");
  await expect(outstanding).toHaveAttribute("href", new RegExp(`^/staff/reports/earned-outstanding\\?branch=${B1.id}&month=${CURRENT}$`));
  await outstanding.click();
  await expect(page).toHaveURL(new RegExp(`/staff/reports/earned-outstanding\\?branch=${B1.id}&month=${CURRENT}`));
  await expect(page.getByRole("heading", { level: 1, name: "Doanh thu và công nợ" })).toBeVisible();

  // The cash tile: cash report for the single month and branch.
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  const cash = page.getByTestId("money-kpi-collected");
  if (await cash.evaluate((el) => el.tagName === "A")) {
    await expect(cash).toHaveAttribute("href", new RegExp(`^/staff/reports/cash-collected\\?branch=${B1.id}&from=${CURRENT}&to=${CURRENT}`));
    await cash.click();
    await expect(page.getByRole("heading", { level: 1, name: "Thu tiền và hoàn học phí" })).toBeVisible();
  }

  // A month under the trend opens the earned and outstanding report of that month and branch.
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  const month = page.locator('a[data-testid^="money-trend-"]').first();
  await expect(month).toBeVisible();
  const key = (await month.getAttribute("data-testid"))!.replace("money-trend-", "");
  await expect(month).toHaveAttribute("href", `/staff/reports/earned-outstanding?branch=${B1.id}&month=${key}`);

  // The refunds row opens the refunds list of the month.
  await page.goto(url(baseURL));
  const refund = page.getByTestId("money-kpi-refund");
  if (await refund.evaluate((el) => el.tagName === "A")) await expect(refund).toHaveAttribute("href", new RegExp(`from=${CURRENT}&to=${CURRENT}#cash-detail-refunds$`));

  // A branch bar of the comparison opens that branch only.
  const branchBar = page.locator(`a[data-testid="money-bar-branch-collected-${B1.id}"], a[data-testid="money-bar-branch-earned-${B1.id}"]`).first();
  await expect(branchBar).toBeVisible();
  await expect(branchBar).toHaveAttribute("href", new RegExp(`branch=${B1.id}`));

  // The discount has no list yet: its row is text, never a dead link.
  await expect(page.getByTestId("money-kpi-discount")).not.toHaveAttribute("href", /.*/);
  // Combined: the earned tile of all branches leaves the branch out.
  await expect(page.getByTestId("money-kpi-earned")).toHaveAttribute("href", `/staff/reports/earned-outstanding?month=${CURRENT}`);
});

test("the overdue tile and its age buckets open the overdue list", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const total = await value(page, "overdue");
  if (total === 0) {
    await expect(page.getByTestId("money-overdue-none")).toBeVisible();
    return;
  }
  await expect(page.getByTestId("money-kpi-overdue")).toHaveAttribute("href", "/staff/tuition/overdue");
  const bucket = page.locator('a[data-testid^="money-overdue-"]').first();
  await expect(bucket).toBeVisible();
  await expect(bucket).toHaveAttribute("href", /^\/staff\/tuition\/overdue\?age=/);
  await bucket.click();
  await expect(page).toHaveURL(/\/staff\/tuition\/overdue\?age=/);
  await expect(page.getByRole("heading", { level: 1, name: "Danh sách quá hạn" })).toBeVisible();
});

test("the current month is provisional (word and pattern); an earlier month is not", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("money-kpi-earned")).toContainText("Tạm tính");
  await expect(page.getByTestId("money-kpi-overdue")).not.toContainText("Tạm tính");
  await expect(page.getByTestId("money-chart-trend-note")).toContainText("Tháng hiện tại chưa kết thúc");
  await expect(page.getByTestId(`money-chart-trend-point-earned-${CURRENT}`)).toBeVisible();
  await expect(page.getByTestId(`money-trend-${CURRENT}`)).toHaveAttribute("aria-label", /Tháng hiện tại chưa kết thúc/);
  await expect(page.getByTestId(`money-trend-${prevMonth(CURRENT)}`)).not.toHaveAttribute("aria-label", /chưa kết thúc/);

  await page.goto(url(baseURL, `?month=${prevMonth(CURRENT)}`));
  await contentLoaded(page);
  await expect(page.getByTestId("money-kpi-earned")).not.toContainText("Tạm tính");
  await expect(page.getByTestId("money-chart-trend-note")).toHaveCount(0);
  await expect(page.getByTestId(`money-trend-${CURRENT}`)).toHaveCount(0); // the trend ends with the chosen month
});

test("filters: a month and a branch change the figures; a bad month or branch is repaired; hide= is carried and applied", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "?month=zzz&branch=nope"));
  await expect(page.getByTestId("money-branch-problem")).toBeVisible();
  await expect(page.getByTestId("money-kpi-earned")).toContainText("Tạm tính");
  const filters = page.getByTestId("money-filters");
  await expect(filters.getByLabel("Chi nhánh")).toBeVisible();
  await expect(filters.getByLabel("Tháng")).toBeVisible();
  await expect(filters.getByRole("button", { name: "Áp dụng" })).toBeVisible();
  const all = await value(page, "earned");
  // The month select works as a plain GET form.
  await filters.getByLabel("Tháng").selectOption(prevMonth(CURRENT));
  await filters.getByRole("button", { name: "Áp dụng" }).click();
  await expect(page).toHaveURL(new RegExp(`month=${prevMonth(CURRENT)}`));
  await expect(page.getByTestId("money-kpi-earned")).not.toContainText("Tạm tính");
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  const one = await value(page, "earned");
  expect(one).toBeLessThanOrEqual(all);
  await expect(page.getByTestId("money-chart-branches")).toHaveCount(0); // the request covers one branch: nothing to compare
  // hide=earned: the line is gone, collected stays; the parameter is carried by the form.
  await page.goto(url(baseURL, "?hide=earned"));
  await contentLoaded(page);
  await expect(page.locator('[data-testid^="money-chart-trend-point-earned-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="money-chart-trend-point-collected-"]').first()).toBeVisible();
  await expect(page.getByTestId("money-filters").locator('input[name="hide"]')).toHaveValue("earned");
});

test("the hub redirects to the money section", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview"));
  await expect(page).toHaveURL(/\/staff\/overview\/money$/);
  await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
});

test("the menu shows Business performance to the owner and opens it", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "the sidebar is the desktop layout");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await page.getByTestId("staff-sidebar").getByRole("link", { name: "Hiệu quả kinh doanh", exact: true }).click();
  await expect(page).toHaveURL(/\/staff\/overview\/money$/);
});

test("branch manager: only their branch, no other branch name, no comparison, figures equal the owner's view of that branch", async ({ page, baseURL, browser }) => {
  const bm = seedUser(A, "branch_manager");
  const mine = A.branches.find((b) => bm.branchIds.includes(b.id))!;
  const other = A.branches.find((b) => !bm.branchIds.includes(b.id))!;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("money-kpi-earned")).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(other.name);
  expect(html).not.toContain(other.id);
  await expect(page.getByTestId("money-chart-branches")).toHaveCount(0);
  await expect(page.getByTestId("money-filters").getByLabel("Chi nhánh")).toHaveCount(0);
  await expect(page.getByTestId("money-filters").getByLabel("Tháng")).toBeVisible();
  const figures: Record<string, number> = {};
  for (const k of KEYS) figures[k] = await value(page, k);

  const ownerContext = await browser.newContext();
  try {
    const ownerPage = await ownerContext.newPage();
    await signIn(ownerPage, baseURL, CENTER_A.label, "owner");
    await ownerPage.goto(url(baseURL, `?branch=${mine.id}`));
    for (const k of KEYS) expect(await value(ownerPage, k), k).toBe(figures[k]);
  } finally {
    await ownerContext.close();
  }

  // Naming the other branch: refused.
  await page.goto(url(baseURL, `?branch=${other.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("money-cards")).toHaveCount(0);
});

for (const role of ["hr", "sales", "teacher"] as const) {
  test(`${role}: not in the menu, 403 on the money page and on the hub, audited once per visit, no figures`, async ({ baseURL, browser }, info) => {
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua });
    try {
      const p = await context.newPage();
      const user = seedUser(A, role);
      const before = await deniedEntriesTagged(A, user.id, ua);
      await signIn(p, baseURL, CENTER_A.label, role);
      await p.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
      await contentLoaded(p);
      if (isDesktop(info) && role !== "teacher") await expect(p.getByTestId("staff-sidebar").getByRole("link", { name: "Hiệu quả kinh doanh" })).toHaveCount(0);
      await p.goto(url(baseURL));
      await expect(p.getByText(FORBIDDEN)).toBeVisible();
      await expect(p.getByTestId("money-cards")).toHaveCount(0);
      await expect(p.getByTestId("money-kpi-earned")).toHaveCount(0);
      await p.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview"));
      await expect(p.getByText(FORBIDDEN)).toBeVisible();
      const fresh = newEntries(before, await deniedEntriesTagged(A, user.id, ua));
      expect(fresh.filter((e) => e.data?.permission === "finance_reports.read")).toHaveLength(2);
    } finally {
      await context.close();
    }
  });
}

test("accountant reads the overview (both branches)", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL));
  for (const k of KEYS) await expect(page.getByTestId(`money-kpi-${k}`)).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "accountant-money-overview");
});
