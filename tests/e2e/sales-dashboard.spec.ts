import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  clearSettings,
  deleteLeadAssignmentFixtures,
  deletePaymentFixture,
  deleteSalesTargetsOf,
  deleteSecondEnrolmentFixture,
  findScheduleFixtures,
  holdFixtureLock,
  insertLeadAtFixture,
  insertSalesTargetFixture,
  insertSalesUserFixture,
  insertScheduleFixture,
  insertSecondEnrolmentFixture,
  putSetting,
  recordPaymentFixture,
  runCommissionAccrual,
  SEED,
  seedUser,
  withEnrolmentSettingLock,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Sales dashboard (issue #164) on the seeded fake center A, at 375 px (phone) and 1280 px (desktop). The two
// projects run these tests at the same time against one database, so each project owns its own month (in the
// past, so no seeded figure is in it), its own extra salespeople and its own fixture rows, and removes only those.
// Assertions look for the fixture's own figures and rows, never for a total of everything. The one tenant-wide
// setting (`sales.enrolment_target_counts`) is changed under an advisory lock: tests that read the enrolment
// figures hold it shared, the test that changes it holds it exclusively.
// - AC1: sales see their revenue and enrolments against the targets, new against renewal, the pipeline, the
//   conversion by source and their rank, and no other person's amount anywhere in the page.
// - AC2: a branch manager sees each salesperson of their branch with amounts, and drills down to one.
// - AC3: owner and accountant see all their branches.
// - AC4: HR and teachers get the refusal page and no menu entry; so does sales asking for someone else.
// - #324/#388 (dashboard): tiles with the change against the previous period and a sparkline, columns of Doanh số per month
//   with the target as a dashed line (a month without a target has no line; the unfinished month is marked), bar lists that
//   open the lead list, the leaderboard as a bar list, the branch comparison and the folded table that equals the chart.
//   Figures of one month are read with `months=1` (the period is then that month and the change is against the month before).
//   Drill-down tests are unconditional.
test.use({ deviceScaleFactor: 2 });

const A = SEED.A;
const [A1, A2] = A.branches;
const SALES = seedUser(A, "sales");
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/commission/dashboard${query}`);
const SETTING = "sales.enrolment_target_counts";

// Everything a project owns. Amounts differ per project so a figure never matches the other project's.
const PROJECT = {
  phone: {
    month: "2025-03",
    s2: { id: "00000000-0000-4000-8000-0000000f1651", name: "Tư Vấn Hai Điện Thoại (Mẫu)" },
    s1: { id: "00000000-0000-4000-8000-0000000f1652", name: "Tư Vấn Một Điện Thoại (Mẫu)" },
    mine: { first: 1_234_000, renewal: 500_000 },
    s2Amount: 7_654_000,
    s1Amount: 3_210_000,
    s2Target: 88_888_000,
    s1Target: 9_000_000,
    prevAmount: 600_000,
  },
  desktop: {
    month: "2025-06",
    s2: { id: "00000000-0000-4000-8000-0000000f1653", name: "Tư Vấn Hai Máy Tính (Mẫu)" },
    s1: { id: "00000000-0000-4000-8000-0000000f1654", name: "Tư Vấn Một Máy Tính (Mẫu)" },
    mine: { first: 1_345_000, renewal: 600_000 },
    s2Amount: 7_765_000,
    s1Amount: 3_321_000,
    s2Target: 77_777_000,
    s1Target: 8_000_000,
    prevAmount: 700_000,
  },
} as const;
const P = (info: TestInfo) => (isDesktop(info) ? PROJECT.desktop : PROJECT.phone);
const dots = (n: number) => n.toLocaleString("vi-VN");
const prevOf = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};
/** The center's current month (UTC+7), for the unfinished-month marks. */
const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
const monthText = (m: string) => `Tháng ${m.slice(5)}/${m.slice(0, 4)}`;
const tagOf = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/** The folded tables are in the page but closed: open the one of a branch (or the first). */
async function openTables(page: Page, branchId?: string) {
  const details = page.getByTestId(branchId ? `sd-data-${branchId}` : /^sd-data-(?!branches)/).first();
  // A client-side navigation may still be swapping the page when the first click lands: retry until it stays open.
  await expect(async () => {
    if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
    expect(await details.getAttribute("open")).not.toBeNull();
  }).toPass({ timeout: 10_000 });
  return details;
}

let release: (() => Promise<void>) | undefined;
const fixtures: ScheduleFixture[] = [];
const seconds: ScheduleFixture[] = [];
const leadNames: string[] = [];

test.beforeAll(async ({}, info) => {
  test.setTimeout(300_000);
  const p = P(info);
  // One run per project at a time, also across --repeat-each copies running in other workers.
  release = await holdFixtureLock(isDesktop(info) ? 164001 : 164002);
  await cleanup(info);
  const month = p.month;
  // A stable tag per project, so the clean-up below finds what a crashed run left behind.
  const tag = tagOf(info);
  await insertSalesUserFixture(A, { id: p.s2.id, fullName: p.s2.name, branchId: A2.id });
  await insertSalesUserFixture(A, { id: p.s1.id, fullName: p.s1.name, branchId: A1.id });
  const enrol = async (label: string, branchId: string, salesUserId: string, amount: number, day: number, inMonth: string = month) => {
    const f = await insertScheduleFixture(A, {
      code: `E2E-SD-${label}${tag}`.slice(0, 40),
      fullName: `Học Viên Tổng Quan ${label}${tag} (mẫu)`,
      branchId,
      courseId: courseAt(branchId).id,
      startDate: "2025-01-06",
      priceVnd: 20_000_000,
      salespersonUserId: salesUserId,
    });
    fixtures.push(f);
    await recordPaymentFixture(A, f.enrolmentId, { amountVnd: amount, paidAt: `${inMonth}-${String(day).padStart(2, "0")}T05:00:00Z` });
    return f;
  };
  // Branch 2: the seeded salesperson (a new enrolment and a renewal) and another salesperson with a bigger figure.
  const mine = await enrol("M", A2.id, SALES.id, p.mine.first, 10);
  const renewal = await insertSecondEnrolmentFixture(A, mine, { branchId: A2.id, courseId: courseAt(A2.id).id, startDate: "2025-02-06", priceVnd: 20_000_000, salespersonUserId: SALES.id });
  seconds.push(renewal);
  await recordPaymentFixture(A, renewal.enrolmentId, { amountVnd: p.mine.renewal, paidAt: `${month}-12T05:00:00Z` });
  await enrol("O", A2.id, p.s2.id, p.s2Amount, 11);
  // The month before: one new enrolment of the seeded salesperson (for the change against last month).
  await enrol("Q", A2.id, SALES.id, p.prevAmount, 9, prevOf(month));
  // Branch 1: the branch manager's salesperson.
  await enrol("B", A1.id, p.s1.id, p.s1Amount, 13);
  await runCommissionAccrual(A);
  // Targets (the other salesperson's are distinctive, to prove they never reach sales).
  await insertSalesTargetFixture(A, { branchId: A2.id, month, personId: SALES.id, revenueVnd: 5_000_000, enrolments: 4 });
  await insertSalesTargetFixture(A, { branchId: A2.id, month, personId: p.s2.id, revenueVnd: p.s2Target, enrolments: 17 });
  await insertSalesTargetFixture(A, { branchId: A1.id, month, personId: p.s1.id, revenueVnd: p.s1Target, enrolments: 3 });
  // Leads created and closed in the month.
  const at = `${month}-05T05:00:00Z`;
  const lead = async (label: string, branchId: string, assignee: string | null, sourceKey: string, stage: "enquiry" | "enrolled" | "lost", when = at) => {
    const name = `Khách Tiềm Năng ${label}${tag} (mẫu)`;
    leadNames.push(name);
    await insertLeadAtFixture(A, { name, branchId, assignee, sourceKey, stage, at: when });
  };
  await lead("M1", A2.id, SALES.id, "facebook", "enrolled");
  await lead("M2", A2.id, SALES.id, "facebook", "lost");
  await lead("M3", A2.id, SALES.id, "walk_in", "enquiry");
  await lead("O1", A2.id, p.s2.id, "zalo", "enrolled");
  await lead("B1", A1.id, p.s1.id, "website", "enrolled");
  await lead("B2", A1.id, null, "phone", "lost");
  // Month boundary in the center's zone (UTC+7): 00:30 on day 1 is still the previous day in UTC, 23:30 on the last
  // day is the same day. Two leads belong to the month; one at 23:30 on the last day of the month before does not.
  const [y, m] = month.split("-").map(Number);
  const prevLast = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  await lead("X1", A2.id, SALES.id, "phone", "enquiry", `${month}-01T00:30:00+07:00`);
  await lead("X2", A2.id, SALES.id, "phone", "enquiry", `${last}T23:30:00+07:00`);
  await lead("X3", A2.id, SALES.id, "phone", "enquiry", `${prevLast}T23:30:00+07:00`);
});

async function cleanup(info: TestInfo) {
  const p = P(info);
  await deleteSalesTargetsOf(A, p.month);
  // Leftovers of a crashed earlier run (stable tag): enrolments and payments of this project's fixture students.
  for (const { main, others } of await findScheduleFixtures(A, `E2E-SD-%${tagOf(info)}`)) {
    for (const o of others) await deleteSecondEnrolmentFixture(A, o);
    await deletePaymentFixture(A, main);
  }
  for (const f of seconds.splice(0)) await deleteSecondEnrolmentFixture(A, f);
  for (const f of fixtures.splice(0)) await deletePaymentFixture(A, f);
  await deleteLeadAssignmentFixtures(A, { studentNames: leadNames.splice(0), userIds: [] });
  // Leftovers of a crashed earlier run: the lead names carry the stable project tag, the users are fixed.
  const tag = tagOf(info);
  const staleLeads = ["M1", "M2", "M3", "O1", "B1", "B2", "X1", "X2", "X3"].map((label) => `Khách Tiềm Năng ${label}${tag} (mẫu)`);
  await deleteLeadAssignmentFixtures(A, { studentNames: staleLeads, userIds: [] });
  await deleteLeadAssignmentFixtures(A, { studentNames: [], userIds: [p.s1.id, p.s2.id] }).catch(() => undefined);
}
test.afterAll(async ({}, info) => {
  try {
    await cleanup(info);
    if (isDesktop(info)) await withEnrolmentSettingLock("exclusive", () => clearSettings(A, [SETTING]));
  } finally {
    await release?.();
  }
});

test("AC1: sales see their own targets, new against renewal, pipeline, conversion and rank, and nobody else's amount", async ({ page, baseURL }, info) => {
  const p = P(info);
  await withEnrolmentSettingLock("shared", async () => {
    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(url(baseURL, `?month=${p.month}&months=1`));
    await expect(page.getByRole("heading", { level: 1, name: "Tổng quan bán hàng của tôi" })).toBeVisible();
    const total = p.mine.first + p.mine.renewal;
    // Revenue and enrolments against the targets (the progress tile keeps its bar), and the own commission.
    await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(total));
    await expect(page.getByTestId("sd-progress-target")).toContainText("5.000.000");
    await expect(page.getByTestId("sd-progress-value")).toContainText(`${Math.floor((total * 100) / 5_000_000)}%`);
    await expect(page.getByTestId("sd-progress").getByRole("progressbar")).toBeVisible();
    await expect(page.getByTestId("sd-enrolments-value")).toContainText("2 ghi danh");
    await expect(page.getByTestId("sd-enrolments")).toContainText("Chỉ tiêu: 4 ghi danh");
    await expect(page.getByTestId("sd-commission")).toContainText("Hoa hồng của tôi");
    // New against renewal: in the folded monthly table.
    const monthly = (await openTables(page, A2.id)).getByTestId(`sd-table-month-${p.month}-${A2.id}`);
    await expect(monthly.locator("td").nth(4)).toContainText("1 ghi danh");
    await expect(monthly.locator("td").nth(5)).toContainText("1 ghi danh");
    // Pipeline (closed stages are counted in the month they were reached; open stages are counted now).
    await expect(page.getByTestId("sd-pipeline")).toBeVisible();
    await expect(page.getByTestId("sd-pipeline-lost")).toContainText("Không ghi danh");
    await expect(page.getByTestId("sd-pipeline-lost")).toContainText(/1 \(\d+%\)/);
    await expect(page.getByTestId("sd-pipeline-enrolled")).toContainText(/1 \(\d+%\)/);
    // Conversion by source: the leads created in the month.
    await expect(page.getByTestId("sd-conversion-row").filter({ hasText: "Facebook" })).toContainText("1/2 · 50%");
    await expect(page.getByTestId("sd-conversion-row").filter({ hasText: "Đến trực tiếp" })).toContainText("0/1 · 0%");
    await expect(page.getByTestId("sd-conversion-row").filter({ hasText: "Zalo" })).toHaveCount(0);
    // Month boundary: the leads at 00:30 on day 1 and 23:30 on the last day (local) count, the one before midnight does not.
    await expect(page.getByTestId("sd-conversion-row").filter({ hasText: "Điện thoại" })).toContainText("0/2 · 0%");
    // Rank: names and ranks, no amount; the other salesperson ranks first.
    const board = page.getByTestId("sd-leaderboard");
    const rows = page.getByTestId("sd-leaderboard-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText(p.s2.name);
    await expect(rows.nth(0)).toContainText("Hạng 1");
    await expect(rows.nth(1)).toContainText("Bạn");
    await expect(rows.nth(1)).toContainText("Hạng 2");
    expect(await board.innerText()).not.toContain("₫");
    // Nobody else's amount, target or figure anywhere in the page, and no manager's table.
    const text = await page.locator("body").innerText();
    for (const secret of [dots(p.s2Amount), dots(p.s2Target), "17 ghi danh", dots(p.s1Amount), dots(p.s1Target), p.s1.name]) expect(text, secret).not.toContain(secret);
    await expect(page.getByTestId("sd-team-table")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Tư vấn viên" })).toHaveCount(0);
    await noOverflow(page);
    await shot(page, info, "sales");
  });
});

test("AC1: the HTML and the data stream sent to sales carry no other person's amount, target or name", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const target = url(baseURL, `?month=${p.month}`);
  const response = await page.goto(target);
  const html = await response!.text();
  // The browser resolves *.localhost, the test runner's own HTTP client does not: fetch the data stream from the page.
  const streamed = await page.evaluate(async (u) => {
    const r = await fetch(u, { headers: { RSC: "1" }, credentials: "include" });
    return { type: r.headers.get("content-type") ?? "", body: await r.text() };
  }, target);
  // It really is the data stream, not the HTML page.
  expect(streamed.type).toContain("text/x-component");
  const flight = streamed.body;
  expect(flight.length).toBeGreaterThan(100);
  const rendered = await page.content();
  // Own figures are there (so the check is not vacuous); the others' are in none of the three.
  expect(html).toContain(dots(p.mine.first + p.mine.renewal));
  const secrets = [p.s2Amount, p.s2Target, p.s1Amount, p.s1Target].flatMap((n) => [String(n), dots(n), n.toLocaleString("en-US")]);
  secrets.push(p.s1.name, p.s1.id);
  for (const [where, body] of [
    ["html", html],
    ["flight", flight],
    ["rendered", rendered],
  ] as const) {
    for (const secret of secrets) expect(body, `${where}: ${secret}`).not.toContain(secret);
  }
  // The other salesperson may appear by name and rank in the leaderboard, never with an amount.
  for (const body of [html, flight, rendered]) expect(body).not.toContain(`"revenueVnd":${p.s2Amount}`);
});

test("AC1: the period presets change the figures and keep the branch; a bad month is dropped with a notice", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?month=${p.month}&months=1`));
  await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(p.mine.first + p.mine.renewal));
  // An old link with a month marks no preset (the range does not move); a preset is rolling and drops the month.
  await expect(page.getByTestId("sd-filters").locator('[aria-current="true"]')).toHaveCount(0);
  await page.getByTestId("sd-filters-preset-12").click();
  await expect(page).toHaveURL(/months=12/);
  await expect(page).not.toHaveURL(/month=\d{4}/);
  await expect(page.getByTestId("sd-filters-preset-12")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("sales-dashboard")).toBeVisible();
  await expect(page.getByTestId("sd-revenue-value")).not.toContainText(dots(p.mine.first + p.mine.renewal));
  // No preset in the URL: six months, the default one is marked.
  await page.goto(url(baseURL));
  await expect(page.getByTestId("sd-filters-preset-6")).toHaveAttribute("aria-current", "true");
  await page.goto(url(baseURL, "?month=zzz"));
  await expect(page.getByTestId("sd-month-problem")).toBeVisible();
  await expect(page.getByTestId("sales-dashboard")).toBeVisible();
});

test("AC4: sales asking for another salesperson or another branch get the refusal page", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  for (const query of [`?salesUserId=${p.s2.id}`, `?month=${p.month}&salesUserId=${p.s2.id}`, `?branch=${A1.id}`]) {
    await page.goto(url(baseURL, query));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByTestId("sd-revenue")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain(dots(p.s2Amount));
  }
});

test("AC2: a branch manager sees each salesperson of their branch with amounts, drills down, and nothing of another branch", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, `?month=${p.month}&months=1`));
  await expect(page.getByRole("heading", { level: 1, name: "Tổng quan bán hàng", exact: true })).toBeVisible();
  await openTables(page, A1.id);
  const table = page.getByTestId("sd-team-table");
  await expect(table).toBeVisible();
  const row = table.locator(`[data-testid="sd-team-row"][data-user-id="${p.s1.id}"]`);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(p.s1.name);
  await expect(row).toContainText(dots(p.s1Amount));
  await expect(row).toContainText(dots(p.s1Target));
  await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(p.s1Amount));
  // The leaderboard shows amounts to managers.
  await expect(page.getByTestId("sd-leaderboard-row").filter({ hasText: p.s1.name })).toHaveAttribute("aria-label", new RegExp(dots(p.s1Amount)));
  if (isDesktop(info)) {
    for (const head of ["Doanh số", "Chỉ tiêu doanh số", "Tiến độ", "Ghi danh", "Chỉ tiêu ghi danh", "Ghi danh mới", "Gia hạn", "Đang tư vấn", "Tỷ lệ chuyển đổi", "Hạng"]) {
      await expect(table.getByRole("columnheader", { name: head, exact: true })).toBeVisible();
    }
  }
  // The other branch's people and amounts are nowhere.
  const text = await page.locator("body").innerText();
  for (const secret of [p.s2.name, dots(p.s2Amount), dots(p.s2Target)]) expect(text, secret).not.toContain(secret);
  await noOverflow(page);
  await shot(page, info, "branch-manager");
  // Drill down to one person: only their row, their panels.
  await row.getByTestId("sd-team-link").click();
  await expect(page).toHaveURL(new RegExp(`salesUserId=${p.s1.id}`));
  await openTables(page, A1.id);
  await expect(table.getByTestId("sd-team-row")).toHaveCount(1);
  await expect(page.getByText(`Tư vấn viên: ${p.s1.name}`)).toBeVisible();
  await expect(page.getByTestId("sd-conversion-row").filter({ hasText: "Website" })).toContainText("1/1 · 100%");
  // The cards are the person's, labelled as theirs.
  await expect(page.getByText(`Doanh số của ${p.s1.name}`)).toBeVisible();
  await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(p.s1Amount));
  await page.getByTestId("sd-focus-back").click();
  await expect(page).not.toHaveURL(/salesUserId=/);
  // Another branch, and a person of another branch, are refused or reported.
  await page.goto(url(baseURL, `?branch=${A2.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await page.goto(url(baseURL, `?month=${p.month}&months=1&salesUserId=${p.s2.id}`));
  await expect(page.getByTestId("sd-sales-problem")).toBeVisible();
  expect(await page.locator("body").innerText()).not.toContain(dots(p.s2Amount));
});

test("AC3: the owner and the accountant see all their branches with amounts per salesperson; the month filter changes the figures", async ({ page, baseURL }, info) => {
  const p = P(info);
  for (const role of ["owner", "accountant"] as const) {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, `?month=${p.month}&months=1`));
    await expect(page.getByRole("heading", { level: 1, name: "Tổng quan bán hàng", exact: true })).toBeVisible();
    for (const b of [A1, A2]) await expect(page.getByTestId(`sd-branch-${b.id}`)).toBeVisible();
    await openTables(page, A2.id);
    await openTables(page, A1.id);
    const branch2 = page.getByTestId(`sd-branch-${A2.id}`);
    const s2 = branch2.locator(`[data-testid="sd-team-row"][data-user-id="${p.s2.id}"]`);
    await expect(s2).toContainText(dots(p.s2Amount));
    await expect(s2).toContainText(dots(p.s2Target));
    await expect(branch2.locator(`[data-testid="sd-team-row"][data-user-id="${SALES.id}"]`)).toContainText(dots(p.mine.first + p.mine.renewal));
    await expect(page.getByTestId(`sd-branch-${A1.id}`).locator(`[data-testid="sd-team-row"][data-user-id="${p.s1.id}"]`)).toContainText(dots(p.s1Amount));
    await expect(page.getByTestId("sd-filters").getByLabel("Chi nhánh")).toBeVisible();
    // Drilling down keeps the person's branch: the other branch and its team are hidden, the cards are the person's.
    await s2.getByTestId("sd-team-link").click();
    await expect(page).toHaveURL(new RegExp(`branch=${A2.id}`));
    await expect(page.getByTestId(`sd-branch-${A1.id}`)).toHaveCount(0);
    await openTables(page, A2.id);
    await expect(page.getByTestId("sd-team-row")).toHaveCount(1);
    await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(p.s2Amount));
    await expect(page.getByTestId("sd-revenue-value")).not.toContainText(dots(p.s2Amount + p.mine.first + p.mine.renewal));
    await page.goto(url(baseURL, `?month=${p.month}&months=1&salesUserId=${p.s2.id}`));
    await contentLoaded(page);
    await expect(page.getByTestId(`sd-branch-${A1.id}`)).toHaveCount(0);
    await page.goto(url(baseURL, `?month=${p.month}&months=1`));
    await expect(page.getByTestId(`sd-branch-${A2.id}`)).toBeVisible();
    await expect(page.getByTestId("sd-compare")).toBeVisible();
    await noOverflow(page);
    if (role === "owner") await shot(page, info, "owner");
    // The current period (a preset drops the month): the fixture's figures are gone.
    await page.getByTestId("sd-filters-preset-3").click();
    await expect(page).toHaveURL(/months=3/);
    await expect(page.getByTestId("sales-dashboard")).toBeVisible();
    expect(await page.locator("body").innerText()).not.toContain(dots(p.s2Amount));
    // One branch only.
    await page.goto(url(baseURL, `?month=${p.month}&months=1&branch=${A1.id}`));
    await expect(page.getByTestId(`sd-branch-${A1.id}`)).toBeVisible();
    await expect(page.getByTestId(`sd-branch-${A2.id}`)).toHaveCount(0);
    await page.context().clearCookies();
  }
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC4: ${role} has no sales dashboard in the menu and gets the refusal page`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    if (!isDesktop(info)) {
      const menu = page.getByRole("button", { name: "Mở menu" });
      if (await menu.isVisible()) await menu.click();
    }
    await expect(page.locator('a[href="/staff/commission/dashboard"]')).toHaveCount(0);
    await page.goto(url(baseURL, `?month=${P(info).month}`));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByTestId("sales-dashboard")).toHaveCount(0);
    await expect(page.getByTestId("sd-revenue")).toHaveCount(0);
  });
}

test("the menu has the sales dashboard before commission for sales", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  const nav = page.getByRole("navigation");
  await expect(nav.locator('a[href="/staff/commission/dashboard"]').first()).toBeVisible();
  const hrefs = await nav.locator('a[href^="/staff/commission"]').evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(hrefs.indexOf("/staff/commission/dashboard")).toBeLessThan(hrefs.indexOf("/staff/commission"));
  await nav.getByRole("link", { name: "Tổng quan bán hàng", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Tổng quan bán hàng của tôi" })).toBeVisible();
});

test("the setting 'new only' leaves renewals out of the enrolment figure but not out of the new-vs-renewal tiles", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "changes a tenant-wide setting: runs once (desktop project)");
  const p = P(info);
  await withEnrolmentSettingLock("exclusive", async () => {
    await putSetting(A, SETTING, "new_only");
    try {
      await signIn(page, baseURL, CENTER_A.label, "sales");
      await page.goto(url(baseURL, `?month=${p.month}&months=1`));
      await expect(page.getByTestId("sd-enrolments-value")).toContainText("1 ghi danh");
      // The renewal is still in the folded monthly table; the rule is said in the trend panel's help.
      const monthly = (await openTables(page, A2.id)).getByTestId(`sd-table-month-${p.month}-${A2.id}`);
      await expect(monthly.locator("td").nth(5)).toContainText("1 ghi danh");
      await expect(page.getByTestId("sd-trend-help")).toContainText("Chỉ tính ghi danh mới");
    } finally {
      await clearSettings(A, [SETTING]);
    }
  });
});

// ---- #324: charts ----------------------------------------------------------------------------------------

test("#388: sales see tiles with the change against the previous period and a sparkline, the revenue columns with a dashed target only where a month has one, one column of tiles on a phone, and the folded table equals the chart", async ({
  page,
  baseURL,
}, info) => {
  const p = P(info);
  const prev = prevOf(p.month);
  await withEnrolmentSettingLock("shared", async () => {
    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(url(baseURL, `?month=${p.month}&months=1`));
    const total = p.mine.first + p.mine.renewal;
    // Tiles: change against the previous period (the month before: one new enrolment), no sparkline for one month.
    const change = total - p.prevAmount;
    await expect(page.getByTestId("sd-revenue-delta")).toContainText(`(${Math.round((change * 100) / p.prevAmount)}%) so với kỳ trước`);
    await expect(page.getByTestId("sd-revenue-delta")).toContainText(dots(change));
    await expect(page.getByTestId("sd-enrolments-delta")).toContainText("(100%) so với kỳ trước");
    await expect(page.getByTestId("sd-revenue-spark")).toHaveCount(0);
    await expect(page.getByTestId("sd-commission-value")).toBeVisible();
    // The chart shows six months for a one-month period, in order; the target line is only in months that have a target.
    const fig = page.getByTestId("sd-chart-revenue");
    await expect(fig).toBeVisible();
    await expect(fig.locator("li[class*='flex-1']")).toHaveCount(6);
    await expect(fig).toContainText("Chỉ tiêu doanh số");
    const revBar = page.getByTestId(`sd-bar-revenue-${p.month}`);
    await expect(revBar).toHaveAttribute("aria-label", new RegExp(`${monthText(p.month)}, Doanh số: ${dots(total)}.*Chỉ tiêu doanh số: 5\\.000\\.000`));
    await expect(page.getByTestId(`sd-bar-revenueTarget-${p.month}`)).toHaveCount(1);
    // A month with no target has no target line (not a zero line).
    await expect(page.getByTestId(`sd-bar-revenueTarget-${prev}`)).toHaveCount(0);
    await expect(page.getByTestId(`sd-bar-revenue-${prev}`)).toHaveAttribute("aria-label", new RegExp(dots(p.prevAmount)));
    // A finished month is not marked as unfinished.
    await expect(page.locator('[data-provisional="true"]')).toHaveCount(0);
    // Two columns of tiles at 375 px; the touch targets are at least 2.75rem.
    if (!isDesktop(info)) {
      const a = await page.getByTestId("sd-revenue").boundingBox();
      const b = await page.getByTestId("sd-enrolments").boundingBox();
      expect(Math.abs(a!.y - b!.y)).toBeLessThan(1);
      const bar = await revBar.boundingBox();
      expect(bar!.height).toBeGreaterThanOrEqual(43.5);
      expect(bar!.width).toBeGreaterThanOrEqual(43.5);
    }
    await noOverflow(page);
    // The folded table is in the page, closed, and equals the chart to the đồng.
    const details = await openTables(page, A2.id);
    const row = details.getByTestId(`sd-table-month-${p.month}-${A2.id}`);
    await expect(row).toContainText(`${dots(total)} ₫`);
    await expect(row).toContainText("5.000.000 ₫");
    await expect(row).toContainText("4 ghi danh");
    await expect(details.getByTestId(`sd-table-month-${prev}-${A2.id}`)).toContainText(`${dots(p.prevAmount)} ₫`);
    await expect(details.getByTestId(`sd-table-month-${prev}-${A2.id}`)).toContainText("—");
    await shot(page, info, "table-expanded");
  });
});

test("#388: a period of several months adds its months, compares with the previous period and draws a sparkline", async ({ page, baseURL }, info) => {
  const p = P(info);
  await withEnrolmentSettingLock("shared", async () => {
    await signIn(page, baseURL, CENTER_A.label, "sales");
    // Three months ending at the fixture month: the month and the one before it have figures.
    await page.goto(url(baseURL, `?month=${p.month}&months=3`));
    await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(p.mine.first + p.mine.renewal + p.prevAmount));
    await expect(page.getByTestId("sd-revenue-spark")).toBeVisible();
    await expect(page.getByTestId("sd-revenue-delta")).toBeVisible();
    await expect(page.getByTestId("sd-trend-help")).toContainText("Đường nét đứt");
    await noOverflow(page);
  });
});

test("#324 AC7: the current month is marked as unfinished by pattern, words and name, in the legend, the bar's name and the table", async ({ page, baseURL }, info) => {
  const now = thisMonth();
  // The seeded salesperson's own payment this month (a fixture of this project, removed again below).
  const f = await insertScheduleFixture(A, {
    code: `E2E-SD-U${tagOf(info)}`,
    fullName: `Học Viên Tổng Quan U${tagOf(info)} (mẫu)`,
    branchId: A2.id,
    courseId: courseAt(A2.id).id,
    startDate: "2025-01-06",
    priceVnd: 20_000_000,
    salespersonUserId: SALES.id,
  });
  fixtures.push(f);
  try {
    await recordPaymentFixture(A, f.enrolmentId, { amountVnd: P(info).prevAmount + 1_000, paidAt: new Date().toISOString() });
    await runCommissionAccrual(A);
    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(url(baseURL));
    const bar = page.getByTestId(`sd-bar-revenue-${now}`);
    await expect(bar).toHaveAttribute("data-provisional", "true");
    await expect(bar).toHaveAttribute("aria-label", /Tháng hiện tại chưa kết thúc/);
    await expect(page.getByTestId("sd-chart-revenue")).toContainText("Tháng hiện tại chưa kết thúc");
    await expect(page.getByTestId("sd-chart-revenue-provisional")).toBeVisible();
    // The flow tiles carry the word too, and so does the commission tile.
    await expect(page.getByTestId("sd-revenue")).toContainText("Tạm tính");
    await expect(page.getByTestId("sd-commission")).toContainText("Tạm tính");
    // The earlier months of the chart are not marked.
    await expect(page.locator('[data-provisional="true"]')).toHaveCount(1);
    const details = await openTables(page, A2.id);
    await expect(details.getByTestId(`sd-table-month-${now}-${A2.id}`)).toContainText("Tháng hiện tại chưa kết thúc");
  } finally {
    await deletePaymentFixture(A, f);
    fixtures.splice(fixtures.indexOf(f), 1);
  }
  await noOverflow(page);
});

test("#388: a trend bar opens that month alone; the target is explained in the panel help", async ({ page, baseURL }, info) => {
  const p = P(info);
  const prev = prevOf(p.month);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?month=${p.month}&months=1`));
  await contentLoaded(page);
  // The single month shown is not a link; an earlier month with a figure is.
  await expect(page.getByTestId(`sd-bar-revenue-${p.month}`)).not.toHaveAttribute("href", /.+/);
  await page.getByTestId(`sd-bar-revenue-${prev}`).click();
  await expect(page).toHaveURL(new RegExp(`month=${prev}&months=1`));
  await expect(page.getByTestId("sd-revenue-value")).toContainText(dots(p.prevAmount));
  // The explanation of the target line is folded into the panel help, not a paragraph above the chart.
  const help = page.getByTestId("sd-trend-help");
  await expect(help).toBeVisible();
  await expect(help.getByText("Đường nét đứt là Chỉ tiêu doanh số")).toBeHidden();
  await help.locator("summary").click();
  await expect(help.getByText(/Đường nét đứt là Chỉ tiêu doanh số/)).toBeVisible();
  // A forged hide= is ignored (the legend toggle is gone).
  await page.goto(url(baseURL, `?month=${p.month}&months=1&hide=revenue,revenueTarget`));
  await expect(page.getByTestId(`sd-bar-revenue-${p.month}`)).toBeVisible();
});

test("#324 AC3: the pipeline stages and the sources open the lead list; a row without leads is not a link", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?month=${p.month}`));
  const lost = page.getByTestId("sd-pipeline-lost");
  await expect(lost).toHaveAttribute("href", new RegExp(`/staff/leads\\?view=list&branch=${A2.id}&assigned=me&stage=lost`));
  await expect(lost).toHaveAttribute("aria-label", /Xem danh sách học viên tiềm năng/);
  // A stage with no lead is a plain row that does not say "Xem danh sách".
  const zero = page.locator('[data-testid^="sd-pipeline-"]:not([href])').first();
  await expect(zero).not.toHaveAttribute("aria-label", /Xem danh sách/);
  const facebook = page.getByTestId("sd-conversion-row").filter({ hasText: "Facebook" });
  await expect(facebook).toHaveAttribute("href", new RegExp(`/staff/leads\\?view=list&branch=${A2.id}&assigned=me&source=`));
  await lost.click();
  await expect(page).toHaveURL(/\/staff\/leads\?view=list/);
  await expect(page).toHaveURL(/stage=lost/);
  await expect(page.getByTestId("lead-filters")).toBeVisible();
  await page.goto(url(baseURL, `?month=${p.month}`));
  await page.getByTestId("sd-conversion-row").filter({ hasText: "Facebook" }).click();
  await expect(page).toHaveURL(/\/staff\/leads\?view=list.*source=/);
});

test("#324 AC4: the leaderboard is a bar list in rank order; sales see ranks without amounts, the own row marked by words and outline", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?month=${p.month}`));
  const rows = page.getByTestId("sd-leaderboard-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(`Hạng 1 · ${p.s2.name}`);
  await expect(rows.nth(1)).toContainText("(Bạn)");
  await expect(rows.nth(1).locator("xpath=..")).toHaveAttribute("data-highlight", "true");
  await expect(rows.nth(1).locator("xpath=..")).toHaveAttribute("aria-current", "true");
  await expect(rows.nth(0).locator("xpath=..")).not.toHaveAttribute("aria-current", /.+/);
  // No amount, no link, no bar length for anyone.
  for (const i of [0, 1]) {
    await expect(rows.nth(i)).not.toHaveAttribute("href", /.+/);
    await expect(rows.nth(i)).not.toHaveAttribute("aria-label", /₫|Xem/);
  }
  const widths = await rows.evaluateAll((els) => els.map((e) => getComputedStyle(e.querySelector("span[aria-hidden]") as Element).width));
  for (const w of widths) expect(w).toMatch(/^0(px|%)$/);
  await noOverflow(page);
});

test("#324 AC5: the owner and the accountant compare branches against target and open a branch; the branch manager and sales have no comparison; the branch manager ranks people with amounts", async ({
  page,
  baseURL,
}, info) => {
  const p = P(info);
  for (const role of ["owner", "accountant"] as const) {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, `?month=${p.month}&months=1`));
    const compare = page.getByTestId("sd-compare");
    await expect(compare).toBeVisible();
    const b1 = page.getByTestId(`sd-bar-branch-revenue-${A1.id}`);
    const b2 = page.getByTestId(`sd-bar-branch-revenue-${A2.id}`);
    await expect(b1).toHaveAttribute("aria-label", new RegExp(dots(p.s1Amount)));
    await expect(b2).toHaveAttribute("aria-label", new RegExp(dots(p.s2Amount + p.mine.first + p.mine.renewal)));
    // The branch target is the sum of the people's targets (no branch row set here); it is in the row's name.
    await expect(b1).toHaveAttribute("aria-label", new RegExp(`Chỉ tiêu doanh số ${dots(p.s1Target)}`));
    await expect(b2).toHaveAttribute("aria-label", new RegExp(`Chỉ tiêu doanh số ${dots(5_000_000 + p.s2Target)}`));
    if (role === "owner") {
      // The branch table, folded, equals the bars.
      const table = page.getByTestId("sd-data-branches");
      await table.locator("summary").click();
      await expect(table.getByTestId("sd-table-branches")).toContainText(`${dots(p.s1Amount)} ₫`);
      await shot(page, info, "owner-compare");
    }
    await noOverflow(page);
    await b1.click();
    await expect(page).toHaveURL(new RegExp(`branch=${A1.id}`));
    // One branch in view: no comparison.
    await expect(page.getByTestId("sd-compare")).toHaveCount(0);
    await expect(page.getByTestId(`sd-branch-${A2.id}`)).toHaveCount(0);
    await page.context().clearCookies();
  }
  // Branch manager: their one branch, no comparison, the people ranked with amounts; each opens that person.
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, `?month=${p.month}&months=1`));
  await contentLoaded(page);
  await expect(page.getByTestId("sd-compare")).toHaveCount(0);
  const row = page.getByTestId("sd-leaderboard-row").filter({ hasText: p.s1.name });
  await expect(row).toContainText("triệu");
  await row.click();
  await expect(page).toHaveURL(new RegExp(`salesUserId=${p.s1.id}`));
  await page.context().clearCookies();
  // Sales: no comparison, and no branch name or amount of another branch.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?month=${p.month}`));
  await contentLoaded(page);
  await expect(page.getByTestId("sd-compare")).toHaveCount(0);
  await expect(page.getByTestId("sd-data-branches")).toHaveCount(0);
});

test("#324 AC10: the trend of sales carries nobody else's amount, target or id in the HTML (including the folded table)", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const target = url(baseURL, `?month=${p.month}`);
  const response = await page.goto(target);
  await contentLoaded(page);
  const html = await response!.text();
  const rendered = await page.content();
  const secrets = [p.s2Amount, p.s2Target, p.s1Amount, p.s1Target].flatMap((n) => [String(n), dots(n)]);
  for (const body of [html, rendered]) {
    for (const secret of secrets) expect(body, secret).not.toContain(secret);
    expect(body).not.toContain(p.s1.id);
    expect(body).not.toContain(`salesUserId=${p.s2.id}`);
    expect(body).not.toContain(p.s2.id); // bare: React keys and flight data carry ids too
  }
  // The same for the streamed flight data and the leaderboard markup, for every salesperson of the branch.
  for (const other of [p.s1.id, p.s2.id]) {
    expect(html.toLowerCase()).not.toContain(other.toLowerCase());
    expect(await page.locator("body").innerHTML()).not.toContain(other);
  }
  // A branch comparison is a manager's: nothing of it for sales.
  expect(html).not.toContain("sd-chart-branches");
});

test("#324: a month with no figure at all draws no chart", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  // Years before any seeded or fixture figure.
  await page.goto(url(baseURL, "?month=2019-06"));
  await expect(page.getByTestId("sales-dashboard")).toBeVisible();
  await expect(page.locator('[data-testid^="sd-chart-"]')).toHaveCount(0);
});
