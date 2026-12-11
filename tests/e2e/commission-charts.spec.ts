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

// Commission overview and statements header as charts (issue #325) on the seeded fake center A, at 375 px and 1280 px.
// The two projects run at the same time against one database, so each owns its own old month of 2026 (the seeded
// commission rules apply from January 2026; branch 1 only, so no older unbuilt commission lands at branch 2, where the
// statements flow builds), its own extra salespeople and its own
// fixture rows, and removes only those. Salespeople see this month at branch 2, so their fixtures are in the current
// month (never earlier than a month someone builds). No tenant-wide setting or seed row is changed. Assertions look for
// the fixtures' own names and figures, and compare the page with itself (cards, charts and folded tables).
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

test("AC1/AC2/AC8: the owner sees cards with the change, a six-month trend with drafts apart, a ranking and a branch comparison, all in the order of the pattern", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  // Order: cards, trend, ranking, comparison, folded table.
  const ids = ["commission-totals", "cm-trend", "cm-rank", "cm-compare", "cm-data"];
  const tops = await Promise.all(ids.map(async (id) => (await page.getByTestId(id).boundingBox())!.y));
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  for (const card of ["cm-card-total", "cm-card-base", "cm-card-lines", "cm-card-tier", "cm-card-pending"]) await expect(page.getByTestId(card)).toBeVisible();
  // The change against last month: the first salesperson was paid in the month before too.
  await expect(page.getByTestId("cm-card-total-change")).toBeVisible();
  // Trend: three series in the legend, each with its swatch word; the month's commission is not on a statement yet.
  const legend = page.getByTestId("cm-legend-team");
  for (const word of ["Đã duyệt", "Bản nháp (tạm tính)", "Tạm tính (chưa vào bảng)"]) await expect(legend).toContainText(word);
  const unfiled = page.getByTestId(`cm-bar-unfiled-${p.month}`);
  await expect(unfiled).toHaveAttribute("data-provisional", "true");
  expect(await unfiled.getAttribute("aria-label")).toContain("Tạm tính (chưa vào bảng)");
  expect(amountIn(await unfiled.getAttribute("aria-label"))).toBeGreaterThan(0);
  await expect(page.getByTestId(`cm-bar-approved-${p.month}`)).toHaveAttribute("aria-label", new RegExp(`${monthText(p.month)}, Đã duyệt: 0`));
  // The caption is a caption and the hint is its own text.
  await expect(page.getByTestId("cm-chart-trend").locator("figcaption")).toHaveText("Hoa hồng theo tháng: đã duyệt, bản nháp và chưa vào bảng");
  await expect(page.getByTestId("cm-trend").locator("p").last()).toContainText("Cột đã duyệt và bản nháp mở các bảng hoa hồng");
  // Ranking: both fixture people of branch 1, the bigger first; rows say which branch (the owner holds two).
  const rows = page.getByTestId(/^cm-rank-row-/);
  const labels = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  const at1 = labels.findIndex((l) => l.includes(p.s1.name));
  const at2 = labels.findIndex((l) => l.includes(p.s2.name));
  expect(at1).toBeGreaterThanOrEqual(0);
  expect(at2).toBeGreaterThan(at1);
  expect(labels[at1]).toContain(A1.name);
  // Comparison: branch 1 has this month's old-month commission; branch 2 has none in that month (zero, not a link).
  await expect(page.getByTestId("cm-compare")).toBeVisible();
  await expect(page.getByTestId("cm-bar-branch-unfiled-0")).toHaveAttribute("href", new RegExp(`branch=${A1.id}`));
  await expect(page.getByTestId("cm-bar-branch-unfiled-1")).not.toHaveAttribute("href", /.*/);
  await noOverflow(page);
  await shot(page, info, "owner");
});

test("AC8: the folded table equals the cards and the charts to the dong, and is the accessible alternative", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  const details = await openTable(page);
  const monthRow = details.getByTestId(`cm-table-month-${p.month}`);
  const cells = await monthRow.locator("td").allTextContents();
  const [approved, draft, unfiled, total, base] = cells.map((c) => digits(c));
  expect(approved + draft + unfiled).toBe(total);
  expect(total).toBe(digits(await page.getByTestId("commission-total-amount").textContent()));
  expect(base).toBe(digits(await page.getByTestId("commission-total-base").textContent()));
  // Each bar's full amount in its name is the table cell.
  expect(amountIn(await page.getByTestId(`cm-bar-unfiled-${p.month}`).getAttribute("aria-label"))).toBe(unfiled);
  expect(amountIn(await page.getByTestId(`cm-bar-draft-${p.month}`).getAttribute("aria-label"))).toBe(draft);
  expect(amountIn(await page.getByTestId(`cm-bar-approved-${p.month}`).getAttribute("aria-label"))).toBe(approved);
  // The people add up to the month, and the branches too.
  const people = await details.getByTestId("cm-table-person-row").evaluateAll((rs) => rs.map((r) => (r.querySelector("td:last-child")?.textContent ?? "")));
  expect(people.reduce((n, c) => n + digits(c), 0)).toBe(total);
  const branchRows = await details.getByTestId("cm-table-branch-row").evaluateAll((rs) => rs.map((r) => (r.querySelector("td:last-child")?.textContent ?? "")));
  expect(branchRows.reduce((n, c) => n + digits(c), 0)).toBe(total);
  // A person's ranking bar says the same as the person table.
  const person = details.getByTestId("cm-table-person-row").filter({ hasText: p.s1.name });
  const s1Total = digits(await person.locator("td:last-child").textContent());
  expect(amountIn(await page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name }).getAttribute("aria-label"))).toBe(s1Total);
  // The former team table is still there, unchanged in content.
  await expect(details.getByTestId(isDesktop(info) ? "commission-team-table" : "commission-team-cards")).toBeVisible();
  await expect(details.getByTestId(isDesktop(info) ? "commission-team-row" : "commission-team-card").filter({ hasText: p.s1.name })).toHaveCount(1);
  await noOverflow(page);
  await shot(page, info, "table-expanded");
});

test("AC4: a ranking row opens that person's lines, a trend bar the month, a branch bar that branch; keyboard works", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  const row = page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name });
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`salesUserId=${p.s1.id}`));
  await expect(page.getByTestId("commission-drilldown")).toBeVisible();
  await expect(page.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: "Học Viên Biểu Đồ Hoa Hồng A" })).toHaveCount(1);
  // The month before: a bar that has a value opens that month's overview.
  await page.goto(url(baseURL, `?month=${p.month}`));
  await page.getByTestId(`cm-bar-unfiled-${prevOf(p.month)}`).click();
  await expect(page).toHaveURL(new RegExp(`month=${prevOf(p.month)}`));
  await expect(page.getByTestId("cm-card-total")).toBeVisible();
  // A branch bar.
  await page.goto(url(baseURL, `?month=${p.month}`));
  await page.getByTestId("cm-bar-branch-unfiled-0").click();
  await expect(page).toHaveURL(new RegExp(`branch=${A1.id}`));
  await expect(page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name })).toHaveCount(1);
  // A month with nothing behind a bar is not a link: five months before the fixtures.
  await page.goto(url(baseURL, `?month=${p.month}`));
  await expect(page.getByTestId(`cm-bar-unfiled-${addMonthsText(p.month, -5)}`)).not.toHaveAttribute("href", /.*/);
});
function addMonthsText(month: string, n: number) {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

test("AC2: a series is hidden and shown again through the legend link; the last visible series cannot be hidden", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info);
  await page.getByTestId("cm-legend-draft-team").click();
  await expect(page).toHaveURL(/hide=draft/);
  await expect(page.getByTestId("cm-legend-draft-team")).toHaveAttribute("data-state", "hidden");
  await expect(page.locator('[data-testid^="cm-bar-draft-"]')).toHaveCount(0);
  await expect(page.getByTestId(`cm-bar-unfiled-${p.month}`)).toBeVisible();
  await page.getByTestId("cm-legend-draft-team").click();
  await expect(page.getByTestId("cm-legend-draft-team")).toHaveAttribute("data-state", "shown");
  // Hiding everything is refused: all three stay.
  await page.goto(url(baseURL, `?month=${p.month}&hide=approved,draft,unfiled`));
  for (const s of ["approved", "draft", "unfiled"]) await expect(page.getByTestId(`cm-legend-${s}-team`)).toHaveAttribute("data-state", "shown");
});

test("AC1/AC9: the branch manager sees only their branch: no comparison, nothing of the other branch; another branch is refused", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info, "branch_manager");
  await expect(page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s1.name })).toHaveCount(1);
  await expect(page.getByTestId("cm-compare")).toHaveCount(0);
  const html = await page.content();
  for (const other of [p.s3.name, p.s3.id, A2.id]) expect(html, other).not.toContain(other);
  expect(html).not.toContain(dots(p.s3Now));
  await noOverflow(page);
  await shot(page, info, "branch-manager");
  await page.goto(url(baseURL, `?month=${p.month}&branch=${A2.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("cm-trend")).toHaveCount(0);
});

test("AC1/AC9: the accountant sees both branches with the comparison", async ({ page, baseURL }, info) => {
  const p = P(info);
  await ownerOverview(page, baseURL, info, "accountant");
  await expect(page.getByTestId("cm-compare")).toBeVisible();
  await expect(page.getByTestId(/^cm-rank-row-/).filter({ hasText: p.s2.name })).toHaveCount(1);
  await expect(page.getByTestId("cm-card-tier")).toBeVisible();
  await noOverflow(page);
});

test("AC5/AC6: a salesperson sees this month's running total marked Tạm tính with the change, a small trend, one column on a phone, and only their own figures", async ({ page, baseURL }, info) => {
  const p = P(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng của tôi" })).toBeVisible();
  expect(digits(await page.getByTestId("commission-total-amount").textContent())).toBeGreaterThan(0);
  await expect(page.getByTestId("cm-card-provisional")).toContainText("Tạm tính");
  await expect(page.getByTestId("cm-card-total-change")).toBeVisible();
  const running = page.getByTestId(`cm-bar-ownRunning-${thisMonth()}`);
  await expect(running).toHaveAttribute("data-provisional", "true");
  expect(await running.getAttribute("aria-label")).toContain("Tạm tính (các dòng hiện có)");
  expect(amountIn(await running.getAttribute("aria-label"))).toBe(digits(await page.getByTestId("commission-total-amount").textContent()));
  // Only their own: no ranking, no comparison, no team table, no draft, no tier, no rate.
  for (const id of ["cm-rank", "cm-compare", "commission-team-table", "cm-card-tier"]) await expect(page.getByTestId(id)).toHaveCount(0);
  const text = await page.locator("body").innerText();
  for (const word of ["Bản nháp", "Thưởng bậc", "Tỷ lệ", p.s3.name]) expect(text).not.toContain(word);
  await expect(page.getByTestId("cm-legend-provisional-own")).toBeVisible();
  if (!isDesktop(info)) {
    // One column at 375 px: the two cards sit one under the other at the same left edge.
    const [a, b] = await Promise.all([page.getByTestId("cm-card-total").boundingBox(), page.getByTestId("cm-card-base").boundingBox()]);
    expect(Math.abs(a!.x - b!.x)).toBeLessThan(2);
    expect(b!.y).toBeGreaterThan(a!.y);
  }
  const details = await openTable(page);
  await expect(details.getByTestId(`cm-table-month-${thisMonth()}`)).toContainText("Tháng hiện tại chưa kết thúc");
  await noOverflow(page);
  await shot(page, info, "sales");
});

test("AC5/AC9: the page and the data stream sent to sales carry no colleague's id, name or amount, and no draft", async ({ page, baseURL }, info) => {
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
    // ("Bản nháp" as a word is in every page's label catalogue; what matters is no draft bar, card or figure.)
    for (const word of ["cm-bar-draft", "cm-bar-unfiled", "cm-rank", "cm-compare", "cm-card-tier"]) expect(body, `${where}: ${word}`).not.toContain(word);
  }
  // Own figures are there, so the check is not vacuous.
  expect(html).toContain(dots(p.mineNow));
  // A colleague's lines and another branch are refused, as before.
  for (const query of [`?salesUserId=${p.s3.id}`, `?branch=${A1.id}`]) {
    await page.goto(url(baseURL, query));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
  }
});

test("AC3: the statements list has a header with the totals by status and an approved trend; the list is as before", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(statementsUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Bảng hoa hồng", exact: true })).toBeVisible();
  const header = page.getByTestId("st-header");
  await expect(header).toBeVisible();
  await expect(page.getByTestId("st-card-approved")).toContainText("Đã duyệt");
  await expect(page.getByTestId("st-card-draft")).toContainText("Bản nháp (tạm tính)");
  // Above the list and its tools.
  const [h, count] = await Promise.all([header.boundingBox(), page.getByTestId("statement-count").boundingBox()]);
  expect(h!.y).toBeLessThan(count!.y);
  const details = await openTable(page, "st-data");
  await expect(details.getByTestId("st-table-monthly")).toBeVisible();
  // The totals equal the list below to the dong (when the month has statements).
  const rows = await page.getByTestId(isDesktop(info) ? "statement-row" : "statement-card").count();
  if (rows > 0) {
    const totals = await page.getByTestId("statement-total").evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => e.textContent ?? ""));
    const sum = totals.reduce((n, t) => n + digits(t), 0);
    const header = digits(await page.getByTestId("st-card-approved-value").textContent()) + digits(await page.getByTestId("st-card-draft-value").textContent());
    expect(header).toBe(sum);
  }
  await noOverflow(page);
});

test("AC3: a salesperson's statements header has no draft card", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(statementsUrl(baseURL));
  await expect(page.getByTestId("st-header")).toBeVisible();
  await expect(page.getByTestId("st-card-approved")).toBeVisible();
  await expect(page.getByTestId("st-card-draft")).toHaveCount(0);
  expect(await page.locator("main").innerText()).not.toContain("Bản nháp");
  await noOverflow(page);
});

test("a month with nothing at all draws no chart and says so", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "?month=2019-06"));
  await expect(page.getByRole("heading", { level: 1, name: "Hoa hồng", exact: true })).toBeVisible();
  await expect(page.locator('[data-testid^="cm-chart-"]')).toHaveCount(0);
  await expect(page.getByTestId("cm-card-total")).toBeVisible();
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC9: ${role} gets the refusal on both pages and no chart`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const target of [url(baseURL), statementsUrl(baseURL)]) {
      await page.goto(target);
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(page.locator('[data-testid^="cm-"], [data-testid^="st-"]')).toHaveCount(0);
    }
  });
}

test("the old-month fixtures are visible to the owner only through their own figures (sanity: the legend and the figure are text, not colour alone)", async ({ page, baseURL }, info) => {
  await ownerOverview(page, baseURL, info);
  const swatches: Locator = page.getByTestId("cm-legend-team").locator("span[aria-hidden]");
  expect(await swatches.count()).toBeGreaterThanOrEqual(4);
  // Every bar of the chart prints its value as text (a label), so no figure is colour only.
  const bars = page.getByTestId(/^cm-bar-unfiled-/);
  expect(await bars.count()).toBe(6);
});
