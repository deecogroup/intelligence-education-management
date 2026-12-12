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
  insertTeacherLoginFixture,
  SEED,
  type PaySessionFixture,
  type TeacherLoginFixture,
} from "./db";
import { SEED_PASSWORD, signIn } from "./sign-in";

// Issue #155 AC4, API and screens: who sees which pay lines. One fake teacher works at both branches in a draft
// period (never approved, so everything is removed afterwards); the rates are distinct so each branch's amount can be
// found in a file. The statement's Excel file and PDF and the statement screen are fetched as every role:
//   * owner, accountant and HR: both branches' lines (Excel holds both amounts, the screen shows both parts);
//   * branch manager (branch 1): branch 1 only, the other branch's name and amount appear nowhere;
//   * sales and teachers: 403 on both routes and the refusal page on the screen.
// The database side (rows per role, the teacher's own approved parts) is tests/db/week4-pay-visibility.test.ts; a
// teacher reading their own approved months on the phone is payroll-approve.spec.ts.
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const RATE1 = 217000;
const RATE2 = 338000;

const periodStarts: string[] = [];
const fixtures: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
test.afterAll(async () => {
  await deletePayrollFixtures(SEED.A, { periodStarts: periodStarts.splice(0), fixtures: fixtures.splice(0), teacherIds: teachers.map((t) => t.teacherId) });
  for (const f of teachers.splice(0)) await deleteTeacherLoginFixture(SEED.A, f);
});

const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);

function readXlsx(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const strings = [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1].replaceAll("&amp;", "&"));
  const sheets = Object.keys(files)
    .filter((k) => k.startsWith("xl/worksheets/sheet"))
    .map((k) => strFromU8(files[k]));
  return { text: strings.join("\n"), sheets: sheets.join("\n") };
}

/** GET as the signed-in user (Node cannot resolve *.localhost: send the center's Host header and the session cookie). */
async function api(page: Page, baseURL: string | undefined, path: string): Promise<APIResponse> {
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  return page.request.get(new URL(path, baseURL).toString(), { headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, cookie }, maxRedirects: 0 });
}

test("pay lines by role: finance and HR see both branches, the branch manager one, sales and teachers none (Excel, PDF, screen)", async ({ page, baseURL }, info) => {
  test.setTimeout(150_000);
  const [from, to] = isDesktop(info) ? ["2039-01-01", "2041-01-01"] : ["2037-01-01", "2039-01-01"];
  const m = await insertFreePayrollPeriod(SEED.A, from, to, 7);
  periodStarts.push(m.startsOn);
  const base = Date.parse(m.startsOn);
  const day = (d: number) => new Date(base + (d - 1) * 86_400_000).toISOString().slice(0, 10);
  const key = `${info.project.name}-vis-${Date.now().toString(36)}`;
  const fullName = `Giáo Viên Xem Lương ${key} (Mẫu)`;
  const teacher = await insertTeacherLoginFixture(SEED.A, { email: `gv.xemluong.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  teachers.push(teacher);
  await insertPayRateFixture(SEED.A, { teacherId: teacher.teacherId, branchId: B1.id, unit: "per_session", amountVnd: RATE1, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: teacher.teacherId, branchId: B2.id, unit: "per_session", amountVnd: RATE2, effectiveFrom: "2024-01-01" });
  for (const [i, branch] of [B1, B2].entries()) {
    const code = `XL${isDesktop(info) ? "D" : "P"}${Date.now().toString(36).slice(-5)}${i}`.toUpperCase();
    const f = await insertPaySessionsFixture(SEED.A, {
      code,
      branchId: branch.id,
      courseId: starters.id,
      teacherId: teacher.teacherId,
      startDate: day(1),
      sessions: [{ startsAt: at(day(2 + i), "09:00"), endsAt: at(day(2 + i), "10:30"), status: "taught" }],
    });
    fixtures.push(f);
  }
  await buildPayStatements(SEED.A, m.id);
  const exportPath = `/api/payroll/periods/${m.id}/export`;
  const pdfPath = `/api/payroll/periods/${m.id}/teachers/${teacher.teacherId}/pdf`;
  const screen = centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${m.id}/teachers/${teacher.teacherId}`);
  const part = (name: string) => page.getByTestId("payroll-statement-part").filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });

  for (const role of ["owner", "accountant", "hr"] as const) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    const res = await api(page, baseURL, exportPath);
    expect(res.status(), `${role} export`).toBe(200);
    const file = readXlsx(await res.body());
    expect(file.text, role).toContain(fullName);
    expect(file.text, role).toContain(B1.name);
    expect(file.text, role).toContain(B2.name);
    expect(file.sheets, role).toContain(`<v>${RATE1}</v>`);
    expect(file.sheets, role).toContain(`<v>${RATE2}</v>`);
    const pdf = await api(page, baseURL, pdfPath);
    expect(pdf.status(), `${role} pdf`).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    expect((await pdf.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    await page.goto(screen);
    await expect(part(B1.name), role).toHaveCount(1);
    await expect(part(B2.name), role).toHaveCount(1);
  }

  // Branch manager of branch 1: their branch only, in the file and on the screen.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const bm = await api(page, baseURL, exportPath);
  expect(bm.status()).toBe(200);
  const bmFile = readXlsx(await bm.body());
  expect(bmFile.text).toContain(fullName);
  expect(bmFile.text).toContain(B1.name);
  expect(bmFile.text).not.toContain(B2.name);
  expect(bmFile.sheets).toContain(`<v>${RATE1}</v>`);
  expect(bmFile.sheets).not.toContain(String(RATE2));
  await page.goto(screen);
  await expect(part(B1.name)).toHaveCount(1);
  await expect(part(B2.name)).toHaveCount(0);

  // Sales and teachers: refused on both routes (403) and on the screen; nothing of the lines leaks.
  for (const role of ["sales", "teacher"] as const) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const path of [exportPath, pdfPath]) {
      const res = await api(page, baseURL, path);
      expect(res.status(), `${role} ${path}`).toBe(403);
      const body = await res.text();
      expect(body).not.toContain(String(RATE1));
      expect(body).not.toContain(String(RATE2));
    }
    await page.goto(screen);
    await expect(page.getByText(FORBIDDEN_TEXT), role).toBeVisible();
    await expect(page.getByTestId("payroll-statement-part")).toHaveCount(0);
  }
});
