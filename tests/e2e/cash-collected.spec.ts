import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { auditEntriesOf, deletePaymentFixture, insertScheduleFixture, recordPaymentFixture, recordRefundFixture, SEED, seedUser, type ScheduleFixture } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// "Cash collected, refunds, transfers and pauses" report (issue #167) on the seeded fake center A,
// at 375 px and 1280 px.
// - AC1: month range picker; cash by method per month and branch, combined; totals.
// - AC2: refunds, transfers and pauses per month with the lists behind them.
// - AC3: the export downloads an .xlsx and writes finance_report.exported (report cash_collected).
// - AC5: sales, HR and teachers: not in the menu, 403 on the page.
// Analytics dashboard (issue #385, ADR 0014 Amendment 2): period presets (months=), tiles with a change chip and a sparkline,
// cash columns per month (refunds only when of similar size), breakdowns by method, course and branch, the folded table.
// Chart-first view (issue #322): figure cards with the change against the previous period, the monthly chart (cash,
// refunds, net), the split by method, the branch comparison for several branches only, the folded table equal to the
// charts, the unfinished month marked, the legend hiding a series, and the refusals unchanged.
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
// A tile's full value is read from its screen-reader text ("Tiền thu: 12.500.000 ₫"); a negative amount is printed with U+2212.
const tileValue = async (page: Page, key: string) => digits(((await page.getByTestId(`cash-kpi-${key}-value`).locator(".sr-only").textContent()) ?? "").split(": ").pop()!.replace(/\u2212/g, "-"));

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`AC1, AC2: ${role} sees the totals, the tables (or cards) and the lists, without overflow`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Thu tiền và hoàn học phí" })).toBeVisible();
    await expect(page.getByTestId("cash-header")).toContainText("Từ tháng");
    for (const key of ["collected", "refund", "net", "transfers", "pausesStarted"]) await expect(page.getByTestId(`cash-kpi-${key}-value`)).toBeVisible();
    await page.getByTestId("cash-data").locator("summary").click();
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
  await page.getByTestId("cash-data").locator("summary").click();
  const headline = await tileValue(page, "collected");
  const row = page.getByTestId("cash-total-row-cash");
  const methods = await Promise.all(["cash", "bankTransfer", "card", "other"].map(async (k) => digits(await row.getByTestId(`cash-total-${k}`).textContent())));
  expect(digits(await row.getByTestId("cash-total-collected").textContent())).toBe(headline);
  expect(methods.reduce((a, b) => a + b, 0)).toBe(headline);
});

test("#385 AC1: the presets set months=, the active one is marked, an old from/to link still works, a bad one is repaired", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const preset = (n: number) => page.getByTestId(`cash-filters-preset-${n}`);
  // No parameters: six months, the 6 preset active.
  await page.goto(reportUrl(baseURL));
  await expect(preset(6)).toHaveAttribute("aria-current", "true");
  await expect(page.locator('[data-testid^="cash-bar-collected-"]')).toHaveCount(6);
  for (const n of [1, 3, 12]) {
    await preset(n).click();
    await expect(page).toHaveURL(new RegExp(`months=${n}$`));
    await expect(preset(n)).toHaveAttribute("aria-current", "true");
    await expect(page.locator('[data-testid^="cash-bar-collected-"]')).toHaveCount(n);
  }
  // months wins over from/to; the export link keeps the resolved range, never months.
  await page.goto(reportUrl(baseURL, "?months=3&from=2026-01&to=2026-01"));
  await expect(page.locator('[data-testid^="cash-bar-collected-"]')).toHaveCount(3);
  await expect(page.getByTestId("cash-export")).toHaveAttribute("href", /\/api\/reports\/cash-collected\/export\?from=\d{4}-\d{2}&to=\d{4}-\d{2}$/);
  // An old bookmark: the range is read as before, no preset is active, and a reversed range is swapped.
  await page.goto(reportUrl(baseURL, "?from=2026-01&to=2026-03"));
  await expect(page.getByTestId("cash-header")).toContainText("Từ tháng 01/2026 đến tháng 03/2026");
  await expect(page.locator('[data-testid^="cash-filters-preset-"][aria-current]')).toHaveCount(0);
  await page.goto(reportUrl(baseURL, "?from=2026-03&to=2026-01"));
  await expect(page.getByTestId("cash-header")).toContainText("Từ tháng 01/2026 đến tháng 03/2026");
  await page.goto(reportUrl(baseURL, "?from=zzz&to=zzz&months=7"));
  await expect(page.getByTestId("cash-header")).toContainText("Từ tháng");
  await expect(preset(6)).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("combobox", { name: "Từ tháng" })).toHaveCount(0);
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

// The page prints a negative amount with U+2212; normalise it before reading the digits.
const amountOf = (label: string | null) => digits(((label ?? "").split(": ").pop() ?? "").replace(/\u2212/g, "-").replace(/[^\d-]/g, "") || "0");
const branchCount = (role: "owner" | "accountant" | "branch_manager") => (role === "owner" ? A.branches.length : seedUser(A, role).branchIds.length);

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`#322 AC1, AC2, AC3, AC4, AC6, AC9: ${role} sees cards with change, the monthly chart, the method split and the folded table equal to the charts`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(reportUrl(baseURL));
    // Order: cards, trend, methods, (branches), folded table.
    const order = await page.evaluate(() => ["cash-totals", "cash-trend", "cash-methods", "cash-courses", "cash-chart-branches", "cash-data"].map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().top ?? -1));
    const present = order.filter((y) => y >= 0);
    expect([...present].sort((a, b) => a - b)).toEqual(present);
    for (const key of ["collected", "refund", "net", "transfers", "pausesStarted"]) {
      await expect(page.getByTestId(`cash-kpi-${key}-delta`)).toContainText(/Kỳ trước: 0|so với kỳ trước|Không đổi so với kỳ trước/);
    }
    await expect(page.getByTestId("cash-previous-period")).toContainText("So với: tháng");
    // One column per month; refunds and net are tiles unless of similar size to cash; the current month is marked by word and outline.
    const bars = page.locator('[data-testid^="cash-bar-collected-"]');
    await expect(bars).toHaveCount(6);
    await expect(page.locator('[data-testid^="cash-bar-net-"]')).toHaveCount(0);
    expect(await page.getByTestId("cash-chart").locator('[data-provisional="true"]').count()).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("cash-chart").getByText("Tháng hiện tại chưa kết thúc")).toHaveCount(1);
    // The charts equal the cards and the folded table, to the dong. The page reads its figures with one statement
    // each (READ COMMITTED), so a payment that another worker's spec records between two of them makes one render
    // differ from the next by that payment (#588; the phone and desktop runs share the center). Each attempt
    // is a fresh render; a figure that never adds up still fails once the attempts run out.
    // The app fix in #594 will remove this toPass.
    await expect(async () => {
      await page.goto(reportUrl(baseURL));
      await expect(page.locator('[data-testid^="cash-bar-collected-"]')).toHaveCount(6);
      const sumBars = async (series: string) => {
        const labels = await page.locator(`[data-testid^="cash-bar-${series}-"]`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
        return labels.reduce((n, l) => n + amountOf(l), 0);
      };
      const kpi = (key: string) => tileValue(page, key);
      expect(await sumBars("collected")).toBe(await kpi("collected"));
      if ((await page.locator('[data-testid^="cash-bar-refund-"]').count()) > 0) expect(await sumBars("refund")).toBe(await kpi("refund"));
      expect(await kpi("net")).toBe((await kpi("collected")) - (await kpi("refund")));
      const methods = await Promise.all(["cash", "bank_transfer", "card", "other"].map(async (m) => amountOf(await page.getByTestId(`cash-method-${m}`).getAttribute("aria-label"))));
      if ((await kpi("collected")) > 0) {
        expect(methods.reduce((a, b) => a + b, 0)).toBe(await kpi("collected"));
      }
      await page.getByTestId("cash-data").locator("summary").click();
      if (isDesktop(info)) {
        expect(digits(await page.getByTestId("cash-total-row-cash").getByTestId("cash-total-collected").textContent())).toBe(await kpi("collected"));
        expect(digits(await page.getByTestId("cash-total-row-refunds").getByTestId("cash-total-net").textContent())).toBe(await kpi("net"));
      } else {
        await expect(page.getByTestId("cash-cards-cash").first()).toBeVisible();
      }
      // Courses add up to cash too (every payment sits on one enrolment).
      if ((await kpi("collected")) > 0) {
        const courses = await page.locator('[data-testid^="cash-course-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
        expect(courses.reduce((n, l) => n + amountOf(l), 0)).toBe(await kpi("collected"));
      }
    }).toPass({ timeout: 15_000 });
    // Branch comparison only for a reader of more than one branch.
    await expect(page.getByTestId("cash-chart-branches")).toHaveCount(branchCount(role) > 1 ? 1 : 0);
    await noOverflow(page);
    await shot(page, info, `cash-charts-${role}`);
  });
}

test("#322 AC4, AC10: a branch manager of one branch has no branch comparison and no other branch in the HTML", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL));
  await contentLoaded(page);
  await expect(page.getByTestId("cash-chart-branches")).toHaveCount(0);
  const html = await page.content();
  for (const b of A.branches.filter((x) => !seedUser(A, "branch_manager").branchIds.includes(x.id))) {
    expect(html).not.toContain(b.name);
    expect(html).not.toContain(b.id);
  }
});

const TZ = "Asia/Ho_Chi_Minh";
const REFUND_VND = 500_000;

// A fake student with a payment and an approved refund this month at branch 1 (requested by the accountant,
// approved by the branch manager), so the drill-down has a refund bar to follow. Removed afterwards.
async function withApprovedRefund(info: TestInfo, run: () => Promise<void>) {
  const branchId = A.branches[0].id;
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "sessions" && c.feeVnd > 0)!;
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  let f: ScheduleFixture | undefined;
  try {
    f = await insertScheduleFixture(A, { code: `E2E-CC-${tag}`.slice(0, 40), fullName: `Học Viên Thu Tiền ${tag} (mẫu)`, branchId, courseId: course.id, startDate: addDays(todayIn(TZ), -30), priceVnd: 6_000_000 });
    await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 2_000_000 });
    await recordRefundFixture(A, f.enrolmentId, { amountVnd: REFUND_VND, priceReleasedVnd: REFUND_VND, sessionsReturned: null, endsEnrolment: false, effectiveOn: todayIn(TZ), reason: "Hoàn một phần" });
    await run();
  } finally {
    await deletePaymentFixture(A, f);
  }
}

test("#385: the owner compares branches; the refund tile opens the refund list at its anchor", async ({ page, baseURL }, info) => {
  await withApprovedRefund(info, async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(reportUrl(baseURL));
    const branches = page.getByTestId("cash-chart-branches");
    await expect(branches).toBeVisible();
    for (const b of A.branches) await expect(branches).toContainText(b.name);
    // Cash and net have no list behind them: never links.
    await expect(page.locator('a[data-testid^="cash-bar-collected-"], a[data-testid="cash-kpi-collected"], a[data-testid="cash-kpi-net"]')).toHaveCount(0);
    // The tile opens the refund list of the whole range at its anchor, the transfers tile the transfers list.
    const tile = page.getByTestId("cash-kpi-refund");
    await expect(tile).toHaveJSProperty("tagName", "A");
    await expect(tile).toHaveAttribute("href", /^\/staff\/reports\/cash-collected\?from=\d{4}-\d{2}&to=\d{4}-\d{2}#cash-detail-refunds$/);
    await tile.click();
    await expect(page).toHaveURL(/#cash-detail-refunds$/);
    await expect(page.getByTestId("cash-detail-refunds")).toBeInViewport();
    await expect(page.getByTestId("cash-detail-refunds")).toContainText(/500\.000/);
  });
});

test("#385: one branch of the owner narrows every figure and keeps the preset", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL, "?months=3"));
  await page.locator("#cash-filters-branch").selectOption(A.branches[0].id);
  await page.getByRole("button", { name: "Áp dụng" }).click();
  await expect(page).toHaveURL(new RegExp(`months=3&branch=${A.branches[0].id}|branch=${A.branches[0].id}&months=3`));
  await expect(page.getByTestId("cash-chart-branches")).toHaveCount(0);
});

test("#322 AC7: one month shows a single group; a range with no activity shows the empty state and no charts", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()).slice(0, 7);
  await page.goto(reportUrl(baseURL, `?from=${now}&to=${now}`));
  await expect(page.locator('[data-testid^="cash-bar-collected-"]')).toHaveCount(1);
  await expect(page.getByTestId("cash-kpi-collected-spark")).toHaveCount(0);
  // The oldest listed month is 23 months back: nothing is seeded there.
  const [y, m] = now.split("-").map(Number);
  const idx = y * 12 + (m - 1) - 23;
  const old = `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
  await page.goto(reportUrl(baseURL, `?from=${old}&to=${old}`));
  await expect(page.getByText("Chưa có số liệu trong khoảng thời gian này")).toBeVisible();
  await expect(page.getByTestId("cash-chart")).toHaveCount(0);
  await expect(page.getByTestId("cash-data")).toHaveCount(0);
});
