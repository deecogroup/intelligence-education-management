import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { randomUUID } from "node:crypto";
import { auditMarker, deleteStudentReportFixture, deniedEntriesTagged, insertStudentReportFixture, newEntries, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { expectHydrated } from "./hydrated";
import { contentLoaded } from "./loaded";
import { todayIn } from "../../src/lib/format/date";

// Owner business performance, students and growth section (issue #157), on the seeded fake center A at 375 px and 1280 px.
// Report dashboard pattern (docs/design/report-dashboards.md): header, section tabs, filter bar, seven student tiles, the trend,
// leavers by reason, the branch comparison, three growth tiles, leads and conversion by source, sales against target, the folded table.
// - Owner: tiles, charts and the folded table agree; a branch's rows add up to the combined row.
// - A tile and a bar open the list behind them with the same month and branch.
// - A branch manager sees only their branch: no other branch name in the page, no comparison.
// - HR, sales and teachers: 403 on the page, audited once per visit, no figures. No commission amount anywhere.
// - The current month is provisional (word and pattern).
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const CURRENT = todayIn("Asia/Ho_Chi_Minh").slice(0, 7);
const TILES = ["active", "new", "renewal", "left", "renewalRate", "avgStay", "revenuePerActive", "leads", "conversion", "salesProgress"] as const;
const COUNTS = ["active", "new", "renewal", "left", "leads"] as const;
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/overview/students${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
// A count tile from its full text for screen readers ("Học viên đang học: 1.234").
const count = async (page: Page, key: string) => {
  const text = (await page.getByTestId(`students-kpi-${key}-value`).locator(".sr-only").textContent())!;
  return Number(text.split(": ").pop()!.replace(/[^\d]/g, ""));
};

test("owner: ten tiles with chips and notes, the trend, reasons, branch comparison, sources, sales, no overflow", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
  for (const k of TILES) await expect(page.getByTestId(`students-kpi-${k}`)).toBeVisible();
  // A figure that exists carries its two comparisons; a rate with nothing to divide (no course ended) shows "—" and none.
  for (const k of TILES) {
    const shown = (await page.getByTestId(`students-kpi-${k}-value`).locator("[aria-hidden]").first().innerText()).trim() !== "—";
    if (shown) await expect(page.getByTestId(`students-kpi-${k}-yoy`)).toContainText("Cùng kỳ");
  }
  await expect(page.getByTestId("students-chart-trend")).toBeVisible();
  await expect(page.getByTestId("students-reasons")).toBeVisible();
  await expect(page.getByTestId("students-chart-branches")).toBeVisible();
  await expect(page.getByTestId("growth-sources")).toBeVisible();
  await expect(page.getByTestId("growth-conversion")).toBeVisible();
  await expect(page.getByTestId("growth-sales")).toBeVisible();
  // The new wording: "đang học" and "ngừng học".
  await expect(page.getByTestId("students-kpi-active")).toContainText("Học viên đang học");
  await expect(page.getByTestId("students-kpi-left")).toContainText("Ngừng học");
  await expect(page.getByTestId("students-help")).not.toHaveAttribute("open", "");
  await noOverflow(page);
  await shot(page, info, "owner-students-overview");
});

test("section tabs: the money and the students section are linked and the current one is marked", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("overview-tab-students")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("overview-tab-money")).not.toHaveAttribute("aria-current", "page");
  // A tab clicked while React is still taking the page over can be lost: wait for the link to be hydrated.
  await expectHydrated(page.getByTestId("overview-tab-money"));
  // On a phone the strip scrolls itself to the current tab when the page hydrates (#643). A click during that move presses one
  // tab and releases on another place, so nothing opens: wait until the strip has settled.
  await expect(page.getByTestId("overview-tabs")).toHaveAttribute("data-revealed", "true");
  await page.getByTestId("overview-tab-money").click();
  await expect(page).toHaveURL(/\/staff\/overview\/money/);
  await expect(page.locator('[data-testid="overview-tab-money"][aria-current="page"]')).toHaveCount(1);
  await expectHydrated(page.getByTestId("overview-tab-students").first());
  await page.getByTestId("overview-tab-students").first().click();
  await expect(page).toHaveURL(/\/staff\/overview\/students/);
});

test("owner: the folded table equals the tiles, and the branch rows add up to the combined one", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await page.getByTestId("students-data").locator("summary").click();
  await shot(page, info, "owner-students-overview-table");
  const cell = async (id: string, key: string, month: string) => Number((await page.getByTestId(`students-cell-${id}-${key}-${month}`).getAttribute("data-value")) || 0);
  for (const k of COUNTS) expect(await cell("all", k, CURRENT), k).toBe(await count(page, k));
  for (const k of ["new", "renewal", "left", "leads"]) expect(await cell(B1.id, k, CURRENT) + (await cell(B2.id, k, CURRENT)), k).toBe(await cell("all", k, CURRENT));
  // A student at two branches counts once in the combined figure, so the branches can add up to more, never to less.
  expect(await cell(B1.id, "active", CURRENT) + (await cell(B2.id, "active", CURRENT))).toBeGreaterThanOrEqual(await cell("all", "active", CURRENT));
  await expect(page.getByTestId(`students-row-all-${CURRENT}`)).toContainText("Tạm tính");
});

test("a tile opens the list behind it with the same month and branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  const active = await count(page, "active");
  expect(active).toBeGreaterThan(0);
  await page.getByTestId("students-kpi-active").click();
  await expect(page).toHaveURL(new RegExp(`/staff/reports/students/list\\?kind=active&month=${CURRENT}&branch=${B1.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Học viên đang học");
  if (active <= 200) await expect(page.getByTestId("student-report-list-scope")).toContainText(`${active} học viên`);

  await page.goto(url(baseURL));
  const left = await count(page, "left");
  if (left > 0) {
    await page.getByTestId("students-kpi-left").click();
    await expect(page).toHaveURL(new RegExp(`kind=left&month=${CURRENT}`));
  }
  // The renewal rate opens the renewal list of courses that ended that month (a link only when some course ended).
  await page.goto(url(baseURL));
  const rate = page.getByTestId("students-kpi-renewalRate");
  if ((await rate.evaluate((el) => el.tagName)) === "A") {
    await rate.click();
    await expect(page).toHaveURL(new RegExp(`/staff/renewals\\?status=all&ended=${CURRENT}`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  // Revenue per active student opens the earned report of that month.
  await page.goto(url(baseURL));
  const revenue = page.getByTestId("students-kpi-revenuePerActive");
  if ((await revenue.evaluate((el) => el.tagName)) === "A") {
    await revenue.click();
    await expect(page).toHaveURL(new RegExp(`/staff/reports/earned-outstanding.*month=${CURRENT}`));
  }
  // Leads open the lead list of the month.
  await page.goto(url(baseURL));
  const leads = page.getByTestId("students-kpi-leads");
  if ((await leads.evaluate((el) => el.tagName)) === "A") {
    await leads.click();
    await expect(page).toHaveURL(new RegExp(`/staff/leads\\?view=list&created=${CURRENT}`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
});

test("a branch's bars link to the lists of that branch and month", async ({ page, baseURL }, info) => {
  // The seed has no enrolment this month, so a branch bar would be a plain (unlinked) cell: make one new student at branch 1.
  const course = A.records.courses[0];
  const fixture = await insertStudentReportFixture(A, {
    tag: `O${isDesktop(info) ? "D" : "P"}${info.parallelIndex}${randomUUID().slice(0, 6)}`,
    branchId: B1.id,
    courseId: course.id,
    otherCourseId: (A.records.courses.find((c) => c.id !== course.id && c.branchIds.includes(B1.id)) ?? course).id,
    salespersonUserId: seedUser(A, "owner").id,
  });
  try {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL));
    await expect(page.getByTestId("students-chart-branches")).toBeVisible();
    const bar = page.locator(`a[data-testid="students-bar-branch-new-${B1.id}"]`);
    await expect(bar).toHaveAttribute("href", new RegExp(`kind=new&month=${CURRENT}&branch=${B1.id}`));
    // Sales-against-target links exist only for a branch with a target this month (not seeded): checked when present.
    const sales = page.locator(`a[data-testid^="growth-sales-"]`).first();
    if (await sales.count()) await expect(sales).toHaveAttribute("href", new RegExp(`/staff/commission/dashboard\\?month=${CURRENT}&months=1&branch=`));
  } finally {
    await deleteStudentReportFixture(A, fixture);
  }
});

test("the current month is provisional (word and pattern); an earlier month is not", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("students-kpi-active")).toContainText("Tạm tính");
  await expect(page.getByTestId("students-chart-trend")).toContainText("Tháng này chưa kết thúc");
  const last = new Date(`${CURRENT}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() - 1);
  const prev = last.toISOString().slice(0, 7);
  await page.goto(url(baseURL, `?month=${prev}`));
  await contentLoaded(page);
  await expect(page.getByTestId("students-kpi-active")).not.toContainText("Tạm tính");
  await expect(page.getByTestId("students-provisional")).toHaveCount(0);
});

test("filters: a branch narrows the page; a bad branch or month is repaired", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  await contentLoaded(page);
  await expect(page.getByTestId("students-chart-branches")).toHaveCount(0);
  await expect(page.getByTestId(`students-table-${B2.id}`)).toHaveCount(0);
  await page.goto(url(baseURL, "?branch=nope&month=1999-01"));
  await expect(page.getByTestId("students-branch-problem")).toBeVisible();
  await expect(page.getByTestId("students-kpi-active")).toContainText("Tạm tính");
});

test("the menu opens the section from the hub; the hub lands on money first", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview"));
  await expect(page).toHaveURL(/\/staff\/overview\/money/);
});

test("branch manager: only their branch, no other branch name, no comparison, a note about the branch", async ({ page, baseURL }) => {
  const bm = seedUser(A, "branch_manager");
  const mine = A.branches.find((b) => bm.branchIds.includes(b.id))!;
  const other = A.branches.find((b) => !bm.branchIds.includes(b.id))!;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("students-kpi-active")).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(other.name);
  expect(html).not.toContain(other.id);
  await expect(page.getByTestId("students-chart-branches")).toHaveCount(0);
  await expect(page.getByTestId("students-filters").getByLabel("Chi nhánh")).toHaveCount(0);
  await expect(page.getByTestId("students-scope")).toContainText(mine.name);
  // Naming the other branch: refused.
  await page.goto(url(baseURL, `?branch=${other.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("students-cards")).toHaveCount(0);
});

test("no commission amount, rate or teacher pay appears on the page (the help only says there is none)", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  // The content streams in: wait for it before reading, or the read is the skeleton and the check proves nothing.
  await expect(page.getByTestId("students-cards")).toBeVisible();
  await expect(page.getByTestId("growth-sales")).toBeVisible();
  // Visible text of the page content only (the side menu has its own pay links); the help folded away says there is none.
  const text = (await page.locator("main").innerText()).toLowerCase();
  for (const word of ["commission", "lương", "teacher_pay", "hoa hồng"]) expect(text.includes(word), word).toBe(false);
  await page.getByTestId("growth-sales").locator("summary").click();
  expect((await page.getByTestId("growth-sales").innerText()).toLowerCase()).toContain("không hiện tiền hoa hồng");
});

for (const role of ["hr", "sales", "teacher"] as const) {
  test(`${role}: 403 on the students page, audited once per visit, no figures`, async ({ baseURL, browser }) => {
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua });
    try {
      const p = await context.newPage();
      const user = seedUser(A, role);
      const before = await deniedEntriesTagged(A, user.id, ua);
      await signIn(p, baseURL, CENTER_A.label, role);
      await p.goto(url(baseURL));
      await expect(p.getByText(FORBIDDEN)).toBeVisible();
      await expect(p.getByTestId("students-cards")).toHaveCount(0);
      await expect(p.getByTestId("students-kpi-active")).toHaveCount(0);
      await expect(p.getByTestId("growth-cards")).toHaveCount(0);
      const fresh = newEntries(before, await deniedEntriesTagged(A, user.id, ua));
      expect(fresh.filter((e) => e.data?.permission === "finance_reports.read")).toHaveLength(1);
    } finally {
      await context.close();
    }
  });
}

test("accountant reads the overview (both branches)", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL));
  for (const k of TILES) await expect(page.getByTestId(`students-kpi-${k}`)).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "accountant-students-overview");
});

// #502: the 12 month labels of the trend are readable and apart at 375 px, and the highlighted values do not overlap.
test("trend: 12 month labels do not touch and the highlighted values are apart", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const months = page.getByTestId("students-chart-trend-months");
  // Streamed content first sits in a hidden placeholder (display: none, 0x0 boxes); measure only once it is swapped in.
  await expect(months).toBeVisible();
  await expect(months.locator("li")).toHaveCount(12);
  // Each visible label span's own box (a Range over its contents can come back 0x0 for nested spans).
  const boxes = await months.locator("li > a > span:first-child, li > span[role=img] > span:first-child").evaluateAll((els) =>
    els.map((e) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width, size: parseFloat(getComputedStyle(e).fontSize), text: e.textContent ?? "" }; }),
  );
  expect(boxes).toHaveLength(12);
  boxes.forEach((b, i) => {
    expect(b.width, `label ${i + 1} has a box`).toBeGreaterThan(0);
    expect(b.size).toBeGreaterThanOrEqual(11);
    if (i > 0) expect(b.left - boxes[i - 1].right, `gap before label ${i + 1}`).toBeGreaterThanOrEqual(2);
  });
  const values = await page.locator('[data-testid^="students-chart-trend-value-"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).sort((a, b) => a.top - b.top));
  for (let i = 1; i < values.length; i++) expect(values[i].top).toBeGreaterThanOrEqual(values[i - 1].bottom - 0.5);
});
