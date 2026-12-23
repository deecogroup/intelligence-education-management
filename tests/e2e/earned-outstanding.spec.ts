import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deletePaymentFixture, insertNoPriceEnrolmentFixture, insertScheduleFixture, recordPaymentFixture, SEED, seedUser, type ScheduleFixture } from "./db";
import { localDaysAgo } from "./local-date";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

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
const B1 = A.branches[0];
const TZ = "Asia/Ho_Chi_Minh";
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));
const isoDaysAgo = localDaysAgo;
const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()).slice(0, 7);
const monthsAgo = (n: number) => {
  const [y, m] = thisMonth().split("-").map(Number);
  const idx = y * 12 + (m - 1) - n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
};

async function retried<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 6 || !/deadlock/i.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
}

type Spec = { overdueDays?: number; paidDaysAgo?: number; noPrice?: boolean };
/** Fake enrolments at branch 1 for the duration of `run`: overdue since N days, paid N days ago (received in advance), or without a price. */
async function withFixtures(info: TestInfo, specs: Spec[], run: () => Promise<void>) {
  const course = A.records.courses.find((c) => c.branchIds.includes(B1.id) && c.billingUnit === "sessions" && c.feeVnd > 0)!;
  const made: ScheduleFixture[] = [];
  try {
    for (const [i, sp] of specs.entries()) {
      const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}${i}`;
      const base = { code: `E2E-EC-${tag}`.slice(0, 40), fullName: `Học Viên Biểu Đồ ${tag} (mẫu)`, branchId: B1.id, courseId: course.id };
      if (sp.noPrice) {
        made.push(await retried(() => insertNoPriceEnrolmentFixture(A, { ...base, startDate: isoDaysAgo(20) })));
      } else if (sp.overdueDays) {
        made.push(await retried(() => insertScheduleFixture(A, { ...base, startDate: isoDaysAgo(sp.overdueDays! + 30), priceVnd: 3_000_000, instalments: [{ dueDate: isoDaysAgo(sp.overdueDays!), amountVnd: 3_000_000 }] })));
      } else if (sp.paidDaysAgo) {
        const f = await retried(() => insertScheduleFixture(A, { ...base, startDate: isoDaysAgo(sp.paidDaysAgo! + 5), priceVnd: 6_000_000 }));
        made.push(f);
        await retried(() => recordPaymentFixture(A, f.enrolmentId, { amountVnd: 2_000_000, paidAt: new Date(Date.now() - sp.paidDaysAgo! * 86_400_000).toISOString() }));
      }
    }
    await run();
  } finally {
    for (const f of made) await retried(() => deletePaymentFixture(A, f));
  }
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`AC1, AC2: ${role} sees the report with totals, a row per course and the overdue buckets, without overflow`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(reportUrl(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Doanh thu và công nợ" })).toBeVisible();
    await expect(page.getByTestId("earned-header")).toContainText("Tính đến hết ngày");
    for (const key of ["earnedInPeriod", "receivedNotEarned", "outstanding", "overdue"]) await expect(page.getByTestId(`earned-kpi-${key}`)).toBeVisible();
    // The table is folded away (the text alternative); desktop shows the table, phones the cards.
    await page.getByTestId("earned-data").locator("summary").click();
    if (isDesktop(info)) await expect(page.getByTestId("earned-table")).toBeVisible();
    else await expect(page.getByTestId("earned-cards")).toBeVisible();
    for (const b of ["0-7", "8-30", "30+"]) {
      await expect(page.getByTestId(`earned-overdue-${b}`)).toBeVisible();
      await expect(page.getByTestId(`earned-overdue-${b}`)).toContainText("học viên");
    }
    await noOverflow(page);
    await shot(page, info, `earned-outstanding-${role}`);
  });
}

test("AC1: the month picker changes the month end shown, and a bad month falls back to the current one", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(reportUrl(baseURL, "?month=2026-01"));
  await expect(page.getByTestId("earned-header")).toContainText("31/01/2026");
  await page.goto(reportUrl(baseURL, "?month=zzz"));
  await contentLoaded(page);
  await expect(page.getByTestId("earned-header")).not.toContainText("31/01/2026");
  await expect(page.getByRole("combobox", { name: "Tháng" })).toBeVisible();
});

test("AC2: a bucket opens the overdue list filtered to that age", async ({ page, baseURL }, info) => {
  await withFixtures(info, [{ overdueDays: 60 }], async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(reportUrl(baseURL));
    await page.getByTestId("earned-overdue-30+").click();
    await expect(page).toHaveURL(/\/staff\/tuition\/overdue\?age=30%2B/);
    await expect(page.getByRole("heading", { level: 1, name: "Danh sách quá hạn" })).toBeVisible();
    await expect(page.getByLabel("Số ngày quá hạn")).toHaveValue("30+");
  });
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

// Dashboard view (issues #323 and #386).
const FULL = "([\\d.\\s\u00a0]+)₫";
/** The full amount of one series in a trend month's accessible name: "Tháng 12/2026: Doanh thu đã ghi nhận 1.000 ₫; Học phí thu trước 0 ₫". */
const seriesAmount = (label: string | null, series: string) => digits(new RegExp(`${series} ${FULL}`).exec(label ?? "")?.[1] ?? "0");
const branchCount = (role: "owner" | "accountant" | "branch_manager") => (role === "owner" ? A.branches.length : seedUser(A, role).branchIds.length);
/** A tile's full amount, read from its visually hidden text. */
const tileAmount = async (page: Page, key: string) => digits(await page.getByTestId(`earned-kpi-${key}-value`).locator(".sr-only").textContent());
/** The folded table's total row (desktop table, present but hidden on phones): earned in month, to date, paid, received, outstanding. */
const totalRow = async (page: Page) => {
  const cells = page.getByTestId("earned-total-row").locator("td");
  return [1, 2, 3, 4, 5].map(async (i) => digits(await cells.nth(i).textContent()));
};

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`#386 AC1-AC5, AC7: ${role} sees tiles with change and sparkline, the six-month trend, the breakdowns and the folded table equal to the figures`, async ({ page, baseURL }, info) => {
    await withFixtures(info, [{ paidDaysAgo: 70 }, { noPrice: true }], async () => {
      await signIn(page, baseURL, CENTER_A.label, role);
      await page.goto(reportUrl(baseURL));
      // Order: tiles, trend, overdue by age, courses, (branches), folded table.
      const order = await page.evaluate(() => ["earned-totals", "earned-trend", "earned-overdue", "earned-courses", "earned-chart-branches", "earned-data"].map((id) => { const el = document.querySelector(`[data-testid="${id}"]`); return el ? el.getBoundingClientRect().top + window.scrollY : -1; }));
      const present = order.filter((y) => y >= 0);
      expect([...present].sort((a, b) => a - b)).toEqual(present);
      expect(present.length).toBeGreaterThanOrEqual(5);
      // The long intro is no paragraph of the page: it is in the folded help of the trend panel.
      await expect(page.getByTestId("earned-trend-help")).toContainText("Doanh thu đã ghi nhận là phần học phí");
      await expect(page.getByTestId("earned-trend-help")).not.toHaveAttribute("open", "");
      for (const key of ["earnedInPeriod", "receivedNotEarned", "outstanding"]) {
        await expect(page.getByTestId(`earned-kpi-${key}-delta`)).toContainText(/Kỳ trước: 0|so với kỳ trước|Không đổi so với kỳ trước/);
        await expect(page.getByTestId(`earned-kpi-${key}-spark`)).toBeVisible();
      }
      // Overdue is as of today: no previous period and no sparkline on its tile.
      await expect(page.getByTestId("earned-kpi-overdue-delta")).toHaveCount(0);
      await expect(page.getByTestId("earned-kpi-overdue-spark")).toHaveCount(0);
      await expect(page.getByTestId("earned-previous-period")).toContainText("so với cuối tháng");
      // Six month ends, two lines (outstanding is a tile, not a line); the unfinished current month is marked by word and dashed marker.
      await expect(page.locator('[data-testid^="earned-month-"]')).toHaveCount(6);
      await expect(page.getByTestId("earned-chart").locator("polyline")).toHaveCount(2);
      await expect(page.getByTestId("earned-chart-legend").locator("li")).toHaveCount(2);
      await expect(page.getByTestId("earned-chart-note")).toContainText("Tháng hiện tại chưa kết thúc");
      await expect(page.getByTestId("earned-kpi-earnedInPeriod")).toContainText("Tạm tính");
      await expect(page.getByTestId("earned-trend-help")).toContainText("không phải tiền thu");
      // The chosen (last) month's trend points equal the tiles; courses and branches add up to them too.
      const label = await page.getByTestId(`earned-month-${thisMonth()}`).getAttribute("aria-label");
      expect(seriesAmount(label, "Doanh thu đã ghi nhận trong tháng")).toBe(await tileAmount(page, "earnedInPeriod"));
      expect(seriesAmount(label, "Học phí thu trước")).toBe(await tileAmount(page, "receivedNotEarned"));
      expect(await tileAmount(page, "receivedNotEarned")).toBeGreaterThanOrEqual(2_000_000);
      const courseLabels = await page.locator('[data-testid^="earned-course-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
      expect(courseLabels.length).toBeGreaterThan(0);
      expect(courseLabels.reduce((n, l) => n + digits(l.match(/tháng ([\d.\s\u00a0]+)₫/)?.[1] ?? "0"), 0)).toBe(await tileAmount(page, "earnedInPeriod"));
      // Enrolments with no price: the note stays, the amounts are not counted.
      await expect(page.getByTestId("earned-no-price-note")).toContainText("chưa có học phí áp dụng");
      await expect(page.getByTestId("earned-chart-branches")).toHaveCount(branchCount(role) > 1 ? 1 : 0);
      if (branchCount(role) > 1) {
        const labels = await page.locator('[data-testid^="earned-bar-branch-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
        expect(labels.reduce((n, l) => n + digits(l.match(/tháng ([\d.\s\u00a0]+)₫/)?.[1] ?? "0"), 0)).toBe(await tileAmount(page, "earnedInPeriod"));
        expect(labels.reduce((n, l) => n + digits(l.match(/công nợ ([\d.\s\u00a0]+)₫/)?.[1] ?? "0"), 0)).toBe(await tileAmount(page, "outstanding"));
      }
      // The folded table equals the tiles, to the dong.
      const [earned, , , received, outstanding] = await Promise.all(await totalRow(page));
      expect([earned, received, outstanding]).toEqual([await tileAmount(page, "earnedInPeriod"), await tileAmount(page, "receivedNotEarned"), await tileAmount(page, "outstanding")]);
      await page.getByTestId("earned-data").locator("summary").click();
      if (isDesktop(info)) await expect(page.getByTestId("earned-table")).toBeVisible();
      else await expect(page.getByTestId("earned-cards")).toBeVisible();
      await noOverflow(page);
      await shot(page, info, `earned-dashboard-${role}`);
    });
  });
}

test("#386 AC1: the filter bar has the month select, no period presets, and the export on the right; one branch has no branch picker", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL));
  const bar = page.getByTestId("earned-filters");
  await expect(bar.getByRole("combobox", { name: "Tháng" })).toBeVisible();
  await expect(bar.getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  await expect(bar.locator("nav")).toHaveCount(0);
  await expect(bar.getByTestId("earned-export")).toBeVisible();
});

test("#386 AC1: with several branches the picker is in the bar, and applying it keeps the month", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL, "?month=2026-01"));
  await expect(page.getByTestId("earned-filters").getByRole("combobox", { name: "Chi nhánh" })).toBeVisible();
  await page.getByTestId("earned-filters").getByRole("combobox", { name: "Chi nhánh" }).selectOption(B1.id);
  await page.getByTestId("earned-filters").getByRole("button", { name: "Áp dụng" }).click();
  await expect(page).toHaveURL(new RegExp(`branch=${B1.id}&month=2026-01|month=2026-01&branch=${B1.id}`));
});

test("#323 AC5, AC10: a branch manager of one branch has no branch comparison and no other branch in the HTML", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL));
  await contentLoaded(page);
  await expect(page.getByTestId("earned-chart-branches")).toHaveCount(0);
  const html = await page.content();
  for (const b of A.branches.filter((x) => !seedUser(A, "branch_manager").branchIds.includes(x.id))) {
    expect(html).not.toContain(b.name);
    expect(html).not.toContain(b.id);
  }
});

test("#323 AC1, AC2, AC5: a trend bar, a branch bar and a card each open what is behind them; a zero bar never links", async ({ page, baseURL }, info) => {
  await withFixtures(info, [{ paidDaysAgo: 70 }], async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(reportUrl(baseURL));
    // No bar with a value of 0 is a link.
    const zeroLinks = await page.locator('a[data-testid^="earned-bar-"], a[data-testid^="earned-course-"]').evaluateAll((els) => els.filter((e) => /tháng 0 ₫,/.test(e.getAttribute("aria-label") ?? "")).length);
    expect(zeroLinks).toBe(0);
    // The month before this one: received in advance since 70 days ago, so it has a bar and opens that month end.
    const prev = monthsAgo(1);
    const monthBar = page.getByTestId(`earned-month-${prev}`);
    await expect(monthBar).toHaveJSProperty("tagName", "A");
    await expect(monthBar).toHaveAttribute("href", `/staff/reports/earned-outstanding?month=${prev}#earned-trend`);
    // The branch bar of branch 1 opens that branch for the same month.
    const branchLinks = page.locator('a[data-testid^="earned-bar-branch-"]');
    for (const href of await branchLinks.evaluateAll((els) => els.map((e) => e.getAttribute("href")))) expect(href).toMatch(new RegExp(`^/staff/reports/earned-outstanding\\?branch=[0-9a-f-]{36}&month=${thisMonth()}$`));
    // The bar of the month shown is not a link to itself.
    await expect(page.getByTestId(`earned-month-${thisMonth()}`)).not.toHaveJSProperty("tagName", "A");
    // A card opens the folded table, open.
    await page.getByTestId("earned-kpi-receivedNotEarned").click();
    await expect(page).toHaveURL(/table=1#earned-data$/);
    await expect(page.getByTestId("earned-data")).toHaveAttribute("open", "");
    // Following the month bar changes the month end shown.
    await page.goto(reportUrl(baseURL));
    await page.getByTestId(`earned-month-${prev}`).click();
    await expect(page).toHaveURL(new RegExp(`month=${prev}#earned-trend$`));
    await expect(page.getByTestId("earned-header")).toContainText(`/${prev.slice(5)}/${prev.slice(0, 4)}`);
  });
});

test("#323 AC3: overdue by age is a bar list as of today; a bucket with an amount opens the filtered list, an empty one is not a link", async ({ page, baseURL }, info) => {
  await withFixtures(info, [{ overdueDays: 15 }, { overdueDays: 60 }], async () => {
    await signIn(page, baseURL, CENTER_A.label, "accountant");
    await page.goto(reportUrl(baseURL));
    await expect(page.getByTestId("earned-chart-overdue")).toContainText("tính đến hôm nay");
    for (const [bucket, age] of [["8-30", "8-30"], ["30+", "30%2B"]]) {
      const row = page.getByTestId(`earned-overdue-${bucket}`);
      await expect(row).toHaveAttribute("href", new RegExp(`/staff/tuition/overdue\\?age=${age}$`));
      await expect(row).toHaveAttribute("aria-label", /Xem danh sách quá hạn/);
    }
    const emptyOrLinked = await page.locator('[data-testid^="earned-overdue-"][aria-label]').evaluateAll((els) =>
      els.every((e) => {
        const label = e.getAttribute("aria-label") ?? "";
        const isLink = e.tagName === "A";
        return isLink ? !/: 0 ₫,/.test(label) && /Xem danh sách quá hạn/.test(label) : !/Xem danh sách/.test(label);
      }),
    );
    expect(emptyOrLinked).toBe(true);
    await page.getByTestId("earned-overdue-8-30").click();
    await expect(page).toHaveURL(/\/staff\/tuition\/overdue\?age=8-30/);
    await expect(page.getByLabel("Số ngày quá hạn")).toHaveValue("8-30");
  });
});

test("#323 AC6: enrolments with no price are listed as not counted and add nothing to the figures", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL));
  const before = (await Promise.all(await totalRow(page)))[1];
  await withFixtures(info, [{ noPrice: true }], async () => {
    await page.goto(reportUrl(baseURL));
    await expect(page.getByTestId("earned-no-price-note")).toContainText(/\d+ ghi danh chưa có học phí áp dụng, chưa tính vào số liệu/);
    expect((await Promise.all(await totalRow(page)))[1]).toBe(before);
  });
});

test("#386 AC3: Công nợ and Quá hạn are tiles, not lines; the overdue tile opens the overdue list", async ({ page, baseURL }, info) => {
  await withFixtures(info, [{ overdueDays: 15 }], async () => {
    await signIn(page, baseURL, CENTER_A.label, "accountant");
    await page.goto(reportUrl(baseURL));
    await expect(page.getByTestId("earned-chart").locator("polyline")).toHaveCount(2);
    await expect(page.getByTestId("earned-kpi-overdue")).toHaveAttribute("href", /\/staff\/tuition\/overdue/);
    await page.getByTestId("earned-kpi-overdue").click();
    await expect(page.getByRole("heading", { level: 1, name: "Danh sách quá hạn" })).toBeVisible();
  });
});
