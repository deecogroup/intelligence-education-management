import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesTagged, auditMarker, deniedEntriesTagged, newEntries, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { todayIn } from "../../src/lib/format/date";

// Owner branch comparison (issue #160), on the seeded fake center A at 375 px and 1280 px. Report dashboard pattern
// (docs/design/report-dashboards.md): header, section tabs, filter bar (month, figure, branch), the ranked bars with best and
// worst by pattern and word, the folded sortable table and the Excel export.
// - Owner: two branches, the last complete month by default, sort, the words Tốt nhất / Kém nhất, a bar opens its list, the file.
// - A branch manager sees one branch: the tab (for courses and levels, #505), the note only on the branch view, no other branch name, nothing marked.
// - Issue #505: the branches / courses / levels switch, the four figures, drill-down to the student list, the file by course.
// - HR, sales and teachers: 403 on the page, audited once per visit, no figures. No commission amount anywhere.
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const CURRENT = todayIn("Asia/Ho_Chi_Minh").slice(0, 7);
const LAST = (() => {
  const d = new Date(`${CURRENT}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
})();
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/overview/compare${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test("owner: ranked bars for both branches on the last complete month, the tab is marked, no overflow", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
  await expect(page.getByTestId("overview-tab-compare")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("compare-chart")).toBeVisible();
  for (const b of [B1, B2]) await expect(page.getByTestId(`compare-bar-${b.id}`)).toBeVisible();
  // The default month is the last complete month: no "Tạm tính" chip, the picker shows it.
  await expect(page.getByTestId("compare-provisional")).toHaveCount(0);
  await expect(page.locator("#compare-filters-period")).toHaveValue(LAST);
  await expect(page.locator("#compare-filters-extra")).toHaveValue("earnedVnd");
  await noOverflow(page);
  await shot(page, info, "owner-compare");
});

test("the current month is picked on request and marked Tạm tính", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${CURRENT}`));
  await expect(page.getByTestId("compare-provisional")).toContainText("Tạm tính");
});

test("owner: best and worst are marked in words and the figure selector changes the ranking", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  // Active students of the current month: the seed gives the two branches different counts.
  await page.goto(url(baseURL, `?month=${CURRENT}&figure=active`));
  const cells = async (key: string) => ({ [B1.id]: await page.getByTestId(`compare-cell-${B1.id}-${key}`).getAttribute("data-value"), [B2.id]: await page.getByTestId(`compare-cell-${B2.id}-${key}`).getAttribute("data-value") });
  const v = await cells("active");
  const a = Number(v[B1.id]);
  const b = Number(v[B2.id]);
  if (a !== b) {
    const best = a > b ? B1 : B2;
    const worst = a > b ? B2 : B1;
    await expect(page.getByTestId(`compare-bar-${best.id}`)).toContainText("Tốt nhất");
    await expect(page.getByTestId(`compare-bar-${worst.id}`)).toContainText("Kém nhất");
    await expect(page.getByTestId(`compare-cell-${best.id}-active`)).toHaveAttribute("data-mark", "best");
    await expect(page.getByTestId(`compare-cell-${worst.id}-active`)).toHaveAttribute("data-mark", "worst");
    // The best branch is first in the list.
    const order = await page.locator('[data-testid^="compare-bar-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(order[0]).toBe(`compare-bar-${best.id}`);
  }
  await page.getByTestId("compare-data").locator("summary").click();
  await shot(page, info, "owner-compare-table");
  // Choosing another figure in the selector and applying keeps the month.
  await page.locator("#compare-filters-extra").selectOption("left");
  await page.getByTestId("compare-filters").getByRole("button", { name: "Áp dụng" }).click();
  await expect(page).toHaveURL(/figure=left/);
  await expect(page).toHaveURL(new RegExp(`month=${CURRENT}`));
  await expect(page.getByTestId("compare-ranking")).toContainText("Ngừng học");
});

test("teaching and parents figures are in the selector and the table (#158)", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${CURRENT}&figure=fillRate`));
  await expect(page.getByTestId("compare-ranking")).toContainText("Tỷ lệ lấp đầy");
  for (const k of ["fillRate", "attendanceRate", "cancelled", "portalSignIns", "consentRate"]) await expect(page.locator(`#compare-filters-extra option[value="${k}"]`)).toHaveCount(1);
  await page.getByTestId("compare-data").locator("summary").click();
  for (const b of [B1, B2]) await expect(page.getByTestId(`compare-cell-${b.id}-fillRate`)).toBeVisible();
  await page.getByTestId("compare-sort-cancelled").click();
  await expect(page).toHaveURL(/sort=cancelled&dir=asc/);
});

test("the table sorts by a column (link with aria-sort) and again in the other direction", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${CURRENT}`));
  await page.getByTestId("compare-data").locator("summary").click();
  await page.getByTestId("compare-sort-active").click();
  await expect(page).toHaveURL(/sort=active&dir=desc/);
  await expect(page.locator('th[aria-sort="descending"]')).toContainText("Học viên đang học");
  // The table stays open after a sort.
  await expect(page.getByTestId("compare-data")).toHaveAttribute("open", "");
  await page.getByTestId("compare-sort-active").click();
  await expect(page).toHaveURL(/sort=active&dir=asc/);
  await expect(page.locator('th[aria-sort="ascending"]')).toContainText("Học viên đang học");
  // A lower-is-better column starts with the lowest value.
  await page.getByTestId("compare-sort-left").click();
  await expect(page).toHaveURL(/sort=left&dir=asc/);
});

test("a bar opens the list behind it with the same month and branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${CURRENT}&figure=active`));
  const link = page.locator('a[data-testid^="compare-bar-"]').first();
  await expect(link).toHaveAttribute("href", new RegExp(`/staff/reports/students/list\\?kind=active&month=${CURRENT}&branch=[0-9a-f-]{36}`));
  await link.click();
  await expect(page).toHaveURL(new RegExp(`kind=active&month=${CURRENT}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Học viên đang học");
});

test("export: the file downloads and writes exactly one audit entry for each branch", async ({ browser, baseURL }) => {
  const ua = auditMarker();
  const context = await browser.newContext({ userAgent: ua });
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await page.getByTestId("compare-data").locator("summary").click();
  const since = new Date(Date.now() - 60_000);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("compare-export").click()]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`^so-sanh-chi-nhanh-${LAST}-\\d{8}\\.xlsx$`));
  const mine = (await auditEntriesTagged(A, "finance_report.exported", ua, since)).filter((e) => e.data?.report === "owner_comparison");
  expect(mine.map((e) => e.branch_id).sort()).toEqual([B1.id, B2.id].sort());
  for (const e of mine) expect(e.data).toMatchObject({ month: LAST, branchCount: 2 });
  await context.close();
});

test("a bad branch, figure or month is repaired silently or noted", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "?branch=nope&month=1999-01&figure=bogus&sort=zzz&dir=up"));
  await expect(page.getByTestId("compare-branch-problem")).toBeVisible();
  await expect(page.getByTestId("compare-chart")).toBeVisible();
  await expect(page.locator("#compare-filters-period")).toHaveValue(LAST);
  await expect(page.locator("#compare-filters-extra")).toHaveValue("earnedVnd");
});

test("accountant reads the comparison (both branches) and sees the tab", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL));
  const acc = seedUser(A, "accountant");
  const mine = A.branches.filter((b) => acc.branchIds.includes(b.id));
  for (const b of mine) await expect(page.getByTestId(`compare-bar-${b.id}`)).toBeVisible();
  for (const b of A.branches.filter((x) => !acc.branchIds.includes(x.id))) await expect(page.getByTestId(`compare-bar-${b.id}`)).toHaveCount(0);
  if (mine.length > 1) await expect(page.getByTestId("overview-tab-compare")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "accountant-compare");
});

test("branch manager: one branch sees the tab and opens on courses; the branch view keeps the note, no other branch name, nothing marked", async ({ page, baseURL }, info) => {
  const bm = seedUser(A, "branch_manager");
  const mine = A.branches.find((b) => bm.branchIds.includes(b.id))!;
  const other = A.branches.find((b) => !bm.branchIds.includes(b.id))!;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  // Defaults row 463 (changes row 386): the tab is there for someone with one branch.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview/money"));
  await contentLoaded(page);
  await expect(page.getByTestId("overview-tab-compare")).toBeVisible();
  // Wait until the strip has stopped moving itself (#643), or the click can press one place and release on another.
  await expect(page.getByTestId("overview-tabs")).toHaveAttribute("data-revealed", "true");
  await page.getByTestId("overview-tab-compare").click();
  await expect(page.getByTestId("compare-chart")).toBeVisible();
  // It opens on courses, without a "branches" choice and without the two-branches note.
  await expect(page.getByTestId("compare-filters-preset-course")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("compare-filters-preset-branch")).toHaveCount(0);
  await expect(page.getByTestId("compare-need-two")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "branch-manager-compare-courses");
  // Typing by=branch keeps today's note (row 386): their branch, no other branch name, nothing marked.
  await page.goto(url(baseURL, "?by=branch"));
  await expect(page.getByTestId("compare-need-two")).toContainText(mine.name);
  await expect(page.getByTestId(`compare-bar-${mine.id}`)).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(other.name);
  expect(html).not.toContain(other.id);
  await expect(page.getByTestId("compare-chart")).not.toContainText("Tốt nhất");
  await expect(page.getByTestId("compare-chart")).not.toContainText("Kém nhất");
  await expect(page.getByTestId("compare-filters").getByLabel("Chi nhánh")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "branch-manager-compare");
  // Naming the other branch: refused, in every view.
  for (const by of ["branch", "course", "level"]) {
    await page.goto(url(baseURL, `?by=${by}&branch=${other.id}`));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByTestId("compare-chart")).toHaveCount(0);
  }
});

// Issue #505: the "branches / courses / levels" switch and the four figures per course and level.
test("owner: the switch lists courses and levels with the four figures only; a figure of branches only is left out", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${CURRENT}`));
  await expect(page.getByTestId("compare-filters-preset-branch")).toHaveAttribute("aria-current", "true");
  await page.getByTestId("compare-filters-preset-course").click();
  await expect(page).toHaveURL(/by=course/);
  await expect(page.getByTestId("compare-filters-preset-course")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("compare-ranking")).toContainText("Xếp hạng khóa học");
  await expect(page.locator('a[data-testid^="compare-bar-"], [data-testid^="compare-bar-"]').first()).toBeVisible();
  const options = await page.locator("#compare-filters-extra option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  expect(options).toEqual(["earnedVnd", "active", "new", "left"]);
  await page.getByTestId("compare-data").locator("summary").click();
  for (const k of ["earnedVnd", "active", "new", "left"]) await expect(page.getByTestId(`compare-sort-${k}`)).toBeVisible();
  await expect(page.getByTestId("compare-sort-renewalRate")).toHaveCount(0);
  await expect(page.getByTestId("compare-group-notes")).toContainText("có thể không cộng lại bằng số của chi nhánh");
  await noOverflow(page);
  await shot(page, info, "owner-compare-courses");
  // Levels.
  await page.getByTestId("compare-filters-preset-level").click();
  await expect(page).toHaveURL(/by=level/);
  await expect(page.getByTestId("compare-ranking")).toContainText("Xếp hạng trình độ");
  await expect(page.getByTestId("compare-group-notes")).toContainText("Sửa trình độ của khóa học");
  await noOverflow(page);
  await shot(page, info, "owner-compare-levels");
  // A figure that exists only per branch falls back silently.
  await page.goto(url(baseURL, `?by=level&month=${CURRENT}&figure=renewalRate&sort=fillRate`));
  await expect(page.locator("#compare-filters-extra")).toHaveValue("earnedVnd");
  // Back to branches keeps the month.
  await page.getByTestId("compare-filters-preset-branch").click();
  await expect(page).not.toHaveURL(/by=/);
  await expect(page).toHaveURL(new RegExp(`month=${CURRENT}`));
});

test("owner: the course view sorts, marks best and worst in words, and the figure selector keeps the view", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?by=course&month=${CURRENT}&figure=active`));
  const bars = page.locator('[data-testid^="compare-bar-"]');
  expect(await bars.count()).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId("compare-chart")).toContainText("Tốt nhất");
  await expect(page.getByTestId("compare-chart")).toContainText("Kém nhất");
  await page.getByTestId("compare-data").locator("summary").click();
  await page.getByTestId("compare-sort-active").click();
  await expect(page).toHaveURL(/by=course/);
  // The table starts best first on the chosen figure, so the first click reverses it.
  await expect(page).toHaveURL(/sort=active&dir=asc/);
  await expect(page.locator('th[aria-sort="ascending"]')).toContainText("Học viên đang học");
  await page.getByTestId("compare-sort-left").click();
  await expect(page).toHaveURL(/sort=left&dir=asc/);
  await page.locator("#compare-filters-extra").selectOption("new");
  await page.getByTestId("compare-filters").getByRole("button", { name: "Áp dụng" }).click();
  await expect(page).toHaveURL(/by=course/);
  await expect(page).toHaveURL(/figure=new/);
  await expect(page.getByTestId("compare-ranking")).toContainText("Ghi danh mới");
});

test("owner: a course bar opens the student list of that course, and a level bar that of the level", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?by=course&month=${CURRENT}&figure=active`));
  const link = page.locator('a[data-testid^="compare-bar-"]').first();
  await expect(link).toHaveAttribute("href", new RegExp(`/staff/reports/students/list\\?kind=active&month=${CURRENT}&course=[0-9a-f-]{36}`));
  await link.click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Học viên đang học");
  await expect(page.getByTestId("student-report-list-scope")).toContainText("Khóa học:");
  await page.goto(url(baseURL, `?by=level&month=${CURRENT}&figure=active`));
  const levelLink = page.locator('a[data-testid^="compare-bar-"]').first();
  await expect(levelLink).toHaveAttribute("href", new RegExp(`kind=active&month=${CURRENT}&level=`));
  await levelLink.click();
  await expect(page.getByTestId("student-report-list-scope")).toContainText(/Trình độ:|Chưa đặt trình độ/);
  // A revenue bar opens the month's earned and outstanding report.
  await page.goto(url(baseURL, "?by=course&month=2026-02"));
  const earned = page.locator('a[data-testid^="compare-bar-"]').first();
  if (await earned.count()) await expect(earned).toHaveAttribute("href", /\/staff\/reports\/earned-outstanding/);
});

test("export by course: the file name says courses and each branch gets one audit entry with by and the row count", async ({ browser, baseURL }) => {
  const ua = auditMarker();
  const context = await browser.newContext({ userAgent: ua });
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?by=course&month=${CURRENT}`));
  await page.getByTestId("compare-data").locator("summary").click();
  await expect(page.getByTestId("compare-export")).toHaveAttribute("href", /by=course/);
  const since = new Date(Date.now() - 60_000);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("compare-export").click()]);
  expect(download.suggestedFilename()).toMatch(/^so-sanh-khoa-hoc-\d{4}-\d{2}-\d{8}\.xlsx$/);
  const mine = (await auditEntriesTagged(A, "finance_report.exported", ua, since)).filter((e) => e.data?.report === "owner_comparison");
  expect(mine.map((e) => e.branch_id).sort()).toEqual([B1.id, B2.id].sort());
  for (const e of mine) expect(e.data).toMatchObject({ by: "course", month: CURRENT, branchCount: 2 });
  await context.close();
});

test("no commission amount, rate or teacher pay appears on the page", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  for (const query of ["", "?by=course", "?by=level"]) {
    await page.goto(url(baseURL, query));
    await contentLoaded(page);
    const text = (await page.locator("main").innerText()).toLowerCase();
    for (const word of ["commission", "lương", "teacher_pay", "hoa hồng"]) expect(text.includes(word), word).toBe(false);
    const html = (await page.content()).toLowerCase();
    expect(html).not.toContain("commissionvnd");
  }
});

for (const role of ["hr", "sales", "teacher"] as const) {
  test(`${role}: 403 on the comparison page, audited once per visit, no figures`, async ({ baseURL, browser }) => {
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua });
    try {
      const p = await context.newPage();
      const user = seedUser(A, role);
      const before = await deniedEntriesTagged(A, user.id, ua);
      await signIn(p, baseURL, CENTER_A.label, role);
      await p.goto(url(baseURL, "?by=course"));
      await expect(p.getByText(FORBIDDEN)).toBeVisible();
      await expect(p.getByTestId("compare-chart")).toHaveCount(0);
      await expect(p.getByTestId("compare-data")).toHaveCount(0);
      const fresh = newEntries(before, await deniedEntriesTagged(A, user.id, ua));
      expect(fresh.filter((e) => e.data?.permission === "finance_reports.read")).toHaveLength(1);
    } finally {
      await context.close();
    }
  });
}
