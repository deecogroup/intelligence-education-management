import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  buildPayStatements,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertPayRateFixture,
  insertPaySessionsFixture,
  insertPayrollPeriod,
  insertTeacherLoginFixture,
  payLinesOf,
  payrollPeriodIdStarting,
  SEED,
  type PaySessionFixture,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, seedEmail, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Monthly pay statements (issue #142) on the seeded fake center A, at 375 and 1280 px.
//  - Owner and HR open a period, calculate: one draft per teacher and branch from the taught sessions (a substitute-
//    covered session goes to the substitute; cancelled and untaught sessions are left out); per-session and per-hour
//    amounts; a line with no rate is flagged with a warning; adding a rate and recalculating fixes it (AC1, AC2, AC4, AC5).
//  - Accountant reaches "Bảng lương" from the menu and calculates; the branch manager reads own-branch parts only,
//    read-only; teachers and sales get no menu entry and the refusal page (AC6); another center's period is not found.
// Each test has its own period (far in the future, one calendar month per test, one year per project: periods never
// overlap) and its own fixture teachers, classes and sessions, all removed afterwards. No statement is ever approved
// (approved statements cannot be deleted). Fixture days are tenant-local (Asia/Ho_Chi_Minh).
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses; // offered at both branches
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

const periodStarts: string[] = [];
const fixtures: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
test.afterAll(async () => {
  await deletePayrollFixtures(SEED.A, { periodStarts: periodStarts.splice(0), fixtures: fixtures.splice(0), teacherIds: teachers.map((t) => t.teacherId) });
  for (const f of teachers.splice(0)) await deleteTeacherLoginFixture(SEED.A, f);
});

/** One calendar month per test number (1-12) in a year per project: 2035 on the phone, 2036 on the desktop. */
function monthOf(info: TestInfo, n: number) {
  const year = isDesktop(info) ? 2036 : 2035;
  const mm = String(n).padStart(2, "0");
  periodStarts.push(`${year}-${mm}-01`);
  return { startsOn: `${year}-${mm}-01`, endsOn: `${year}-${mm}-28`, day: (d: number) => `${year}-${mm}-${String(d).padStart(2, "0")}` };
}
const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);

let counter = 0;
async function teacherFixture(info: TestInfo, label: string) {
  const key = `${info.project.name}-${label}-${Date.now().toString(36)}-${counter++}`;
  const fullName = `Giáo Viên Lương ${key} (Mẫu)`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.luong.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  teachers.push(f);
  return { ...f, fullName };
}

let classCounter = 0;
async function classWith(info: TestInfo, branchId: string, teacherId: string, startDate: string, sessions: Parameters<typeof insertPaySessionsFixture>[1]["sessions"]) {
  const code = `LG${info.project.name === "desktop" ? "D" : "P"}${Date.now().toString(36).slice(-5)}${classCounter++}`.toUpperCase();
  const f = await insertPaySessionsFixture(SEED.A, { code, branchId, courseId: starters.id, teacherId, startDate, sessions });
  fixtures.push(f);
  return { ...f, className: `Lớp ${code} (Mẫu)` };
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(500);
  // Let toasts go first so they do not cover the screen.
  await page.getByRole("status").filter({ hasText: /Đã / }).first().waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

/**
 * At 375 px every table is stacked cards: no table container scrolls sideways, and every cell (the line amounts and the
 * "Chưa có đơn giá" badge among them) lies inside the viewport. The desktop keeps the plain table.
 */
async function expectFitsPhone(page: Page, info: TestInfo) {
  if (isDesktop(info)) return;
  // Tables inside the folded "Xem bảng số liệu" (issue #326) are hidden until opened: look at the visible ones.
  await expect(page.locator('[data-slot="table-container"]:visible').first()).toBeVisible();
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
  for (const id of ["payroll-line-amount", "payroll-line-unpriced"]) {
    for (const el of await page.getByTestId(id).all()) {
      const box = (await el.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
  }
}

/** Opens the folded "Xem bảng số liệu" of the period screen (issue #326), where the statements table now lives. */
async function openTable(page: Page) {
  const fold = page.locator('[data-testid="payroll-data"]:visible'); // a page left by client navigation may stay hidden in the DOM
  if ((await fold.getAttribute("open")) === null) await fold.getByText("Xem bảng số liệu", { exact: true }).click();
}

const periodUrl = (baseURL: string | undefined, periodId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${periodId}`);
const statementUrl = (baseURL: string | undefined, periodId: string, teacherId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${periodId}/teachers/${teacherId}`);
const teacherRow = (page: Page, name: string) => page.getByTestId("payroll-teacher-row").filter({ hasText: name });
const part = (page: Page, branchName: string) => page.getByTestId("payroll-statement-part").filter({ has: page.getByRole("heading", { level: 2, name: branchName, exact: true }) });

/** The "Bảng lương" menu entry: in the sidebar on desktop, in the menu sheet on the phone (opened here). */
async function navLink(page: Page, info: TestInfo) {
  if (isDesktop(info)) return page.getByTestId("staff-sidebar").getByRole("link", { name: "Bảng lương", exact: true });
  await page.getByRole("button", { name: "Mở menu" }).click();
  return page.getByRole("dialog").getByRole("link", { name: "Bảng lương", exact: true });
}

test("the owner opens a period, calculates and fixes an unpriced line with a rate", async ({ page, baseURL }, info) => {
  const m = monthOf(info, 1);
  const p = await teacherFixture(info, "chinh");
  const s = await teacherFixture(info, "thay");
  // P: 200.000 per session at branch 1, no rate at branch 2. S (the substitute): 300.000 per hour at branch 1.
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: s.teacherId, branchId: B1.id, unit: "per_hour", amountVnd: 300000, effectiveFrom: "2024-01-01" });
  const c1 = await classWith(info, B1.id, p.teacherId, m.day(1), [
    { startsAt: at(m.day(3), "09:00"), endsAt: at(m.day(3), "10:30"), status: "taught" },
    { startsAt: at(m.day(5), "14:00"), endsAt: at(m.day(5), "15:30"), status: "taught", substituteTeacherId: s.teacherId },
    { startsAt: at(m.day(7), "09:00"), endsAt: at(m.day(7), "10:30"), status: "cancelled" },
    { startsAt: at(m.day(9), "09:00"), endsAt: at(m.day(9), "10:30"), status: "scheduled" },
  ]);
  const c2 = await classWith(info, B2.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(4), "18:00"), endsAt: at(m.day(4), "19:30"), status: "taught" }]);

  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/payroll"));
  await expect(page.getByRole("heading", { level: 1, name: "Bảng lương" })).toBeVisible();
  await expectFitsPhone(page, info);
  await shot(page, info, "periods");

  // Open the period (the dialog proposes dates; the owner types the test's month).
  await page.getByTestId("period-open").click();
  const dialog = page.getByTestId("period-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("period-startsOn")).not.toHaveValue("");
  await dialog.getByTestId("period-startsOn").fill(isoToDmy(m.startsOn));
  await dialog.getByTestId("period-endsOn").fill(isoToDmy(m.endsOn));
  await dialog.getByTestId("period-save").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => payrollPeriodIdStarting(SEED.A, m.startsOn)).not.toBeNull();
  const periodId = (await payrollPeriodIdStarting(SEED.A, m.startsOn))!;
  const row = page.locator(`[data-testid="period-row"][data-period-id="${periodId}"]`);
  await expect(row).toBeVisible();
  await expect(row.getByTestId("period-drafts")).toHaveText("0");

  // Calculate.
  await row.getByRole("link", { name: /^Xem kỳ lương/ }).first().click();
  await expect(page).toHaveURL(periodUrl(baseURL, periodId));
  await expect(page.getByTestId("period-heading")).toContainText("Kỳ lương");
  await expect(page.getByText("Chưa có phiếu lương nào trong kỳ này.").first()).toBeVisible();
  await page.getByTestId("payroll-calculate").click();
  await expect(page.getByTestId("payroll-teacher-row")).toHaveCount(2);
  await openTable(page);

  // One row per teacher with parts by branch; the substitute is paid for the covered session, the class teacher is not.
  const rowP = teacherRow(page, p.fullName);
  const rowS = teacherRow(page, s.fullName);
  await expect(rowP.getByTestId("payroll-part")).toHaveCount(2);
  await expect(rowP.getByTestId("payroll-part").filter({ hasText: B1.name })).toContainText(/200\.000/);
  await expect(rowP.getByTestId("payroll-unpriced-flag")).toContainText("1 buổi chưa có đơn giá");
  await expect(rowP.getByTestId("payroll-teacher-total")).toContainText(/^200\.000/);
  await expect(rowP).toContainText("2 buổi");
  await expect(rowS.getByTestId("payroll-part")).toHaveCount(1);
  await expect(rowS.getByTestId("payroll-teacher-total")).toContainText(/^450\.000/);
  await expect(rowS).toContainText("1 buổi");
  await expect(rowS.getByTestId("payroll-unpriced-flag")).toHaveCount(0);
  await expect(page.getByTestId("payroll-grand-total")).toContainText(/^650\.000/);
  await expect(page.getByTestId("payroll-unpriced-warning")).toContainText("1 dòng chưa có đơn giá");
  await expectFitsPhone(page, info);
  await shot(page, info, "period");

  // Stored lines agree: cancelled and untaught sessions are not paid; the covered session is on S only.
  const [cancelled, scheduled] = [c1.sessionIds[2], c1.sessionIds[3]];
  const linesP = await payLinesOf(SEED.A, periodId, p.teacherId);
  const linesS = await payLinesOf(SEED.A, periodId, s.teacherId);
  expect(linesP.map((l) => l.class_session_id).sort()).toEqual([c1.sessionIds[0], c2.sessionIds[0]].sort());
  expect(linesS.map((l) => l.class_session_id)).toEqual([c1.sessionIds[1]]);
  expect([...linesP, ...linesS].some((l) => l.class_session_id === cancelled || l.class_session_id === scheduled)).toBe(false);

  // The periods list shows 3 drafts (P at both branches, S at one) and the unpriced count.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/payroll"));
  const listed = page.locator(`[data-testid="period-row"][data-period-id="${periodId}"]`);
  await expect(listed.getByTestId("period-drafts")).toHaveText("3");
  await expect(listed.getByTestId("period-unpriced")).toHaveText("1");

  // The substitute's statement: the covered session is theirs, marked "Dạy thay", priced per hour (90 minutes).
  await page.goto(statementUrl(baseURL, periodId, s.teacherId));
  await expect(page.getByTestId("statement-heading")).toContainText(s.fullName);
  await expect(page.getByTestId("payroll-line")).toHaveCount(1);
  const lineS = page.getByTestId("payroll-line").first();
  await expect(lineS).toContainText(c1.className);
  await expect(lineS.getByTestId("payroll-line-substitute")).toHaveText("Dạy thay");
  await expect(lineS).toContainText("90 phút");
  await expect(lineS).toContainText(/300\.000.*\/ giờ/);
  await expect(lineS.getByTestId("payroll-line-amount")).toContainText(/^450\.000/);
  await expect(page.getByTestId("payroll-total")).toContainText(/^450\.000/);
  await expect(page.getByTestId("payroll-unpriced-warning")).toHaveCount(0);
  await expectFitsPhone(page, info);
  await shot(page, info, "teacher-substitute");

  // The class teacher's statement: no covered session, the branch 2 line has no rate and is flagged.
  await page.goto(statementUrl(baseURL, periodId, p.teacherId));
  await expect(page.getByTestId("payroll-line")).toHaveCount(2);
  await expect(page.getByTestId("payroll-line-substitute")).toHaveCount(0);
  const b1 = part(page, B1.name);
  await expect(b1.getByTestId("payroll-line")).toHaveCount(1);
  await expect(b1.getByTestId("payroll-line")).toContainText(/1 buổi/);
  await expect(b1.getByTestId("payroll-line")).toContainText(/200\.000.*\/ buổi/);
  await expect(b1.getByTestId("payroll-part-total")).toContainText(/^200\.000/);
  const b2 = part(page, B2.name);
  await expect(b2.getByTestId("payroll-line")).toHaveAttribute("data-unpriced", "true");
  await expect(b2.getByTestId("payroll-line-unpriced")).toHaveText("Chưa có đơn giá");
  await expect(b2.getByTestId("payroll-part-total")).toContainText(/^0/);
  await expect(page.getByTestId("payroll-unpriced-warning")).toContainText("1 buổi chưa có đơn giá");
  await expect(page.getByTestId("payroll-total")).toContainText(/^200\.000/);
  await expectFitsPhone(page, info);
  await shot(page, info, "teacher-unpriced");
  // The warning links to the teacher's pay rates.
  await expect(page.getByTestId("payroll-pay-rates-link")).toHaveAttribute("href", `/staff/teachers/${p.teacherId}/pay-rates`);

  // Add a rate (fixture) for branch 2 and recalculate: the flag goes and the amount is counted.
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B2.id, unit: "per_session", amountVnd: 250000, effectiveFrom: "2024-01-01" });
  await page.getByTestId("payroll-calculate-teacher").click();
  await expect(page.getByTestId("payroll-unpriced-warning")).toHaveCount(0);
  await expect(page.getByTestId("payroll-line-unpriced")).toHaveCount(0);
  await expect(b2.getByTestId("payroll-line-amount")).toContainText(/^250\.000/);
  await expect(b2.getByTestId("payroll-part-total")).toContainText(/^250\.000/);
  await expect(page.getByTestId("payroll-total")).toContainText(/^450\.000/);
  expect((await payLinesOf(SEED.A, periodId, p.teacherId)).every((l) => l.amount_vnd !== null)).toBe(true);

  // Back on the period: no warning, grand total 900.000; the period moves to review and back.
  await page.goto(periodUrl(baseURL, periodId));
  await contentLoaded(page);
  await expect(page.getByTestId("payroll-unpriced-warning")).toHaveCount(0);
  await expect(page.getByTestId("payroll-grand-total")).toContainText(/^900\.000/);
  await page.getByTestId("payroll-status").click();
  await expect(page.getByTestId("payroll-status")).toHaveText("Mở lại kỳ lương");
  await page.getByTestId("payroll-status").click();
  await expect(page.getByTestId("payroll-status")).toHaveText("Chuyển sang xem xét");
});

test("HR calculates a period for both branches", async ({ page, baseURL }, info) => {
  const m = monthOf(info, 2);
  const p = await teacherFixture(info, "hr");
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 180000, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [
    { startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" },
    { startsAt: at(m.day(9), "09:00"), endsAt: at(m.day(9), "10:30"), status: "taught" },
  ]);
  const periodId = await insertPayrollPeriod(SEED.A, m.startsOn, m.endsOn);

  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(periodUrl(baseURL, periodId));
  await expect(page.getByTestId("payroll-calculate")).toBeVisible();
  await expect(page.getByTestId("payroll-limited-note")).toHaveCount(0);
  await page.getByTestId("payroll-calculate").click();
  await expect(teacherRow(page, p.fullName)).toContainText("2 buổi");
  await expect(teacherRow(page, p.fullName).getByTestId("payroll-teacher-total")).toContainText(/^360\.000/);
  // Recalculating changes nothing (lines rebuilt, same amounts).
  await openTable(page);
  await teacherRow(page, p.fullName).getByTestId("payroll-calculate-teacher").click();
  await expect(teacherRow(page, p.fullName).getByTestId("payroll-teacher-total")).toContainText(/^360\.000/);
  expect(await payLinesOf(SEED.A, periodId, p.teacherId)).toHaveLength(2);
});

test("the accountant finds Bảng lương in the menu and calculates", async ({ page, baseURL }, info) => {
  const m = monthOf(info, 3);
  const p = await teacherFixture(info, "kt");
  await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: B2.id, unit: "per_hour", amountVnd: 240000, effectiveFrom: "2024-01-01" });
  // 60 minutes at 240.000 per hour.
  await classWith(info, B2.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(6), "18:00"), endsAt: at(m.day(6), "19:00"), status: "taught" }]);
  const periodId = await insertPayrollPeriod(SEED.A, m.startsOn, m.endsOn);

  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await (await navLink(page, info)).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/payroll"));
  await expect(page.getByRole("heading", { level: 1, name: "Bảng lương" })).toBeVisible();
  await expect(page.getByTestId("period-open")).toBeVisible();
  await page.locator(`[data-testid="period-row"][data-period-id="${periodId}"]`).getByRole("link", { name: /^Xem kỳ lương/ }).first().click();
  await page.getByTestId("payroll-calculate").click();
  await expect(teacherRow(page, p.fullName).getByTestId("payroll-teacher-total")).toContainText(/^240\.000/);
});

test("a branch manager reads only their own branch's parts, read-only", async ({ page, baseURL }, info) => {
  const m = monthOf(info, 4);
  const p = await teacherFixture(info, "qlcn");
  for (const b of [B1, B2]) await insertPayRateFixture(SEED.A, { teacherId: p.teacherId, branchId: b.id, unit: "per_session", amountVnd: b === B1 ? 210000 : 330000, effectiveFrom: "2024-01-01" });
  await classWith(info, B1.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(2), "09:00"), endsAt: at(m.day(2), "10:30"), status: "taught" }]);
  await classWith(info, B2.id, p.teacherId, m.day(1), [{ startsAt: at(m.day(3), "09:00"), endsAt: at(m.day(3), "10:30"), status: "taught" }]);
  const periodId = await insertPayrollPeriod(SEED.A, m.startsOn, m.endsOn);
  await buildPayStatements(SEED.A, periodId);

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await (await navLink(page, info)).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/payroll"));
  // The list is read-only: no "Mở kỳ lương", no delete.
  await expect(page.getByTestId("period-open")).toHaveCount(0);
  await expect(page.getByTestId("period-delete")).toHaveCount(0);

  await page.goto(periodUrl(baseURL, periodId));
  await expect(page.getByTestId("payroll-limited-note")).toBeVisible();
  await expect(page.getByTestId("payroll-calculate")).toHaveCount(0);
  await expect(page.getByTestId("payroll-calculate-teacher")).toHaveCount(0);
  await expect(page.getByTestId("payroll-status")).toHaveCount(0);
  const row = teacherRow(page, p.fullName);
  await expect(row.getByTestId("payroll-part")).toHaveCount(1);
  await expect(row).toContainText(B1.name);
  await expect(row).toContainText(/210\.000/);
  await expect(row).not.toContainText(B2.name);
  await expect(page.getByText(/330\.000/)).toHaveCount(0);
  await expect(page.getByTestId("payroll-grand-total")).toContainText(/^210\.000/);

  await page.goto(statementUrl(baseURL, periodId, p.teacherId));
  await expect(page.getByTestId("payroll-limited-note")).toBeVisible();
  await expect(page.getByTestId("payroll-statement-part")).toHaveCount(1);
  await expect(part(page, B1.name).getByTestId("payroll-line")).toHaveCount(1);
  await expect(page.getByTestId("payroll-calculate-teacher")).toHaveCount(0);
  await expect(page.getByText(B2.name)).toHaveCount(0);
  await expect(page.getByText(/330\.000/)).toHaveCount(0);
  await expect(page.getByTestId("payroll-total")).toContainText(/^210\.000/);
  await expectFitsPhone(page, info);
  await shot(page, info, "branch-manager");
});

test("teachers and sales have no payroll menu entry and are refused", async ({ page, baseURL }, info) => {
  const seededPeriod = SEED.A.records.pay.periods[1].id;
  const seededTeacher = SEED.A.records.schedule.teachers[0].id;
  const urls = ["/staff/payroll", `/staff/payroll/${seededPeriod}`, `/staff/payroll/${seededPeriod}/teachers/${seededTeacher}`];

  // Sales: the staff menu has no entry; the pages say they have no permission and show no amounts.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await contentLoaded(page);
  await expect(await navLink(page, info)).toHaveCount(0);
  for (const u of urls) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, u));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("payroll-teacher-row")).toHaveCount(0);
    await expect(page.getByTestId("payroll-line")).toHaveCount(0);
  }

  // Teacher: the teacher shell has no entry; the staff pages are refused.
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(page, seedEmail(CENTER_A.label, "teacher"), SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher"));
  await contentLoaded(page);
  await expect(page.getByRole("link", { name: "Bảng lương" })).toHaveCount(0);
  for (const u of urls) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, u));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("payroll-teacher-row")).toHaveCount(0);
    await expect(page.getByTestId("payroll-line")).toHaveCount(0);
  }
});

test("another center's period is not found", async ({ page, baseURL }) => {
  const periodB = SEED.B.records.pay.periods[1].id;
  const [teacherB] = SEED.B.records.schedule.teachers;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(periodUrl(baseURL, periodB));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("payroll-teacher-row")).toHaveCount(0);
  await page.goto(statementUrl(baseURL, periodB, teacherB.id));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("payroll-line")).toHaveCount(0);
  // A period of this center with a teacher of the other center: no statement either.
  await page.goto(statementUrl(baseURL, SEED.A.records.pay.periods[1].id, teacherB.id));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
});

test("an overlapping period is refused and an empty period can be deleted", async ({ page, baseURL }, info) => {
  const m = monthOf(info, 5);
  const periodId = await insertPayrollPeriod(SEED.A, m.startsOn, m.endsOn);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/payroll"));

  // Overlaps the seeded closed period of January 2020 and this test's own month.
  await page.getByTestId("period-open").click();
  const dialog = page.getByTestId("period-dialog");
  await dialog.getByTestId("period-startsOn").fill(isoToDmy(m.day(10)));
  await dialog.getByTestId("period-endsOn").fill(isoToDmy(m.day(20)));
  await dialog.getByTestId("period-save").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toBeVisible();
  // The end before the start is refused before saving.
  await dialog.getByTestId("period-startsOn").fill(isoToDmy(m.day(20)));
  await dialog.getByTestId("period-endsOn").fill(isoToDmy(m.day(10)));
  await dialog.getByTestId("period-save").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Hủy" }).click();
  await expect(dialog).toBeHidden();

  // An empty period is deleted from the list.
  const row = page.locator(`[data-testid="period-row"][data-period-id="${periodId}"]`);
  await row.getByTestId("period-delete").click();
  await page.getByTestId("period-delete-confirm").click();
  await expect(row).toHaveCount(0);
  expect(await payrollPeriodIdStarting(SEED.A, m.startsOn)).toBeNull();
});
