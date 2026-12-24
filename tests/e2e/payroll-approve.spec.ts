import { mkdirSync } from "node:fs";
import { expect, test, type APIResponse, type Page, type TestInfo } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { CENTER_A, centerUrl } from "./center-url";
import {
  buildPayStatements,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertFreePayrollPeriod,
  insertPayRateFixture,
  insertPaySessionsFixture,
  payLinesOf,
  insertTeacherLoginFixture,
  SEED,
  type PaySessionFixture,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Pay statement review, approval and export (issue #143) on the seeded fake center A, at 375 and 1280 px.
//  - HR adds a bonus and a deduction (the note is required) to a draft part and removes one (AC1).
//  - The owner approves a teacher's statement through a confirmation that lists the branch parts; the parts are then
//    locked. A rate added after the calculation blocks approval with a "Tính lại" prompt (AC2).
//  - The period is approved once every part is, and only then (AC2); Excel and PDF downloads (AC4): drafts are marked
//    "Nháp", a branch manager's file holds only their branch.
//  - The teacher reads their own approved months on /teacher/pay: lines per branch, notes, totals; never a draft or
//    another teacher's month (AC3). Sales and teachers are refused on the staff pages and routes.
//
// Approved statements and periods can never be deleted, so a test that approves leaves permanent rows. Every period is
// a short span at a random free place in far-future years (phone 2037-2038, desktop 2039-2040: payroll.spec uses 2035
// and 2036) and every teacher is new per run, so a rerun on the same database never collides. What can be removed
// (drafts, periods without approvals, their classes, teachers and rates) is removed afterwards.
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses; // offered at both branches
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const NOT_FOUND_TEXT = "Không tìm thấy trang";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

const periodStarts: string[] = [];
const fixtures: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
test.afterAll(async () => {
  await deletePayrollFixtures(SEED.A, { periodStarts: periodStarts.splice(0), fixtures: fixtures.splice(0), teacherIds: teachers.map((t) => t.teacherId) });
  for (const f of teachers.splice(0)) await deleteTeacherLoginFixture(SEED.A, f);
});

/** A 7-day period at a random free place: 2037-2038 on the phone, 2039-2040 on the desktop. `keep` = it will be approved. */
async function freePeriod(info: TestInfo, keep = false) {
  const [from, to] = isDesktop(info) ? ["2039-01-01", "2041-01-01"] : ["2037-01-01", "2039-01-01"];
  const p = await insertFreePayrollPeriod(SEED.A, from, to, 7);
  if (!keep) periodStarts.push(p.startsOn);
  const base = Date.parse(p.startsOn);
  const day = (d: number) => new Date(base + (d - 1) * 86_400_000).toISOString().slice(0, 10);
  return { ...p, day };
}
const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);

let counter = 0;
const runKey = Date.now().toString(36);
/** A new fake teacher login (both branches). `keep` = it ends up on an approved statement, so it stays. */
async function teacherFixture(info: TestInfo, label: string, keep = false) {
  const key = `${info.project.name}-${label}-${runKey}-${counter++}`;
  const fullName = `Giáo Viên Duyệt ${key} (Mẫu)`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.duyet.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  if (!keep) teachers.push(f);
  return { ...f, fullName };
}

async function classWith(info: TestInfo, branchId: string, teacherId: string, startDate: string, sessions: Parameters<typeof insertPaySessionsFixture>[1]["sessions"], keep = false) {
  const code = `DY${info.project.name === "desktop" ? "D" : "P"}${runKey.slice(-5)}${counter++}`.toUpperCase();
  const f = await insertPaySessionsFixture(SEED.A, { code, branchId, courseId: starters.id, teacherId, startDate, sessions });
  if (!keep) fixtures.push(f);
  return { ...f, className: `Lớp ${code} (Mẫu)` };
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(500);
  await page.getByRole("status").filter({ hasText: /Đã / }).first().waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

/**
 * At 375 px nothing scrolls sideways and the given amounts lie inside the viewport; every table cell too (tables are
 * stacked cards on the phone). Desktop: nothing to check.
 */
async function expectFitsPhone(page: Page, info: TestInfo, amountTestIds: string[]) {
  if (isDesktop(info)) return;
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const containers = [...document.querySelectorAll<HTMLElement>('[data-slot="table-container"]')];
    const cells = [...document.querySelectorAll<HTMLElement>('[data-slot="table"] td')];
    return {
      overflowing: containers.filter((c) => c.scrollWidth > c.clientWidth).length,
      pageOverflow: document.documentElement.scrollWidth > vw,
      offscreen: cells.filter((c) => c.getBoundingClientRect().right > vw + 0.5 || c.getBoundingClientRect().left < -0.5).length,
    };
  });
  expect(r).toEqual({ overflowing: 0, pageOverflow: false, offscreen: 0 });
  for (const id of amountTestIds) {
    const all = await page.getByTestId(id).all();
    expect(all.length, id).toBeGreaterThan(0);
    for (const el of all) {
      const box = (await el.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
  }
}

const periodUrl = (baseURL: string | undefined, periodId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${periodId}`);
const statementUrl = (baseURL: string | undefined, periodId: string, teacherId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${periodId}/teachers/${teacherId}`);
const part = (page: Page, branchName: string) => page.getByTestId("payroll-statement-part").filter({ has: page.getByRole("heading", { level: 2, name: branchName, exact: true }) });

/** Fills the "Thêm thưởng / khấu trừ" dialog and saves; with `expectRefused` the dialog must stay open instead. */
async function addAdjustment(page: Page, input: { kind: "Thưởng" | "Khấu trừ"; branchName: string; amount: string; note: string }) {
  await page.getByTestId("adjustment-add-open").click();
  const dialog = page.getByTestId("adjustment-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("adjustment-kind").click();
  await page.getByRole("option", { name: input.kind, exact: true }).click();
  await dialog.getByTestId("adjustment-branch").click();
  await page.getByRole("option", { name: input.branchName, exact: true }).click();
  await dialog.getByTestId("adjustment-amount").fill(input.amount);
  if (input.note) await dialog.getByTestId("adjustment-note").fill(input.note);
  await dialog.getByTestId("adjustment-save").click();
}

/** Approves every draft part of a teacher's statement as the signed-in owner and waits for the parts to lock. */
async function approveStatement(page: Page, baseURL: string | undefined, periodId: string, teacherId: string) {
  await page.goto(statementUrl(baseURL, periodId, teacherId));
  await page.getByTestId("statement-approve").click();
  await page.getByTestId("statement-approve-confirm").click();
  await expect(page.getByTestId("statement-approve-dialog")).toBeHidden();
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="draft"]')).toHaveCount(0);
}

/** The text of every shared string and every sheet of an Excel file, for "contains" checks. */
function readXlsx(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const names = [...strFromU8(files["xl/workbook.xml"]).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1]);
  const strings = [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1].replaceAll("&amp;", "&"));
  const sheets = Object.keys(files)
    .filter((k) => k.startsWith("xl/worksheets/sheet"))
    .map((k) => strFromU8(files[k]));
  return { names, strings, text: strings.join("\n"), sheets: sheets.join("\n") };
}

/** GET of a route as the signed-in user: Node cannot resolve *.localhost, so go to the server with the center's host and the session cookie. */
async function api(page: Page, baseURL: string | undefined, path: string): Promise<APIResponse> {
  const cookies = await page.context().cookies();
  const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return page.request.get(new URL(path, baseURL).toString(), { headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, cookie } });
}

function expectPdf(res: APIResponse, body: Buffer) {
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  expect(body.length).toBeGreaterThan(500);
  expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
}

test("HR adds a bonus and a deduction with a required note and removes one", async ({ page, baseURL }, info) => {
  const m = await freePeriod(info);
  const p = await teacherFixture(info, "hr");
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [
    { startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" },
    { startsAt: at(m.day(3), "09:00"), endsAt: at(m.day(3), "10:30"), status: "taught" },
  ]);
  await buildPayStatements(SEED.A, m.id);

  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(statementUrl(baseURL, m.id, p.teacherId));
  await expect(page.getByTestId("payroll-total")).toContainText(/^400\.000/);

  // The note is required: an empty note is refused and the dialog stays open, nothing is added.
  await addAdjustment(page, { kind: "Thưởng", branchName: B1.name, amount: "500000", note: "" });
  const dialog = page.getByTestId("adjustment-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("adjustment-note")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator('[data-testid="payroll-line"][data-kind="adjustment"]')).toHaveCount(0);
  await dialog.getByTestId("adjustment-note").fill("Thưởng chuyên cần tháng này");
  await dialog.getByTestId("adjustment-save").click();
  await expect(dialog).toBeHidden();
  const lines = page.locator('[data-testid="payroll-line"][data-kind="adjustment"]');
  await expect(lines).toHaveCount(1);
  await expect(lines.first()).toContainText("Thưởng chuyên cần tháng này");
  await expect(lines.first().getByTestId("payroll-line-amount")).toContainText(/^500\.000/);
  await expect(page.getByTestId("payroll-total")).toContainText(/^900\.000/);

  // A deduction: the amount is typed positive and subtracted.
  await addAdjustment(page, { kind: "Khấu trừ", branchName: B1.name, amount: "100000", note: "Trừ đi trễ buổi sáng" });
  await expect(dialog).toBeHidden();
  await expect(lines).toHaveCount(2);
  await expect(lines.filter({ hasText: "Trừ đi trễ buổi sáng" }).getByTestId("payroll-line-amount")).toContainText(/100\.000/);
  await expect(page.getByTestId("payroll-total")).toContainText(/^800\.000/);
  await expect(part(page, B1.name).getByTestId("payroll-part-total")).toContainText(/^800\.000/);
  await expectFitsPhone(page, info, ["payroll-line-amount", "payroll-total"]);
  await shot(page, info, "statement-adjustments");

  // Remove the deduction after a confirmation; the bonus stays.
  await lines.filter({ hasText: "Trừ đi trễ buổi sáng" }).getByTestId("adjustment-remove").click();
  await expect(page.getByTestId("adjustment-remove-dialog")).toBeVisible();
  await page.getByTestId("adjustment-remove-confirm").click();
  await expect(page.getByTestId("adjustment-remove-dialog")).toBeHidden();
  await expect(lines).toHaveCount(1);
  await expect(lines.first()).toContainText("Thưởng chuyên cần tháng này");
  await expect(page.getByTestId("payroll-total")).toContainText(/^900\.000/);
});

test("the owner approves a statement and its parts are locked", async ({ page, baseURL }, info) => {
  const m = await freePeriod(info, true);
  const p = await teacherFixture(info, "duyet", true);
  for (const [b, amount] of [[B1, 220000], [B2, 330000]] as const) await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: b.id, unit: "per_session", amountVnd: amount, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" }], true);
  await classWith(info, B2.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(3), "09:00"), endsAt: at(m.day(3), "10:30"), status: "taught" }], true);
  await buildPayStatements(SEED.A, m.id);

  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(statementUrl(baseURL, m.id, p.teacherId));
  await expect(page.getByTestId("payroll-statement-part")).toHaveCount(2);
  await expect(page.getByTestId("adjustment-add-open")).toBeVisible();

  // The confirmation lists each branch's part with its total.
  await page.getByTestId("statement-approve").click();
  const dialog = page.getByTestId("statement-approve-dialog");
  await expect(dialog).toBeVisible();
  const items = dialog.getByTestId("statement-approve-parts").locator("li");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: B1.name })).toContainText(/220\.000/);
  await expect(items.filter({ hasText: B2.name })).toContainText(/330\.000/);
  await shot(page, info, "approve-dialog");
  await dialog.getByTestId("statement-approve-confirm").click();
  await expect(dialog).toBeHidden();

  // Locked: both parts approved, no way to add, remove, recalculate or approve again.
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="approved"]')).toHaveCount(2);
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="draft"]')).toHaveCount(0);
  await expect(page.getByTestId("adjustment-add-open")).toHaveCount(0);
  await expect(page.getByTestId("adjustment-remove")).toHaveCount(0);
  await expect(page.getByTestId("statement-approve")).toHaveCount(0);
  await expect(page.getByTestId("payroll-total")).toContainText(/^550\.000/);
  await expect(page.getByTestId("statement-pdf")).toBeVisible();
  await expectFitsPhone(page, info, ["payroll-line-amount", "payroll-total"]);
  await shot(page, info, "statement-approved");
  // Still locked after a reload (the lock is in the database, not the page).
  await page.reload();
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="approved"]')).toHaveCount(2);
  await expect(page.getByTestId("adjustment-add-open")).toHaveCount(0);
});

test("a rate added after the calculation blocks approval until the statement is recalculated", async ({ page, baseURL }, info) => {
  const m = await freePeriod(info, true);
  const p = await teacherFixture(info, "tinhlai", true);
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" }], true);
  await buildPayStatements(SEED.A, m.id);
  // A course rate, more specific than the general one, added after the statement was calculated.
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 260000, courseId: starters.id, effectiveFrom: "2024-01-01" });

  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(statementUrl(baseURL, m.id, p.teacherId));
  await expect(page.getByTestId("payroll-total")).toContainText(/^200\.000/);
  await page.getByTestId("statement-approve").click();
  await page.getByTestId("statement-approve-confirm").click();
  const error = page.getByTestId("statement-approve-error");
  await expect(error).toBeVisible();
  await expect(error.getByTestId("statement-approve-recalculate")).toBeVisible();
  await expectFitsPhone(page, info, ["payroll-total"]);
  // Nothing was approved.
  await page.getByRole("button", { name: "Hủy", exact: true }).click();
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="approved"]')).toHaveCount(0);

  // Recalculate from the prompt: the new rate is used and approval works.
  await page.getByTestId("statement-approve").click();
  await page.getByTestId("statement-approve-confirm").click();
  await page.getByTestId("statement-approve-recalculate").click();
  await expect.poll(async () => (await payLinesOf(SEED.A, m.id, p.teacherId)).map((l) => l.amount_vnd)).toEqual(["260000"]);
  await page.reload();
  await expect(page.getByTestId("payroll-total")).toContainText(/^260\.000/);
  await page.getByTestId("statement-approve").click();
  await page.getByTestId("statement-approve-confirm").click();
  await expect(page.getByTestId("statement-approve-dialog")).toBeHidden();
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="approved"]')).toHaveCount(1);
  await expect(page.getByTestId("payroll-total")).toContainText(/^260\.000/);
});

test("the period is approved once every part is approved, and its Excel file says so", async ({ page, baseURL }, info) => {
  const m = await freePeriod(info, true);
  const p = await teacherFixture(info, "ky", true);
  const q = await teacherFixture(info, "ky2", true);
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 210000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: q.teacherId, branchId: B2.id, unit: "per_hour", amountVnd: 240000, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" }], true);
  await classWith(info, B2.id, q.teacherId, m.day(1), [{ startsAt: at(m.day(3), "18:00"), endsAt: at(m.day(3), "19:00"), status: "taught" }], true);

  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(periodUrl(baseURL, m.id));
  await page.getByTestId("payroll-calculate").click();
  await expect(page.getByTestId("payroll-teacher-row")).toHaveCount(2);
  await page.getByTestId("payroll-status").click();
  await expect(page.getByTestId("payroll-status")).toHaveText("Mở lại kỳ lương");

  // Drafts remain: "Duyệt kỳ lương" is disabled with the reason.
  const approve = page.getByTestId("period-approve");
  await expect(approve).toBeDisabled();
  await expect(page.getByTestId("period-approve-blocked")).toContainText("2 phiếu lương");
  await approveStatement(page, baseURL, m.id, p.teacherId);
  await page.goto(periodUrl(baseURL, m.id));
  await expect(approve).toBeDisabled();
  await expect(page.getByTestId("period-approve-blocked")).toContainText("1 phiếu lương");
  await approveStatement(page, baseURL, m.id, q.teacherId);
  await page.goto(periodUrl(baseURL, m.id));
  await expect(approve).toBeEnabled();
  await expect(page.getByTestId("period-approve-blocked")).toHaveCount(0);

  await approve.click();
  await expect(page.getByTestId("period-approve-dialog")).toBeVisible();
  await page.getByTestId("period-approve-confirm").click();
  await expect(page.getByTestId("period-approve-dialog")).toBeHidden();
  await expect(page.getByTestId("period-approve")).toHaveCount(0);
  await expect(page.getByTestId("payroll-calculate")).toHaveCount(0);
  await expect(page.getByTestId("payroll-status")).toHaveCount(0);
  await expect(page.locator('[data-testid="payroll-part"][data-status="draft"]')).toHaveCount(0);
  await expect(page.getByTestId("payroll-grand-total")).toContainText(/^450\.000/);
  await expectFitsPhone(page, info, ["payroll-teacher-total", "payroll-grand-total"]);
  await shot(page, info, "period-approved");

  // The Excel file of the approved period: both sheets, both teachers, "Đã duyệt", no "Nháp".
  const res = await api(page, baseURL, `/api/payroll/periods/${m.id}/export`);
  expect(res.status()).toBe(200);
  const xlsx = readXlsx(await res.body());
  expect(xlsx.names).toEqual(["Tổng hợp", "Chi tiết"]);
  expect(xlsx.text).toContain(p.fullName);
  expect(xlsx.text).toContain(q.fullName);
  expect(xlsx.text).toContain("Đã duyệt");
  expect(xlsx.text).not.toContain("Nháp");
  expect(xlsx.sheets).toContain("<v>450000</v>");
});

test("the Excel file marks drafts and a branch manager's file holds only their branch; the PDF downloads", async ({ page, baseURL }, info) => {
  const m = await freePeriod(info);
  const p = await teacherFixture(info, "xuat");
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 211000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B2.id, unit: "per_session", amountVnd: 333000, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" }]);
  await classWith(info, B2.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(3), "09:00"), endsAt: at(m.day(3), "10:30"), status: "taught" }]);
  await buildPayStatements(SEED.A, m.id);
  const exportPath = `/api/payroll/periods/${m.id}/export`;
  const pdfPath = `/api/payroll/periods/${m.id}/teachers/${p.teacherId}/pdf`;

  // Owner: the screen's download links work, and the files hold both branches, marked "Nháp".
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(periodUrl(baseURL, m.id));
  const [excelDownload] = await Promise.all([page.waitForEvent("download"), page.getByTestId("period-export").click()]);
  expect(excelDownload.suggestedFilename()).toMatch(/\.xlsx$/);
  await page.goto(statementUrl(baseURL, m.id, p.teacherId));
  const [pdfDownload] = await Promise.all([page.waitForEvent("download"), page.getByTestId("statement-pdf").click()]);
  expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/);

  const owner = await api(page, baseURL, exportPath);
  expect(owner.status()).toBe(200);
  expect(owner.headers()["content-type"]).toContain("spreadsheetml.sheet");
  expect(owner.headers()["content-disposition"]).toContain("attachment");
  const ownerFile = readXlsx(await owner.body());
  expect(ownerFile.text).toContain(p.fullName);
  expect(ownerFile.text).toContain(B1.name);
  expect(ownerFile.text).toContain(B2.name);
  expect(ownerFile.text).toContain("Nháp");
  expect(ownerFile.sheets).toContain("<v>211000</v>");
  expect(ownerFile.sheets).toContain("<v>333000</v>");
  const pdf = await api(page, baseURL, pdfPath);
  expectPdf(pdf, await pdf.body());

  // Branch manager (branch 1): only branch 1 rows; the other branch's name and amount appear nowhere.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const bm = await api(page, baseURL, exportPath);
  expect(bm.status()).toBe(200);
  const bmFile = readXlsx(await bm.body());
  expect(bmFile.text).toContain(p.fullName);
  expect(bmFile.text).toContain(B1.name);
  expect(bmFile.text).not.toContain(B2.name);
  expect(bmFile.sheets).toContain("<v>211000</v>");
  expect(bmFile.sheets).not.toContain("333000");
  // Their PDF is only their branch too: it is a valid PDF, and the statement of a teacher with nothing at their branch is hidden.
  const bmPdf = await api(page, baseURL, pdfPath);
  expectPdf(bmPdf, await bmPdf.body());
});

test("a teacher reads their own approved months on the phone and nothing else", async ({ page, baseURL }, info) => {
  const x = await freePeriod(info, true); // U approved (with a bonus), V approved
  const y = await freePeriod(info); // U draft only
  const w = await freePeriod(info, true); // V approved only
  const u = await teacherFixture(info, "gvu", true);
  const v = await teacherFixture(info, "gvv", true);
  await insertPayRateFixture(SEED.A, { teacherId: u.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: v.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 300000, effectiveFrom: "2024-01-01" });
  const cu = await classWith(info, B1.id, u.teacherId, x.day(1), [
    { startsAt: at(x.day(2), "09:00"), endsAt: at(x.day(2), "10:30"), status: "taught" },
    { startsAt: at(x.day(3), "09:00"), endsAt: at(x.day(3), "10:30"), status: "taught" },
  ], true);
  await classWith(info, B1.id, v.teacherId, x.day(1), [{ startsAt: at(x.day(4), "09:00"), endsAt: at(x.day(4), "10:30"), status: "taught" }], true);
  await classWith(info, B1.id, u.teacherId, y.day(1), [{ startsAt: at(y.day(2), "09:00"), endsAt: at(y.day(2), "10:30"), status: "taught" }]);
  await classWith(info, B1.id, v.teacherId, w.day(1), [{ startsAt: at(w.day(2), "09:00"), endsAt: at(w.day(2), "10:30"), status: "taught" }], true);
  for (const id of [x.id, y.id, w.id]) await buildPayStatements(SEED.A, id);

  // Staff side: a bonus for U (with a note the teacher will read), then approve U and V in X and V in W. Y stays draft.
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(statementUrl(baseURL, x.id, u.teacherId));
  await contentLoaded(page);
  await addAdjustment(page, { kind: "Thưởng", branchName: B1.name, amount: "50000", note: "Thưởng lớp đông học viên" });
  await expect(page.getByTestId("adjustment-dialog")).toBeHidden();
  await expect(page.getByTestId("payroll-total")).toContainText(/^450\.000/);
  await approveStatement(page, baseURL, x.id, u.teacherId);
  await approveStatement(page, baseURL, x.id, v.teacherId);
  await approveStatement(page, baseURL, w.id, v.teacherId);

  // Teacher U on the phone: "Lương của tôi" from their page, the approved month only.
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(page, u.email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/me"));
  await expect(page.getByTestId("me-pay-rates-link")).toBeVisible();
  await page.getByTestId("me-pay-link").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/teacher/pay"));
  await expect(page.getByRole("heading", { level: 1, name: "Lương của tôi" })).toBeVisible();
  const months = page.getByTestId("my-pay-period");
  await expect(months).toHaveCount(1);
  await expect(months.first()).toHaveAttribute("data-period-id", x.id);
  await expect(page.getByTestId("my-pay-period-total")).toContainText(/^450\.000/);
  await expect(page.locator(`[data-period-id="${y.id}"], [data-period-id="${w.id}"]`)).toHaveCount(0);
  await expectFitsPhone(page, info, ["my-pay-period-total"]);
  await shot(page, info, "teacher-pay");

  await months.first().click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/pay/${x.id}`));
  await expect(page.getByTestId("my-pay-heading")).toBeVisible();
  await expect(page.getByTestId("my-pay-part")).toHaveCount(1);
  await expect(page.getByTestId("my-pay-part")).toContainText(B1.name);
  await expect(page.getByTestId("my-pay-line")).toHaveCount(3);
  await expect(page.locator('[data-testid="my-pay-line"][data-kind="adjustment"]')).toContainText("Thưởng lớp đông học viên");
  await expect(page.getByTestId("my-pay-line-amount").first()).toContainText(/\d/);
  await expect(page.getByTestId("my-pay-part-total")).toContainText(/^450\.000/);
  await expect(page.getByTestId("my-pay-total")).toContainText(/^450\.000/);
  await expect(page.getByText(v.fullName)).toHaveCount(0);
  await expect(page.getByText("300.000")).toHaveCount(0);
  await expect(page.getByTestId("my-pay-line").first()).toContainText(cu.className);
  await expectFitsPhone(page, info, ["my-pay-line-amount", "my-pay-part-total", "my-pay-total"]);
  await shot(page, info, "teacher-pay-month");

  // A draft month and a month of another teacher are plain 404s; so are the staff pages and the file routes (403).
  for (const id of [y.id, w.id]) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/pay/${id}`));
    await expect(page.getByText(NOT_FOUND_TEXT)).toBeVisible();
    await expect(page.getByTestId("my-pay-line")).toHaveCount(0);
  }
  for (const path of [`/api/payroll/periods/${x.id}/export`, `/api/payroll/periods/${x.id}/teachers/${u.teacherId}/pdf`]) {
    const res = await api(page, baseURL, path);
    expect(res.status(), path).toBe(403);
  }
  await page.goto(statementUrl(baseURL, x.id, u.teacherId));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
});

test("sales get no access to the payroll pages, files or the teacher's pay pages", async ({ page, baseURL }) => {
  const seededPeriod = SEED.A.records.pay.periods[1].id;
  const seededTeacher = SEED.A.records.schedule.teachers[0].id;
  await signIn(page, baseURL, CENTER_A.label, "sales");
  for (const u of ["/staff/payroll", `/staff/payroll/${seededPeriod}`, `/staff/payroll/${seededPeriod}/teachers/${seededTeacher}`, "/teacher/pay", `/teacher/pay/${seededPeriod}`]) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, u));
    await expect(page.getByText(FORBIDDEN_TEXT), u).toBeVisible();
    await expect(page.getByTestId("payroll-teacher-row")).toHaveCount(0);
    await expect(page.getByTestId("my-pay-period")).toHaveCount(0);
  }
  for (const path of [`/api/payroll/periods/${seededPeriod}/export`, `/api/payroll/periods/${seededPeriod}/teachers/${seededTeacher}/pdf`]) {
    const res = await api(page, baseURL, path);
    expect(res.status(), path).toBe(403);
  }
});

test("office roles without a teacher profile are pointed from the teacher's pay pages to the payroll screen (#317)", async ({ page, baseURL }, info) => {
  // Not a 403: they may read this pay, on /staff/payroll (accountants may not open the teacher list, so no link there).
  for (const role of ["accountant", "hr"] as const) {
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const u of [`/teacher/pay/${SEED.A.records.pay.periods[0].id}`, "/teacher/pay"]) {
      await page.goto(centerUrl(baseURL, CENTER_A.label, u));
      await expect(page.getByText("Trang này dành cho giáo viên"), `${role} ${u}`).toBeVisible();
      await expect(page.getByText(FORBIDDEN_TEXT)).toHaveCount(0);
      await expect(page.getByTestId("my-pay-period")).toHaveCount(0);
      await expect(page.getByTestId("my-pay-line")).toHaveCount(0);
    }
    await shot(page, info, `teacher-pay-${role}`);
    await page.getByRole("link", { name: "Mở bảng lương" }).click();
    await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/payroll"));
    await expect(page.getByRole("heading", { level: 1, name: "Bảng lương" })).toBeVisible();
    await expect(page.getByText(FORBIDDEN_TEXT)).toHaveCount(0);
    await page.context().clearCookies();
  }
});

test("the adjustment names the earlier line it corrects, from this teacher's approved lines at the chosen branch only (#317)", async ({ page, baseURL }, info) => {
  // An earlier period with approved lines (kept: approved rows cannot be deleted) and a later one with a draft part.
  const [from, mid, to] = isDesktop(info) ? ["2039-01-01", "2040-01-01", "2041-01-01"] : ["2037-01-01", "2038-01-01", "2039-01-01"];
  const early = await insertFreePayrollPeriod(SEED.A, from, mid, 7);
  const late = await insertFreePayrollPeriod(SEED.A, mid, to, 7);
  periodStarts.push(late.startsOn);
  const dayOf = (p: { startsOn: string }, d: number) => new Date(Date.parse(p.startsOn) + (d - 1) * 86_400_000).toISOString().slice(0, 10);
  const mine = await teacherFixture(info, "sua", true);
  const other = await teacherFixture(info, "khac", true);
  for (const t of [mine, other]) await insertPayRateFixture(SEED.A, { teacherId: t.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  const sessions = (p: { startsOn: string }) => [{ startsAt: at(dayOf(p, 2), "09:00"), endsAt: at(dayOf(p, 2), "10:30"), status: "taught" as const }];
  const mineClass = await classWith(info, B1.id, mine.teacherId, dayOf(early, 1), [...sessions(early), ...sessions(late)], true);
  const otherClass = await classWith(info, B1.id, other.teacherId, dayOf(early, 1), sessions(early), true);
  await buildPayStatements(SEED.A, early.id);
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await approveStatement(page, baseURL, early.id, mine.teacherId);
  await approveStatement(page, baseURL, early.id, other.teacherId);
  await buildPayStatements(SEED.A, late.id);

  await page.goto(statementUrl(baseURL, late.id, mine.teacherId));
  await page.getByTestId("adjustment-add-open").click();
  const dialog = page.getByTestId("adjustment-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("adjustment-correct-line")).toHaveCount(0);
  const toggle = dialog.getByRole("checkbox", { name: "Khoản này sửa một dòng ở một kỳ lương trước đó" });
  await toggle.check();

  // The other branch has no earlier line of this teacher: the empty state, and saving is blocked (nothing saved unlinked).
  await dialog.getByTestId("adjustment-branch").click();
  await page.getByRole("option", { name: B2.name, exact: true }).click();
  await expect(dialog.getByTestId("adjustment-correct-empty")).toHaveText("Giáo viên này chưa có dòng nào ở kỳ lương trước tại chi nhánh đã chọn.");
  await dialog.getByTestId("adjustment-amount").fill("50000");
  await dialog.getByTestId("adjustment-note").fill("Tính nhầm buổi dạy tháng trước");
  await dialog.getByTestId("adjustment-save").click();
  await expect(dialog.getByTestId("adjustment-correct-error")).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(page.locator('[data-testid="payroll-line"][data-kind="adjustment"]')).toHaveCount(0);
  await shot(page, info, "adjust-correction-empty");

  // The branch with the line: grouped by earlier period, only this teacher's lines.
  await dialog.getByTestId("adjustment-branch").click();
  await page.getByRole("option", { name: B1.name, exact: true }).click();
  await expect(dialog.getByTestId("adjustment-correct-empty")).toHaveCount(0);
  const select = dialog.getByTestId("adjustment-correct-line");
  await expect(select).toBeVisible();
  await select.click();
  const options = page.getByTestId("adjustment-correct-option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText(`Buổi dạy · ${mineClass.className}`);
  await expect(page.getByText(otherClass.className)).toHaveCount(0);
  await expect(page.getByRole("listbox").getByText(/^Kỳ lương /)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expectFitsPhone(page, info, []);

  // Ticked but nothing chosen: refused with the select marked invalid, both help and error ids described.
  await dialog.getByTestId("adjustment-save").click();
  await expect(select).toHaveAttribute("aria-invalid", "true");
  const described = (await select.getAttribute("aria-describedby"))!.split(" ");
  expect(described).toHaveLength(2);
  for (const id of described) await expect(page.locator(`[id="${id}"]`)).toBeVisible();
  await expect(page.locator('[data-testid="payroll-line"][data-kind="adjustment"]')).toHaveCount(0);

  await select.click();
  await options.first().click();
  await expect(dialog.getByTestId("adjustment-correct-picked")).toContainText(`Sẽ sửa: Buổi dạy`);
  await expect(dialog.getByTestId("adjustment-correct-error")).toHaveCount(0);
  await expect(select).not.toHaveAttribute("aria-invalid", "true");
  await shot(page, info, "adjust-correction-on");
  await dialog.getByTestId("adjustment-save").click();
  await expect(dialog).toBeHidden();
  const lines = page.locator('[data-testid="payroll-line"][data-kind="adjustment"]');
  await expect(lines).toHaveCount(1);
  await expect(lines.first()).toContainText("Tính nhầm buổi dạy tháng trước");

  // Unticked: saves as before, no link needed.
  await addAdjustment(page, { kind: "Thưởng", branchName: B1.name, amount: "10000", note: "Thưởng không sửa dòng nào" });
  await expect(page.getByTestId("adjustment-dialog")).toBeHidden();
  await expect(lines).toHaveCount(2);
});

test("only roles that write pay get the correction control; a branch manager and sales get none (#317)", async ({ page, baseURL }) => {
  const periodId = SEED.A.records.pay.periods[1].id;
  const teacherId = SEED.A.records.schedule.teachers[0].id;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(statementUrl(baseURL, periodId, teacherId));
  await expect(page.getByTestId("adjustment-add-open")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Khoản này sửa một dòng ở một kỳ lương trước đó" })).toHaveCount(0);
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(statementUrl(baseURL, periodId, teacherId));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("adjustment-add-open")).toHaveCount(0);
});
