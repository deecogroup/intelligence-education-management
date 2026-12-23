import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteLeadAssignmentFixtures,
  deletePaymentFixture,
  findScheduleFixtures,
  holdFixtureLock,
  insertSalesUserFixture,
  insertScheduleFixture,
  recordPaymentFixture,
  runCommissionAccrual,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Commission overview and statements header as analytics dashboards (issues #325, #389) on the seeded fake center A, at 375 px and 1280 px.
// The two projects run at the same time against one database, so each owns its own old month of 2026 (the seeded
// commission rules apply from January 2026; branch 1 only, so no older unbuilt commission lands at branch 2, where the
// statements flow builds), its own extra salespeople and its own
// fixture rows, and removes only those. Salespeople see this month at branch 2, so their fixtures are in the current
// month (never earlier than a month someone builds). No tenant-wide setting or seed row is changed. Assertions look for
// the fixtures' own names and figures, and compare the page with itself (tiles, charts and folded tables).
// Note: the branch-1 old-month lines (2026-02..05) built here would block any future spec that builds statements at
// branch 1 for those months.
// What the seed cannot show (draft and approved statements across months, several branches' provisional parts, the
// rule columns for sales) is covered by render tests in src/app/staff/commission/overview.test.tsx and by the
// service tests in tests/db/commission-trend.test.ts; the statements flow spec checks the real draft and approved bars.
test.use({ deviceScaleFactor: 2 });

const A = SEED.A;
const [A1, A2] = A.branches;
const SALES = seedUser(A, "sales");
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/commission${query}`);
const statementsUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/commission/statements${query}`);
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));
const dots = (n: number) => n.toLocaleString("vi-VN");
const prevOf = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};
const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
const monthText = (m: string) => `Tháng ${m.slice(5)}/${m.slice(0, 4)}`;

// Everything a project owns. Amounts differ per project so a figure never matches the other project's.
const PROJECT = {
  phone: {
    month: "2026-03",
    s1: { id: "00000000-0000-4000-8000-0000000f3251", name: "Tư Vấn Một Hoa Hồng Điện Thoại (Mẫu)" },
    s2: { id: "00000000-0000-4000-8000-0000000f3252", name: "Tư Vấn Hai Hoa Hồng Điện Thoại (Mẫu)" },
    s3: { id: "00000000-0000-4000-8000-0000000f3253", name: "Tư Vấn Ba Hoa Hồng Điện Thoại (Mẫu)" },
    s1Amount: 9_876_000,
    s2Amount: 4_321_000,
    s1Prev: 2_468_000,
    s3Now: 8_765_000,
    mineNow: 1_357_000,
  },
  desktop: {
    month: "2026-05",
    s1: { id: "00000000-0000-4000-8000-0000000f3254", name: "Tư Vấn Một Hoa Hồng Máy Tính (Mẫu)" },
    s2: { id: "00000000-0000-4000-8000-0000000f3255", name: "Tư Vấn Hai Hoa Hồng Máy Tính (Mẫu)" },
    s3: { id: "00000000-0000-4000-8000-0000000f3256", name: "Tư Vấn Ba Hoa Hồng Máy Tính (Mẫu)" },
    s1Amount: 9_987_000,
    s2Amount: 4_432_000,
    s1Prev: 2_579_000,
    s3Now: 8_876_000,
    mineNow: 1_468_000,
  },
} as const;
const P = (info: TestInfo) => (isDesktop(info) ? PROJECT.desktop : PROJECT.phone);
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
/** The folded tables are in the page but closed: open them (retry: a client navigation may still be swapping the page). */
async function openTable(page: Page, id = "cm-data") {
  const details = page.getByTestId(id);
  await expect(async () => {
    if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
    expect(await details.getAttribute("open")).not.toBeNull();
  }).toPass({ timeout: 10_000 });
  return details;
}
const amountIn = (label: string | null) => digits(/:\s*(-?[\d.]+)\s*₫/.exec(label ?? "")?.[1] ?? "");

let release: (() => Promise<void>) | undefined;
const fixtures: ScheduleFixture[] = [];
const userIds = (info: TestInfo) => [P(info).s1.id, P(info).s2.id, P(info).s3.id];

test.beforeAll(async ({}, info) => {
  test.setTimeout(300_000);
  const p = P(info);
  release = await holdFixtureLock(isDesktop(info) ? 325001 : 325002);
  await cleanup(info);
  const tag = tagOf(info);
  await insertSalesUserFixture(A, { id: p.s1.id, fullName: p.s1.name, branchId: A1.id });
  await insertSalesUserFixture(A, { id: p.s2.id, fullName: p.s2.name, branchId: A1.id });
  await insertSalesUserFixture(A, { id: p.s3.id, fullName: p.s3.name, branchId: A2.id });
  const enrol = async (label: string, branchId: string, salesUserId: string, amount: number, paidAt: string) => {
    const f = await insertScheduleFixture(A, {
      code: `E2E-CC-${label}${tag}`.slice(0, 40),
      fullName: `Học Viên Biểu Đồ Hoa Hồng ${label}${tag} (mẫu)`,
      branchId,
      courseId: courseAt(branchId).id,
      startDate: "2026-01-12",
      priceVnd: 30_000_000,
      salespersonUserId: salesUserId,
    });
    fixtures.push(f);
    await recordPaymentFixture(A, f.enrolmentId, { amountVnd: amount, paidAt });
    return f;
  };
  // Old month at branch 1: two salespeople (the first bigger), and the first also in the month before.
  await enrol("A", A1.id, p.s1.id, p.s1Amount, `${p.month}-10T05:00:00Z`);
  await enrol("B", A1.id, p.s2.id, p.s2Amount, `${p.month}-11T05:00:00Z`);
  await enrol("C", A1.id, p.s1.id, p.s1Prev, `${prevOf(p.month)}-09T05:00:00Z`);
  // This month at branch 2: the seeded salesperson and a colleague with a bigger figure (never shown to sales).
  const now = new Date(Date.now() - 3600_000).toISOString();
  await enrol("N", A2.id, SALES.id, p.mineNow, now);
  await enrol("O", A2.id, p.s3.id, p.s3Now, now);
  await runCommissionAccrual(A);
});

async function cleanup(info: TestInfo) {
  const tag = tagOf(info);
  for (const { main, others } of await findScheduleFixtures(A, `E2E-CC-%${tag}`)) {
    for (const o of others) await deletePaymentFixture(A, o);
    await deletePaymentFixture(A, main);
  }
  for (const f of fixtures.splice(0)) await deletePaymentFixture(A, f);
  await deleteLeadAssignmentFixtures(A, { studentNames: [], userIds: userIds(info) });
}
test.afterAll(async ({}, info) => {
  try {
    await cleanup(info);
  } finally {
    await release?.();
  }
});

async function ownerOverview(page: Page, baseURL: string | undefined, info: TestInfo, role = "owner", query = "") {
  await signIn(page, baseURL, CENTER_A.label, role);
  await page.goto(url(baseURL, `?month=${P(info).month}${query}`));
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng", exact: true })).toBeVisible();
}
/** The full amount of a tile: its visually hidden text (the short form is aria-hidden). */
const tileAmount = async (page: Page, id: string) => digits(await page.getByTestId(`${id}-value`).locator(".sr-only").textContent());

test("AC1-AC4: the owner sees the tiles with change chips and sparklines, a trend of approved, draft and not-yet-filed, panels per salesperson and branch, in the order of the pattern", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  // Order: tiles, trend, panels, folded table.
  const ids = ["commission-totals", "cm-trend", "cm-rank", "cm-compare", "cm-data"];
  const tops = await Promise.all(ids.map(async (id) => (await page.getByTestId(id).boundingBox())!.y));
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  for (const tile of ["approved", "draft", "unfiled", "statements"]) {
    await expect(page.getByTestId(`cm-kpi-${tile}`)).toBeVisible();
    await expect(page.getByTestId(`cm-kpi-${tile}-delta`)).toBeVisible();
    await expect(page.getByTestId(`cm-kpi-${tile}-spark`)).toBeVisible();
  }
  // The filter bar: presets (6 months marked) and, for an owner of two branches, the branch picker; no month picker.
  await expect(page.getByTestId("commission-filters-preset-6")).toBeVisible();
  await expect(page.getByTestId("commission-filters").getByRole("combobox", { name: "Chi nhánh" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Tháng" })).toHaveCount(0);
  // The commission of the fixtures is not on a statement yet: the tile is marked provisional, the approved one is not.
  await expect(page.getByTestId("cm-kpi-unfiled")).toContainText("Tạm tính");
  expect(await tileAmount(page, "cm-kpi-unfiled")).toBeGreaterThan(0);
  await expect(page.getByTestId("cm-kpi-approved")).not.toContainText("Tạm tính");
  // Trend: approved and draft lines, the draft one marked provisional; every month names its full amounts, unfiled included.
  const legend = page.getByTestId("cm-chart-trend-legend");
  for (const word of ["Đã duyệt", "Bản nháp (tạm tính)", "Tạm tính (chưa vào bảng)"]) await expect(legend).toContainText(word);
  const label = await page.getByTestId(`cm-month-${p.month}`).getAttribute("aria-label");
  expect(label).toContain("Tạm tính (chưa vào bảng)");
  expect(amountIn(label?.split("Tạm tính (chưa vào bảng)")[1] ? `: ${label.split("Tạm tính (chưa vào bảng): ")[1]}` : null)).toBeGreaterThan(0);
  await expect(page.getByTestId("cm-chart-trend").locator("figcaption")).toHaveText("Hoa hồng theo tháng: đã duyệt, bản nháp và chưa vào bảng");
  // The intro is in the panel's help, not above the content.
  await expect(page.getByTestId("cm-trend-help")).toContainText("Hoa hồng của từng tư vấn viên trong khoảng thời gian đã chọn");
  // Ranking: both fixture people of branch 1, the bigger first; rows say which branch (the owner holds two).
  const rows = page.getByTestId(/^cm-rank-row-/);
  const labels = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  const at1 = labels.findIndex((l) => l.includes(p.s1.name));
  const at2 = labels.findIndex((l) => l.includes(p.s2.name));
  expect(at1).toBeGreaterThanOrEqual(0);
  expect(at2).toBeGreaterThan(at1);
  expect(labels[at1]).toContain(A1.name);
  // The branch panel: branch 1 holds the fixtures of the period and links to its own overview.
  const branchRows = await page.getByTestId(/^cm-branch-row-/).evaluateAll((els) => els.map((e) => ({ label: e.getAttribute("aria-label") ?? "", href: e.getAttribute("href") })));
  const b1 = branchRows.find((r) => r.label.startsWith(A1.name));
  expect(b1?.href).toContain(`branch=${A1.id}`);
  await noOverflow(page);
  await shot(page, info, "owner");
});

test("AC7: the folded table equals the tiles, the panels and the chart to the dong, and is the accessible alternative", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  const details = await openTable(page);
  const cells = await details.getByTestId(`cm-table-month-${p.month}`).locator("td").allTextContents();
  const [approved, draft, unfiled, total] = cells.map((c) => digits(c));
  expect(approved + draft + unfiled).toBe(total);
  // Each month's name in the chart carries the table's figures.
  const label = ((await page.getByTestId(`cm-month-${p.month}`).getAttribute("aria-label")) ?? "").replace(/\u00a0/g, " ");
  expect(label).toContain(`Đã duyệt: ${dots(approved)} ₫`);
  expect(label).toContain(`Tạm tính (chưa vào bảng): ${dots(unfiled)} ₫`);
  // The tiles are the table's six months added up (the period is six months; the months not in the table's rows are the ones before).
  const monthRows = await details.getByTestId(/^cm-table-month-/).evaluateAll((rs) => rs.map((r) => Array.from(r.querySelectorAll("td")).map((c) => c.textContent ?? "")));
  const col = (i: number) => monthRows.reduce((n, r) => n + digits(r[i]), 0);
  expect(await tileAmount(page, "cm-kpi-approved")).toBe(col(0));
  expect(await tileAmount(page, "cm-kpi-draft")).toBe(col(1));
  expect(await tileAmount(page, "cm-kpi-unfiled")).toBe(col(2));
  // The people add up to the period, and so do the branches.
  const period = col(3);
  const people = await details.getByTestId("cm-table-person-row").evaluateAll((rs) => rs.map((r) => r.querySelector("td:last-child")?.textContent ?? ""));
  expect(people.reduce((n, c) => n + digits(c), 0)).toBe(period);
  const branchCells = await details.getByTestId("cm-table-branch-row").evaluateAll((rs) => rs.map((r) => r.querySelector("td:last-child")?.textContent ?? ""));
  expect(branchCells.reduce((n, c) => n + digits(c), 0)).toBe(period);
  // A person's panel row says the same as the person table.
  const person = details.getByTestId("cm-table-person-row").filter({ hasText: p.s1.name });
  const s1Total = digits(await person.locator("td:last-child").textContent());
  expect(amountIn(await page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name }).getAttribute("aria-label"))).toBe(s1Total);
  // The former team table is still there, unchanged in content.
  await expect(details.getByTestId(isDesktop(info) ? "commission-team-table" : "commission-team-cards")).toBeVisible();
  await expect(details.getByTestId(isDesktop(info) ? "commission-team-row" : "commission-team-card").filter({ hasText: p.s1.name })).toHaveCount(1);
  await noOverflow(page);
  await shot(page, info, "table-expanded");
});

test("AC4/AC7: a ranking row opens that person's lines of the period, a trend month the statements, a branch row that branch; keyboard works", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  const row = page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name });
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`salesUserId=${p.s1.id}`));
  await expect(page).toHaveURL(/months=6/);
  await expect(page.getByTestId("commission-drilldown")).toBeVisible();
  // The lines are those of the whole period: this person's two old-month lines, one in each month.
  await expect(page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: "Học Viên Biểu Đồ Hoa Hồng A" })).toHaveCount(1);
  await expect(page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: "Học Viên Biểu Đồ Hoa Hồng C" })).toHaveCount(1);
  // Back to everyone keeps the period.
  await page.getByRole("link", { name: "Tất cả tư vấn viên" }).click();
  await expect(page).not.toHaveURL(/salesUserId/);
  // A month with only not-yet-filed commission has no statement to open, so it is not a link.
  await page.goto(url(baseURL, `?month=${p.month}`));
  await contentLoaded(page);
  await expect(page.getByTestId(`cm-month-${p.month}`)).not.toHaveAttribute("href", /.*/);
  // A branch row opens that branch's overview of the same period.
  await page.getByTestId(/^cm-branch-row-/).filter({ hasText: A1.name }).click();
  await expect(page).toHaveURL(new RegExp(`branch=${A1.id}`));
  await expect(page).toHaveURL(/months=6/);
  await expect(page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name })).toHaveCount(1);
});

test("AC1: the period presets are plain links that resolve into the range, and the one month period compares with the month before", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  await page.getByTestId("commission-filters-preset-1").click();
  await expect(page).toHaveURL(/months=1/);
  await expect(page.getByTestId("commission-filters-preset-1")).toHaveAttribute("aria-current", "true");
  // The old month, one month: its own figure only, and the chart still draws six months.
  await page.goto(url(baseURL, `?month=${p.month}&months=1`));
  await expect(page.locator('[data-testid^="cm-month-"]')).toHaveCount(6);
  const table = await openTable(page);
  const row = (await table.getByTestId(`cm-table-month-${p.month}`).locator("td").allTextContents()).map((c) => digits(c));
  expect(await tileAmount(page, "cm-kpi-unfiled")).toBe(row[2]);
  expect(await tileAmount(page, "cm-kpi-approved")).toBe(row[0]);
  // A preset keeps the branch.
  await page.goto(url(baseURL, `?month=${p.month}&branch=${A1.id}`));
  await expect(page.getByTestId("commission-filters-preset-3")).toHaveAttribute("href", new RegExp(`branch=${A1.id}`));
  await expect(page.getByTestId("commission-filters-preset-3")).toHaveAttribute("href", /months=3/);
  await page.goto(url(baseURL, "?months=7"));
  await expect(page.getByTestId("commission-filters-preset-6")).toHaveAttribute("aria-current", "true"); // not a preset: the default
});

test("AC4/AC5: the branch manager sees only their branch: no branch panel, nothing of the other branch; another branch is refused", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info, "branch_manager");
  await expect(page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name })).toHaveCount(1);
  await expect(page.getByTestId("cm-compare")).toHaveCount(0);
  await expect(page.getByTestId("commission-filters").getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  const html = await page.content();
  for (const other of [p.s3.name, p.s3.id, A2.id]) expect(html, other).not.toContain(other);
  expect(html).not.toContain(dots(p.s3Now));
  await noOverflow(page);
  await shot(page, info, "branch-manager");
  await page.goto(url(baseURL, `?month=${p.month}&branch=${A2.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("cm-trend")).toHaveCount(0);
});

test("AC4/AC5: the accountant sees both branches with the branch panel", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info, "accountant");
  await expect(page.getByTestId("cm-compare")).toBeVisible();
  await expect(page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s2.name })).toHaveCount(1);
  await noOverflow(page);
});

test("AC2/AC5/AC7: a salesperson sees their approved statements and lines with a provisional marker, a small trend, one column of tiles per row on a phone, and only their own figures", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng của tôi" })).toBeVisible();
  for (const tile of ["approved", "earned", "base", "statements"]) {
    await expect(page.getByTestId(`cm-kpi-${tile}`)).toBeVisible();
    await expect(page.getByTestId(`cm-kpi-${tile}-delta`)).toBeVisible();
  }
  // The six months end with the open month: the lines' total is provisional and equals their own figure to the dong.
  await expect(page.getByTestId("cm-kpi-earned")).toContainText("Tạm tính");
  const earned = await tileAmount(page, "cm-kpi-earned");
  expect(earned).toBeGreaterThan(0);
  const running = await page.getByTestId(`cm-month-${thisMonth()}`).getAttribute("aria-label");
  expect(running).toContain("Tạm tính (các dòng hiện có)");
  expect(digits(running!.split("Tạm tính (các dòng hiện có): ")[1])).toBeLessThanOrEqual(earned);
  await expect(page.getByTestId("commission-filters-preset-6")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("commission-filters").getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  // Only their own: no ranking, no branch panel, no team table, no draft, no tier, no rate.
  for (const id of ["cm-rank", "cm-compare", "commission-team-table", "cm-kpi-draft", "cm-kpi-unfiled"]) await expect(page.getByTestId(id)).toHaveCount(0);
  const text = await page.locator("body").innerText();
  for (const word of ["Bản nháp", "Thưởng bậc", "Tỷ lệ", p.s3.name]) expect(text).not.toContain(word);
  if (!isDesktop(info)) {
    // Two columns of tiles on a phone, and nothing wider than the screen.
    const [a, b, c] = await Promise.all([page.getByTestId("cm-kpi-approved").boundingBox(), page.getByTestId("cm-kpi-earned").boundingBox(), page.getByTestId("cm-kpi-base").boundingBox()]);
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    expect(c!.y).toBeGreaterThan(a!.y);
  }
  const details = await openTable(page);
  await expect(details.getByTestId(`cm-table-month-${thisMonth()}`)).toContainText("Tháng hiện tại chưa kết thúc");
  await noOverflow(page);
  await shot(page, info, "sales");
});

test("AC5: the page and the data stream sent to sales carry no colleague's id, name or amount, and no draft", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const target = url(baseURL);
  const response = await page.goto(target);
  const html = await response!.text();
  const streamed = await page.evaluate(async (u) => {
    const r = await fetch(u, { headers: { RSC: "1" }, credentials: "include" });
    return { type: r.headers.get("content-type") ?? "", body: await r.text() };
  }, target);
  expect(streamed.type).toContain("text/x-component");
  expect(streamed.body.length).toBeGreaterThan(100);
  const rendered = await page.content();
  const secrets = [p.s1Amount, p.s2Amount, p.s3Now, p.s1Prev].flatMap((n) => [String(n), dots(n)]);
  secrets.push(p.s1.id, p.s2.id, p.s3.id, p.s1.name, p.s2.name, p.s3.name, A1.id);
  for (const [where, body] of [
    ["html", html],
    ["flight", streamed.body],
    ["rendered", rendered],
  ] as const) {
    for (const secret of secrets) expect(body.toLowerCase(), `${where}: ${secret}`).not.toContain(secret.toLowerCase());
    // ("Bản nháp" as a word is in every page's label catalogue; what matters is no draft tile, series or figure.)
    for (const word of ["cm-kpi-draft", "cm-kpi-unfiled", "cm-rank", "cm-compare", "cm-chart-trend-point-draft"]) expect(body, `${where}: ${word}`).not.toContain(word);
  }
  // Own figures are there, so the check is not vacuous.
  expect(html).toContain(dots(p.mineNow));
  // A colleague's lines and another branch are refused, as before.
  for (const query of [`?salesUserId=${p.s3.id}`, `?branch=${A1.id}`]) {
    await page.goto(url(baseURL, query));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
  }
});

test("AC1/AC2: the statements header has tiles of the period and a trend; the list below is as before and says its month", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(statementsUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Bảng hoa hồng", exact: true })).toBeVisible();
  const header = page.getByTestId("st-header");
  await expect(header).toBeVisible();
  await expect(page.getByTestId("st-kpi-approved")).toContainText("Hoa hồng đã duyệt");
  await expect(page.getByTestId("st-kpi-draft")).toContainText("Bản nháp");
  await expect(page.getByTestId("st-kpi-unfiled")).toContainText("Chưa vào bảng");
  await expect(page.getByTestId("st-kpi-count")).toContainText("Số bảng");
  await expect(page.getByTestId("statement-filters-preset-6")).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("combobox", { name: "Tháng" })).toBeVisible();
  // Above the list and its tools.
  const [h, count] = await Promise.all([header.boundingBox(), page.getByTestId("statement-count").boundingBox()]);
  expect(h!.y).toBeLessThan(count!.y);
  const details = await openTable(page, "st-data");
  await expect(details.getByTestId("st-table-monthly")).toBeVisible();
  // The period's statement totals equal the table of months to the dong.
  const monthRows = await details.getByTestId(/^st-table-month-/).evaluateAll((rs) => rs.map((r) => Array.from(r.querySelectorAll("td")).map((c) => c.textContent ?? "")));
  const col = (i: number) => monthRows.reduce((n, r) => n + digits(r[i]), 0);
  // Six months in the period; the table has the chart's six months, so they are the same months.
  expect(await tileAmount(page, "st-kpi-approved")).toBe(col(0));
  expect(await tileAmount(page, "st-kpi-draft")).toBe(col(1));
  await noOverflow(page);
  await page.getByTestId("statement-filters-preset-3").click();
  await expect(page).toHaveURL(/months=3/);
  await expect(page.getByTestId("statement-filters-preset-3")).toHaveAttribute("aria-current", "true");
});

test("AC2: a salesperson's statements header has no draft and no not-yet-filed tile", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(statementsUrl(baseURL));
  await expect(page.getByTestId("st-header")).toBeVisible();
  await expect(page.getByTestId("st-kpi-approved")).toBeVisible();
  for (const id of ["st-kpi-draft", "st-kpi-unfiled"]) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId("statement-filters").getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  expect(await page.locator("main").innerText()).not.toContain("Bản nháp");
  await noOverflow(page);
});

test("a period with nothing at all draws no chart and says so", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "?month=2019-06"));
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng", exact: true })).toBeVisible();
  await expect(page.locator('[data-testid^="cm-chart-"]')).toHaveCount(0);
  await expect(page.getByText("Chưa có hoa hồng trong khoảng này")).toBeVisible();
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC5: ${role} gets the refusal on both pages and no chart`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const target of [url(baseURL), statementsUrl(baseURL)]) {
      await page.goto(target);
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(page.locator('[data-testid^="cm-"], [data-testid^="st-"]')).toHaveCount(0);
    }
  });
}

test("AC7: every point of the trend names its full amounts as text (no figure is colour only), and the provisional lines have their own marker and word", async ({ page, baseURL }, info) => {
  await ownerOverview(page, baseURL, info);
  const legend: Locator = page.getByTestId("cm-chart-trend-legend");
  await expect(legend.locator("li")).toHaveCount(3);
  expect(await page.locator('[data-testid^="cm-month-"]').count()).toBe(6);
  for (const label of await page.locator('[data-testid^="cm-month-"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""))) expect(label).toMatch(/Đã duyệt: [\d.]+\s₫; Bản nháp \(tạm tính\): [\d.]+\s₫; Tạm tính \(chưa vào bảng\): [\d.-]+\s₫/);
});
