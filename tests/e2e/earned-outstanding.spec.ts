import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deletePaymentFixture, financeRecordsUpTo, insertNoPriceEnrolmentFixture, insertScheduleFixture, recordPaymentFixture, SEED, seedUser, type ScheduleFixture } from "./db";
import { reportMonths } from "../../src/features/finance-reports/params";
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
const B1 = A.branches[0];
const TZ = "Asia/Ho_Chi_Minh";
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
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
    await expect(page.getByTestId("earned-as-of")).toContainText("tính đến hết ngày");
    for (const key of ["earnedInPeriod", "earnedToDate", "paid", "receivedNotEarned", "outstanding"])
      await expect(page.getByTestId(`earned-total-${key}`)).toBeVisible();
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
  await expect(page.getByTestId("earned-as-of")).toContainText("31/01/2026");
  await page.goto(reportUrl(baseURL, "?month=zzz"));
  await expect(page.getByTestId("earned-as-of")).not.toContainText("31/01/2026");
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

// Chart-first view (issue #323).
const amountOf = (label: string | null) => digits(((label ?? "").split(": ").pop() ?? "").replace(/\u2212/g, "-").replace(/\.\s*Tháng hiện tại.*$/, "").replace(/[^\d-]/g, "") || "0");
const branchCount = (role: "owner" | "accountant" | "branch_manager") => (role === "owner" ? A.branches.length : seedUser(A, role).branchIds.length);

for (const role of ["owner", "accountant", "branch_manager"] as const) {
  test(`#323 AC1, AC2, AC4, AC5, AC9: ${role} sees cards with change, the six-month trend, the course ranking and the folded table equal to the charts`, async ({ page, baseURL }, info) => {
    await withFixtures(info, [{ paidDaysAgo: 70 }, { noPrice: true }], async () => {
      await signIn(page, baseURL, CENTER_A.label, role);
      await page.goto(reportUrl(baseURL));
      // Order: cards, trend, overdue by age, courses, (branches), folded table.
      const order = await page.evaluate(() => ["earned-totals", "earned-trend", "earned-overdue", "earned-courses", "earned-chart-branches", "earned-data"].map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().top ?? -1));
      const present = order.filter((y) => y >= 0);
      expect([...present].sort((a, b) => a - b)).toEqual(present);
      expect(present.length).toBeGreaterThanOrEqual(5);
      for (const key of ["earnedInPeriod", "earnedToDate", "paid", "receivedNotEarned", "outstanding"]) {
        await expect(page.getByTestId(`earned-kpi-change-${key}`)).toContainText(/Kỳ trước: 0|so với kỳ trước|Không đổi so với kỳ trước/);
      }
      await expect(page.getByTestId("earned-previous-period")).toContainText("So với: cuối tháng");
      // Six month ends, three bars each; the unfinished current month is marked by word and dashed outline.
      await expect(page.locator('[data-testid^="earned-bar-earnedInPeriod-"]')).toHaveCount(6);
      await expect(page.getByTestId("earned-chart").locator('[data-provisional="true"]')).toHaveCount(3);
      await expect(page.getByTestId("earned-chart").getByText("Tháng hiện tại chưa kết thúc")).toHaveCount(1);
      await expect(page.getByTestId("earned-chart-hint")).toContainText("không phải tiền thu");
      const kpi = async (key: string) => Number(await page.getByTestId(`earned-total-${key}`).getAttribute("data-value"));
      // The chosen (last) month's bars equal the cards; the branch bars and the course ranking add up to them too.
      const bar = async (series: string) => amountOf(await page.getByTestId(`earned-bar-${series}-${thisMonth()}`).getAttribute("aria-label"));
      for (const key of ["earnedInPeriod", "receivedNotEarned", "outstanding"]) expect(await bar(key)).toBe(await kpi(key));
      expect(await kpi("receivedNotEarned")).toBeGreaterThanOrEqual(2_000_000);
      const courseLabels = await page.locator('[data-testid^="earned-course-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
      expect(courseLabels.length).toBeGreaterThan(0);
      expect(courseLabels.reduce((n, l) => n + digits(l.match(/tháng ([\d.\s\u00a0]+)₫/)?.[1] ?? "0"), 0)).toBe(await kpi("earnedInPeriod"));
      // Enrolments with no price: the note stays, the amounts are not counted.
      await expect(page.getByTestId("earned-no-price-note")).toContainText("chưa có học phí áp dụng");
      await expect(page.getByTestId("earned-chart-branches")).toHaveCount(branchCount(role) > 1 ? 1 : 0);
      if (branchCount(role) > 1) {
        for (const series of ["earnedInPeriod", "receivedNotEarned", "outstanding"]) {
          const labels = await page.locator(`[data-testid^="earned-bar-branch-${series}-"]`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
          expect(labels.reduce((n, l) => n + amountOf(l), 0)).toBe(await kpi(series));
        }
      }
      // The folded table equals the cards, to the dong.
      await page.getByTestId("earned-data").locator("summary").click();
      if (isDesktop(info)) {
        const cells = page.getByTestId("earned-total-row").locator("td");
        const total = async (i: number) => digits(await cells.nth(i).textContent());
        expect([await total(1), await total(2), await total(3), await total(4), await total(5)]).toEqual([await kpi("earnedInPeriod"), await kpi("earnedToDate"), await kpi("paid"), await kpi("receivedNotEarned"), await kpi("outstanding")]);
      } else {
        await expect(page.getByTestId("earned-cards")).toBeVisible();
      }
      await noOverflow(page);
      await shot(page, info, `earned-charts-${role}`);
    });
  });
}

test("#323 AC5, AC10: a branch manager of one branch has no branch comparison and no other branch in the HTML", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL));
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
    const zeroLinks = await page.locator('a[data-testid^="earned-bar-"]').evaluateAll((els) => els.filter((e) => /: 0 ₫/.test(e.getAttribute("aria-label") ?? "")).length);
    expect(zeroLinks).toBe(0);
    // The month before this one: received in advance since 70 days ago, so it has a bar and opens that month end.
    const prev = monthsAgo(1);
    const monthBar = page.getByTestId(`earned-bar-receivedNotEarned-${prev}`);
    await expect(monthBar).toHaveJSProperty("tagName", "A");
    await expect(monthBar).toHaveAttribute("href", `/staff/reports/earned-outstanding?month=${prev}#earned-trend`);
    // The branch bar of branch 1 opens that branch for the same month.
    await expect(page.getByTestId(`earned-bar-branch-receivedNotEarned-${B1.id}`)).toHaveAttribute("href", `/staff/reports/earned-outstanding?branch=${B1.id}&month=${thisMonth()}`);
    // The bar of the month shown is not a link to itself.
    await expect(page.getByTestId(`earned-bar-receivedNotEarned-${thisMonth()}`)).not.toHaveJSProperty("tagName", "A");
    // A card opens the folded table, open.
    await page.getByTestId("earned-kpi-receivedNotEarned").getByRole("link").click();
    await expect(page).toHaveURL(/table=1#earned-data$/);
    await expect(page.getByTestId("earned-data")).toHaveAttribute("open", "");
    // Following the month bar changes the month end shown.
    await page.goto(reportUrl(baseURL));
    await page.getByTestId(`earned-bar-receivedNotEarned-${prev}`).click();
    await expect(page).toHaveURL(new RegExp(`month=${prev}#earned-trend$`));
    await expect(page.getByTestId("earned-as-of")).toContainText(`/${prev.slice(5)}/${prev.slice(0, 4)}`);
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
  const before = Number(await page.getByTestId("earned-total-earnedToDate").getAttribute("data-value"));
  await withFixtures(info, [{ noPrice: true }], async () => {
    await page.goto(reportUrl(baseURL));
    await expect(page.getByTestId("earned-no-price-note")).toContainText(/\d+ ghi danh chưa có học phí áp dụng, chưa tính vào số liệu/);
    expect(Number(await page.getByTestId("earned-total-earnedToDate").getAttribute("data-value"))).toBe(before);
  });
});

test("#323 AC2: the legend hides a series from the chart and the last visible one cannot be hidden", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(reportUrl(baseURL));
  await page.getByTestId("earned-legend-outstanding").click();
  await expect(page).toHaveURL(/hide=outstanding/);
  await expect(page.locator('[data-testid^="earned-bar-outstanding-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="earned-bar-earnedInPeriod-"]')).not.toHaveCount(0);
  await expect(page.getByTestId("earned-legend-outstanding")).toHaveAttribute("data-state", "hidden");
  // The figure card stays: hiding is a view choice.
  await expect(page.getByTestId("earned-total-outstanding")).toBeVisible();
  await page.goto(reportUrl(baseURL, "?hide=outstanding,receivedNotEarned"));
  await expect(page.getByTestId("earned-legend-earnedInPeriod")).not.toHaveAttribute("href", /.+/);
});

test("#323 AC7: a month with no data shows the empty state and no charts", async ({ page, baseURL }, info) => {
  // Needs a month of the picker that predates every seed and fixture row (the seed's dates are fixed, the picker
  // moves with the clock). The test never changes the tenant's branches (other tests read them concurrently).
  const oldest = reportMonths(thisMonth()).at(-1)!;
  const [y, m] = oldest.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const earlier = await financeRecordsUpTo(A, lastDay);
  test.skip(earlier > 0, `the oldest picker month (${oldest}) already has ${earlier} seed rows; the empty state needs the clock closer to the seed dates`);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(reportUrl(baseURL, `?month=${oldest}`));
  await expect(page.getByText("Chưa có số liệu trong tháng này")).toBeVisible();
  await expect(page.getByTestId("earned-totals")).toHaveCount(0);
  await expect(page.getByTestId("earned-chart")).toHaveCount(0);
  await expect(page.getByTestId("earned-chart-overdue")).toHaveCount(0);
  await expect(page.getByTestId("earned-data")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "earned-empty");
});
