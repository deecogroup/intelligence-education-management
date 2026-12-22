import { mkdirSync } from "node:fs";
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

// Per-person panels of the "Lương và hoa hồng" report (issue #414), on the seeded fake center A at 375 px and 1280 px.
// - Owner: "Lương theo giáo viên" (top 6 plus "Còn lại (N giáo viên)", shared bar scale, provisional as text under the name
//   and in the accessible name, no row link) and "Hoa hồng theo tư vấn viên", both above "Theo chi nhánh"; the folded table
//   lists everyone with a "Tạm tính" column; the view audit has one entry per branch and panel.
// - HR: the pay panel only; no per-person commission anywhere in the HTML or the RSC payload; no commission view audit.
// - Branch manager: only the teachers of their branch.
// - Sales and teachers: refusal, no panel.
// Approved statements cannot be deleted, so the fixtures are drafts (provisional): 8 priced teachers, 6 at branch 1 and 2 at
// branch 2, one statement week of a month 13 to 22 months back (a window other specs do not use), removed afterwards.
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const REPORT_PATH = "/staff/reports/pay-commission";
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const COUNT = 8;

if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

const periodStarts: string[] = [];
const fixtures: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
const names: string[] = [];
let month = "";

const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `${REPORT_PATH}${query}`);
const monthQuery = (m: string) => `?from=${m}&to=${m}`;

test.beforeAll(async ({}, info) => {
  const now = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()) + "T00:00:00Z");
  const first = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 10);
  const [from, to] = isDesktop(info) ? [first(17), first(13)] : [first(22), first(18)];
  const p = await insertFreePayrollPeriod(SEED.A, from, to, 7);
  periodStarts.push(p.startsOn);
  month = p.startsOn.slice(0, 7);
  const base = Date.parse(p.startsOn);
  const day = (d: number) => new Date(base + (d - 1) * 86_400_000).toISOString().slice(0, 10);
  const key = `${info.project.name}${Date.now().toString(36)}`;
  for (let i = 1; i <= COUNT; i++) {
    const atB2 = i > 6;
    const branchId = atB2 ? B2.id : B1.id;
    const fullName = `Giáo Viên Người ${i} ${key} (Mẫu)`;
    const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.ng${i}.${key}@mau-a.example`, fullName, branchId, password: SEED_PASSWORD, isActive: true });
    teachers.push(f);
    names.push(fullName);
    await insertPayRateFixture(SEED.A, { teacherId: f.teacherId, branchId, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
    const code = `NG${isDesktop(info) ? "D" : "P"}${Date.now().toString(36).slice(-4)}${i}`.toUpperCase();
    // Teacher 1 teaches two sessions (400.000), everyone else one (200.000).
    const sessions = [{ startsAt: at(day(2), "09:00"), endsAt: at(day(2), "10:30"), status: "taught" as const }];
    if (i === 1) sessions.push({ startsAt: at(day(4), "09:00"), endsAt: at(day(4), "10:30"), status: "taught" as const });
    fixtures.push(await insertPaySessionsFixture(SEED.A, { code, branchId, courseId: starters.id, teacherId: f.teacherId, startDate: day(1), sessions }));
  }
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

/** GET as the signed-in user (RSC payload with `rsc: 1`): Node cannot resolve *.localhost, so send the center's Host header. */
async function get(page: Page, baseURL: string | undefined, path: string, headers: Record<string, string> = {}): Promise<APIResponse> {
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  return page.request.get(new URL(path, baseURL).toString(), { headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, cookie, ...headers }, maxRedirects: 0 });
}

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);

test("owner: both panels above the branch lists, top 6 plus Còn lại, provisional as text and never in the bar", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, monthQuery(month)));
  const pay = page.getByTestId("pc-people-pay");
  const commission = page.getByTestId("pc-people-commission");
  await expect(pay.getByRole("heading", { level: 2, name: "Lương theo giáo viên" })).toBeVisible();
  await expect(commission.getByRole("heading", { level: 2, name: "Hoa hồng theo tư vấn viên" })).toBeVisible();

  // Top 6, then one summed row for the other two; no row is a link.
  await expect(pay.getByTestId(/^pc-people-pay-row-\d$/)).toHaveCount(6);
  const rest = page.getByTestId("pc-people-pay-rest");
  await expect(rest).toContainText("Còn lại (2 giáo viên)");
  await expect(pay.locator("a[aria-label]")).toHaveCount(0);
  await expect(pay.locator("li a")).toHaveCount(0);
  // Everything is provisional (drafts): the bar is empty, the amount is text under the name and in the accessible name.
  const first = page.getByTestId("pc-people-pay-row-1");
  await expect(first).toContainText(names[0]);
  await expect(first.getByTestId("pc-people-pay-row-1-note")).toContainText(/Tạm tính: 400 nghìn \(chưa duyệt\)/);
  await expect(first).toHaveAttribute("aria-label", /đã duyệt 0\s₫.*Tạm tính 400\.000\s₫, chưa duyệt, không nằm trong thanh/);
  await expect(first.locator("[style*='--bar']")).toHaveAttribute("style", /--bar:0%/);
  await expect(rest).toHaveAttribute("aria-label", /Còn lại \(2 giáo viên\): đã duyệt 0\s₫.*Tạm tính 400\.000\s₫/);

  // Order on the page: people panels, then "Theo chi nhánh".
  const y = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
  expect(await y("pc-people-pay")).toBeLessThan(await y("pc-branches-pay"));
  if (isDesktop(info)) {
    // Side by side at 1280 px; stacked at 375 px.
    expect(Math.abs((await pay.boundingBox())!.y - (await commission.boundingBox())!.y)).toBeLessThan(2);
    expect((await commission.boundingBox())!.x).toBeGreaterThan((await pay.boundingBox())!.x + 300);
  } else {
    expect((await commission.boundingBox())!.y).toBeGreaterThan((await pay.boundingBox())!.y + (await pay.boundingBox())!.height - 2);
    await noOverflow(page);
    for (const id of ["pc-people-pay", "pc-people-commission"]) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
  }
  await shot(page, info, "people-owner");

  // "Xem tất cả" opens the folded table with all 8 people and the Tạm tính column; no row links.
  await expect(page.getByTestId("pc-people-pay-table")).toBeHidden();
  await page.getByTestId("pc-people-pay-all").click();
  await expect(page).toHaveURL(/table=1#pc-people-pay-table/);
  const table = page.getByTestId("pc-people-pay-table");
  await expect(table).toBeVisible();
  await expect(table.getByTestId("pc-people-pay-trow")).toHaveCount(COUNT);
  await expect(table.getByTestId("pc-people-pay-cell-provisional").first()).toContainText("Tạm tính");
  await expect(table.getByTestId("pc-people-pay-cell-provisional").first()).toContainText("400.000");
  await expect(table.getByTestId("pc-people-pay-total-approved")).toContainText("0");
  await expect(table.locator("a")).toHaveCount(0);
  for (const n of names) await expect(table).toContainText(n);
  if (!isDesktop(info)) await noOverflow(page);
  await shot(page, info, "people-owner-table");
});

test("owner: no person or user id in the page or its RSC payload; the view is audited once per branch and panel", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const since = new Date();
  const res = await get(page, baseURL, `${REPORT_PATH}${monthQuery(month)}`);
  expect(res.status()).toBe(200);
  const html = await res.text();
  for (const t of teachers) {
    expect(html).not.toContain(t.teacherId);
    expect(html).not.toContain(t.userId);
  }
  const rsc = await (await get(page, baseURL, `${REPORT_PATH}${monthQuery(month)}`, { rsc: "1" })).text();
  for (const t of teachers) {
    expect(rsc).not.toContain(t.teacherId);
    expect(rsc).not.toContain(t.userId);
  }
  expect(html).toContain(names[0]);
  const owner = seedUser(SEED.A, "owner");
  const pay = await auditEntriesOf(SEED.A, owner.id, "pay_report.people_viewed", since);
  const com = await auditEntriesOf(SEED.A, owner.id, "commission_report.people_viewed", since);
  expect(pay.length).toBeGreaterThanOrEqual(1);
  expect(com.length).toBeGreaterThanOrEqual(1);
  expect(new Set(pay.map((e) => e.branch_id))).toEqual(new Set([B1.id, B2.id]));
  const text = JSON.stringify([...pay, ...com].map((e) => e.data));
  for (const n of names) expect(text).not.toContain(n);
  expect(text).not.toMatch(/amount|vnd/i);
  expect(pay[0].data).toMatchObject({ month, toMonth: month, rows: COUNT, branchCount: 2 });
});

test("HR: pay panel only; no commission per person in the HTML or the RSC payload; no commission view audit", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  const since = new Date();
  await page.goto(url(baseURL, monthQuery(month)));
  await expect(page.getByTestId("pc-people-pay")).toBeVisible();
  await expect(page.getByTestId("pc-people-pay-row-1")).toContainText(names[0]);
  await expect(page.getByTestId("pc-people-commission")).toHaveCount(0);
  const html = await page.content();
  for (const needle of ["pc-people-commission", "Hoa hồng theo tư vấn viên", "tư vấn viên)"]) expect(html, needle).not.toContain(needle);
  const rsc = await (await get(page, baseURL, `${REPORT_PATH}${monthQuery(month)}`, { rsc: "1" })).text();
  for (const needle of ["pc-people-commission", "Hoa hồng theo tư vấn viên", "tư vấn viên)"]) expect(rsc, needle).not.toContain(needle);
  for (const t of teachers) {
    expect(html).not.toContain(t.teacherId);
    expect(rsc).not.toContain(t.teacherId);
  }
  await page.getByTestId("pc-people-pay-all").click();
  await expect(page.getByTestId("pc-people-pay-table")).toBeVisible();
  await expect(page.getByTestId("pc-people-commission-table")).toHaveCount(0);
  if (!isDesktop(info)) await noOverflow(page);
  await shot(page, info, "people-hr");
  const hr = seedUser(SEED.A, "hr");
  expect((await auditEntriesOf(SEED.A, hr.id, "pay_report.people_viewed", since)).length).toBeGreaterThan(0);
  expect(await auditEntriesOf(SEED.A, hr.id, "commission_report.people_viewed", since)).toHaveLength(0);
});

test("branch manager: only the teachers of their branch, audited for their branch only", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const since = new Date();
  await page.goto(url(baseURL, monthQuery(month)));
  const pay = page.getByTestId("pc-people-pay");
  await expect(pay).toBeVisible();
  // 6 teachers at branch 1: all listed (7 or fewer), no Còn lại row, no "Xem tất cả".
  await expect(pay.getByTestId(/^pc-people-pay-row-\d$/)).toHaveCount(6);
  await expect(page.getByTestId("pc-people-pay-rest")).toHaveCount(0);
  await expect(page.getByTestId("pc-people-pay-all")).toHaveCount(0);
  for (const n of names.slice(6)) await expect(page.locator("main")).not.toContainText(n);
  for (const n of names.slice(0, 6)) await expect(pay).toContainText(n);
  await page.goto(url(baseURL, `${monthQuery(month)}&table=1`));
  await expect(page.getByTestId("pc-people-pay-trow").filter({ hasText: "Giáo Viên Người" })).toHaveCount(6);
  if (!isDesktop(info)) await noOverflow(page);
  await shot(page, info, "people-branch-manager");
  const manager = seedUser(SEED.A, "branch_manager");
  const entries = await auditEntriesOf(SEED.A, manager.id, "pay_report.people_viewed", since);
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.every((e) => manager.branchIds.includes(e.branch_id as string))).toBe(true);
  // Naming the other branch is still refused.
  await page.goto(url(baseURL, `${monthQuery(month)}&branch=${B2.id}`));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("pc-people-pay")).toHaveCount(0);
});

for (const role of ["sales", "teacher"] as const) {
  test(`${role}: refusal page, no person-level figure`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, monthQuery(month)));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("pc-people-pay")).toHaveCount(0);
    await expect(page.getByTestId("pc-people-commission")).toHaveCount(0);
    expect(await page.content()).not.toContain(names[0]);
  });
}
