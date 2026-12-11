import { mkdirSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type APIResponse, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  buildPayStatements,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertFreePayrollPeriod,
  insertPayRateFixture,
  insertPaySessionsFixture,
  insertTeacherLoginFixture,
  SEED,
  seedUser,
  type PaySessionFixture,
  type TeacherLoginFixture,
} from "./db";
import { SEED_PASSWORD, signIn } from "./sign-in";

// "Lương và hoa hồng" finance report (issue #170) on the seeded fake center A, at 375 px and 1280 px.
// - AC1: owner and accountant see the pay and the commission sections; drafts are "Tạm tính" columns that are never
//   added to the approved figures; the unpriced count and its warning show.
// - AC2: the month range changes the table.
// - AC3: HR reaches the page from the menu and sees the pay section only; a branch manager sees their branch only.
// - AC4: the Excel export has one sheet per visible section ("Hoa hồng" never for HR) and is trimmed to the branch.
// - AC5: sales and teachers: no menu entry, refusal page, 403 on the export.
// The seeded pay periods (2020) lie outside the 24 months of the picker, so the report cannot show them. Approved
// statements cannot be deleted, so this spec creates none: it adds ONE draft period per project in a free week of
// the last 12 months, computed from the tenant-local current month (phone: months -12..-7, desktop: -6..-1; the
// picker covers the current month and the 23 before it) with a priced teacher at branch 1 (2 taught sessions, 200.000 each = 400.000
// draft) and an unpriced session at branch 2, and removes all of it afterwards. The commission section is read from
// the seed (unfiled commission lines of the current month) with consistency checks, as other specs may file them.
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const REPORT_PATH = "/staff/reports/pay-commission";
const EXPORT_PATH = "/api/reports/pay-commission/export";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

const periodStarts: string[] = [];
const fixtures: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
let month = ""; // YYYY-MM of the fixture period
let otherMonth = ""; // a month of the same project's window without fixtures

const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);
const monthText = (m: string) => `Tháng ${Number(m.slice(5))}/${m.slice(0, 4)}`;
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `${REPORT_PATH}${query}`);

test.beforeAll(async ({}, info) => {
  // Month -k = k months before the current tenant-local month; a window is [first of month -a, first of month -b).
  const now = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()) + "T00:00:00Z");
  const first = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 10);
  const [from, to] = isDesktop(info) ? [first(6), first(0)] : [first(12), first(6)];
  const p = await insertFreePayrollPeriod(SEED.A, from, to, 7);
  periodStarts.push(p.startsOn);
  month = p.startsOn.slice(0, 7);
  // Another month of the same window (the window's first month, or its second if the fixture is in the first).
  const windowFirst = from.slice(0, 7);
  otherMonth = month === windowFirst ? first(isDesktop(info) ? 5 : 11).slice(0, 7) : windowFirst;
  const base = Date.parse(p.startsOn);
  const day = (d: number) => new Date(base + (d - 1) * 86_400_000).toISOString().slice(0, 10);
  const key = `${info.project.name}-${Date.now().toString(36)}`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.bc.${key}@mau-a.example`, fullName: `Giáo Viên Báo Cáo ${key} (Mẫu)`, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  teachers.push(f);
  // 200.000 per session at branch 1; no rate at branch 2 (the unpriced line).
  await insertPayRateFixture(SEED.A, { teacherId: f.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  const code = (n: number) => `BC${isDesktop(info) ? "D" : "P"}${Date.now().toString(36).slice(-5)}${n}`.toUpperCase();
  fixtures.push(
    await insertPaySessionsFixture(SEED.A, { code: code(1), branchId: B1.id, courseId: starters.id, teacherId: f.teacherId, startDate: day(1), sessions: [
      { startsAt: at(day(2), "09:00"), endsAt: at(day(2), "10:30"), status: "taught" },
      { startsAt: at(day(4), "09:00"), endsAt: at(day(4), "10:30"), status: "taught" },
    ] }),
    await insertPaySessionsFixture(SEED.A, { code: code(2), branchId: B2.id, courseId: starters.id, teacherId: f.teacherId, startDate: day(1), sessions: [{ startsAt: at(day(3), "18:00"), endsAt: at(day(3), "19:30"), status: "taught" }] }),
  );
  await buildPayStatements(SEED.A, p.id);
});
test.afterAll(async () => {
  await deletePayrollFixtures(SEED.A, { periodStarts: periodStarts.splice(0), fixtures: fixtures.splice(0), teacherIds: teachers.map((t) => t.teacherId) });
  for (const f of teachers.splice(0)) await deleteTeacherLoginFixture(SEED.A, f);
});

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

/** The data tables are folded under each chart: open them (a no-op when there is no such section). */
async function openTables(page: Page) {
  for (const id of ["pay", "commission"]) {
    const d = page.getByTestId(`pc-data-${id}`);
    if ((await d.count()) && (await d.getAttribute("open")) === null) await d.locator("summary").click();
  }
}

/** Every chart is inside the viewport at 375 px (no horizontal overflow) and has labelled bars. */
async function expectChartsFit(page: Page, info: TestInfo, ids: string[]) {
  for (const id of ids) {
    const chart = page.getByTestId(id);
    await expect(chart).toBeVisible();
    await expect(chart.locator("[aria-label]").first()).toHaveAttribute("aria-label", /: [\d.]+\s₫/);
    if (!isDesktop(info)) {
      const box = await chart.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    }
  }
  if (!isDesktop(info)) expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
}

/** At 375 px every row is a card: no horizontal scrolling and every amount lies inside the viewport. */
async function expectFitsPhone(page: Page, info: TestInfo) {
  if (isDesktop(info)) return;
  await expect(page.locator('[data-slot="table-container"]').first()).toBeVisible();
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const containers = [...document.querySelectorAll<HTMLElement>('[data-slot="table-container"]')];
    const cells = [...document.querySelectorAll<HTMLElement>('[data-slot="table"] td')];
    return {
      overflowing: containers.filter((c) => c.scrollWidth > c.clientWidth).length,
      pageOverflow: document.documentElement.scrollWidth > vw,
      offscreen: cells.filter((c) => c.getBoundingClientRect().right > vw + 0.5 || c.getBoundingClientRect().left < -0.5).length,
      headVisible: [...document.querySelectorAll<HTMLElement>('[data-slot="table"] thead')].filter((h) => getComputedStyle(h).position !== "absolute").length,
      cells: cells.length,
    };
  });
  expect(r.cells).toBeGreaterThan(0);
  expect(r).toMatchObject({ overflowing: 0, pageOverflow: false, offscreen: 0, headVisible: 0 });
  for (const id of ["pc-cell-pay-approved", "pc-cell-pay-draft", "pc-unpriced", "pc-cell-commission-provisional"]) {
    for (const el of await page.getByTestId(id).all()) {
      const box = await el.boundingBox();
      if (!box) continue;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
  }
}

/** GET with the signed-in session: Node cannot resolve *.localhost, so go to the server with the center's Host header. */
async function api(page: Page, baseURL: string | undefined, path: string): Promise<APIResponse> {
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  return page.request.get(new URL(path, baseURL).toString(), { headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, cookie }, maxRedirects: 0 });
}

function readXlsx(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const names = [...strFromU8(files["xl/workbook.xml"]).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1]);
  const strings = [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1].replaceAll("&amp;", "&"));
  const sheets = Object.keys(files).filter((k) => k.startsWith("xl/worksheets/sheet")).map((k) => strFromU8(files[k]));
  return { names, text: strings.join("\n"), sheets: sheets.join("\n") };
}

/** The menu entry of the report (the sidebar also lists "Lương và hoa hồng" under settings: match the address). */
async function navEntry(page: Page, info: TestInfo) {
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  const scope = isDesktop(info) ? page.getByTestId("staff-sidebar") : page.getByRole("dialog");
  return scope.locator(`a[href="${REPORT_PATH}"]`);
}

const monthQuery = (m: string) => `?from=${m}&to=${m}`;
const payRow = (page: Page, branchName: string) => page.getByTestId("pc-row-pay").filter({ hasText: monthText(month) }).filter({ hasText: branchName });

for (const role of ["owner", "accountant"] as const) {
  test(`AC1: ${role} sees pay and commission, drafts as Tạm tính apart from the approved figures`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, monthQuery(month)));
    await expect(page.getByRole("heading", { level: 1, name: "Lương và hoa hồng" })).toBeVisible();
    await expect(page.getByTestId("pc-period")).toContainText(`${month.slice(5)}/${month.slice(0, 4)}`);
    await expect(page.getByTestId("pc-section-pay")).toBeVisible();
    // (The commission section is omitted when the month has no commission figures: see the commission test below.)
    // The page leads with the charts: cards (draft apart from approved), the monthly charts, then the folded tables.
    await expect(page.getByTestId("pc-kpi-value-pay-draft")).toContainText(/400\.000/);
    await expect(page.getByTestId("pc-kpi-value-pay-draft")).toHaveAttribute("data-vnd", "400000");
    await expect(page.getByTestId("pc-kpi-value-pay-approved")).toHaveAttribute("data-vnd", "0");
    await expect(page.getByTestId("pc-kpi-pay-unpriced")).toContainText("1 dòng chưa có đơn giá");
    // Every card says how it moved against the previous period (or "Kỳ trước: 0").
    for (const k of ["pay-approved", "pay-draft"]) await expect(page.getByTestId(`pc-kpi-change-${k}`)).toContainText(/so với kỳ trước|Kỳ trước: 0/);
    await expect(page.getByTestId("pc-previous-period-pay")).toContainText("So với: tháng");
    // Draft and approved are separate bars, the draft marked by its word in the accessible name.
    await expect(page.getByTestId("pc-bar-pay-draft-" + month)).toHaveAttribute("aria-label", /Tạm tính \(bản nháp\).*400\.000/);
    await expect(page.getByTestId("pc-bar-pay-approved-" + month)).toHaveAttribute("aria-label", /Đã duyệt.*: 0/);
    await expect(page.getByTestId("pc-bar-pay-draft-" + month)).toContainText("400 nghìn"); // compact label
    await expect(page.getByTestId("pc-legend-pay").getByTestId("pc-legend-pay-draft")).toBeVisible();
    await expect(page.getByTestId("pc-chart-pay-branches")).toBeVisible(); // two branches: comparison chart, one group per branch
    await expect(page.getByTestId("pc-chart-pay-branches").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("pc-chart-pay").locator("li").first()).toBeVisible();
    await expectChartsFit(page, info, ["pc-chart-pay", "pc-chart-pay-branches"]);
    await expect(page.getByTestId("pc-table-pay")).toHaveCount(1); // always in the page ...
    await expect(page.getByTestId("pc-table-pay")).toBeHidden(); // ... folded under "Xem bảng số liệu"
    await expect(page.getByText("Xem bảng số liệu").first()).toBeVisible();
    await openTables(page);

    // Branch 1: 2 priced sessions = 400.000 draft, nothing approved, the draft is marked.
    const b1 = payRow(page, B1.name);
    await expect(b1.getByTestId("pc-cell-pay-draft")).toContainText(/400\.000/);
    await expect(b1.getByTestId("pc-cell-pay-draft")).toContainText("Tạm tính");
    await expect(b1.getByTestId("pc-cell-pay-approved")).toContainText(/^\s*(Đã duyệt)?\s*0\s*₫/);
    // Branch 2: only an unpriced line: 0 draft, the badge counts it.
    await expect(payRow(page, B2.name).getByTestId("pc-unpriced")).toContainText("1 dòng chưa có đơn giá");
    // The month total and the grand total take the draft apart from the approved figure.
    for (const row of [payRow(page, "Tất cả chi nhánh"), page.getByTestId("pc-row-pay").filter({ hasText: "Tổng cộng" })]) {
      await expect(row.getByTestId("pc-cell-pay-draft")).toContainText(/400\.000/);
      expect(digits(await row.getByTestId("pc-cell-pay-approved").textContent())).toBe(0);
    }
    await expect(page.getByTestId("pc-unpriced-warning")).toBeVisible();
    await expectFitsPhone(page, info);
    await shot(page, info, `pay-commission-${role}`);
  });
}

test("AC1: commission section of the current months is consistent (branches add up to the total row)", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("pc-section-commission").getByRole("heading", { level: 2, name: "Hoa hồng" })).toBeVisible();
  await openTables(page);
  await expect(page.getByTestId("pc-section-commission")).toContainText("Tạm tính");
  const rows = page.getByTestId("pc-row-commission");
  const total = rows.filter({ hasText: "Tổng cộng" });
  const branchRows = rows.filter({ hasNotText: "Tổng cộng" }).filter({ hasNotText: "Tất cả chi nhánh" });
  for (const key of ["approved", "draft", "unfiled", "unfiledLines", "provisional"]) {
    const sum = (await Promise.all((await branchRows.all()).map(async (r) => digits(await r.getByTestId(`pc-cell-commission-${key}`).textContent())))).reduce((a, b) => a + b, 0);
    expect(digits(await total.getByTestId(`pc-cell-commission-${key}`).textContent()), key).toBe(sum);
  }
  // Three separate commission series (approved, draft, not yet filed), each card with its change against the previous period.
  for (const k of ["approved", "draft", "unfiled"]) {
    await expect(page.getByTestId(`pc-kpi-commission-${k}`)).toBeVisible();
    await expect(page.getByTestId(`pc-kpi-change-commission-${k}`)).toContainText(/so với kỳ trước|Kỳ trước: 0/);
    await expect(page.getByTestId(`pc-legend-commission-${k}`)).toBeVisible();
  }
  await expect(page.getByTestId("pc-legend-commission-draft")).toContainText("Bản nháp");
  await expect(page.getByTestId("pc-legend-commission-unfiled")).toContainText("chưa vào bảng");
  await expect(page.getByTestId("pc-current-month-note-commission")).toContainText("Tháng hiện tại chưa kết thúc");
  // One month: the unfiled card opens the month's commission lines.
  const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()).slice(0, 7);
  await page.goto(url(baseURL, monthQuery(current)));
  const unfiledCard = page.getByTestId("pc-kpi-value-commission-unfiled");
  if (Number(await unfiledCard.getAttribute("data-vnd")) > 0) await expect(unfiledCard.locator("a")).toHaveAttribute("href", new RegExp(`^/staff/commission\\?month=${current}`));
  await page.goto(url(baseURL));
  await shot(page, info, "pay-commission-owner-commission");
  await openTables(page);
  // Provisional = draft + unfiled, in the total row.
  const n = async (k: string) => digits(await total.getByTestId(`pc-cell-commission-${k}`).textContent());
  expect(await n("provisional")).toBe((await n("draft")) + (await n("unfiled")));
});

test("AC3: HR reaches the report from the menu and sees the pay section only", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await (await navEntry(page, info)).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Lương và hoa hồng" })).toBeVisible();
  await page.goto(url(baseURL, monthQuery(month)));
  await expect(page.getByTestId("pc-section-pay")).toBeVisible();
  await openTables(page);
  await expect(payRow(page, B1.name).getByTestId("pc-cell-pay-draft")).toContainText(/400\.000/);
  await expect(page.getByTestId("pc-section-commission")).toHaveCount(0);
  await expect(page.getByTestId("pc-row-commission")).toHaveCount(0);
  await expect(page.getByTestId("pc-chart-commission")).toHaveCount(0); // HR: no commission chart or tile
  await expect(page.getByTestId("pc-kpi-commission-approved")).toHaveCount(0);
  // The page's HTML holds no commission series, legend entry, total or link, also when the URL asks for one.
  for (const query of [monthQuery(month), `${monthQuery(month)}&hide=commission-draft`]) {
    await page.goto(url(baseURL, query));
    await expect(page.getByTestId("pc-section-pay")).toBeVisible();
    const html = await page.locator("main").innerHTML();
    for (const needle of ["commission-", "pc-section-commission", "pc-legend-commission", "pc-chart-commission", "pc-table-commission", "Bản nháp", "chưa vào bảng", "Chưa vào bảng", "/staff/commission", "Mở bảng hoa hồng"]) expect(html, needle).not.toContain(needle);
    await expect(page.getByTestId("pc-legend-pay").locator("li")).toHaveCount(2);
  }
  await page.goto(url(baseURL, monthQuery(month)));
  await expectChartsFit(page, info, ["pc-chart-pay"]);
  await openTables(page);
  const main = page.locator("main");
  await expect(main).not.toContainText("Hoa hồng");
  await expect(main).not.toContainText("Mở bảng hoa hồng");
  await expectFitsPhone(page, info);
  await shot(page, info, "pay-commission-hr");
});

test("AC4: HR's export holds the pay sheet only and is audited as pay_report.exported", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  const since = new Date();
  const res = await api(page, baseURL, `${EXPORT_PATH}${monthQuery(month)}`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("spreadsheetml");
  expect(res.headers()["content-disposition"]).toMatch(/luong-hoa-hong-\d{4}-\d{2}_\d{4}-\d{2}-\d{4}-\d{2}-\d{2}\.xlsx/);
  const x = readXlsx(await res.body());
  expect(x.names).toEqual(["Lương giáo viên"]);
  expect(x.text).not.toContain("Hoa hồng");
  expect(x.sheets).toContain("400000");
  const hr = seedUser(SEED.A, "hr");
  expect((await auditEntriesOf(SEED.A, hr.id, "pay_report.exported", since)).length).toBeGreaterThan(0);
  expect(await auditEntriesOf(SEED.A, hr.id, "commission_report.exported", since)).toHaveLength(0);
});

test("AC4: the owner's export has both sheets with the draft amounts apart from the approved ones", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const res = await api(page, baseURL, `${EXPORT_PATH}${monthQuery(month)}`);
  expect(res.status()).toBe(200);
  const x = readXlsx(await res.body());
  expect(x.names).toEqual(["Lương giáo viên", "Hoa hồng"]);
  expect(x.text).toContain(B1.name);
  expect(x.text).toContain(B2.name);
  expect(x.text).toContain("Tạm tính (bản nháp)");
  expect(x.text).toContain("Đã duyệt");
});

test("AC3: a branch manager sees only their own branch, on the page and in the export", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, monthQuery(month)));
  const main = page.locator("main");
  // Charts show the own branch only: no comparison chart, the bars carry the 400.000 of branch 1.
  await expect(page.getByTestId("pc-chart-pay")).toBeVisible();
  await expect(page.getByTestId("pc-chart-pay-branches")).toHaveCount(0);
  await expect(page.getByTestId("pc-kpi-value-pay-draft")).toHaveAttribute("data-vnd", "400000"); // totals: own branch only
  await expect(page.getByTestId("pc-bar-pay-draft-" + month)).toHaveAttribute("style", /--bar:\s*100%/); // the scale is the own branch's figure
  expect(await page.getByTestId("pc-chart-pay").innerHTML()).not.toContain(B2.name);
  await expect(page.getByTestId("pc-kpi-change-pay-draft")).toContainText(/so với kỳ trước|Kỳ trước: 0/);
  await expectChartsFit(page, info, ["pc-chart-pay"]);
  await openTables(page);
  await expect(payRow(page, B1.name).getByTestId("pc-cell-pay-draft")).toContainText(/400\.000/);
  await expect(main).not.toContainText(B2.name);
  await expect(page.getByTestId("pc-unpriced-warning")).toHaveCount(0); // the unpriced line is at branch 2
  await expect(page.getByTestId("pc-unpriced")).toHaveCount(0);
  await expect(page.getByTestId("pc-kpi-pay-unpriced")).toHaveCount(0);
  expect(digits(await page.getByTestId("pc-row-pay").filter({ hasText: "Tổng cộng" }).getByTestId("pc-cell-pay-draft").textContent())).toBe(400000);
  await expectFitsPhone(page, info);
  await shot(page, info, "pay-commission-branch-manager");

  const res = await api(page, baseURL, `${EXPORT_PATH}${monthQuery(month)}`);
  expect(res.status()).toBe(200);
  const x = readXlsx(await res.body());
  expect(x.text).toContain(B1.name);
  expect(x.text).not.toContain(B2.name);
  expect(x.sheets).toContain("400000");
  // Naming the other branch is refused, in the page and in the export.
  expect((await api(page, baseURL, `${EXPORT_PATH}${monthQuery(month)}&branch=${B2.id}`)).status()).toBe(403);
  await page.goto(url(baseURL, `${monthQuery(month)}&branch=${B2.id}`));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("pc-section-pay")).toHaveCount(0);
});

for (const role of ["sales", "teacher"] as const) {
  test(`AC5: ${role} has no menu entry, a refusal page and 403 on the export`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await expect(await navEntry(page, info)).toHaveCount(0);
    await page.goto(url(baseURL, monthQuery(month)));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("pc-section-pay")).toHaveCount(0);
    await expect(page.getByTestId("pc-row-pay")).toHaveCount(0);
    const res = await api(page, baseURL, `${EXPORT_PATH}${monthQuery(month)}`);
    expect(res.status()).toBe(403);
    expect(await res.text()).not.toContain("400000");
  });
}

test("drill-down (#331): a pay bar and the pay card open the payroll list filtered to that month", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, monthQuery(month)));
  await shot(page, info, "pay-commission-links");
  // The card of a single month links to the filtered list; so does the bar.
  await expect(page.getByTestId("pc-kpi-value-pay-draft").locator("a")).toHaveAttribute("href", `/staff/payroll?month=${month}`);
  await page.getByTestId("pc-bar-pay-draft-" + month).click();
  await expect(page).toHaveURL(new RegExp(`/staff/payroll\\?month=${month}$`));
  await expect(page.getByTestId("payroll-month-filter")).toHaveAttribute("data-month", month);
  const rows = page.getByTestId("period-row");
  await expect(rows.first()).toBeVisible();
  // The list holds only periods starting in that month (here the fixture period), far fewer than the whole list.
  await expect(rows).toHaveCount(1);
  await shot(page, info, "payroll-filtered");
  // The filter is removable, and a month without periods says so.
  await page.getByTestId("payroll-month-filter-clear").click();
  await expect(page.getByTestId("payroll-month-filter")).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/payroll?month=1999-01"));
  await expect(page.getByText("Không có kỳ lương nào bắt đầu trong tháng 1/1999")).toBeVisible();
  // A malformed value is ignored (the full list), never an error page.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/payroll?month=zz"));
  await expect(page.getByTestId("payroll-month-filter")).toHaveCount(0);
  await expect(page.getByTestId("period-row").first()).toBeVisible();
});

test("drill-down (#331): a per-branch pay bar is plain text when the caller reads several branches", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, monthQuery(month)));
  const bar = page.getByTestId(`pc-bar-branch-pay-draft-${B1.id}`);
  await expect(bar).toBeVisible();
  await expect(bar).not.toHaveAttribute("href", /.+/); // the payroll list cannot be narrowed to a branch
});

test("AC2: the month range changes the table", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL, monthQuery(month)));
  await openTables(page);
  await expect(payRow(page, B1.name).getByTestId("pc-cell-pay-draft")).toContainText(/400\.000/);
  // Through the form: another month has no draft; the period line follows.
  await page.getByRole("combobox", { name: "Từ tháng" }).selectOption(otherMonth);
  await page.getByRole("combobox", { name: "Đến tháng" }).selectOption(otherMonth);
  await page.getByRole("button", { name: "Xem báo cáo" }).click();
  await expect(page).toHaveURL(new RegExp(`from=${otherMonth}&to=${otherMonth}`));
  await expect(page.getByTestId("pc-period")).toContainText(`${otherMonth.slice(5)}/${otherMonth.slice(0, 4)}`);
  // No pay figures in that month: the empty state replaces the charts and tables of the section.
  await expect(page.getByTestId("pc-row-pay").filter({ hasText: monthText(month) })).toHaveCount(0);
  if ((await page.getByTestId("pc-kpi-value-pay-draft").count()) === 0) await expect(page.getByText("Chưa có số liệu trong khoảng thời gian này")).toBeVisible();
  else await expect(page.getByTestId("pc-kpi-value-pay-draft")).toHaveAttribute("data-vnd", "0");
  // A range covering both months shows the draft again, in the fixture's month only.
  const [a, b] = [month, otherMonth].sort();
  await page.goto(url(baseURL, `?from=${a}&to=${b}`));
  await openTables(page);
  await expect(payRow(page, B1.name).getByTestId("pc-cell-pay-draft")).toContainText(/400\.000/);
  expect(digits(await page.getByTestId("pc-row-pay").filter({ hasText: "Tổng cộng" }).getByTestId("pc-cell-pay-draft").textContent())).toBe(400000);
  await expect(page.getByTestId("pc-kpi-value-pay-draft")).toHaveAttribute("data-vnd", "400000");
});

test("legend: hiding a series is a link that writes hide= and leaves the totals; the last visible series is not a link", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, monthQuery(month)));
  await page.getByTestId("pc-legend-pay-draft").click();
  await expect(page).toHaveURL(/hide=pay-draft/);
  await expect(page.getByTestId("pc-bar-pay-draft-" + month)).toHaveCount(0);
  await expect(page.getByTestId("pc-bar-pay-approved-" + month)).toBeVisible();
  await expect(page.getByTestId("pc-kpi-value-pay-draft")).toHaveAttribute("data-vnd", "400000"); // a view choice: totals unchanged
  expect(await page.getByTestId("pc-legend-pay-approved").evaluate((el) => el.tagName)).toBe("SPAN");
});
